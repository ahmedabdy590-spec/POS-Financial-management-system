import { money } from '../common/money.js';
import { normaliseLines, saleLines, UnbalancedEntryError } from './ledger.service.js';
import { naturalBalance } from './statements.service.js';

describe('normaliseLines', () => {
  it('accepts a balanced entry and drops zero lines', () => {
    const lines = normaliseLines([
      { account: '1000', debit: '100' },
      { account: '4000', credit: '100' },
      { account: '2100', credit: 0 },
    ]);
    expect(lines).toHaveLength(2);
  });

  it('rejects an unbalanced entry', () => {
    expect(() =>
      normaliseLines([
        { account: '1000', debit: '100' },
        { account: '4000', credit: '99.99' },
      ]),
    ).toThrow(UnbalancedEntryError);
  });

  it('rejects a line that is both debit and credit, or negative', () => {
    expect(() => normaliseLines([{ account: '1000', debit: '1', credit: '1' }, { account: '4000', credit: '0' }])).toThrow();
    expect(() => normaliseLines([{ account: '1000', debit: '-5' }, { account: '4000', credit: '-5' }])).toThrow();
  });
});

describe('saleLines', () => {
  it('posts a mixed cash + M-Pesa sale with change, VAT and cost of goods', () => {
    const lines = saleLines({
      saleId: 's1',
      receiptNo: 'HUF-000001',
      userId: 'u1',
      total: '11600',
      taxAmount: '1600',
      changeDue: '400',
      payments: [
        { method: 'CASH', amount: '5000' },
        { method: 'MOBILE_MONEY', amount: '7000' },
      ],
      cost: '7000',
    });
    const byAcc = (code: string, side: 'debit' | 'credit') =>
      lines.filter((l) => l.account === code).reduce((s, l) => s + Number(l[side] ?? 0), 0);
    expect(byAcc('1000', 'debit')).toBe(4600); // cash kept after change
    expect(byAcc('1010', 'debit')).toBe(7000);
    expect(byAcc('4000', 'credit')).toBe(10000);
    expect(byAcc('2100', 'credit')).toBe(1600);
    expect(byAcc('5000', 'debit')).toBe(7000);
    expect(byAcc('1200', 'credit')).toBe(7000);
    expect(normaliseLines(lines)).toBeTruthy(); // balances
  });

  it('sends store credit and on-account payments to their liability and receivable accounts', () => {
    const lines = saleLines({
      saleId: 's1',
      receiptNo: 'HUF-000002',
      userId: 'u1',
      total: '1160',
      taxAmount: '160',
      changeDue: '0',
      payments: [
        { method: 'STORE_CREDIT', amount: '160' },
        { method: 'ACCOUNT', amount: '1000' },
      ],
      cost: '0',
    });
    expect(lines.find((l) => l.account === '2200')?.debit?.toString()).toBe('160');
    expect(lines.find((l) => l.account === '1100')?.debit?.toString()).toBe('1000');
    expect(normaliseLines(lines)).toBeTruthy();
  });
});

describe('naturalBalance', () => {
  it('reads assets as debit minus credit and revenue as credit minus debit', () => {
    expect(money(naturalBalance('ASSET', '500', '200'))).toBe('300.00');
    expect(money(naturalBalance('REVENUE', '50', '1000'))).toBe('950.00');
  });
});
