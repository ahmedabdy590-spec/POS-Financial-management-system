// Cart state for the POS screen, managed with useReducer.
// localStorage keeps a convenience copy; the server is the source of truth for every sale.
import { fromCents, toCents } from '../lib/format';
import type { Product } from '../lib/types';

export interface CartLine {
  productId: string;
  name: string;
  sku: string;
  unitPrice: string;
  stock: number;
  quantity: number;
  taxExempt?: boolean;
}

export interface CartCustomer {
  id: string;
  name: string;
  storeCredit: string;
  balance: string;
  creditLimit: string;
  loyaltyPoints: number;
}

export interface CartState {
  lines: CartLine[];
  discount: string;
  customer: CartCustomer | null;
  promoCode: string;
  /** New random key per checkout attempt: stops a double click making two sales. */
  idempotencyKey: string;
}

export type CartAction =
  | { type: 'add'; product: Product }
  | { type: 'setQty'; productId: string; quantity: number }
  | { type: 'remove'; productId: string }
  | { type: 'setDiscount'; discount: string }
  | { type: 'setCustomer'; customer: CartCustomer | null }
  | { type: 'setPromo'; code: string }
  | { type: 'restore'; saved: Partial<CartState> }
  | { type: 'clear' };

export const CART_KEY = 'hufan-pos-cart';

export const emptyCart = (): CartState => ({
  lines: [],
  discount: '',
  customer: null,
  promoCode: '',
  idempotencyKey: crypto.randomUUID(),
});

export function loadCart(): CartState {
  try {
    const saved = JSON.parse(localStorage.getItem(CART_KEY) ?? '');
    if (Array.isArray(saved?.lines)) return cartReducer(emptyCart(), { type: 'restore', saved });
  } catch {
    /* no saved cart */
  }
  return emptyCart();
}

/** What gets saved locally or parked as a held cart. */
export const cartSnapshot = (s: CartState) => ({
  lines: s.lines,
  discount: s.discount,
  customer: s.customer,
  promoCode: s.promoCode,
});

export function cartReducer(state: CartState, action: CartAction): CartState {
  switch (action.type) {
    case 'add': {
      const p = action.product;
      const existing = state.lines.find((l) => l.productId === p.id);
      if (existing) {
        return {
          ...state,
          lines: state.lines.map((l) =>
            l.productId === p.id ? { ...l, quantity: Math.min(l.quantity + 1, p.stock), stock: p.stock } : l,
          ),
        };
      }
      if (p.stock < 1) return state;
      return {
        ...state,
        lines: [
          ...state.lines,
          { productId: p.id, name: p.name, sku: p.sku, unitPrice: p.price, stock: p.stock, quantity: 1, taxExempt: p.taxExempt },
        ],
      };
    }
    case 'setQty':
      return {
        ...state,
        lines: state.lines
          .map((l) => (l.productId === action.productId ? { ...l, quantity: Math.max(0, Math.min(action.quantity, l.stock)) } : l))
          .filter((l) => l.quantity > 0),
      };
    case 'remove':
      return { ...state, lines: state.lines.filter((l) => l.productId !== action.productId) };
    case 'setDiscount':
      return { ...state, discount: action.discount };
    case 'setCustomer':
      return { ...state, customer: action.customer };
    case 'setPromo':
      return { ...state, promoCode: action.code.trim().toUpperCase() };
    case 'restore':
      return {
        ...emptyCart(),
        lines: Array.isArray(action.saved.lines) ? action.saved.lines : [],
        discount: action.saved.discount ?? '',
        customer: action.saved.customer ?? null,
        promoCode: action.saved.promoCode ?? '',
      };
    case 'clear':
      return emptyCart();
  }
}

/**
 * Preview only, in whole cents. The receipt shows the server's figures.
 * VAT is charged only on taxable lines; the discount is shared out in proportion.
 */
export function cartPreview(state: CartState, taxRate: string, pricesIncludeTax: boolean, promoCents = 0) {
  const subtotal = state.lines.reduce((sum, l) => sum + toCents(l.unitPrice) * l.quantity, 0);
  const taxable = state.lines.filter((l) => !l.taxExempt).reduce((sum, l) => sum + toCents(l.unitPrice) * l.quantity, 0);
  const manual = Math.min(state.discount ? toCents(state.discount) : 0, subtotal);
  const promo = Math.min(promoCents, subtotal - manual);
  const discount = manual + promo;
  const after = subtotal - discount;
  const taxableAfter = taxable - (subtotal ? Math.round((discount * taxable) / subtotal) : 0);
  const rateBp = toCents(taxRate) * 100; // 0.16 -> 1600 basis points
  const tax = pricesIncludeTax
    ? Math.round((taxableAfter * rateBp) / (10000 + rateBp))
    : Math.round((taxableAfter * rateBp) / 10000);
  const total = pricesIncludeTax ? after : after + tax;
  return {
    subtotal: fromCents(subtotal),
    manualDiscount: fromCents(manual),
    promoDiscount: fromCents(promo),
    discount: fromCents(discount),
    tax: fromCents(tax),
    total: fromCents(total),
  };
}
