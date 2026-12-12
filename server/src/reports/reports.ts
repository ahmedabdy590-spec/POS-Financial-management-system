import { BadRequestException, Controller, Get, Inject, Injectable, Module, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsDate, IsOptional } from 'class-validator';
import { Roles } from '../common/auth-decorators.js';
import { money, toDecimal } from '../common/money.js';
import { posConfig, type PosConfig } from '../config/pos.config.js';
import { Prisma } from '../generated/prisma/client.js';
import { PaymentMethod, Role, SaleStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class ReportQueryDto {
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
}

/** Sale time in Nairobi (timestamps are stored in UTC). */
const LOCAL = Prisma.sql`((s."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Nairobi')`;

export const REPORT_DISCLAIMER =
  'Operational summary from recorded sales, cost snapshots and expenses. Not certified accounting or tax advice.';

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(posConfig.KEY) private readonly config: PosConfig,
  ) {}

  async summary(q: ReportQueryDto) {
    const to = q.to ?? new Date();
    const from = q.from ?? new Date(to.getFullYear(), to.getMonth(), 1);
    if (from > to) throw new BadRequestException('"from" must be before "to"');
    const completedInRange = { status: SaleStatus.COMPLETED, createdAt: { gte: from, lte: to } };

    const [salesAgg, voidedCount, cogsRows, expensesAgg, expenseByCategory, payments, topProducts, daily, products] =
      await Promise.all([
        this.prisma.sale.aggregate({
          where: completedInRange,
          _sum: { total: true, taxAmount: true, discount: true, changeDue: true },
          _count: true,
        }),
        this.prisma.sale.count({ where: { status: SaleStatus.VOIDED, createdAt: { gte: from, lte: to } } }),
        this.prisma.$queryRaw<{ cogs: string | null }[]>`
          SELECT SUM(si."unitCost" * si."quantity")::text AS cogs
          FROM "SaleItem" si JOIN "Sale" s ON s."id" = si."saleId"
          WHERE s."status" = 'COMPLETED' AND s."createdAt" BETWEEN ${from} AND ${to}`,
        this.prisma.expense.aggregate({ where: { spentAt: { gte: from, lte: to }, voidedAt: null }, _sum: { amount: true } }),
        this.prisma.expense.groupBy({
          by: ['category'],
          where: { spentAt: { gte: from, lte: to }, voidedAt: null },
          _sum: { amount: true },
        }),
        this.prisma.payment.groupBy({
          by: ['method'],
          where: { sale: completedInRange },
          _sum: { amount: true },
        }),
        this.prisma.$queryRaw<{ productName: string; quantity: number; revenue: string }[]>`
          SELECT si."productName", SUM(si."quantity")::int AS quantity, SUM(si."lineTotal")::text AS revenue
          FROM "SaleItem" si JOIN "Sale" s ON s."id" = si."saleId"
          WHERE s."status" = 'COMPLETED' AND s."createdAt" BETWEEN ${from} AND ${to}
          GROUP BY si."productName" ORDER BY SUM(si."lineTotal") DESC LIMIT 5`,
        this.prisma.$queryRaw<{ day: string; total: string; count: number }[]>`
          SELECT to_char(date_trunc('day', ${LOCAL}), 'YYYY-MM-DD') AS day,
                 SUM(s."total")::text AS total, COUNT(*)::int AS count
          FROM "Sale" s
          WHERE s."status" = 'COMPLETED' AND s."createdAt" BETWEEN ${from} AND ${to}
          GROUP BY 1 ORDER BY 1`,
        this.prisma.product.findMany({
          where: { isActive: true },
          select: { id: true, name: true, sku: true, stock: true, lowStockLevel: true, cost: true },
        }),
      ]);

    const refundsAgg = await this.prisma.refund.aggregate({
      where: { createdAt: { gte: from, lte: to } },
      _sum: { amount: true, taxAmount: true },
      _count: true,
    });
    const restockedCost = await this.prisma.$queryRaw<{ cost: string | null }[]>`
      SELECT SUM(si."unitCost" * ri."quantity")::text AS cost
      FROM "RefundItem" ri JOIN "Refund" r ON r."id" = ri."refundId" JOIN "SaleItem" si ON si."id" = ri."saleItemId"
      WHERE ri."restock" = true AND r."createdAt" BETWEEN ${from} AND ${to}`;
    const refunds = toDecimal((refundsAgg._sum.amount ?? 0).toString());
    const refundVat = toDecimal((refundsAgg._sum.taxAmount ?? 0).toString());
    const grossSales = toDecimal((salesAgg._sum.total ?? 0).toString());
    const vat = toDecimal((salesAgg._sum.taxAmount ?? 0).toString()).minus(refundVat);
    const netSales = grossSales.minus(refunds).minus(vat);
    const cogs = toDecimal(cogsRows[0]?.cogs ?? 0).minus(restockedCost[0]?.cost ?? 0);
    const grossProfit = netSales.minus(cogs);
    const expenses = toDecimal((expensesAgg._sum.amount ?? 0).toString());
    const change = toDecimal((salesAgg._sum.changeDue ?? 0).toString());

    const byMethod = Object.fromEntries(
      Object.values(PaymentMethod).map((m) => {
        const row = payments.find((p) => p.method === m);
        let amount = toDecimal((row?._sum.amount ?? 0).toString());
        if (m === PaymentMethod.CASH) amount = amount.minus(change); // change handed back
        return [m, money(amount)];
      }),
    );

    const stockValue = products.reduce((sum, p) => sum.plus(toDecimal(p.cost.toString()).times(p.stock)), toDecimal(0));

    return {
      disclaimer: REPORT_DISCLAIMER,
      currency: this.config.currency,
      period: { from, to },
      sales: {
        count: salesAgg._count,
        voidedCount,
        grossSales: money(grossSales),
        discounts: money(toDecimal((salesAgg._sum.discount ?? 0).toString())),
        refundsCount: refundsAgg._count,
        refunds: money(refunds),
        vat: money(vat),
        netSales: money(netSales),
        averageSale: salesAgg._count ? money(grossSales.dividedBy(salesAgg._count)) : '0.00',
      },
      profit: {
        costOfGoodsSold: money(cogs),
        grossProfit: money(grossProfit),
        expenses: money(expenses),
        netProfit: money(grossProfit.minus(expenses)),
      },
      paymentsByMethod: byMethod,
      expensesByCategory: expenseByCategory.map((e) => ({
        category: e.category,
        amount: money(toDecimal((e._sum.amount ?? 0).toString())),
      })),
      topProducts,
      daily,
      inventory: {
        stockValueAtCost: money(stockValue),
        lowStock: products.filter((p) => p.stock <= p.lowStockLevel).map(({ cost: _cost, ...p }) => p),
      },
    };
  }

  /** Deeper analytics: when we sell, what earns margin, who sells, what is not moving. */
  async analytics(q: ReportQueryDto) {
    const to = q.to ?? new Date();
    const from = q.from ?? new Date(to.getTime() - 30 * 86_400_000);
    if (from > to) throw new BadRequestException('"from" must be before "to"');
    const deadSince = new Date(to.getTime() - 60 * 86_400_000);
    const [byHour, byWeekday, byCategory, staff, dead, customers] = await Promise.all([
      this.prisma.$queryRaw<{ hour: number; count: number; total: string }[]>`
        SELECT EXTRACT(HOUR FROM ${LOCAL})::int AS hour, COUNT(*)::int AS count, SUM(s."total")::text AS total
        FROM "Sale" s WHERE s."status" = 'COMPLETED' AND s."createdAt" BETWEEN ${from} AND ${to}
        GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<{ weekday: number; count: number; total: string }[]>`
        SELECT EXTRACT(DOW FROM ${LOCAL})::int AS weekday, COUNT(*)::int AS count, SUM(s."total")::text AS total
        FROM "Sale" s WHERE s."status" = 'COMPLETED' AND s."createdAt" BETWEEN ${from} AND ${to}
        GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<{ category: string; quantity: number; revenue: string; cost: string }[]>`
        SELECT COALESCE(c."name", 'Uncategorised') AS category, SUM(si."quantity")::int AS quantity,
               SUM(si."lineTotal")::text AS revenue, SUM(si."unitCost" * si."quantity")::text AS cost
        FROM "SaleItem" si JOIN "Sale" s ON s."id" = si."saleId"
        JOIN "Product" p ON p."id" = si."productId" LEFT JOIN "Category" c ON c."id" = p."categoryId"
        WHERE s."status" = 'COMPLETED' AND s."createdAt" BETWEEN ${from} AND ${to}
        GROUP BY 1 ORDER BY SUM(si."lineTotal") DESC`,
      this.prisma.$queryRaw<{ name: string; count: number; total: string; discounts: string }[]>`
        SELECT u."name", COUNT(*)::int AS count, SUM(s."total")::text AS total, SUM(s."discount")::text AS discounts
        FROM "Sale" s JOIN "User" u ON u."id" = s."createdById"
        WHERE s."status" = 'COMPLETED' AND s."createdAt" BETWEEN ${from} AND ${to}
        GROUP BY u."name" ORDER BY SUM(s."total") DESC`,
      this.prisma.$queryRaw<{ id: string; name: string; sku: string; stock: number; value: string; lastSold: Date | null }[]>`
        SELECT p."id", p."name", p."sku", p."stock", (p."cost" * p."stock")::text AS value,
               (SELECT MAX(s."createdAt") FROM "SaleItem" si JOIN "Sale" s ON s."id" = si."saleId"
                WHERE si."productId" = p."id" AND s."status" = 'COMPLETED') AS "lastSold"
        FROM "Product" p
        WHERE p."isActive" = true AND p."stock" > 0 AND NOT EXISTS (
          SELECT 1 FROM "SaleItem" si JOIN "Sale" s ON s."id" = si."saleId"
          WHERE si."productId" = p."id" AND s."status" = 'COMPLETED' AND s."createdAt" >= ${deadSince})
        ORDER BY p."cost" * p."stock" DESC LIMIT 20`,
      this.prisma.sale.groupBy({
        by: ['customerId'],
        where: { status: SaleStatus.COMPLETED, createdAt: { gte: from, lte: to }, customerId: { not: null } },
        _count: true,
      }),
    ]);
    const vatFactor = this.config.pricesIncludeTax ? toDecimal(1).plus(this.config.taxRate) : toDecimal(1);
    return {
      disclaimer: REPORT_DISCLAIMER,
      currency: this.config.currency,
      period: { from, to },
      byHour,
      byWeekday,
      categories: byCategory.map((c) => {
        const net = toDecimal(c.revenue).dividedBy(vatFactor);
        const margin = net.minus(c.cost);
        return {
          ...c,
          revenue: money(toDecimal(c.revenue)),
          cost: money(toDecimal(c.cost)),
          margin: money(margin),
          marginPct: net.isZero() ? '0.0' : margin.dividedBy(net).times(100).toFixed(1),
        };
      }),
      staff: staff.map((s) => ({
        ...s,
        averageSale: s.count ? money(toDecimal(s.total).dividedBy(s.count)) : '0.00',
      })),
      deadStock: dead,
      customers: {
        identified: customers.length,
        repeat: customers.filter((c) => c._count > 1).length,
      },
    };
  }
}

@Roles(Role.OWNER, Role.MANAGER)
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('summary') summary(@Query() q: ReportQueryDto) {
    return this.reports.summary(q);
  }

  @Get('analytics') analytics(@Query() q: ReportQueryDto) {
    return this.reports.analytics(q);
  }
}

@Module({ controllers: [ReportsController], providers: [ReportsService] })
export class ReportsModule {}
