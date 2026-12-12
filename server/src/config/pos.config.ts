import { registerAs } from '@nestjs/config';

const num = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) && value !== undefined && value !== '' ? n : fallback;
};

/** Store settings. Kenya defaults; change them in .env, not in code. */
export const posConfig = registerAs('pos', () => ({
  storeName: process.env.STORE_NAME ?? 'Hufan AI & Robotics Store',
  currency: process.env.CURRENCY ?? 'KES',
  taxRate: process.env.TAX_RATE ?? '0.16',
  pricesIncludeTax: (process.env.PRICES_INCLUDE_TAX ?? 'true') === 'true',
  /** Largest manual discount each role may give, as a percent of the subtotal. */
  discountLimits: {
    CASHIER: num(process.env.DISCOUNT_LIMIT_CASHIER, 10),
    MANAGER: num(process.env.DISCOUNT_LIMIT_MANAGER, 50),
    OWNER: 100,
  } as Record<'OWNER' | 'MANAGER' | 'CASHIER', number>,
  /** Customers earn 1 point for every this many KES spent. */
  loyaltySpendPerPoint: num(process.env.LOYALTY_SPEND_PER_POINT, 100),
  /** KES value of one point when redeemed into store credit. */
  loyaltyPointValue: num(process.env.LOYALTY_POINT_VALUE, 1),
}));

export type PosConfig = ReturnType<typeof posConfig>;
