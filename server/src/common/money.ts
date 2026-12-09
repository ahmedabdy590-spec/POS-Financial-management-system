// Pure money maths for the POS. No database, no Nest: easy to unit test.
// Every amount is a Decimal and is rounded to 2 places with ROUND_HALF_UP.
import { Decimal } from 'decimal.js';

export type MoneyInput = Decimal.Value;

export class MoneyRuleError extends Error {}

export const toDecimal = (value: MoneyInput): Decimal => new Decimal(value);
export const round2 = (value: Decimal): Decimal =>
  value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
/** Format for Prisma / JSON: always two decimal places. */
export const money = (value: Decimal): string => round2(value).toFixed(2);

export interface PricingLineInput {
  unitPrice: MoneyInput;
  quantity: number;
  lineDiscount?: MoneyInput;
}

export interface PricingInput {
  lines: PricingLineInput[];
  discount?: MoneyInput;
  taxRate: MoneyInput;
  pricesIncludeTax: boolean;
}

export interface PricedLine {
  unitPrice: Decimal;
  quantity: number;
  gross: Decimal;
  lineDiscount: Decimal;
  lineTotal: Decimal;
}

export interface SaleTotals {
  lines: PricedLine[];
  subtotal: Decimal;
  discount: Decimal;
  taxAmount: Decimal;
  /** Total without VAT. */
  netAmount: Decimal;
  /** What the customer pays. */
  total: Decimal;
}

/**
 * Recalculates every figure of a sale on the server.
 * - Tax-inclusive prices (Kenya default): VAT = total x rate / (1 + rate).
 * - Tax-exclusive prices: VAT = net x rate, added on top.
 */
export function calculateSaleTotals(input: PricingInput): SaleTotals {
  if (input.lines.length === 0) {
    throw new MoneyRuleError('A sale needs at least one item');
  }
  const rate = toDecimal(input.taxRate);
  if (rate.isNegative() || rate.greaterThan(1)) {
    throw new MoneyRuleError('Tax rate must be between 0 and 1');
  }

  const lines = input.lines.map((line, index): PricedLine => {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw new MoneyRuleError(`Line ${index + 1}: quantity must be a whole number of at least 1`);
    }
    const unitPrice = round2(toDecimal(line.unitPrice));
    if (unitPrice.isNegative()) {
      throw new MoneyRuleError(`Line ${index + 1}: price cannot be negative`);
    }
    const gross = round2(unitPrice.times(line.quantity));
    const lineDiscount = round2(toDecimal(line.lineDiscount ?? 0));
    if (lineDiscount.isNegative() || lineDiscount.greaterThan(gross)) {
      throw new MoneyRuleError(
        `Line ${index + 1}: discount must be between 0 and ${money(gross)}`,
      );
    }
    return {
      unitPrice,
      quantity: line.quantity,
      gross,
      lineDiscount,
      lineTotal: gross.minus(lineDiscount),
    };
  });

  const subtotal = lines.reduce((sum, l) => sum.plus(l.lineTotal), new Decimal(0));
  const discount = round2(toDecimal(input.discount ?? 0));
  if (discount.isNegative() || discount.greaterThan(subtotal)) {
    throw new MoneyRuleError(`Discount must be between 0 and ${money(subtotal)}`);
  }
  const afterDiscount = subtotal.minus(discount);

  let total: Decimal;
  let taxAmount: Decimal;
  let netAmount: Decimal;
  if (input.pricesIncludeTax) {
    total = afterDiscount;
    taxAmount = round2(total.times(rate).dividedBy(rate.plus(1)));
    netAmount = total.minus(taxAmount);
  } else {
    netAmount = afterDiscount;
    taxAmount = round2(netAmount.times(rate));
    total = netAmount.plus(taxAmount);
  }

  return { lines, subtotal, discount, taxAmount, netAmount, total };
}

export type TenderMethod = 'CASH' | 'CARD' | 'MOBILE_MONEY';

export interface TenderInput {
  method: TenderMethod;
  amount: MoneyInput;
}

export interface TenderResult {
  amountPaid: Decimal;
  changeDue: Decimal;
}

/**
 * Checks the payments cover the total. Only cash can be over-tendered
 * (change is given back in cash); card and mobile money must not exceed the total.
 */
export function settlePayments(total: Decimal, payments: TenderInput[]): TenderResult {
  if (payments.length === 0) {
    throw new MoneyRuleError('At least one payment is required');
  }
  let cash = new Decimal(0);
  let nonCash = new Decimal(0);
  for (const p of payments) {
    const amount = round2(toDecimal(p.amount));
    if (!amount.greaterThan(0)) {
      throw new MoneyRuleError('Each payment must be more than 0');
    }
    if (p.method === 'CASH') cash = cash.plus(amount);
    else nonCash = nonCash.plus(amount);
  }
  if (nonCash.greaterThan(total)) {
    throw new MoneyRuleError('Card and mobile-money payments cannot be more than the total');
  }
  const amountPaid = cash.plus(nonCash);
  if (amountPaid.lessThan(total)) {
    throw new MoneyRuleError(`Payment is short by ${money(total.minus(amountPaid))}`);
  }
  return { amountPaid, changeDue: amountPaid.minus(total) };
}

export interface CashCountInput {
  openingFloat: MoneyInput;
  cashReceived: MoneyInput;
  changeGiven: MoneyInput;
  tillExpenses: MoneyInput;
  countedCash: MoneyInput;
}

/** Expected drawer cash and the variance (negative means the till is short). */
export function cashSessionVariance(input: CashCountInput) {
  const expectedCash = round2(
    toDecimal(input.openingFloat)
      .plus(input.cashReceived)
      .minus(input.changeGiven)
      .minus(input.tillExpenses),
  );
  const countedCash = round2(toDecimal(input.countedCash));
  return { expectedCash, countedCash, variance: countedCash.minus(expectedCash) };
}
