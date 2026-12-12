// The general ledger: every financial event posts a balanced double-entry journal.
import { BadRequestException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { money, round2, toDecimal, type MoneyInput } from '../common/money.js';
import { Prisma } from '../generated/prisma/client.js';
import type { JournalSource, MoneyChannel, PaymentMethod } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ACC, channelAccount, LEGACY_EXPENSE_CATEGORY, paymentAccount, SYSTEM_ACCOUNTS } from './chart.js';

export type Tx = Prisma.TransactionClient;

export interface PostingLine {
  account: string; // account code, e.g. "1000"
  debit?: MoneyInput;
  credit?: MoneyInput;
  memo?: string;
}

export interface PostingInput {
  source: JournalSource;
  sourceId?: string;
  memo: string;
  userId: string;
  date?: Date;
  lines: PostingLine[];
}

export class UnbalancedEntryError extends BadRequestException {}

/** Drops zero lines and checks debits equal credits. Pure: unit tested. */
export function normaliseLines(lines: PostingLine[]) {
  const out = lines
    .map((l) => ({
      account: l.account,
      debit: round2(toDecimal(l.debit ?? 0)),
      credit: round2(toDecimal(l.credit ?? 0)),
      memo: l.memo,
    }))
    .filter((l) => !l.debit.isZero() || !l.credit.isZero());
  for (const l of out) {
    if (l.debit.isNegative() || l.credit.isNegative()) throw new UnbalancedEntryError('Journal amounts cannot be negative');
    if (!l.debit.isZero() && !l.credit.isZero()) throw new UnbalancedEntryError('A line is either a debit or a credit');
  }
  const debits = out.reduce((s, l) => s.plus(l.debit), new Decimal(0));
  const credits = out.reduce((s, l) => s.plus(l.credit), new Decimal(0));
  if (out.length < 2 || !debits.equals(credits) || debits.isZero()) {
    throw new UnbalancedEntryError(`Journal is not balanced: debits ${money(debits)}, credits ${money(credits)}`);
  }
  return out;
}

export interface SalePostingInput {
  saleId: string;
  receiptNo: string;
  userId: string;
  date?: Date;
  total: MoneyInput;
  taxAmount: MoneyInput;
  changeDue: MoneyInput;
  payments: { method: PaymentMethod; amount: MoneyInput }[];
  cost: MoneyInput;
}

/** The journal lines for a completed sale. Pure: unit tested. */
export function saleLines(s: SalePostingInput): PostingLine[] {
  let change = toDecimal(s.changeDue);
  const byAccount = new Map<string, Decimal>();
  for (const p of s.payments) {
    let amount = toDecimal(p.amount);
    if (p.method === 'CASH' && change.greaterThan(0)) {
      const used = Decimal.min(change, amount);
      amount = amount.minus(used);
      change = change.minus(used);
    }
    const acc = paymentAccount(p.method);
    byAccount.set(acc, (byAccount.get(acc) ?? new Decimal(0)).plus(amount));
  }
  const tax = toDecimal(s.taxAmount);
  const cost = toDecimal(s.cost);
  return [
    ...[...byAccount].map(([account, amount]) => ({ account, debit: amount, memo: 'Payment received' })),
    { account: ACC.SALES, credit: toDecimal(s.total).minus(tax), memo: 'Sales (excl. VAT)' },
    { account: ACC.VAT_OUTPUT, credit: tax, memo: 'Output VAT' },
    { account: ACC.COGS, debit: cost, memo: 'Cost of goods sold' },
    { account: ACC.INVENTORY, credit: cost, memo: 'Stock sold' },
  ];
}

@Injectable()
export class LedgerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(LedgerService.name);
  private ids = new Map<string, string>();

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap() {
    await this.ensureChart();
    await this.backfill();
  }

  /** Creates any missing system accounts. Safe to run on every start. */
  async ensureChart() {
    for (const a of SYSTEM_ACCOUNTS) {
      await this.prisma.account.upsert({
        where: { code: a.code },
        update: { isSystem: true },
        create: { ...a, isSystem: true },
      });
    }
    this.ids.clear();
  }

  private async accountId(tx: Tx, code: string) {
    const cached = this.ids.get(code);
    if (cached) return cached;
    const acc = await tx.account.findUnique({ where: { code } });
    if (!acc) throw new BadRequestException(`Account ${code} does not exist`);
    if (!acc.isActive) throw new BadRequestException(`Account ${code} is inactive`);
    this.ids.set(code, acc.id);
    return acc.id;
  }

  /** Writes one balanced journal entry inside the caller's transaction. */
  async post(tx: Tx, input: PostingInput) {
    const lines = normaliseLines(input.lines);
    const data = [];
    for (const l of lines) {
      data.push({
        accountId: await this.accountId(tx, l.account),
        debit: money(l.debit),
        credit: money(l.credit),
        memo: l.memo,
      });
    }
    return tx.journalEntry.create({
      data: {
        source: input.source,
        sourceId: input.sourceId,
        memo: input.memo,
        createdById: input.userId,
        date: input.date ?? new Date(),
        lines: { create: data },
      },
    });
  }

  /** Posts the mirror image of every entry from one source (used for voids). */
  async reverse(tx: Tx, from: { source: JournalSource; sourceId: string }, as: JournalSource, memo: string, userId: string) {
    const entries = await tx.journalEntry.findMany({
      where: { source: from.source, sourceId: from.sourceId },
      include: { lines: { include: { account: true } } },
    });
    for (const e of entries) {
      await this.post(tx, {
        source: as,
        sourceId: from.sourceId,
        memo,
        userId,
        lines: e.lines.map((l) => ({
          account: l.account.code,
          debit: l.credit.toString(),
          credit: l.debit.toString(),
          memo: `Reversal: ${l.memo ?? ''}`.trim(),
        })),
      });
    }
  }

  postSale(tx: Tx, s: SalePostingInput) {
    return this.post(tx, {
      source: 'SALE',
      sourceId: s.saleId,
      memo: `Sale ${s.receiptNo}`,
      userId: s.userId,
      date: s.date,
      lines: saleLines(s),
    });
  }

  postExpense(
    tx: Tx,
    e: { id: string; accountCode: string; amount: MoneyInput; channel: MoneyChannel; memo: string; userId: string; date?: Date },
  ) {
    return this.post(tx, {
      source: 'EXPENSE',
      sourceId: e.id,
      memo: e.memo,
      userId: e.userId,
      date: e.date,
      lines: [
        { account: e.accountCode, debit: e.amount },
        { account: channelAccount(e.channel), credit: e.amount },
      ],
    });
  }

  /**
   * First start after the upgrade: turns existing data into ledger entries,
   * so the books open with the stock and sales already recorded.
   */
  async backfill() {
    if ((await this.prisma.journalEntry.count()) > 0) return;
    const owner =
      (await this.prisma.user.findFirst({ where: { role: 'OWNER' }, orderBy: { createdAt: 'asc' } })) ??
      (await this.prisma.user.findFirst({ orderBy: { createdAt: 'asc' } }));
    if (!owner) return;

    const [products, sales, expenses] = await Promise.all([
      this.prisma.product.findMany({ select: { stock: true, cost: true } }),
      this.prisma.sale.findMany({ include: { items: true, payments: true }, orderBy: { createdAt: 'asc' } }),
      this.prisma.expense.findMany({ where: { voidedAt: null }, orderBy: { spentAt: 'asc' } }),
    ]);
    if (products.length === 0 && sales.length === 0 && expenses.length === 0) return;

    const saleCost = (s: (typeof sales)[number]) =>
      s.items.reduce((sum, i) => sum.plus(toDecimal(i.unitCost.toString()).times(i.quantity)), new Decimal(0));
    const stockValue = products.reduce((s, p) => s.plus(toDecimal(p.cost.toString()).times(p.stock)), new Decimal(0));
    const soldCost = sales.filter((s) => s.status === 'COMPLETED').reduce((sum, s) => sum.plus(saleCost(s)), new Decimal(0));
    const opening = round2(stockValue.plus(soldCost));
    const firstDate = sales[0]?.createdAt ?? new Date();

    await this.prisma.$transaction(
      async (tx) => {
        if (opening.greaterThan(0)) {
          await this.post(tx, {
            source: 'OPENING',
            memo: 'Opening stock brought into the books',
            userId: owner.id,
            date: new Date(firstDate.getTime() - 1000),
            lines: [
              { account: ACC.INVENTORY, debit: opening },
              { account: ACC.OPENING_EQUITY, credit: opening },
            ],
          });
        }
        for (const s of sales) {
          const receiptNo = `HUF-${String(s.number).padStart(6, '0')}`;
          await this.postSale(tx, {
            saleId: s.id,
            receiptNo,
            userId: s.createdById,
            date: s.createdAt,
            total: s.total.toString(),
            taxAmount: s.taxAmount.toString(),
            changeDue: s.changeDue.toString(),
            payments: s.payments.map((p) => ({ method: p.method, amount: p.amount.toString() })),
            cost: saleCost(s),
          });
          if (s.status === 'VOIDED') {
            await this.reverse(tx, { source: 'SALE', sourceId: s.id }, 'SALE_VOID', `Void ${receiptNo}`, s.voidedById ?? owner.id);
          }
        }
        for (const e of expenses) {
          const code = LEGACY_EXPENSE_CATEGORY[e.category] ?? ACC.OTHER_EXPENSES;
          await tx.expense.update({ where: { id: e.id }, data: { accountId: await this.accountId(tx, code) } });
          await this.postExpense(tx, {
            id: e.id,
            accountCode: code,
            amount: e.amount.toString(),
            channel: e.paidWith,
            memo: `Expense: ${e.category}`,
            userId: e.createdById,
            date: e.spentAt,
          });
        }
      },
      { timeout: 120_000 },
    );
    this.logger.log(`Ledger backfilled: ${sales.length} sales, ${expenses.length} expenses`);
  }
}
