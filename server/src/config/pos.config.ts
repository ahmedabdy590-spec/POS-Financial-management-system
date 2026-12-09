import { registerAs } from '@nestjs/config';

/** Store settings. Kenya defaults; change them in .env, not in code. */
export const posConfig = registerAs('pos', () => ({
  storeName: process.env.STORE_NAME ?? 'Hufan AI & Robotics Store',
  currency: process.env.CURRENCY ?? 'KES',
  taxRate: process.env.TAX_RATE ?? '0.16',
  pricesIncludeTax: (process.env.PRICES_INCLUDE_TAX ?? 'true') === 'true',
}));

export type PosConfig = ReturnType<typeof posConfig>;
