import { Decimal } from 'decimal.js';
import { calculateSaleTotals, cashSessionVariance, money, MoneyRuleError, settlePayments } from './money.js';

const KE = { taxRate: '0.16', pricesIncludeTax: true };

describe('calculateSaleTotals', () => {
  it('extracts 16% VAT from a tax-inclusive price (1160 = 1000 + 160)', () => {
    const t = calculateSaleTotals({ ...KE, lines: [{ unitPrice: '1160', quantity: 1 }] });
    expect(money(t.total)).toBe('1160.00');
    expect(money(t.taxAmount)).toBe('160.00');
    expect(money(t.netAmount)).toBe('1000.00');
  });

  it('adds VAT on top when prices exclude tax', () => {
    const t = calculateSaleTotals({ taxRate: '0.16', pricesIncludeTax: false, lines: [{ unitPrice: '1000', quantity: 2 }] });
    expect(money(t.netAmount)).toBe('2000.00');
    expect(money(t.taxAmount)).toBe('320.00');
    expect(money(t.total)).toBe('2320.00');
  });

  it('avoids floating-point drift (0.1 + 0.2 style sums)', () => {
    const t = calculateSaleTotals({
      ...KE,
      lines: [
        { unitPrice: '0.10', quantity: 1 },
        { unitPrice: '0.20', quantity: 1 },
      ],
    });
    expect(money(t.subtotal)).toBe('0.30');
  });

  it('applies line discounts then the sale discount', () => {
    const t = calculateSaleTotals({
      ...KE,
      lines: [
        { unitPrice: '500', quantity: 3, lineDiscount: '100' }, // 1400
        { unitPrice: '250', quantity: 2 }, // 500
      ],
      discount: '60',
    });
    expect(money(t.lines[0].lineTotal)).toBe('1400.00');
    expect(money(t.subtotal)).toBe('1900.00');
    expect(money(t.total)).toBe('1840.00');
    // 1840 * 16/116 = 253.793... -> 253.79
    expect(money(t.taxAmount)).toBe('253.79');
    expect(t.netAmount.plus(t.taxAmount).equals(t.total)).toBe(true);
  });

  it('rounds VAT half-up to 2 decimal places', () => {
    // 0.29 * 16/116 = 0.04 (0.04)
    const t = calculateSaleTotals({ ...KE, lines: [{ unitPrice: '0.29', quantity: 1 }] });
    expect(money(t.taxAmount)).toBe('0.04');
    // 29 * 0.16 = 4.64 exactly; 0.03125 rounds to 0.03 under exclusive tax at rate 0.125 -> check half-up
    const half = calculateSaleTotals({ taxRate: '0.125', pricesIncludeTax: false, lines: [{ unitPrice: '0.36', quantity: 1 }] });
    expect(money(half.taxAmount)).toBe('0.05'); // 0.045 -> 0.05 (half-up)
  });

  it.each([
    [{ lines: [] }, 'at least one item'],
    [{ lines: [{ unitPrice: '10', quantity: 0 }] }, 'quantity'],
    [{ lines: [{ unitPrice: '10', quantity: 1.5 }] }, 'quantity'],
    [{ lines: [{ unitPrice: '-1', quantity: 1 }] }, 'negative'],
    [{ lines: [{ unitPrice: '10', quantity: 1, lineDiscount: '11' }] }, 'discount'],
    [{ lines: [{ unitPrice: '10', quantity: 1 }], discount: '10.01' }, 'Discount'],
  ])('rejects invalid input %#', (input, message) => {
    expect(() => calculateSaleTotals({ ...KE, ...input })).toThrow(MoneyRuleError);
    expect(() => calculateSaleTotals({ ...KE, ...input })).toThrow(message);
  });
});

describe('settlePayments', () => {
  const total = new Decimal('1160');

  it('gives change only from cash', () => {
    const r = settlePayments(total, [{ method: 'CASH', amount: '2000' }]);
    expect(money(r.amountPaid)).toBe('2000.00');
    expect(money(r.changeDue)).toBe('840.00');
  });

  it('accepts split payments that add up exactly', () => {
    const r = settlePayments(total, [
      { method: 'MOBILE_MONEY', amount: '1000' },
      { method: 'CASH', amount: '160' },
    ]);
    expect(money(r.changeDue)).toBe('0.00');
  });

  it('rejects a short payment and says by how much', () => {
    expect(() => settlePayments(total, [{ method: 'CASH', amount: '1000' }])).toThrow('short by 160.00');
  });

  it('rejects card or mobile money above the total', () => {
    expect(() => settlePayments(total, [{ method: 'CARD', amount: '1200' }])).toThrow(MoneyRuleError);
  });

  it('rejects zero payments', () => {
    expect(() => settlePayments(total, [{ method: 'CASH', amount: '0' }])).toThrow(MoneyRuleError);
    expect(() => settlePayments(total, [])).toThrow(MoneyRuleError);
  });
});

describe('cashSessionVariance', () => {
  it('computes expected cash and a shortage', () => {
    const r = cashSessionVariance({
      openingFloat: '5000',
      cashReceived: '12000',
      changeGiven: '840',
      tillExpenses: '500',
      countedCash: '15600',
    });
    expect(money(r.expectedCash)).toBe('15660.00');
    expect(money(r.variance)).toBe('-60.00');
  });

  it('reports zero variance when the count matches', () => {
    const r = cashSessionVariance({ openingFloat: '1000', cashReceived: '0', changeGiven: '0', tillExpenses: '0', countedCash: '1000' });
    expect(money(r.variance)).toBe('0.00');
  });
});
