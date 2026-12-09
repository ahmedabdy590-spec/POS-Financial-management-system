import { BadRequestException, Controller, Get, Inject, Injectable, Module, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsDate, IsOptional } from 'class-validator';
import { Roles } from '../common/auth-decorators.js';
import { money, toDecimal } from '../common/money.js';
import { posConfig, type PosConfig } from '../config/pos.config.js';
import { PaymentMethod, Role, SaleStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class ReportQueryDto {
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
}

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
        this.prisma.expense.aggregate({ where: { spentAt: { gte: from, lte: to } }, _sum: { amount: true } }),
        this.prisma.expense.groupBy({
          by: ['category'],
          where: { spentAt: { gte: from, lte: to } },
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
          SELECT to_char(date_trunc('day', s."createdAt"), 'YYYY-MM-DD') AS day,
                 SUM(s."total")::text AS total, COUNT(*)::int AS count
          FROM "Sale" s
          WHERE s."status" = 'COMPLETED' AND s."createdAt" BETWEEN ${from} AND ${to}
          GROUP BY 1 ORDER BY 1`,
        this.prisma.product.findMany({
          where: { isActive: true },
          select: { id: true, name: true, sku: true, stock: true, lowStockLevel: true, cost: true },
        }),
      ]);

    const grossSales = toDecimal((salesAgg._sum.total ?? 0).toString());
    const vat = toDecimal((salesAgg._sum.taxAmount ?? 0).toString());
    const netSales = grossSales.minus(vat);
    const cogs = toDecimal(cogsRows[0]?.cogs ?? 0);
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
}

@Roles(Role.OWNER, Role.MANAGER)
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('summary') summary(@Query() q: ReportQueryDto) {
    return this.reports.summary(q);
  }
}

@Module({ controllers: [ReportsController], providers: [ReportsService] })
export class ReportsModule {}
