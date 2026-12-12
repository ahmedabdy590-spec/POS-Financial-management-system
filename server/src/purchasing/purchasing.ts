// Suppliers, purchase orders, goods received notes and supplier payments (accounts payable).
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsDate,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Decimal } from 'decimal.js';
import { AuditService } from '../accounting/audit.service.js';
import { ACC, channelAccount } from '../accounting/chart.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { money, round2, toDecimal, type MoneyInput } from '../common/money.js';
import { IsMoney, IsOmittable } from '../common/validators.js';
import { posConfig, type PosConfig } from '../config/pos.config.js';
import type { PurchaseOrder, PurchaseOrderItem } from '../generated/prisma/client.js';
import { MoneyChannel, MovementType, PurchaseOrderStatus, Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const poNo = (n: number) => `PO-${String(n).padStart(6, '0')}`;
export const grnNo = (n: number) => `GRN-${String(n).padStart(6, '0')}`;

/** New weighted average cost after receiving stock. Pure: unit tested. */
export function weightedAverageCost(oldStock: number, oldCost: MoneyInput, qty: number, unitCost: MoneyInput) {
  const existing = Math.max(oldStock, 0);
  if (existing + qty <= 0) return round2(toDecimal(unitCost));
  return round2(toDecimal(oldCost).times(existing).plus(toDecimal(unitCost).times(qty)).dividedBy(existing + qty));
}

// ---------- DTOs ----------

const PHONE = /^\+?[0-9 ]{7,15}$/;
const KRA_PIN = /^[A-Z]\d{9}[A-Z]$/i;

export class CreateSupplierDto {
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @IsOmittable() @Matches(PHONE, { message: 'phone must be a valid phone number' }) phone?: string;
  @IsOmittable() @IsEmail() email?: string;
  @IsOmittable() @Matches(KRA_PIN, { message: 'kraPin must look like P051234567X' }) kraPin?: string;
  @IsOmittable() @IsBoolean() vatRegistered?: boolean;
}

export class UpdateSupplierDto {
  @IsOmittable() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOmittable() @Matches(PHONE, { message: 'phone must be a valid phone number' }) phone?: string;
  @IsOmittable() @IsEmail() email?: string;
  @IsOmittable() @Matches(KRA_PIN, { message: 'kraPin must look like P051234567X' }) kraPin?: string;
  @IsOmittable() @IsBoolean() vatRegistered?: boolean;
  @IsOmittable() @IsBoolean() isActive?: boolean;
}

export class OrderLineDto {
  @IsUUID() productId: string;
  @IsInt() @Min(1) @Max(1_000_000) quantity: number;
  /** Cost per unit excluding VAT. */
  @IsMoney() unitCost: string;
}

export class CreatePurchaseOrderDto {
  @IsUUID() supplierId: string;
  @IsOmittable() @IsString() @MaxLength(300) notes?: string;
  @IsOmittable() @Type(() => Date) @IsDate() expectedAt?: Date;
  @ValidateNested({ each: true })
  @Type(() => OrderLineDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  items: OrderLineDto[];
}

export class ReceiveDto {
  /** Leave out to receive without a purchase order. */
  @IsOmittable() @IsUUID() purchaseOrderId?: string;
  @IsOmittable() @IsUUID() supplierId?: string;
  @IsOmittable() @IsString() @MaxLength(60) supplierInvoice?: string;
  @ValidateNested({ each: true })
  @Type(() => OrderLineDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  items: OrderLineDto[];
}

export class SupplierPaymentDto {
  @IsMoney() amount: string;
  @IsEnum(MoneyChannel) method: MoneyChannel;
  @IsOmittable() @IsString() @MaxLength(60) reference?: string;
}

export class PoQueryDto {
  @IsOptional() @IsEnum(PurchaseOrderStatus) status?: PurchaseOrderStatus;
  @IsOptional() @IsUUID() supplierId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
}

// ---------- Service ----------

@Injectable()
export class PurchasingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    @Inject(posConfig.KEY) private readonly config: PosConfig,
  ) {}

  suppliers() {
    return this.prisma.supplier.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { products: true, purchaseOrders: true } } },
    });
  }

  async supplier(id: string) {
    const supplier = await this.prisma.supplier.findUnique({
      where: { id },
      include: {
        products: { select: { id: true, name: true, sku: true, stock: true, cost: true } },
        receipts: { orderBy: { createdAt: 'desc' }, take: 50 },
        payments: { orderBy: { createdAt: 'desc' }, take: 50, include: { createdBy: { select: { name: true } } } },
      },
    });
    if (!supplier) throw new NotFoundException('Supplier not found');
    return { ...supplier, receipts: supplier.receipts.map((r) => ({ ...r, grnNo: grnNo(r.number) })) };
  }

  createSupplier(dto: CreateSupplierDto) {
    return this.prisma.supplier.create({ data: { ...dto, kraPin: dto.kraPin?.toUpperCase() } });
  }

  updateSupplier(id: string, dto: UpdateSupplierDto) {
    return this.prisma.supplier.update({ where: { id }, data: { ...dto, kraPin: dto.kraPin?.toUpperCase() } });
  }

  async orders(q: PoQueryDto) {
    const orders = await this.prisma.purchaseOrder.findMany({
      where: { ...(q.status ? { status: q.status } : {}), ...(q.supplierId ? { supplierId: q.supplierId } : {}) },
      include: {
        supplier: { select: { name: true } },
        items: { include: { product: { select: { name: true, sku: true } } } },
        createdBy: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: q.take ?? 100,
    });
    return orders.map((o) => ({
      ...o,
      poNo: poNo(o.number),
      total: money(o.items.reduce((s, i) => s.plus(toDecimal(i.unitCost.toString()).times(i.quantity)), new Decimal(0))),
    }));
  }

  async createOrder(user: AuthUser, dto: CreatePurchaseOrderDto) {
    const ids = dto.items.map((i) => i.productId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('List each product once');
    const supplier = await this.prisma.supplier.findUnique({ where: { id: dto.supplierId } });
    if (!supplier?.isActive) throw new BadRequestException('Choose an active supplier');
    const order = await this.prisma.purchaseOrder.create({
      data: {
        supplierId: dto.supplierId,
        notes: dto.notes,
        expectedAt: dto.expectedAt,
        createdById: user.id,
        items: { create: dto.items },
      },
    });
    return { ...order, poNo: poNo(order.number) };
  }

  async setOrderStatus(id: string, status: 'ORDERED' | 'CANCELLED') {
    const order = await this.prisma.purchaseOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Purchase order not found');
    const allowed = status === 'ORDERED' ? ['DRAFT'] : ['DRAFT', 'ORDERED'];
    if (!allowed.includes(order.status)) {
      throw new BadRequestException(`A ${order.status.toLowerCase()} order cannot be ${status === 'ORDERED' ? 'sent' : 'cancelled'}`);
    }
    return this.prisma.purchaseOrder.update({ where: { id }, data: { status } });
  }

  /**
   * Goods Received Note: stock goes up, the average cost is recalculated,
   * and the journal records Inventory + VAT Input against Accounts Payable.
   */
  async receive(user: AuthUser, dto: ReceiveDto) {
    const ids = dto.items.map((i) => i.productId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('List each product once');

    return this.prisma.$transaction(async (tx) => {
      let supplierId = dto.supplierId;
      let order: (PurchaseOrder & { items: PurchaseOrderItem[] }) | null = null;
      if (dto.purchaseOrderId) {
        order = await tx.purchaseOrder.findUnique({ where: { id: dto.purchaseOrderId }, include: { items: true } });
        if (!order) throw new NotFoundException('Purchase order not found');
        if (!['ORDERED', 'PARTIAL', 'DRAFT'].includes(order.status)) {
          throw new BadRequestException(`This order is ${order.status.toLowerCase()}`);
        }
        supplierId = order.supplierId;
      }
      if (!supplierId) throw new BadRequestException('Choose the supplier');
      const supplier = await tx.supplier.findUnique({ where: { id: supplierId } });
      if (!supplier) throw new BadRequestException('Supplier not found');

      let net = new Decimal(0);
      for (const line of dto.items) {
        const product = await tx.product.findUnique({ where: { id: line.productId } });
        if (!product) throw new BadRequestException(`Product ${line.productId} not found`);
        if (order) {
          const poItem = order.items.find((i) => i.productId === line.productId);
          if (!poItem) throw new BadRequestException(`${product.name} is not on this purchase order`);
          const ok = await tx.purchaseOrderItem.updateMany({
            where: { id: poItem.id, receivedQty: { lte: poItem.quantity - line.quantity } },
            data: { receivedQty: { increment: line.quantity } },
          });
          if (ok.count === 0) {
            throw new BadRequestException(`Only ${poItem.quantity - poItem.receivedQty} of ${product.name} are still due on this order`);
          }
        }
        const newCost = weightedAverageCost(product.stock, product.cost.toString(), line.quantity, line.unitCost);
        await tx.product.update({
          where: { id: product.id },
          data: { stock: { increment: line.quantity }, cost: money(newCost), supplierId: product.supplierId ?? supplierId },
        });
        net = net.plus(toDecimal(line.unitCost).times(line.quantity));
      }
      net = round2(net);
      const vat = supplier.vatRegistered ? round2(net.times(this.config.taxRate)) : new Decimal(0);
      const total = net.plus(vat);

      const receipt = await tx.goodsReceipt.create({
        data: {
          supplierId,
          purchaseOrderId: order?.id,
          supplierInvoice: dto.supplierInvoice,
          netAmount: money(net),
          vatAmount: money(vat),
          total: money(total),
          receivedById: user.id,
          items: { create: dto.items },
        },
      });
      await tx.inventoryMovement.createMany({
        data: dto.items.map((l) => ({
          productId: l.productId,
          type: MovementType.PURCHASE,
          quantity: l.quantity,
          unitCost: l.unitCost,
          reason: `${grnNo(receipt.number)} from ${supplier.name}`,
          userId: user.id,
        })),
      });
      await tx.supplier.update({ where: { id: supplierId }, data: { balance: { increment: money(total) } } });

      if (order) {
        const items = await tx.purchaseOrderItem.findMany({ where: { purchaseOrderId: order.id } });
        const done = items.every((i) => i.receivedQty >= i.quantity);
        await tx.purchaseOrder.update({ where: { id: order.id }, data: { status: done ? 'RECEIVED' : 'PARTIAL' } });
      }

      await this.ledger.post(tx, {
        source: 'STOCK_RECEIPT',
        sourceId: receipt.id,
        memo: `${grnNo(receipt.number)} ${supplier.name}${dto.supplierInvoice ? ` inv ${dto.supplierInvoice}` : ''}`,
        userId: user.id,
        lines: [
          { account: ACC.INVENTORY, debit: net, memo: 'Stock received (excl. VAT)' },
          { account: ACC.VAT_INPUT, debit: vat, memo: 'Input VAT' },
          { account: ACC.PAYABLES, credit: total, memo: `Owed to ${supplier.name}` },
        ],
      });
      return { ...receipt, grnNo: grnNo(receipt.number) };
    });
  }

  async receipts() {
    const list = await this.prisma.goodsReceipt.findMany({
      include: {
        supplier: { select: { name: true } },
        purchaseOrder: { select: { number: true } },
        items: { include: { product: { select: { name: true, sku: true } } } },
        receivedBy: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return list.map((r) => ({ ...r, grnNo: grnNo(r.number), poNo: r.purchaseOrder ? poNo(r.purchaseOrder.number) : null }));
  }

  /** Paying a supplier: reduces what we owe (Accounts Payable) and the bank, M-Pesa or till. */
  async pay(user: AuthUser, supplierId: string, dto: SupplierPaymentDto) {
    return this.prisma.$transaction(async (tx) => {
      const ok = await tx.supplier.updateMany({
        where: { id: supplierId, balance: { gte: dto.amount } },
        data: { balance: { decrement: dto.amount } },
      });
      if (ok.count === 0) {
        const s = await tx.supplier.findUnique({ where: { id: supplierId } });
        throw new BadRequestException(s ? `We only owe ${s.name} ${s.balance.toString()}` : 'Supplier not found');
      }
      const supplier = await tx.supplier.findUniqueOrThrow({ where: { id: supplierId } });
      const payment = await tx.supplierPayment.create({
        data: { supplierId, amount: dto.amount, method: dto.method, reference: dto.reference, createdById: user.id },
      });
      await this.ledger.post(tx, {
        source: 'SUPPLIER_PAYMENT',
        sourceId: payment.id,
        memo: `Payment to ${supplier.name}${dto.reference ? ` (${dto.reference})` : ''}`,
        userId: user.id,
        lines: [
          { account: ACC.PAYABLES, debit: dto.amount },
          { account: channelAccount(dto.method), credit: dto.amount },
        ],
      });
      await this.audit.log(tx, {
        userId: user.id,
        action: 'SUPPLIER_PAYMENT',
        entity: 'Supplier',
        entityId: supplierId,
        details: { amount: dto.amount, method: dto.method, reference: dto.reference ?? null },
      });
      return payment;
    });
  }

  /** Products at or below their reorder level, with 30-day sales pace and a suggested quantity. */
  async reorderSuggestions() {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [products, sold] = await Promise.all([
      this.prisma.product.findMany({
        where: { isActive: true },
        include: { supplier: { select: { id: true, name: true } } },
        orderBy: { name: 'asc' },
      }),
      this.prisma.saleItem.groupBy({
        by: ['productId'],
        where: { sale: { status: 'COMPLETED', createdAt: { gte: since } } },
        _sum: { quantity: true },
      }),
    ]);
    const pace = new Map(sold.map((s) => [s.productId, (s._sum.quantity ?? 0) / 30]));
    return products
      .filter((p) => p.stock <= p.lowStockLevel)
      .map((p) => {
        const perDay = pace.get(p.id) ?? 0;
        // Two weeks of sales or twice the reorder level, whichever is more, minus what is on hand.
        const target = Math.max(Math.ceil(perDay * 14), p.lowStockLevel * 2, 1);
        return {
          productId: p.id,
          name: p.name,
          sku: p.sku,
          stock: p.stock,
          lowStockLevel: p.lowStockLevel,
          soldPerDay: perDay.toFixed(2),
          daysLeft: perDay > 0 ? Math.floor(p.stock / perDay) : null,
          suggestedQty: Math.max(target - p.stock, 1),
          unitCost: p.cost.toString(),
          supplier: p.supplier,
        };
      });
  }
}

// ---------- Controller ----------

@Roles(Role.OWNER, Role.MANAGER)
@Controller('purchasing')
export class PurchasingController {
  constructor(private readonly purchasing: PurchasingService) {}

  @Get('suppliers') suppliers() {
    return this.purchasing.suppliers();
  }

  @Get('suppliers/:id') supplier(@Param('id', ParseUUIDPipe) id: string) {
    return this.purchasing.supplier(id);
  }

  @Post('suppliers') createSupplier(@Body() dto: CreateSupplierDto) {
    return this.purchasing.createSupplier(dto);
  }

  @Patch('suppliers/:id') updateSupplier(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSupplierDto) {
    return this.purchasing.updateSupplier(id, dto);
  }

  @Post('suppliers/:id/payments')
  pay(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupplierPaymentDto) {
    return this.purchasing.pay(user, id, dto);
  }

  @Get('orders') orders(@Query() q: PoQueryDto) {
    return this.purchasing.orders(q);
  }

  @Post('orders') createOrder(@CurrentUser() user: AuthUser, @Body() dto: CreatePurchaseOrderDto) {
    return this.purchasing.createOrder(user, dto);
  }

  @Post('orders/:id/send')
  @HttpCode(200)
  send(@Param('id', ParseUUIDPipe) id: string) {
    return this.purchasing.setOrderStatus(id, 'ORDERED');
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.purchasing.setOrderStatus(id, 'CANCELLED');
  }

  @Get('receipts') receipts() {
    return this.purchasing.receipts();
  }

  @Post('receipts') receive(@CurrentUser() user: AuthUser, @Body() dto: ReceiveDto) {
    return this.purchasing.receive(user, dto);
  }

  @Get('reorder') reorder() {
    return this.purchasing.reorderSuggestions();
  }
}

@Module({ controllers: [PurchasingController], providers: [PurchasingService] })
export class PurchasingModule {}
