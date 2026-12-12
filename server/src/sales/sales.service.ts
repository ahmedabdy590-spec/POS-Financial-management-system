import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AuditService } from '../accounting/audit.service.js';
import { ACC, paymentAccount } from '../accounting/chart.js';
import { LedgerService, type PostingLine, type Tx } from '../accounting/ledger.service.js';
import { AuthUser } from '../common/auth-decorators.js';
import {
  calculateSaleTotals,
  money,
  MoneyRuleError,
  refundLineAmount,
  round2,
  settlePayments,
  toDecimal,
  vatInside,
} from '../common/money.js';
import { posConfig, type PosConfig } from '../config/pos.config.js';
import { Prisma } from '../generated/prisma/client.js';
import { CashSessionStatus, MovementType, PaymentMethod, Role, SaleStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PromotionsService } from './promotions.js';
import { CheckoutDto, RefundDto, SaleQueryDto, VoidSaleDto } from './sales.dto.js';

/** Thrown inside the transaction when stock ran out; rolls everything back. */
export class InsufficientStockError extends ConflictException {}

const saleInclude = {
  items: true,
  payments: true,
  createdBy: { select: { id: true, name: true } },
  customer: { select: { id: true, name: true, phone: true, loyaltyPoints: true } },
  voidedBy: { select: { id: true, name: true } },
  promotion: { select: { code: true } },
  refunds: { include: { items: true, createdBy: { select: { name: true } } }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.SaleInclude;

type SaleWithDetails = Prisma.SaleGetPayload<{ include: typeof saleInclude }>;

export const receiptNo = (n: number) => `HUF-${String(n).padStart(6, '0')}`;
export const creditNoteNo = (n: number) => `CN-${String(n).padStart(6, '0')}`;
const present = (sale: SaleWithDetails) => ({
  ...sale,
  receiptNo: receiptNo(sale.number),
  refunds: (sale.refunds ?? []).map((r) => ({ ...r, creditNoteNo: creditNoteNo(r.number) })),
});

/** Manual discount as a percent of the pre-discount value. Pure: unit tested. */
export function discountPercent(gross: Decimal, manualDiscount: Decimal) {
  return gross.isZero() ? new Decimal(0) : manualDiscount.dividedBy(gross).times(100);
}

/** Loyalty points earned on a spend: whole points only. */
export const pointsFor = (spend: Decimal, spendPerPoint: number) =>
  spendPerPoint > 0 && spend.greaterThan(0) ? spend.dividedToIntegerBy(spendPerPoint).toNumber() : 0;

@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(posConfig.KEY) private readonly config: PosConfig,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly promotions: PromotionsService,
  ) {}

  /**
   * Checkout as ONE database transaction:
   * validate stock -> recalculate totals, discounts and promo -> take payment
   * (cash, M-Pesa, card, bank, store credit, customer account) -> create sale,
   * snapshots and stock movements -> post the double-entry journal.
   * Any failure rolls back all of it.
   */
  async checkout(user: AuthUser, dto: CheckoutDto) {
    // 1. Duplicate submission: the same key returns the sale already made.
    const replay = await this.findByKey(user, dto.idempotencyKey);
    if (replay) return { ...replay, replayed: true };

    const ids = dto.items.map((i) => i.productId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Each product may appear only once; change its quantity instead');
    }

    const session = await this.prisma.cashSession.findFirst({
      where: { openedById: user.id, status: CashSessionStatus.OPEN },
    });
    if (!session) throw new BadRequestException('Open a cash session before selling');

    if (dto.customerId) {
      const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
      if (!customer) throw new BadRequestException('Customer not found');
    }
    const needsCustomer = dto.payments.some((p) => p.method === 'STORE_CREDIT' || p.method === 'ACCOUNT');
    if (needsCustomer && !dto.customerId) {
      throw new BadRequestException('Choose the customer to pay with store credit or on account');
    }

    try {
      const sale = await this.prisma.$transaction(async (tx) => {
        // 2. Current prices and stock come from the database, never the browser.
        const products = await tx.product.findMany({ where: { id: { in: ids }, isActive: true } });
        const byId = new Map(products.map((p) => [p.id, p]));
        for (const item of dto.items) {
          const product = byId.get(item.productId);
          if (!product) throw new BadRequestException(`Product ${item.productId} is not available`);
          if (product.stock < item.quantity) {
            throw new InsufficientStockError(
              `Not enough stock for ${product.name}: ${product.stock} left, ${item.quantity} requested`,
            );
          }
        }

        const lines = dto.items.map((item) => ({ product: byId.get(item.productId)!, item }));
        const pricing = lines.map(({ product, item }) => ({
          unitPrice: product.price.toString(),
          quantity: item.quantity,
          lineDiscount: item.lineDiscount,
          taxExempt: product.taxExempt ?? false,
        }));
        const base = { lines: pricing, taxRate: this.config.taxRate, pricesIncludeTax: this.config.pricesIncludeTax };

        // 3. Manual discounts are limited by role; the override is audited.
        const manual = calculateSaleTotals({ ...base, discount: dto.discount });
        const gross = manual.lines.reduce((s, l) => s.plus(l.gross), new Decimal(0));
        const manualDiscount = manual.discount.plus(manual.lines.reduce((s, l) => s.plus(l.lineDiscount), new Decimal(0)));
        const pct = discountPercent(gross, manualDiscount);
        const limit = this.config.discountLimits?.[user.role] ?? 100;
        if (pct.greaterThan(limit)) {
          throw new ForbiddenException(
            `Discount of ${pct.toFixed(1)}% is above your limit of ${limit}%. Ask a manager to ring it up.`,
          );
        }

        // 4. Promo code on top of the manual discount.
        let promotionId: string | undefined;
        let promoDiscount = new Decimal(0);
        if (dto.promoCode) {
          const claimed = await this.promotions.claim(tx, dto.promoCode, manual.subtotal, manual.discount);
          promotionId = claimed.promo.id;
          promoDiscount = claimed.discount;
        }
        const totals = promoDiscount.isZero()
          ? manual
          : calculateSaleTotals({ ...base, discount: manual.discount.plus(promoDiscount) });
        const tender = settlePayments(totals.total, dto.payments);

        // 5. Decrement stock with a guard so a parallel sale cannot oversell.
        for (const { product, item } of lines) {
          const res = await tx.product.updateMany({
            where: { id: product.id, stock: { gte: item.quantity } },
            data: { stock: { decrement: item.quantity } },
          });
          if (res.count === 0) throw new InsufficientStockError(`Not enough stock for ${product.name}`);
        }

        // 6. Store credit and credit-account payments, guarded in the database.
        const paidBy = (m: PaymentMethod) =>
          dto.payments.filter((p) => p.method === m).reduce((s, p) => s.plus(p.amount), new Decimal(0));
        const storeCredit = paidBy('STORE_CREDIT');
        const onAccount = paidBy('ACCOUNT');
        if (storeCredit.greaterThan(0)) {
          const used = await tx.customer.updateMany({
            where: { id: dto.customerId, storeCredit: { gte: money(storeCredit) } },
            data: { storeCredit: { decrement: money(storeCredit) } },
          });
          if (used.count === 0) throw new BadRequestException('The customer does not have enough store credit');
        }
        if (onAccount.greaterThan(0)) {
          const charged = await tx.$executeRaw`
            UPDATE "Customer" SET "balance" = "balance" + ${money(onAccount)}::numeric, "updatedAt" = now()
            WHERE "id" = ${dto.customerId} AND "balance" + ${money(onAccount)}::numeric <= "creditLimit"`;
          if (charged === 0) throw new BadRequestException('This sale would take the customer over their credit limit');
        }

        // 7. Loyalty points on what was actually paid (not on store credit).
        const loyaltyEarned = dto.customerId
          ? pointsFor(totals.total.minus(storeCredit), this.config.loyaltySpendPerPoint ?? 100)
          : 0;
        if (loyaltyEarned > 0) {
          await tx.customer.update({ where: { id: dto.customerId }, data: { loyaltyPoints: { increment: loyaltyEarned } } });
        }

        // 8. Sale + item snapshots + payments.
        const created = await tx.sale.create({
          data: {
            idempotencyKey: dto.idempotencyKey,
            currency: this.config.currency,
            taxRate: this.config.taxRate,
            pricesIncludeTax: this.config.pricesIncludeTax,
            subtotal: money(totals.subtotal),
            discount: money(totals.discount),
            promoDiscount: money(promoDiscount),
            promotionId,
            taxAmount: money(totals.taxAmount),
            total: money(totals.total),
            amountPaid: money(tender.amountPaid),
            changeDue: money(tender.changeDue),
            loyaltyEarned,
            createdById: user.id,
            customerId: dto.customerId,
            cashSessionId: session.id,
            items: {
              create: lines.map(({ product, item }, i) => ({
                productId: product.id,
                productName: product.name,
                sku: product.sku,
                unitPrice: money(totals.lines[i].unitPrice),
                unitCost: product.cost.toString(),
                quantity: item.quantity,
                lineDiscount: money(totals.lines[i].lineDiscount),
                lineTotal: money(totals.lines[i].lineTotal),
                taxExempt: totals.lines[i].taxExempt,
              })),
            },
            payments: {
              create: dto.payments.map((p) => ({ method: p.method, amount: p.amount, reference: p.reference })),
            },
          },
          include: saleInclude,
        });

        // 9. Stock ledger rows.
        await tx.inventoryMovement.createMany({
          data: lines.map(({ product, item }) => ({
            productId: product.id,
            type: MovementType.SALE,
            quantity: -item.quantity,
            unitCost: product.cost.toString(),
            reason: `Sale ${receiptNo(created.number)}`,
            saleId: created.id,
            userId: user.id,
          })),
        });

        // 10. Double-entry journal: payments, sales, VAT, cost of goods.
        const cost = lines.reduce((s, { product, item }) => s.plus(toDecimal(product.cost.toString()).times(item.quantity)), new Decimal(0));
        await this.ledger.postSale(tx, {
          saleId: created.id,
          receiptNo: receiptNo(created.number),
          userId: user.id,
          total: totals.total,
          taxAmount: totals.taxAmount,
          changeDue: tender.changeDue,
          payments: dto.payments,
          cost,
        });

        if (manualDiscount.greaterThan(0)) {
          await this.audit.log(tx, {
            userId: user.id,
            action: 'SALE_DISCOUNT',
            entity: 'Sale',
            entityId: created.id,
            details: { receiptNo: receiptNo(created.number), discount: money(manualDiscount), percent: pct.toFixed(1) },
          });
        }
        return created;
      });
      return { ...present(sale), replayed: false };
    } catch (error) {
      if (error instanceof MoneyRuleError) throw new BadRequestException(error.message);
      // Two identical requests raced: the loser returns the winner's sale.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await this.findByKey(user, dto.idempotencyKey);
        if (winner) return { ...winner, replayed: true };
      }
      throw error;
    }
  }

  private async findByKey(user: AuthUser, key: string) {
    const sale = await this.prisma.sale.findUnique({ where: { idempotencyKey: key }, include: saleInclude });
    if (!sale) return null;
    if (sale.createdById !== user.id) throw new ConflictException('This checkout key was already used');
    return present(sale);
  }

  async list(user: AuthUser, q: SaleQueryDto) {
    const number = q.receipt ? Number(q.receipt.replace(/\D/g, '')) : undefined;
    const sales = await this.prisma.sale.findMany({
      where: {
        ...(user.role === Role.CASHIER ? { createdById: user.id } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(number ? { number } : {}),
        createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) },
      },
      include: saleInclude,
      orderBy: { createdAt: 'desc' },
      take: q.take ?? 100,
    });
    return sales.map(present);
  }

  async get(user: AuthUser, id: string) {
    const sale = await this.prisma.sale.findUnique({ where: { id }, include: saleInclude });
    if (!sale) throw new NotFoundException('Sale not found');
    if (user.role === Role.CASHIER && sale.createdById !== user.id) {
      throw new ForbiddenException('Cashiers can only view their own sales');
    }
    return present(sale);
  }

  /**
   * A correction never edits the sale's money. It marks the sale VOIDED,
   * puts the stock back, gives back store credit / account charges and
   * posts a reversing journal, so the history stays intact.
   */
  async void(user: AuthUser, id: string, dto: VoidSaleDto) {
    const sale = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.sale.findUnique({ where: { id }, include: { items: true, payments: true } });
      if (!existing) throw new NotFoundException('Sale not found');
      if (toDecimal(existing.refundedAmount.toString()).greaterThan(0)) {
        throw new BadRequestException('This sale has refunds. Refund the remaining items instead of voiding it');
      }
      const marked = await tx.sale.updateMany({
        where: { id, status: SaleStatus.COMPLETED },
        data: { status: SaleStatus.VOIDED, voidedAt: new Date(), voidedById: user.id, voidReason: dto.reason },
      });
      if (marked.count === 0) throw new BadRequestException('This sale is already voided');

      for (const item of existing.items) {
        await tx.product.update({ where: { id: item.productId }, data: { stock: { increment: item.quantity } } });
      }
      await tx.inventoryMovement.createMany({
        data: existing.items.map((item) => ({
          productId: item.productId,
          type: MovementType.VOID,
          quantity: item.quantity,
          unitCost: item.unitCost.toString(),
          reason: `Void ${receiptNo(existing.number)}: ${dto.reason}`,
          saleId: id,
          userId: user.id,
        })),
      });

      if (existing.customerId) {
        const sum = (m: PaymentMethod) =>
          existing.payments.filter((p) => p.method === m).reduce((s, p) => s.plus(p.amount.toString()), new Decimal(0));
        const storeCredit = sum('STORE_CREDIT');
        const onAccount = sum('ACCOUNT');
        await tx.customer.update({
          where: { id: existing.customerId },
          data: {
            ...(storeCredit.greaterThan(0) ? { storeCredit: { increment: money(storeCredit) } } : {}),
            ...(onAccount.greaterThan(0) ? { balance: { decrement: money(onAccount) } } : {}),
          },
        });
        if (existing.loyaltyEarned > 0) await this.takeBackPoints(tx, existing.customerId, existing.loyaltyEarned);
      }
      if (existing.promotionId) {
        await tx.promotion.updateMany({ where: { id: existing.promotionId, usedCount: { gt: 0 } }, data: { usedCount: { decrement: 1 } } });
      }

      await this.ledger.reverse(tx, { source: 'SALE', sourceId: id }, 'SALE_VOID', `Void ${receiptNo(existing.number)}: ${dto.reason}`, user.id);
      await this.audit.log(tx, {
        userId: user.id,
        action: 'SALE_VOID',
        entity: 'Sale',
        entityId: id,
        details: { receiptNo: receiptNo(existing.number), total: existing.total.toString(), reason: dto.reason },
      });
      return tx.sale.findUniqueOrThrow({ where: { id }, include: saleInclude });
    });
    return present(sale);
  }

  private async takeBackPoints(tx: Tx, customerId: string, points: number) {
    await tx.$executeRaw`
      UPDATE "Customer" SET "loyaltyPoints" = GREATEST("loyaltyPoints" - ${points}, 0), "updatedAt" = now()
      WHERE "id" = ${customerId}`;
  }

  /**
   * Returns: refunds some or all items of a sale and issues a credit note (CN-000001).
   * Money goes back by the chosen method; restocked items return to inventory at their sold cost.
   */
  async refund(user: AuthUser, saleId: string, dto: RefundDto) {
    const ids = dto.items.map((i) => i.saleItemId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('List each sale item once');

    const refund = await this.prisma.$transaction(async (tx) => {
      const sale = await tx.sale.findUnique({ where: { id: saleId }, include: { items: { include: { refundItems: true } } } });
      if (!sale) throw new NotFoundException('Sale not found');
      if (sale.status !== SaleStatus.COMPLETED) throw new BadRequestException('A voided sale cannot be refunded');
      if ((dto.method === 'STORE_CREDIT' || dto.method === 'ACCOUNT') && !sale.customerId) {
        throw new BadRequestException('This sale has no customer, so it cannot be refunded to store credit or an account');
      }
      let cashSessionId: string | undefined;
      if (dto.method === 'CASH') {
        const session = await tx.cashSession.findFirst({ where: { openedById: user.id, status: CashSessionStatus.OPEN } });
        if (!session) throw new BadRequestException('Open a cash session to give a cash refund');
        cashSessionId = session.id;
      }

      const rate = sale.taxRate.toString();
      let amount = new Decimal(0);
      let tax = new Decimal(0);
      let restockCost = new Decimal(0);
      let totalCost = new Decimal(0);
      const itemRows: { saleItemId: string; quantity: number; amount: string; restock: boolean }[] = [];

      for (const req of dto.items) {
        const line = sale.items.find((i) => i.id === req.saleItemId);
        if (!line) throw new BadRequestException('That item is not on this sale');
        if (line.refundedQty + req.quantity > line.quantity) {
          throw new BadRequestException(`Only ${line.quantity - line.refundedQty} of ${line.productName} can still be returned`);
        }
        const value = refundLineAmount({
          lineTotal: line.lineTotal.toString(),
          lineQuantity: line.quantity,
          saleSubtotal: sale.subtotal.toString(),
          saleDiscount: sale.discount.toString(),
          alreadyRefundedQty: line.refundedQty,
          alreadyRefundedAmount: line.refundItems.reduce((s, r) => s.plus(r.amount.toString()), new Decimal(0)),
          quantity: req.quantity,
        });
        let lineTax = new Decimal(0);
        let lineAmount = value;
        if (!line.taxExempt) {
          if (sale.pricesIncludeTax) lineTax = vatInside(value, rate);
          else {
            lineTax = round2(value.times(rate));
            lineAmount = value.plus(lineTax);
          }
        }
        amount = amount.plus(lineAmount);
        tax = tax.plus(lineTax);
        const cost = toDecimal(line.unitCost.toString()).times(req.quantity);
        totalCost = totalCost.plus(cost);
        if (req.restock) restockCost = restockCost.plus(cost);
        itemRows.push({ saleItemId: line.id, quantity: req.quantity, amount: money(value), restock: req.restock });

        // Guarded so two refunds at once cannot return more than was sold.
        const ok = await tx.saleItem.updateMany({
          where: { id: line.id, refundedQty: { lte: line.quantity - req.quantity } },
          data: { refundedQty: { increment: req.quantity } },
        });
        if (ok.count === 0) throw new ConflictException(`${line.productName} was refunded at the same time; try again`);

        if (req.restock) {
          await tx.product.update({ where: { id: line.productId }, data: { stock: { increment: req.quantity } } });
        }
      }

      const already = toDecimal(sale.refundedAmount.toString());
      if (already.plus(amount).greaterThan(sale.total.toString())) {
        throw new BadRequestException('Refunds cannot be more than the sale total');
      }
      await tx.sale.update({ where: { id: saleId }, data: { refundedAmount: { increment: money(amount) } } });

      if (dto.method === 'STORE_CREDIT') {
        await tx.customer.update({ where: { id: sale.customerId! }, data: { storeCredit: { increment: money(amount) } } });
      }
      if (dto.method === 'ACCOUNT') {
        const ok = await tx.customer.updateMany({
          where: { id: sale.customerId!, balance: { gte: money(amount) } },
          data: { balance: { decrement: money(amount) } },
        });
        if (ok.count === 0) throw new BadRequestException('The customer owes less than this refund; choose another method');
      }
      if (sale.customerId && sale.loyaltyEarned > 0) {
        await this.takeBackPoints(tx, sale.customerId, pointsFor(amount, this.config.loyaltySpendPerPoint ?? 100));
      }

      const created = await tx.refund.create({
        data: {
          saleId,
          customerId: sale.customerId,
          reason: dto.reason,
          method: dto.method,
          reference: dto.reference,
          amount: money(amount),
          taxAmount: money(tax),
          costAmount: money(totalCost),
          cashSessionId,
          createdById: user.id,
          items: { create: itemRows },
        },
        include: { items: true },
      });

      const restocked = dto.items.filter((i) => i.restock);
      if (restocked.length > 0) {
        await tx.inventoryMovement.createMany({
          data: restocked.map((r) => {
            const line = sale.items.find((i) => i.id === r.saleItemId)!;
            return {
              productId: line.productId,
              type: MovementType.RETURN,
              quantity: r.quantity,
              unitCost: line.unitCost.toString(),
              reason: `${creditNoteNo(created.number)} (${receiptNo(sale.number)}): ${dto.reason}`,
              saleId,
              userId: user.id,
            };
          }),
        });
      }

      const lines: PostingLine[] = [
        { account: ACC.SALES_RETURNS, debit: amount.minus(tax), memo: 'Goods returned (excl. VAT)' },
        { account: ACC.VAT_OUTPUT, debit: tax, memo: 'Output VAT reversed' },
        { account: paymentAccount(dto.method), credit: amount, memo: `Refund by ${dto.method}` },
        { account: ACC.INVENTORY, debit: restockCost, memo: 'Returned to stock' },
        { account: ACC.COGS, credit: restockCost, memo: 'Cost of returned goods' },
      ];
      await this.ledger.post(tx, {
        source: 'REFUND',
        sourceId: created.id,
        memo: `${creditNoteNo(created.number)} against ${receiptNo(sale.number)}`,
        userId: user.id,
        lines,
      });
      await this.audit.log(tx, {
        userId: user.id,
        action: 'REFUND',
        entity: 'Sale',
        entityId: saleId,
        details: { creditNote: creditNoteNo(created.number), amount: money(amount), method: dto.method, reason: dto.reason },
      });
      return { ...created, creditNoteNo: creditNoteNo(created.number), receiptNo: receiptNo(sale.number) };
    });
    return refund;
  }

  async listRefunds(q: { from?: Date; to?: Date }) {
    const refunds = await this.prisma.refund.findMany({
      where: { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } },
      include: {
        items: { include: { saleItem: { select: { productName: true, sku: true } } } },
        sale: { select: { number: true } },
        customer: { select: { name: true } },
        createdBy: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return refunds.map((r) => ({ ...r, creditNoteNo: creditNoteNo(r.number), receiptNo: receiptNo(r.sale.number) }));
  }
}
