import { Fragment, useEffect, useMemo, useReducer, useState } from 'react';
import { Link } from 'react-router-dom';
import { Empty, ErrorBanner, Modal, PageHeader, Spinner, useAsync } from '../components/ui';
import { CART_KEY, cartPreview, cartReducer, loadCart } from '../context/cart';
import { api, qs } from '../lib/api';
import { formatDate, formatMoney, fromCents, methodLabel, toCents } from '../lib/format';
import type { CashSession, Category, PaymentMethod, Product, Sale, Settings } from '../lib/types';

interface PayLine {
  method: PaymentMethod;
  amount: string;
  reference: string;
}

export function PosPage() {
  const [cart, dispatch] = useReducer(cartReducer, undefined, loadCart);
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [payments, setPayments] = useState<PayLine[]>([{ method: 'CASH', amount: '', reference: '' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Sale | null>(null);

  const settings = useAsync(() => api<Settings>('/settings'), []);
  const session = useAsync(() => api<{ session: CashSession | null }>('/cash-sessions/current'), []);
  const categories = useAsync(() => api<Category[]>('/categories'), []);
  const products = useAsync(
    () => api<Product[]>(`/products${qs({ search: search.trim(), categoryId })}`),
    [search, categoryId],
  );

  useEffect(() => {
    localStorage.setItem(CART_KEY, JSON.stringify({ lines: cart.lines, discount: cart.discount }));
  }, [cart]);

  const currency = settings.data?.currency ?? 'KES';
  const preview = useMemo(
    () => cartPreview(cart, settings.data?.taxRate ?? '0.16', settings.data?.pricesIncludeTax ?? true),
    [cart, settings.data],
  );
  const paid = payments.reduce((s, p) => s + (p.amount ? toCents(p.amount) : 0), 0);
  const remaining = toCents(preview.total) - paid;

  const setPay = (i: number, patch: Partial<PayLine>) =>
    setPayments(payments.map((p, idx) => (idx === i ? { ...p, ...patch } : p)));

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
          payments: payments
            .filter((p) => p.amount)
            .map((p) => ({ method: p.method, amount: p.amount, ...(p.reference ? { reference: p.reference } : {}) })),
        },
      });
      setReceipt(sale);
      dispatch({ type: 'clear' });
      setPayments([{ method: 'CASH', amount: '', reference: '' }]);
      products.reload();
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
      <PageHeader title="Checkout" subtitle="Tap a product to add it to the cart" />
      <div className="pos">
        <section className="pos-catalog">
          <div className="row filters">
            <input
              type="search"
              placeholder="Search name, SKU or scan barcode…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoFocus
            />
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category">
              <option value="">All categories</option>
              {categories.data?.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <ErrorBanner error={products.error} onRetry={products.reload} />
          {products.loading && !products.data ? (
            <Spinner />
          ) : products.data?.length === 0 ? (
            <Empty title="No products found">Try another search or category.</Empty>
          ) : (
            <div className="product-grid">
              {products.data?.map((p) => (
                <button
                  key={p.id}
                  className="product-tile"
                  disabled={p.stock < 1}
                  onClick={() => dispatch({ type: 'add', product: p })}
                >
                  <span className="tile-name">{p.name}</span>
                  <span className="muted small">{p.sku}</span>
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
          <h2>Cart</h2>
          {cart.lines.length === 0 ? (
            <Empty title="Cart is empty" />
          ) : (
            <ul className="cart-lines">
              {cart.lines.map((l) => (
                <li key={l.productId}>
                  <div>
                    <strong>{l.name}</strong>
                    <small className="muted">{formatMoney(l.unitPrice, currency)} each</small>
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

          <label className="inline">
            Discount ({currency})
            <input
              inputMode="decimal"
              placeholder="0.00"
              value={cart.discount}
              onChange={(e) => dispatch({ type: 'setDiscount', discount: e.target.value.replace(/[^\d.]/g, '') })}
            />
          </label>

          <dl className="kv totals">
            <dt>Subtotal</dt><dd>{formatMoney(preview.subtotal, currency)}</dd>
            <dt>Discount</dt><dd>−{formatMoney(preview.discount, currency)}</dd>
            <dt>VAT {settings.data?.pricesIncludeTax !== false ? '(included)' : ''}</dt><dd>{formatMoney(preview.tax, currency)}</dd>
            <dt className="grand">Total</dt><dd className="grand">{formatMoney(preview.total, currency)}</dd>
          </dl>

          <h3>Payment</h3>
          {payments.map((p, i) => (
            <div key={i} className="pay-line">
              <select value={p.method} onChange={(e) => setPay(i, { method: e.target.value as PaymentMethod })} aria-label="Method">
                {(['CASH', 'MOBILE_MONEY', 'CARD'] as const).map((m) => (
                  <option key={m} value={m}>{methodLabel[m]}</option>
                ))}
              </select>
              <input inputMode="decimal" placeholder="Amount" value={p.amount} onChange={(e) => setPay(i, { amount: e.target.value.replace(/[^\d.]/g, '') })} aria-label="Amount" />
              {p.method !== 'CASH' && (
                <input placeholder={p.method === 'MOBILE_MONEY' ? 'M-Pesa code' : 'Slip no.'} value={p.reference} onChange={(e) => setPay(i, { reference: e.target.value })} aria-label="Reference" />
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
            {payments.length < 3 && (
              <button className="btn btn-ghost btn-sm" onClick={() => setPayments([...payments, { method: 'MOBILE_MONEY', amount: '', reference: '' }])}>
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
            <button className="btn btn-ghost btn-block" onClick={() => dispatch({ type: 'clear' })}>Clear cart</button>
          )}
        </aside>
      </div>

      {receipt && <Receipt sale={receipt} storeName={settings.data?.storeName ?? 'Hufan'} onClose={() => setReceipt(null)} />}
    </>
  );
}

export function Receipt({ sale, storeName, onClose }: { sale: Sale; storeName: string; onClose: () => void }) {
  const c = sale.currency;
  return (
    <Modal title={`Receipt ${sale.receiptNo}`} onClose={onClose}>
      <div className="receipt">
        <p className="center"><strong>{storeName}</strong><br /><small className="muted">{formatDate(sale.createdAt)} · {sale.createdBy.name}</small></p>
        {sale.status === 'VOIDED' && <p className="badge badge-bad">VOIDED: {sale.voidReason}</p>}
        <table>
          <tbody>
            {sale.items.map((i) => (
              <tr key={i.id}>
                <td>{i.quantity} × {i.productName}</td>
                <td className="num">{formatMoney(i.lineTotal, c)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="kv totals">
          <dt>Subtotal</dt><dd>{formatMoney(sale.subtotal, c)}</dd>
          {toCents(sale.discount) > 0 && (<><dt>Discount</dt><dd>−{formatMoney(sale.discount, c)}</dd></>)}
          <dt>VAT</dt><dd>{formatMoney(sale.taxAmount, c)}</dd>
          <dt className="grand">Total</dt><dd className="grand">{formatMoney(sale.total, c)}</dd>
          {sale.payments.map((p) => (
            <Fragment key={p.id}><dt>{methodLabel[p.method]}{p.reference ? ` (${p.reference})` : ''}</dt><dd>{formatMoney(p.amount, c)}</dd></Fragment>
          ))}
          <dt>Change</dt><dd>{formatMoney(sale.changeDue, c)}</dd>
        </dl>
        <div className="row no-print">
          <button className="btn btn-primary" onClick={() => window.print()}>Print</button>
          <button className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </Modal>
  );
}
