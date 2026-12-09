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
}

export interface CartState {
  lines: CartLine[];
  discount: string;
  /** New random key per checkout attempt: stops a double click making two sales. */
  idempotencyKey: string;
}

export type CartAction =
  | { type: 'add'; product: Product }
  | { type: 'setQty'; productId: string; quantity: number }
  | { type: 'remove'; productId: string }
  | { type: 'setDiscount'; discount: string }
  | { type: 'clear' };

export const CART_KEY = 'hufan-pos-cart';

export const emptyCart = (): CartState => ({ lines: [], discount: '', idempotencyKey: crypto.randomUUID() });

export function loadCart(): CartState {
  try {
    const saved = JSON.parse(localStorage.getItem(CART_KEY) ?? '');
    if (Array.isArray(saved?.lines)) return { ...emptyCart(), lines: saved.lines, discount: saved.discount ?? '' };
  } catch {
    /* no saved cart */
  }
  return emptyCart();
}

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
        lines: [...state.lines, { productId: p.id, name: p.name, sku: p.sku, unitPrice: p.price, stock: p.stock, quantity: 1 }],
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
    case 'clear':
      return emptyCart();
  }
}

/** Preview only, in whole cents. The receipt shows the server's figures. */
export function cartPreview(state: CartState, taxRate: string, pricesIncludeTax: boolean) {
  const subtotal = state.lines.reduce((sum, l) => sum + toCents(l.unitPrice) * l.quantity, 0);
  const discount = Math.min(state.discount ? toCents(state.discount) : 0, subtotal);
  const after = subtotal - discount;
  const rateBp = toCents(taxRate) * 100; // 0.16 -> 1600 basis points
  const tax = pricesIncludeTax
    ? Math.round((after * rateBp) / (10000 + rateBp))
    : Math.round((after * rateBp) / 10000);
  const total = pricesIncludeTax ? after : after + tax;
  return { subtotal: fromCents(subtotal), discount: fromCents(discount), tax: fromCents(tax), total: fromCents(total) };
}
