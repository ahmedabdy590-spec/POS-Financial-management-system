import { Decimal } from 'decimal.js';
import { money } from '../common/money.js';
import { promotionProblem } from '../sales/promotions.js';
import { discountPercent, pointsFor } from '../sales/sales.service.js';
import { weightedAverageCost } from './purchasing.js';

describe('weightedAverageCost', () => {
  it('blends old stock and new stock by quantity', () => {
    // 10 @ 700 + 30 @ 800 = 31,000 / 40 = 775
    expect(money(weightedAverageCost(10, '700', 30, '800'))).toBe('775.00');
  });
  it('uses the new cost when there was no stock', () => {
    expect(money(weightedAverageCost(0, '700', 5, '820'))).toBe('820.00');
  });
});

describe('promotionProblem', () => {
  const base = { isActive: true, startsAt: null, endsAt: null, usageLimit: null, usedCount: 0, minSpend: '0' };
  it('accepts a valid code', () => {
    expect(promotionProblem(base, new Decimal(100))).toBeNull();
  });
  it('rejects expired, used-up and under-spend codes', () => {
    expect(promotionProblem({ ...base, endsAt: new Date('2020-01-01') }, new Decimal(100))).toMatch(/expired/);
    expect(promotionProblem({ ...base, usageLimit: 5, usedCount: 5 }, new Decimal(100))).toMatch(/fully used/);
    expect(promotionProblem({ ...base, minSpend: '1000' }, new Decimal(999))).toMatch(/at least/);
  });
});

describe('discount limit and loyalty helpers', () => {
  it('works out the manual discount percent', () => {
    expect(discountPercent(new Decimal(2000), new Decimal(300)).toFixed(1)).toBe('15.0');
  });
  it('gives one point per 100 KES spent', () => {
    expect(pointsFor(new Decimal('2349.99'), 100)).toBe(23);
    expect(pointsFor(new Decimal(0), 100)).toBe(0);
  });
});
