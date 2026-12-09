import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthUser } from '../common/auth-decorators.js';
import { calculateSaleTotals, money, MoneyRuleError, settlePayments } from '../common/money.js';
import { posConfig, type PosConfig } from '../config/pos.config.js';
import { Prisma } from '../generated/prisma/client.js';
import { CashSessionStatus, MovementType, Role, SaleStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CheckoutDto, SaleQueryDto, VoidSaleDto } from './sales.dto.js';

/** Thrown inside the transaction when stock ran out; rolls everything back. */
export class InsufficientStockError extends ConflictException {}

const saleInclude = {
  items: true,
  payments: true,
  createdBy: { select: { id: true, name: true } },
  customer: { select: { id: true, name: true, phone: true } },
  voidedBy: { select: { id: true, name: true } },
} satisfies Prisma.SaleInclude;

type SaleWithDetails = Prisma.SaleGetPayload<{ include: typeof saleInclude }>;

export const receiptNo = (n: number) => `HUF-${String(n).padStart(6, '0')}`;
const present = (sale: SaleWithDetails) => ({ ...sale, receiptNo: receiptNo(sale.number) });

@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(posConfig.KEY) private readonly config: PosConfig,
  ) {}

  /**
   * Checkout as ONE database transaction:
   * validate stock -> recalculate totals -> create sale, item snapshots, payments
   * -> write inventory movements and decrement stock. Any failure rolls back all of it.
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

        const lines = dto.items.map((item) => {
          const p = byId.get(item.productId)!;
          return { product: p, item };
        });
        const totals = calculateSaleTotals({
          lines: lines.map(({ product, item }) => ({
            unitPrice: product.price.toString(),
            quantity: item.quantity,
            lineDiscount: item.lineDiscount,
          })),
          discount: dto.discount,
          taxRate: this.config.taxRate,
          pricesIncludeTax: this.config.pricesIncludeTax,
        });
        const tender = settlePayments(totals.total, dto.payments);

        // 3. Decrement stock with a guard so a parallel sale cannot oversell.
        for (const { product, item } of lines) {
          const res = await tx.product.updateMany({
            where: { id: product.id, stock: { gte: item.quantity } },
            data: { stock: { decrement: item.quantity } },
          });
          if (res.count === 0) {
            throw new InsufficientStockError(`Not enough stock for ${product.name}`);
          }
        }

        // 4. Sale + item snapshots + payments.
        const created = await tx.sale.create({
          data: {
            idempotencyKey: dto.idempotencyKey,
            currency: this.config.currency,
            taxRate: this.config.taxRate,
            pricesIncludeTax: this.config.pricesIncludeTax,
            subtotal: money(totals.subtotal),
            discount: money(totals.discount),
            taxAmount: money(totals.taxAmount),
            total: money(totals.total),
            amountPaid: money(tender.amountPaid),
            changeDue: money(tender.changeDue),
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
              })),
            },
            payments: {
              create: dto.payments.map((p) => ({
                method: p.method,
                amount: p.amount,
                reference: p.reference,
              })),
            },
          },
          include: saleInclude,
        });

        // 5. Stock ledger rows.
        await tx.inventoryMovement.createMany({
          data: lines.map(({ product, item }) => ({
            productId: product.id,
            type: MovementType.SALE,
            quantity: -item.quantity,
            reason: `Sale ${receiptNo(created.number)}`,
            saleId: created.id,
            userId: user.id,
          })),
        });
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
    const sales = await this.prisma.sale.findMany({
      where: {
        ...(user.role === Role.CASHIER ? { createdById: user.id } : {}),
        ...(q.status ? { status: q.status } : {}),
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
   * puts the stock back and writes VOID movements so the history stays intact.
   */
  async void(user: AuthUser, id: string, dto: VoidSaleDto) {
    const sale = await this.prisma.$transaction(async (tx) => {
      const marked = await tx.sale.updateMany({
        where: { id, status: SaleStatus.COMPLETED },
        data: { status: SaleStatus.VOIDED, voidedAt: new Date(), voidedById: user.id, voidReason: dto.reason },
      });
      if (marked.count === 0) {
        const exists = await tx.sale.findUnique({ where: { id } });
        if (!exists) throw new NotFoundException('Sale not found');
        throw new BadRequestException('This sale is already voided');
      }
      const items = await tx.saleItem.findMany({ where: { saleId: id } });
      const voided = await tx.sale.findUniqueOrThrow({ where: { id } });
      for (const item of items) {
        await tx.product.update({
          where: { id: item.productId },
          data: { stock: { increment: item.quantity } },
        });
      }
      await tx.inventoryMovement.createMany({
        data: items.map((item) => ({
          productId: item.productId,
          type: MovementType.VOID,
          quantity: item.quantity,
          reason: `Void ${receiptNo(voided.number)}: ${dto.reason}`,
          saleId: id,
          userId: user.id,
        })),
      });
      return tx.sale.findUniqueOrThrow({ where: { id }, include: saleInclude });
    });
    return present(sale);
  }
}
