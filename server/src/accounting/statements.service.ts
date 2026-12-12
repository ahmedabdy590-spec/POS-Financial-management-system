// Financial statements built from the general ledger.
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { money, toDecimal } from '../common/money.js';
import { posConfig, type PosConfig } from '../config/pos.config.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AccountType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ACC, CASH_ACCOUNTS } from './chart.js';

export const STATEMENT_DISCLAIMER =
  'Prepared automatically from the POS ledger. An operational summary, not certified accounts or tax advice.';

interface Row {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  debit: string;
  credit: string;
}

/** Debit-normal accounts grow with debits; the rest grow with credits. */
export const isDebitNormal = (type: AccountType) => type === 'ASSET' || type === 'EXPENSE';

export function naturalBalance(type: AccountType, debit: Decimal.Value, credit: Decimal.Value) {
  const d = toDecimal(debit);
  const c = toDecimal(credit);
  return isDebitNormal(type) ? d.minus(c) : c.minus(d);
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

@Injectable()
export class StatementsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(posConfig.KEY) private readonly config: PosConfig,
  ) {}

  private range(from?: Date, to?: Date) {
    const end = to ?? new Date();
    const start = from ?? new Date(end.getFullYear(), end.getMonth(), 1);
    if (start > end) throw new BadRequestException('"from" must be before "to"');
    return { from: start, to: end };
  }

  /** Debit and credit totals per account, for entries dated in [from, to]. */
  private async totals(from: Date | null, to: Date): Promise<Row[]> {
    return this.prisma.$queryRaw<Row[]>`
      SELECT a."id", a."code", a."name", a."type"::text AS "type",
             COALESCE(SUM(l."debit"), 0)::text AS "debit",
             COALESCE(SUM(l."credit"), 0)::text AS "credit"
      FROM "Account" a
      LEFT JOIN "JournalLine" l ON l."accountId" = a."id"
        AND l."entryId" IN (
          SELECT e."id" FROM "JournalEntry" e
          WHERE e."date" <= ${to} ${from ? Prisma.sql`AND e."date" >= ${from}` : Prisma.empty}
        )
      GROUP BY a."id", a."code", a."name", a."type"
      ORDER BY a."code"`;
  }

  async accountsWithBalances() {
    const rows = await this.totals(null, new Date());
    const accounts = await this.prisma.account.findMany({ orderBy: { code: 'asc' } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return accounts.map((a) => {
      const r = byId.get(a.id);
      return { ...a, balance: money(naturalBalance(a.type, r?.debit ?? 0, r?.credit ?? 0)) };
    });
  }

  async trialBalance(asOf?: Date) {
    const to = asOf ?? new Date();
    const rows = (await this.totals(null, to)).filter((r) => !toDecimal(r.debit).isZero() || !toDecimal(r.credit).isZero());
    let totalDebit = new Decimal(0);
    let totalCredit = new Decimal(0);
    const lines = rows.map((r) => {
      const net = toDecimal(r.debit).minus(r.credit);
      const debit = net.greaterThan(0) ? net : new Decimal(0);
      const credit = net.lessThan(0) ? net.negated() : new Decimal(0);
      totalDebit = totalDebit.plus(debit);
      totalCredit = totalCredit.plus(credit);
      return { code: r.code, name: r.name, type: r.type, debit: money(debit), credit: money(credit) };
    });
    return {
      disclaimer: STATEMENT_DISCLAIMER,
      asOf: to,
      lines,
      totalDebit: money(totalDebit),
      totalCredit: money(totalCredit),
      balanced: totalDebit.equals(totalCredit),
    };
  }

  async profitAndLoss(fromIn?: Date, toIn?: Date) {
    const { from, to } = this.range(fromIn, toIn);
    const rows = await this.totals(from, to);
    const bal = (r: Row) => naturalBalance(r.type, r.debit, r.credit);
    const pick = (pred: (r: Row) => boolean) =>
      rows.filter(pred).map((r) => ({ code: r.code, name: r.name, amount: bal(r) })).filter((r) => !r.amount.isZero());
    const sum = (list: { amount: Decimal }[]) => list.reduce((s, l) => s.plus(l.amount), new Decimal(0));

    const salesRow = rows.find((r) => r.code === ACC.SALES);
    const returnsRow = rows.find((r) => r.code === ACC.SALES_RETURNS);
    const grossSales = salesRow ? bal(salesRow) : new Decimal(0);
    // Sales Returns is a contra-revenue account: it carries a debit balance.
    const returns = returnsRow ? bal(returnsRow).negated() : new Decimal(0);
    const otherIncome = pick((r) => r.type === 'REVENUE' && r.code !== ACC.SALES && r.code !== ACC.SALES_RETURNS);
    const netRevenue = grossSales.minus(returns).plus(sum(otherIncome));
    const costOfSales = pick((r) => r.type === 'EXPENSE' && r.code.startsWith('5'));
    const grossProfit = netRevenue.minus(sum(costOfSales));
    const expenses = pick((r) => r.type === 'EXPENSE' && !r.code.startsWith('5'));
    const netProfit = grossProfit.minus(sum(expenses));
    const fmt = (list: { code: string; name: string; amount: Decimal }[]) =>
      list.map((l) => ({ ...l, amount: money(l.amount) }));

    return {
      disclaimer: STATEMENT_DISCLAIMER,
      currency: this.config.currency,
      period: { from, to },
      revenue: {
        grossSales: money(grossSales),
        returns: money(returns),
        otherIncome: fmt(otherIncome),
        netRevenue: money(netRevenue),
      },
      costOfSales: fmt(costOfSales),
      totalCostOfSales: money(sum(costOfSales)),
      grossProfit: money(grossProfit),
      grossMarginPct: netRevenue.isZero() ? '0.0' : grossProfit.dividedBy(netRevenue).times(100).toFixed(1),
      expenses: fmt(expenses),
      totalExpenses: money(sum(expenses)),
      netProfit: money(netProfit),
    };
  }

  async balanceSheet(asOf?: Date) {
    const to = asOf ?? new Date();
    const rows = await this.totals(null, to);
    const section = (type: AccountType) =>
      rows
        .filter((r) => r.type === type)
        .map((r) => ({ code: r.code, name: r.name, amount: naturalBalance(r.type, r.debit, r.credit) }))
        .filter((r) => !r.amount.isZero());
    const sum = (list: { amount: Decimal }[]) => list.reduce((s, l) => s.plus(l.amount), new Decimal(0));
    const fmt = (list: { code: string; name: string; amount: Decimal }[]) =>
      list.map((l) => ({ ...l, amount: money(l.amount) }));

    const assets = section('ASSET');
    const liabilities = section('LIABILITY');
    const equity = section('EQUITY');
    // Profit not yet closed into equity: all revenue less all expenses to date.
    const earnings = sum(section('REVENUE')).minus(sum(section('EXPENSE')));
    const totalAssets = sum(assets);
    const totalLiabilities = sum(liabilities);
    const totalEquity = sum(equity).plus(earnings);

    return {
      disclaimer: STATEMENT_DISCLAIMER,
      currency: this.config.currency,
      asOf: to,
      assets: fmt(assets),
      totalAssets: money(totalAssets),
      liabilities: fmt(liabilities),
      totalLiabilities: money(totalLiabilities),
      equity: fmt(equity),
      retainedEarnings: money(earnings),
      totalEquity: money(totalEquity),
      totalLiabilitiesAndEquity: money(totalLiabilities.plus(totalEquity)),
      balanced: totalAssets.equals(totalLiabilities.plus(totalEquity)),
    };
  }

  /**
   * Direct-method cash flow: money moving in and out of till, M-Pesa, card and bank.
   * Moves between those accounts (e.g. a cash drop to the bank) cancel out and are left out.
   */
  async cashFlow(fromIn?: Date, toIn?: Date) {
    const { from, to } = this.range(fromIn, toIn);
    const cashIds = (await this.prisma.account.findMany({ where: { code: { in: CASH_ACCOUNTS } } })).map((a) => a.id);
    const opening = await this.prisma.journalLine.aggregate({
      _sum: { debit: true, credit: true },
      where: { accountId: { in: cashIds }, entry: { date: { lt: from } } },
    });
    const flows = await this.prisma.$queryRaw<{ source: string; inflow: string; outflow: string }[]>`
      SELECT x."source",
             SUM(CASE WHEN x.net > 0 THEN x.net ELSE 0 END)::text AS "inflow",
             SUM(CASE WHEN x.net < 0 THEN -x.net ELSE 0 END)::text AS "outflow"
      FROM (
        SELECT e."id", e."source"::text AS "source", SUM(l."debit" - l."credit") AS net
        FROM "JournalEntry" e JOIN "JournalLine" l ON l."entryId" = e."id"
        WHERE e."date" >= ${from} AND e."date" <= ${to}
          AND l."accountId" IN (${Prisma.join(cashIds.length ? cashIds : ['-'])})
        GROUP BY e."id", e."source"
      ) x
      WHERE x.net <> 0
      GROUP BY x."source"
      ORDER BY x."source"`;

    const LABELS: Record<string, [string, string]> = {
      SALE: ['operating', 'Cash from sales'],
      SALE_VOID: ['operating', 'Voided sales'],
      REFUND: ['operating', 'Refunds to customers'],
      CUSTOMER_PAYMENT: ['operating', 'Customer account payments'],
      SUPPLIER_PAYMENT: ['operating', 'Payments to suppliers'],
      EXPENSE: ['operating', 'Expenses paid'],
      EXPENSE_VOID: ['operating', 'Expenses reversed'],
      CASH_VARIANCE: ['operating', 'Till over / short'],
      CASH_MOVEMENT: ['financing', 'Owner cash added'],
      MANUAL: ['financing', 'Manual journals'],
      OPENING: ['financing', 'Opening balances'],
    };
    const sections: Record<string, { label: string; inflow: string; outflow: string; net: string }[]> = {
      operating: [],
      investing: [],
      financing: [],
    };
    const totals: Record<string, Decimal> = { operating: new Decimal(0), investing: new Decimal(0), financing: new Decimal(0) };
    for (const f of flows) {
      const [section, label] = LABELS[f.source] ?? ['operating', f.source];
      const net = toDecimal(f.inflow).minus(f.outflow);
      totals[section] = totals[section].plus(net);
      sections[section].push({ label, inflow: money(toDecimal(f.inflow)), outflow: money(toDecimal(f.outflow)), net: money(net) });
    }
    const openingCash = toDecimal((opening._sum.debit ?? 0).toString()).minus((opening._sum.credit ?? 0).toString());
    const netChange = totals.operating.plus(totals.investing).plus(totals.financing);
    return {
      disclaimer: STATEMENT_DISCLAIMER,
      currency: this.config.currency,
      period: { from, to },
      openingCash: money(openingCash),
      operating: sections.operating,
      netOperating: money(totals.operating),
      investing: sections.investing,
      netInvesting: money(totals.investing),
      financing: sections.financing,
      netFinancing: money(totals.financing),
      netChange: money(netChange),
      closingCash: money(openingCash.plus(netChange)),
    };
  }

  /** Every line posted to one account, with a running balance. */
  async ledger(code: string, fromIn?: Date, toIn?: Date) {
    const account = await this.prisma.account.findUnique({ where: { code } });
    if (!account) throw new NotFoundException('Account not found');
    const to = toIn ?? new Date();
    const from = fromIn ?? startOfDay(new Date(to.getFullYear(), to.getMonth(), 1));
    const before = await this.prisma.journalLine.aggregate({
      _sum: { debit: true, credit: true },
      where: { accountId: account.id, entry: { date: { lt: from } } },
    });
    let running = naturalBalance(account.type, (before._sum.debit ?? 0).toString(), (before._sum.credit ?? 0).toString());
    const openingBalance = running;
    const lines = await this.prisma.journalLine.findMany({
      where: { accountId: account.id, entry: { date: { gte: from, lte: to } } },
      include: { entry: { select: { number: true, date: true, memo: true, source: true, sourceId: true } } },
      orderBy: [{ entry: { date: 'asc' } }, { entry: { number: 'asc' } }],
      take: 2000,
    });
    return {
      account,
      period: { from, to },
      openingBalance: money(openingBalance),
      lines: lines.map((l) => {
        running = running.plus(naturalBalance(account.type, l.debit.toString(), l.credit.toString()));
        return {
          id: l.id,
          entryNumber: l.entry.number,
          date: l.entry.date,
          memo: l.memo ?? l.entry.memo,
          entryMemo: l.entry.memo,
          source: l.entry.source,
          debit: l.debit.toString(),
          credit: l.credit.toString(),
          balance: money(running),
        };
      }),
      closingBalance: money(running),
    };
  }
}
