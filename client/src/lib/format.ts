// Display helpers. The cart preview uses whole cents (integers) so no float drift;
// the server still recalculates every real total.

/** "1160.50" -> 116050 cents. */
export function toCents(value: string | number): number {
  const [whole, frac = ''] = String(value).trim().split('.');
  const sign = whole.startsWith('-') ? -1 : 1;
  return sign * (Math.abs(parseInt(whole || '0', 10)) * 100 + parseInt((frac + '00').slice(0, 2), 10));
}

/** 116050 cents -> "1160.50". */
export function fromCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function formatMoney(value: string | number, currency = 'KES'): string {
  const cents = toCents(value);
  const [whole, frac] = fromCents(cents).replace('-', '').split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${cents < 0 ? '-' : ''}${currency} ${grouped}.${frac}`;
}

export const formatDate = (iso: string) =>
  new Date(iso).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' });

export const roleLabel = { OWNER: 'Owner', MANAGER: 'Manager', CASHIER: 'Cashier' } as const;
export const methodLabel = {
  CASH: 'Cash',
  CARD: 'Card',
  MOBILE_MONEY: 'M-Pesa',
  BANK_TRANSFER: 'Bank transfer',
  STORE_CREDIT: 'Store credit',
  ACCOUNT: 'On account',
} as const;

export const channelLabel = { CASH: 'Cash', BANK: 'Bank', MOBILE_MONEY: 'M-Pesa' } as const;

export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const monthStart = () => today().slice(0, 8) + '01';
/** Whole-day range for the API from two yyyy-mm-dd inputs, in local time. */
export const dayRange = (from: string, to: string) => ({
  from: new Date(`${from}T00:00:00`).toISOString(),
  to: new Date(`${to}T23:59:59.999`).toISOString(),
});
export const formatDay = (iso: string) => new Date(iso).toLocaleDateString('en-KE', { dateStyle: 'medium' });
