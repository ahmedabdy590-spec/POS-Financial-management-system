import { useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { PaperRow, printPaper, ReceiptPaper } from '../components/ReceiptPaper';
import { Empty, ErrorBanner, Modal, PageHeader, Spinner, useAsync } from '../components/ui';
import { CART_KEY, cartPreview, cartReducer, cartSnapshot, loadCart, type CartCustomer } from '../context/cart';
import { api, qs } from '../lib/api';
import { formatDate, formatMoney, fromCents, methodLabel, toCents } from '../lib/format';
import type { CashSession, Category, Customer, HeldCart, PaymentMethod, Product, Sale, Settings } from '../lib/types';

interface PayLine {
  method: PaymentMethod;
  amount: string;
  reference: string;
}

const newPay = (method: PaymentMethod = 'CASH'): PayLine => ({ method, amount: '', reference: '' });
const REF_HINT: Partial<Record<PaymentMethod, string>> = {
  MOBILE_MONEY: 'M-Pesa code',
  CARD: 'Slip no.',
  BANK_TRANSFER: 'Bank ref.',
};

export function PosPage() {
  const [cart, dispatch] = useReducer(cartReducer, undefined, loadCart);
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [payments, setPayments] = useState<PayLine[]>([newPay()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Sale | null>(null);
  const [promo, setPromo] = useState<{ code: string; cents: number; error?: string } | null>(null);
  const [promoInput, setPromoInput] = useState(cart.promoCode);
  const [showHeld, setShowHeld] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const settings = useAsync(() => api<Settings>('/settings'), []);
  const session = useAsync(() => api<{ session: CashSession | null }>('/cash-sessions/current'), []);
  const categories = useAsync(() => api<Category[]>('/categories'), []);
  const held = useAsync(() => api<HeldCart[]>('/held-carts'), []);
  const products = useAsync(
    () => api<Product[]>(`/products${qs({ search: search.trim(), categoryId })}`),
    [search, categoryId],
  );

  useEffect(() => {
    localStorage.setItem(CART_KEY, JSON.stringify(cartSnapshot(cart)));
  }, [cart]);

  const currency = settings.data?.currency ?? 'KES';
  const rate = settings.data?.taxRate ?? '0.16';
  const incl = settings.data?.pricesIncludeTax ?? true;
  const base = useMemo(() => cartPreview(cart, rate, incl), [cart, rate, incl]);

  // Re-check the promo code whenever the cart value changes: the server decides the discount.
  useEffect(() => {
    if (!cart.promoCode) {
      setPromo(null);
      return;
    }
    if (toCents(base.subtotal) <= 0) return;
    let live = true;
    api<{ discount: string }>('/promotions/check', { method: 'POST', body: { code: cart.promoCode, subtotal: base.subtotal } })
      .then((r) => live && setPromo({ code: cart.promoCode, cents: toCents(r.discount) }))
      .catch((e: Error) => live && setPromo({ code: cart.promoCode, cents: 0, error: e.message }));
    return () => {
      live = false;
    };
  }, [cart.promoCode, base.subtotal]);

  const preview = useMemo(() => cartPreview(cart, rate, incl, promo?.error ? 0 : (promo?.cents ?? 0)), [cart, rate, incl, promo]);
  const paid = payments.reduce((s, p) => s + (p.amount ? toCents(p.amount) : 0), 0);
  const remaining = toCents(preview.total) - paid;
  const methods: PaymentMethod[] = ['CASH', 'MOBILE_MONEY', 'CARD', 'BANK_TRANSFER', ...(cart.customer ? (['STORE_CREDIT', 'ACCOUNT'] as const) : [])];

  const setPay = (i: number, patch: Partial<PayLine>) =>
    setPayments(payments.map((p, idx) => (idx === i ? { ...p, ...patch } : p)));

  /** Scanner or keyboard: Enter adds an exact barcode/SKU match, or the only result. */
  const onSearchKey = async (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || !search.trim()) return;
    e.preventDefault();
    const term = search.trim().toLowerCase();
    const found = await api<Product[]>(`/products${qs({ search: search.trim() })}`).catch(() => []);
    const exact = found.find((p) => p.barcode?.toLowerCase() === term || p.sku.toLowerCase() === term);
    const pick = exact ?? (found.length === 1 ? found[0] : undefined);
    if (pick && pick.stock > 0) {
      dispatch({ type: 'add', product: pick });
      setSearch('');
      setNotice(`Added ${pick.name}`);
    } else if (pick) setNotice(`${pick.name} is out of stock`);
    else setNotice(found.length ? 'Several matches: tap the right product' : 'No product with that code');
  };

  const hold = async () => {
    const label = prompt('Name this cart so you can find it later (e.g. "Man in red jacket")', cart.customer?.name ?? '');
    if (!label?.trim()) return;
    try {
      await api('/held-carts', { method: 'POST', body: { label: label.trim(), payload: cartSnapshot(cart) } });
      dispatch({ type: 'clear' });
      setPromoInput('');
      setPayments([newPay()]);
      held.reload();
      setNotice(`Cart "${label.trim()}" is on hold`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const resume = async (h: HeldCart) => {
    if (cart.lines.length && !confirm('Replace the current cart with this held cart?')) return;
    const taken = await api<HeldCart>(`/held-carts/${h.id}`, { method: 'DELETE' }).catch((e: Error) => {
      setError(e.message);
      return null;
    });
    if (!taken) return;
    dispatch({ type: 'restore', saved: taken.payload as never });
    setPromoInput((taken.payload as { promoCode?: string }).promoCode ?? '');
    setShowHeld(false);
    held.reload();
  };

  const discard = async (h: HeldCart) => {
    if (!confirm(`Discard held cart "${h.label}"?`)) return;
    await api(`/held-carts/${h.id}`, { method: 'DELETE' }).catch(() => undefined);
    held.reload();
  };

  const checkout = async () => {
    setBusy(true);
    setError(null);
    try {
      const sale = await api<Sale>('/sales/checkout', {
        method: 'POST',
        body: {
          idempotencyKey: cart.idempotencyKey, // same key on retry = no duplicate sale
          items: cart.lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
          ...(cart.discount ? { discount: cart.discount } : {}),
          ...(cart.customer ? { customerId: cart.customer.id } : {}),
          ...(cart.promoCode && !promo?.error ? { promoCode: cart.promoCode } : {}),
          payments: payments
            .filter((p) => p.amount)
            .map((p) => ({ method: p.method, amount: p.amount, ...(p.reference ? { reference: p.reference } : {}) })),
        },
      });
      setReceipt(sale);
      dispatch({ type: 'clear' });
      setPromoInput('');
      setPayments([newPay()]);
      products.reload();
      searchRef.current?.focus();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (session.loading) return <Spinner />;
  if (!session.data?.session) {
    return (
      <>
        <PageHeader title="Checkout" />
        <Empty title="No open cash session">
          Open your till with a starting float before you sell. <Link to="/cash">Open cash session</Link>
        </Empty>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Checkout"
        subtitle="Scan a barcode and press Enter, or tap a product"
        actions={
          <>
            <button className="btn btn-ghost btn-sm" onClick={() => setShowHeld(true)}>
              Held carts{held.data?.length ? ` (${held.data.length})` : ''}
            </button>
            <button className="btn btn-ghost btn-sm" disabled={cart.lines.length === 0} onClick={hold}>
              Hold cart
            </button>
          </>
        }
      />
      <div className="pos">
        <section className="pos-catalog">
          <div className="row filters">
            <input
              ref={searchRef}
              type="search"
              placeholder="Search name, SKU or scan barcode…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setNotice(null);
              }}
              onKeyDown={onSearchKey}
              autoFocus
            />
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category">
              <option value="">All categories</option>
              {categories.data?.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          {notice && <p className="muted small">{notice}</p>}
          <ErrorBanner error={products.error} onRetry={products.reload} />
          {products.loading && !products.data ? (
            <Spinner />
          ) : products.data?.length === 0 ? (
            <Empty title="No products found">Try another search or category.</Empty>
          ) : (
            <div className="product-grid">
              {products.data?.map((p) => (
                <button key={p.id} className="product-tile" disabled={p.stock < 1} onClick={() => dispatch({ type: 'add', product: p })}>
                  <span className="tile-name">{p.name}</span>
                  <span className="muted small">{p.sku}{p.taxExempt ? ' · VAT exempt' : ''}</span>
                  <span className="tile-price">{formatMoney(p.price, currency)}</span>
                  <span className={`badge ${p.stock <= p.lowStockLevel ? 'badge-warn' : ''}`}>
                    {p.stock < 1 ? 'Out of stock' : `${p.stock} in stock`}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <aside className="card pos-cart">
          <CustomerPicker
            customer={cart.customer}
            onChange={(c) => {
              dispatch({ type: 'setCustomer', customer: c });
              if (!c) {
                const left = payments.filter((p) => p.method !== 'STORE_CREDIT' && p.method !== 'ACCOUNT');
                setPayments(left.length ? left : [newPay()]);
              }
            }}
          />
          <h2>Cart</h2>
          {cart.lines.length === 0 ? (
            <Empty title="Cart is empty" />
          ) : (
            <ul className="cart-lines">
              {cart.lines.map((l) => (
                <li key={l.productId}>
                  <div>
                    <strong>{l.name}</strong>
                    <small className="muted">{formatMoney(l.unitPrice, currency)} each{l.taxExempt ? ' · no VAT' : ''}</small>
                  </div>
                  <div className="qty">
                    <button className="btn btn-ghost btn-sm" onClick={() => dispatch({ type: 'setQty', productId: l.productId, quantity: l.quantity - 1 })} aria-label="Less">−</button>
                    <input
                      type="number"
                      min={1}
                      max={l.stock}
                      value={l.quantity}
                      onChange={(e) => dispatch({ type: 'setQty', productId: l.productId, quantity: Number(e.target.value) || 0 })}
                      aria-label={`Quantity of ${l.name}`}
                    />
                    <button className="btn btn-ghost btn-sm" onClick={() => dispatch({ type: 'setQty', productId: l.productId, quantity: l.quantity + 1 })} aria-label="More">+</button>
                  </div>
                  <span className="num">{formatMoney(fromCents(toCents(l.unitPrice) * l.quantity), currency)}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="grid-2 tight">
            <label className="inline">
              Discount
              <input
                inputMode="decimal"
                placeholder="0.00"
                value={cart.discount}
                onChange={(e) => dispatch({ type: 'setDiscount', discount: e.target.value.replace(/[^\d.]/g, '') })}
              />
            </label>
            <form
              className="inline"
              onSubmit={(e) => {
                e.preventDefault();
                dispatch({ type: 'setPromo', code: promoInput });
              }}
            >
              <input placeholder="Promo code" value={promoInput} onChange={(e) => setPromoInput(e.target.value.toUpperCase())} aria-label="Promo code" />
              {cart.promoCode ? (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => { dispatch({ type: 'setPromo', code: '' }); setPromoInput(''); }}>✕</button>
              ) : (
                <button className="btn btn-ghost btn-sm" disabled={!promoInput.trim()}>Apply</button>
              )}
            </form>
          </div>
          {promo?.error && <p className="text-bad small">{promo.error}</p>}

          <dl className="kv totals">
            <dt>Subtotal</dt><dd>{formatMoney(preview.subtotal, currency)}</dd>
            {toCents(preview.manualDiscount) > 0 && (<><dt>Discount</dt><dd>−{formatMoney(preview.manualDiscount, currency)}</dd></>)}
            {toCents(preview.promoDiscount) > 0 && (<><dt>Promo {cart.promoCode}</dt><dd>−{formatMoney(preview.promoDiscount, currency)}</dd></>)}
            <dt>VAT {incl ? '(included)' : ''}</dt><dd>{formatMoney(preview.tax, currency)}</dd>
            <dt className="grand">Total</dt><dd className="grand">{formatMoney(preview.total, currency)}</dd>
          </dl>

          <h3>Payment</h3>
          {payments.map((p, i) => (
            <div key={i} className="pay-line">
              <select value={p.method} onChange={(e) => setPay(i, { method: e.target.value as PaymentMethod })} aria-label="Method">
                {methods.map((m) => (
                  <option key={m} value={m}>{methodLabel[m]}</option>
                ))}
              </select>
              <input inputMode="decimal" placeholder="Amount" value={p.amount} onChange={(e) => setPay(i, { amount: e.target.value.replace(/[^\d.]/g, '') })} aria-label="Amount" />
              {REF_HINT[p.method] && (
                <input placeholder={REF_HINT[p.method]} value={p.reference} onChange={(e) => setPay(i, { reference: e.target.value })} aria-label="Reference" />
              )}
              {payments.length > 1 && (
                <button className="btn btn-ghost btn-sm" onClick={() => setPayments(payments.filter((_, idx) => idx !== i))} aria-label="Remove payment">✕</button>
              )}
            </div>
          ))}
          <div className="row">
            <button className="btn btn-ghost btn-sm" onClick={() => setPay(payments.length - 1, { amount: fromCents(Math.max(0, remaining + (payments.at(-1)?.amount ? toCents(payments.at(-1)!.amount) : 0))) })}>
              Exact amount
            </button>
            {payments.length < 4 && (
              <button className="btn btn-ghost btn-sm" onClick={() => setPayments([...payments, newPay('MOBILE_MONEY')])}>
                Split payment
              </button>
            )}
          </div>
          <p className={remaining > 0 ? 'text-bad' : 'text-good'}>
            {remaining > 0 ? `Still due: ${formatMoney(fromCents(remaining), currency)}` : `Change: ${formatMoney(fromCents(-remaining), currency)}`}
          </p>
          <p className="muted small">Never type card numbers or PINs here. Only the amount and a reference.</p>
          <ErrorBanner error={error} />
          <button className="btn btn-primary btn-block btn-lg" disabled={busy || cart.lines.length === 0 || remaining > 0} onClick={checkout}>
            {busy ? 'Processing…' : `Charge ${formatMoney(preview.total, currency)}`}
          </button>
          {cart.lines.length > 0 && (
            <button className="btn btn-ghost btn-block" onClick={() => { dispatch({ type: 'clear' }); setPromoInput(''); }}>Clear cart</button>
          )}
        </aside>
      </div>

      {showHeld && (
        <Modal title="Held carts" onClose={() => setShowHeld(false)}>
          {held.data?.length === 0 ? (
            <Empty title="No carts on hold" />
          ) : (
            <ul className="list">
              {held.data?.map((h) => (
                <li key={h.id}>
                  <span>
                    <strong>{h.label}</strong>
                    <small className="muted"> · {h.payload.lines.length} item(s) · {formatDate(h.createdAt)}</small>
                  </span>
                  <span className="row">
                    <button className="btn btn-primary btn-sm" onClick={() => resume(h)}>Resume</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => discard(h)}>Discard</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}
      {receipt && <Receipt sale={receipt} storeName={settings.data?.storeName ?? 'Hufan'} onClose={() => setReceipt(null)} />}
    </>
  );
}

/** Find or quickly add the customer for loyalty, store credit and account sales. */
function CustomerPicker({ customer, onChange }: { customer: CartCustomer | null; onChange: (c: CartCustomer | null) => void }) {
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<Customer[]>([]);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '' });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (term.trim().length < 2) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      api<Customer[]>(`/customers${qs({ search: term.trim() })}`).then(setResults).catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [term]);

  const pick = (c: Customer) => {
    onChange({ id: c.id, name: c.name, storeCredit: c.storeCredit, balance: c.balance, creditLimit: c.creditLimit, loyaltyPoints: c.loyaltyPoints });
    setTerm('');
    setResults([]);
  };

  const add = async () => {
    setError(null);
    try {
      const c = await api<Customer>('/customers', {
        method: 'POST',
        body: { name: form.name.trim(), ...(form.phone.trim() ? { phone: form.phone.trim() } : {}) },
      });
      pick(c);
      setAdding(false);
      setForm({ name: '', phone: '' });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (customer) {
    return (
      <div className="customer-chip">
        <div>
          <strong>{customer.name}</strong>
          <small className="muted">
            {customer.loyaltyPoints} pts
            {toCents(customer.storeCredit) > 0 && ` · credit ${formatMoney(customer.storeCredit)}`}
            {toCents(customer.creditLimit) > 0 && ` · owes ${formatMoney(customer.balance)} of ${formatMoney(customer.creditLimit)}`}
          </small>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => onChange(null)} aria-label="Remove customer">✕</button>
      </div>
    );
  }
  return (
    <div className="customer-picker">
      <div className="row">
        <input type="search" placeholder="Customer (name or phone), optional" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Find customer" />
        <button className="btn btn-ghost btn-sm" onClick={() => setAdding((a) => !a)}>{adding ? 'Cancel' : '+ New'}</button>
      </div>
      {results.length > 0 && (
        <ul className="dropdown">
          {results.slice(0, 6).map((c) => (
            <li key={c.id}>
              <button className="link" onClick={() => pick(c)}>{c.name}</button> <small className="muted">{c.phone ?? ''}</small>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <div className="row">
          <input placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input placeholder="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          <button className="btn btn-primary btn-sm" disabled={form.name.trim().length < 2} onClick={add}>Add</button>
        </div>
      )}
      <ErrorBanner error={error} />
    </div>
  );
}

export function Receipt({ sale, storeName, onClose }: { sale: Sale; storeName: string; onClose: () => void }) {
  const c = sale.currency;
  const promo = toCents(sale.promoDiscount ?? '0');
  const manual = toCents(sale.discount) - promo;
  const amount = (value: string) => formatMoney(value, '').trim();
  const units = sale.items.reduce((n, i) => n + i.quantity, 0);
  return (
    <Modal title={`Receipt ${sale.receiptNo}`} onClose={onClose}>
      <div className="receipt">
        <ReceiptPaper
          title="Sales receipt"
          number={sale.receiptNo}
          footer={
            <>
              <strong className="paper-thanks">Thank you for your business</strong>
              <span>{storeName}</span>
              {sale.items.some((i) => i.taxExempt) && <span>(E) = VAT exempt</span>}
              <span>Keep this receipt for returns.</span>
            </>
          }
        >
          {sale.status === 'VOIDED' && <p className="paper-void">VOIDED{sale.voidReason ? `: ${sale.voidReason}` : ''}</p>}
          <section>
            <PaperRow label="Date" value={formatDate(sale.createdAt)} />
            <PaperRow label="Served by" value={sale.createdBy.name} />
            {sale.customer && <PaperRow label="Customer" value={sale.customer.name} />}
          </section>
          <section>
            <div className="paper-row paper-colhead"><span>Item</span><span>{c}</span></div>
            {sale.items.map((i) => (
              <div className="paper-item" key={i.id}>
                <strong>{i.productName}{i.taxExempt && ' (E)'}</strong>
                <PaperRow label={`${i.quantity} × ${amount(i.unitPrice)}`} value={amount(i.lineTotal)} />
                {toCents(i.lineDiscount) > 0 && <small>Includes {amount(i.lineDiscount)} off</small>}
                {i.refundedQty > 0 && <small>{i.refundedQty} returned</small>}
              </div>
            ))}
          </section>
          <section>
            <PaperRow label={`Subtotal (${units} ${units === 1 ? 'item' : 'items'})`} value={amount(sale.subtotal)} />
            {manual > 0 && <PaperRow label="Discount" value={`−${amount(fromCents(manual))}`} />}
            {promo > 0 && <PaperRow label={`Promo ${sale.promotion?.code ?? ''}`} value={`−${amount(sale.promoDiscount)}`} />}
            <PaperRow label="VAT 16% (included)" value={amount(sale.taxAmount)} />
          </section>
          <PaperRow grand label="Total" value={formatMoney(sale.total, c)} />
          <section>
            {sale.payments.map((p) => (
              <PaperRow key={p.id} label={`${methodLabel[p.method]}${p.reference ? ` (${p.reference})` : ''}`} value={amount(p.amount)} />
            ))}
            <PaperRow label="Change" value={amount(sale.changeDue)} />
            {sale.loyaltyEarned > 0 && <PaperRow label="Loyalty points earned" value={`+${sale.loyaltyEarned}`} />}
          </section>
          {sale.refunds?.length > 0 && (
            <section>
              <div className="paper-row paper-colhead"><span>Returns</span><span>{c}</span></div>
              {sale.refunds.map((r) => (
                <div className="paper-item" key={r.id}>
                  <PaperRow label={`${r.creditNoteNo} · ${methodLabel[r.method]}`} value={`−${amount(r.amount)}`} />
                  <small>{formatDate(r.createdAt)} · {r.reason}</small>
                </div>
              ))}
            </section>
          )}
        </ReceiptPaper>
        <div className="row no-print receipt-actions">
          <button className="btn btn-primary" onClick={printPaper}>Print</button>
          <button className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </Modal>
  );
}
