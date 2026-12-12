import { useState, type FormEvent } from 'react';
import { Empty, ErrorBanner, Modal, PageHeader, Spinner, Stat, Tabs, useAsync } from '../components/ui';
import { api } from '../lib/api';
import { channelLabel, formatDay, formatMoney, fromCents, toCents } from '../lib/format';
import type { GoodsReceipt, MoneyChannel, Product, PurchaseOrder, ReorderLine, Supplier } from '../lib/types';

type Tab = 'orders' | 'receipts' | 'suppliers' | 'reorder';
interface Line {
  productId: string;
  quantity: string;
  unitCost: string;
}

const STATUS_BADGE: Record<PurchaseOrder['status'], string> = {
  DRAFT: '',
  ORDERED: 'badge-warn',
  PARTIAL: 'badge-warn',
  RECEIVED: 'badge-good',
  CANCELLED: 'badge-bad',
};

export function PurchasingPage() {
  const [tab, setTab] = useState<Tab>('orders');
  const suppliers = useAsync(() => api<Supplier[]>('/purchasing/suppliers'), []);
  const orders = useAsync(() => api<PurchaseOrder[]>('/purchasing/orders'), []);
  const receipts = useAsync(() => api<GoodsReceipt[]>('/purchasing/receipts'), []);
  const reorder = useAsync(() => api<ReorderLine[]>('/purchasing/reorder'), []);
  const products = useAsync(() => api<Product[]>('/products?take=500'), []);
  const [newOrder, setNewOrder] = useState<Line[] | null>(null);
  const [orderSupplier, setOrderSupplier] = useState('');
  const [receiving, setReceiving] = useState<PurchaseOrder | 'direct' | null>(null);
  const [supplierForm, setSupplierForm] = useState<Supplier | 'new' | null>(null);
  const [paying, setPaying] = useState<Supplier | null>(null);

  const reloadAll = () => {
    suppliers.reload();
    orders.reload();
    receipts.reload();
    reorder.reload();
    products.reload();
  };
  const payable = (suppliers.data ?? []).reduce((s, x) => s + toCents(x.balance), 0);
  const open = (orders.data ?? []).filter((o) => o.status === 'ORDERED' || o.status === 'PARTIAL').length;

  const orderAction = async (o: PurchaseOrder, action: 'send' | 'cancel') => {
    if (action === 'cancel' && !confirm(`Cancel ${o.poNo}?`)) return;
    await api(`/purchasing/orders/${o.id}/${action}`, { method: 'POST' }).catch((e: Error) => alert(e.message));
    orders.reload();
  };

  const startFromReorder = () => {
    const lines = (reorder.data ?? []).map((r) => ({ productId: r.productId, quantity: String(r.suggestedQty), unitCost: r.unitCost }));
    const sup = reorder.data?.find((r) => r.supplier)?.supplier?.id ?? '';
    setOrderSupplier(sup);
    setNewOrder(lines.length ? lines : [{ productId: '', quantity: '1', unitCost: '' }]);
    setTab('orders');
  };

  return (
    <>
      <PageHeader
        title="Purchasing"
        subtitle="Suppliers, purchase orders, deliveries and what we owe"
        actions={
          <>
            <button className="btn btn-ghost" onClick={() => setReceiving('direct')}>Receive stock</button>
            <button className="btn btn-primary" onClick={() => { setOrderSupplier(''); setNewOrder([{ productId: '', quantity: '1', unitCost: '' }]); }}>New purchase order</button>
          </>
        }
      />
      <div className="stats">
        <Stat label="We owe suppliers" value={formatMoney(fromCents(payable))} tone="accent" />
        <Stat label="Open orders" value={String(open)} />
        <Stat label="Items to reorder" value={String(reorder.data?.length ?? 0)} tone={reorder.data?.length ? 'bad' : 'good'} />
        <Stat label="Suppliers" value={String(suppliers.data?.length ?? 0)} />
      </div>
      <Tabs
        tabs={[
          { id: 'orders', label: 'Purchase orders' },
          { id: 'receipts', label: 'Goods received' },
          { id: 'suppliers', label: 'Suppliers' },
          { id: 'reorder', label: `Reorder${reorder.data?.length ? ` (${reorder.data.length})` : ''}` },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'orders' && (
        <section className="card table-wrap">
          <ErrorBanner error={orders.error} onRetry={orders.reload} />
          {orders.loading && !orders.data ? <Spinner /> : orders.data?.length === 0 ? <Empty title="No purchase orders yet" /> : (
            <table>
              <thead><tr><th>PO</th><th>Supplier</th><th>Date</th><th>Items</th><th className="num">Value (excl. VAT)</th><th>Status</th><th /></tr></thead>
              <tbody>
                {orders.data?.map((o) => (
                  <tr key={o.id} className={o.status === 'CANCELLED' ? 'inactive' : ''}>
                    <td>{o.poNo}</td>
                    <td>{o.supplier.name}</td>
                    <td>{formatDay(o.createdAt)}</td>
                    <td><small>{o.items.map((i) => `${i.product.name} ${i.receivedQty}/${i.quantity}`).join(', ')}</small></td>
                    <td className="num">{formatMoney(o.total)}</td>
                    <td><span className={`badge ${STATUS_BADGE[o.status]}`}>{o.status.toLowerCase()}</span></td>
                    <td className="actions">
                      {o.status === 'DRAFT' && <button className="btn btn-ghost btn-sm" onClick={() => orderAction(o, 'send')}>Mark sent</button>}
                      {['DRAFT', 'ORDERED', 'PARTIAL'].includes(o.status) && <button className="btn btn-ghost btn-sm" onClick={() => setReceiving(o)}>Receive</button>}
                      {['DRAFT', 'ORDERED'].includes(o.status) && <button className="btn btn-ghost btn-sm" onClick={() => orderAction(o, 'cancel')}>Cancel</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {tab === 'receipts' && (
        <section className="card table-wrap">
          <ErrorBanner error={receipts.error} onRetry={receipts.reload} />
          {receipts.data?.length === 0 ? <Empty title="No deliveries received yet" /> : (
            <table>
              <thead><tr><th>GRN</th><th>Supplier</th><th>Date</th><th>PO / invoice</th><th>Items</th><th className="num">Net</th><th className="num">VAT</th><th className="num">Total</th></tr></thead>
              <tbody>
                {receipts.data?.map((r) => (
                  <tr key={r.id}>
                    <td>{r.grnNo}</td><td>{r.supplier.name}</td><td>{formatDay(r.createdAt)}</td>
                    <td>{r.poNo ?? '—'}{r.supplierInvoice ? ` · ${r.supplierInvoice}` : ''}</td>
                    <td><small>{r.items.map((i) => `${i.quantity} × ${i.product.name} @ ${i.unitCost}`).join(', ')}</small></td>
                    <td className="num">{formatMoney(r.netAmount)}</td><td className="num">{formatMoney(r.vatAmount)}</td><td className="num">{formatMoney(r.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {tab === 'suppliers' && (
        <section className="card table-wrap">
          <div className="row"><button className="btn btn-ghost btn-sm" onClick={() => setSupplierForm('new')}>Add supplier</button></div>
          <ErrorBanner error={suppliers.error} onRetry={suppliers.reload} />
          {suppliers.data?.length === 0 ? <Empty title="No suppliers yet" /> : (
            <table>
              <thead><tr><th>Supplier</th><th>Contact</th><th>VAT</th><th className="num">Products</th><th className="num">We owe</th><th /></tr></thead>
              <tbody>
                {suppliers.data?.map((s) => (
                  <tr key={s.id} className={s.isActive ? '' : 'inactive'}>
                    <td><strong>{s.name}</strong>{s.kraPin && <><br /><small className="muted">PIN {s.kraPin}</small></>}</td>
                    <td><small>{[s.phone, s.email].filter(Boolean).join(' · ') || '—'}</small></td>
                    <td>{s.vatRegistered ? 'Registered' : 'Not registered'}</td>
                    <td className="num">{s._count?.products ?? 0}</td>
                    <td className={`num ${toCents(s.balance) > 0 ? 'text-bad' : ''}`}>{formatMoney(s.balance)}</td>
                    <td className="actions">
                      <button className="btn btn-ghost btn-sm" disabled={toCents(s.balance) === 0} onClick={() => setPaying(s)}>Pay</button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setSupplierForm(s)}>Edit</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {tab === 'reorder' && (
        <section className="card table-wrap">
          {reorder.data?.length === 0 ? <Empty title="Nothing needs reordering">Every product is above its low-stock level.</Empty> : (
            <>
              <div className="row"><button className="btn btn-primary btn-sm" onClick={startFromReorder}>Create a purchase order from this list</button></div>
              <table>
                <thead><tr><th>Product</th><th>Supplier</th><th className="num">In stock</th><th className="num">Sold / day</th><th className="num">Days left</th><th className="num">Suggested</th></tr></thead>
                <tbody>
                  {reorder.data?.map((r) => (
                    <tr key={r.productId}>
                      <td>{r.name}<br /><small className="muted">{r.sku}</small></td>
                      <td>{r.supplier?.name ?? '—'}</td>
                      <td className="num"><span className="badge badge-warn">{r.stock}</span></td>
                      <td className="num">{r.soldPerDay}</td>
                      <td className="num">{r.daysLeft ?? '—'}</td>
                      <td className="num"><strong>{r.suggestedQty}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </section>
      )}

      {newOrder && (
        <LinesModal
          title="New purchase order"
          products={products.data ?? []}
          suppliers={suppliers.data ?? []}
          initialSupplier={orderSupplier}
          initialLines={newOrder}
          submitLabel="Save as draft"
          onClose={() => setNewOrder(null)}
          onSubmit={async (supplierId, lines, extra) => {
            await api('/purchasing/orders', { method: 'POST', body: { supplierId, items: lines, ...(extra ? { notes: extra } : {}) } });
            setNewOrder(null);
            reloadAll();
          }}
          extraLabel="Notes"
        />
      )}
      {receiving && (
        <LinesModal
          title={receiving === 'direct' ? 'Receive stock (no PO)' : `Receive against ${receiving.poNo}`}
          products={products.data ?? []}
          suppliers={suppliers.data ?? []}
          lockSupplier={receiving !== 'direct'}
          initialSupplier={receiving === 'direct' ? '' : receiving.supplierId}
          initialLines={
            receiving === 'direct'
              ? [{ productId: '', quantity: '1', unitCost: '' }]
              : receiving.items.filter((i) => i.receivedQty < i.quantity).map((i) => ({ productId: i.productId, quantity: String(i.quantity - i.receivedQty), unitCost: i.unitCost }))
          }
          submitLabel="Post goods received note"
          extraLabel="Supplier invoice no."
          note="Stock goes up now, average cost is recalculated, and the amount incl. VAT is added to what we owe this supplier."
          onClose={() => setReceiving(null)}
          onSubmit={async (supplierId, lines, extra) => {
            await api('/purchasing/receipts', {
              method: 'POST',
              body: {
                ...(receiving === 'direct' ? { supplierId } : { purchaseOrderId: receiving.id }),
                items: lines,
                ...(extra ? { supplierInvoice: extra } : {}),
              },
            });
            setReceiving(null);
            setTab('receipts');
            reloadAll();
          }}
        />
      )}
      {supplierForm && <SupplierForm supplier={supplierForm === 'new' ? null : supplierForm} onClose={() => setSupplierForm(null)} onSaved={() => { setSupplierForm(null); suppliers.reload(); }} />}
      {paying && <PaySupplier supplier={paying} onClose={() => setPaying(null)} onSaved={() => { setPaying(null); suppliers.reload(); }} />}
    </>
  );
}

function LinesModal(props: {
  title: string;
  products: Product[];
  suppliers: Supplier[];
  initialSupplier: string;
  initialLines: Line[];
  lockSupplier?: boolean;
  submitLabel: string;
  extraLabel: string;
  note?: string;
  onClose: () => void;
  onSubmit: (supplierId: string, lines: { productId: string; quantity: number; unitCost: string }[], extra: string) => Promise<void>;
}) {
  const [supplierId, setSupplierId] = useState(props.initialSupplier);
  const [lines, setLines] = useState<Line[]>(props.initialLines);
  const [extra, setExtra] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const supplier = props.suppliers.find((s) => s.id === supplierId);
  const net = lines.reduce((s, l) => s + (l.unitCost ? toCents(l.unitCost) * (Number(l.quantity) || 0) : 0), 0);
  const vat = supplier?.vatRegistered ? Math.round(net * 0.16) : 0;

  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await props.onSubmit(
        supplierId,
        lines.filter((l) => l.productId && Number(l.quantity) > 0).map((l) => ({ productId: l.productId, quantity: Number(l.quantity), unitCost: l.unitCost })),
        extra.trim(),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={props.title} onClose={props.onClose}>
      <form className="form" onSubmit={submit}>
        <ErrorBanner error={error} />
        <label>Supplier
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} disabled={props.lockSupplier} required>
            <option value="">Choose…</option>
            {props.suppliers.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <table>
          <thead><tr><th>Product</th><th>Qty</th><th>Unit cost (excl. VAT)</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>
                  <select value={l.productId} onChange={(e) => {
                    const p = props.products.find((x) => x.id === e.target.value);
                    set(i, { productId: e.target.value, unitCost: l.unitCost || (p?.cost ?? '') });
                  }} required aria-label="Product">
                    <option value="">Choose…</option>
                    {props.products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.stock})</option>)}
                  </select>
                </td>
                <td><input type="number" min={1} value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} required aria-label="Quantity" /></td>
                <td><input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={l.unitCost} onChange={(e) => set(i, { unitCost: e.target.value })} required aria-label="Unit cost" /></td>
                <td>{lines.length > 1 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLines(lines.filter((_, idx) => idx !== i))} aria-label="Remove line">✕</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLines([...lines, { productId: '', quantity: '1', unitCost: '' }])}>+ Add line</button>
        <label>{props.extraLabel} (optional)<input value={extra} onChange={(e) => setExtra(e.target.value)} /></label>
        <dl className="kv totals">
          <dt>Net</dt><dd>{formatMoney(fromCents(net))}</dd>
          <dt>Input VAT {supplier?.vatRegistered ? '16%' : '(supplier not VAT registered)'}</dt><dd>{formatMoney(fromCents(vat))}</dd>
          <dt className="grand">Total</dt><dd className="grand">{formatMoney(fromCents(net + vat))}</dd>
        </dl>
        {props.note && <p className="muted small">{props.note}</p>}
        <button className="btn btn-primary" disabled={busy || !supplierId}>{busy ? 'Saving…' : props.submitLabel}</button>
      </form>
    </Modal>
  );
}

function SupplierForm({ supplier, onClose, onSaved }: { supplier: Supplier | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: supplier?.name ?? '',
    phone: supplier?.phone ?? '',
    email: supplier?.email ?? '',
    kraPin: supplier?.kraPin ?? '',
    vatRegistered: supplier?.vatRegistered ?? true,
    isActive: supplier?.isActive ?? true,
  });
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = {
      name: form.name.trim(),
      vatRegistered: form.vatRegistered,
      ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
      ...(form.email.trim() ? { email: form.email.trim() } : {}),
      ...(form.kraPin.trim() ? { kraPin: form.kraPin.trim() } : {}),
      ...(supplier ? { isActive: form.isActive } : {}),
    };
    try {
      if (supplier) await api(`/purchasing/suppliers/${supplier.id}`, { method: 'PATCH', body });
      else await api('/purchasing/suppliers', { method: 'POST', body });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Modal title={supplier ? `Edit ${supplier.name}` : 'Add supplier'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <ErrorBanner error={error} />
        <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} /></label>
        <div className="grid-2">
          <label>Phone<input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
          <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
        </div>
        <label>KRA PIN<input value={form.kraPin} onChange={(e) => setForm({ ...form, kraPin: e.target.value.toUpperCase() })} placeholder="P051234567X" /></label>
        <label className="check"><input type="checkbox" checked={form.vatRegistered} onChange={(e) => setForm({ ...form, vatRegistered: e.target.checked })} /> Charges 16% VAT (we can claim it as input VAT)</label>
        {supplier && <label className="check"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Active</label>}
        <button className="btn btn-primary">Save</button>
      </form>
    </Modal>
  );
}

function PaySupplier({ supplier, onClose, onSaved }: { supplier: Supplier; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ amount: supplier.balance, method: 'BANK' as MoneyChannel, reference: '' });
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api(`/purchasing/suppliers/${supplier.id}/payments`, {
        method: 'POST',
        body: { amount: form.amount, method: form.method, ...(form.reference.trim() ? { reference: form.reference.trim() } : {}) },
      });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Modal title={`Pay ${supplier.name}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p className="muted">We owe {formatMoney(supplier.balance)}.</p>
        <ErrorBanner error={error} />
        <div className="grid-2">
          <label>Amount<input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required /></label>
          <label>Paid from
            <select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value as MoneyChannel })}>
              {(['BANK', 'MOBILE_MONEY', 'CASH'] as const).map((m) => <option key={m} value={m}>{channelLabel[m]}</option>)}
            </select>
          </label>
        </div>
        <label>Reference (optional)<input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder="EFT / M-Pesa code / cheque no." /></label>
        <p className="muted small">Record the payment after you have made it in your bank or M-Pesa. This system does not move money.</p>
        <button className="btn btn-primary">Record payment</button>
      </form>
    </Modal>
  );
}
