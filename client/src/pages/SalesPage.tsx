import { useState, type FormEvent } from 'react';
import { PaperRow, printPaper, ReceiptPaper } from '../components/ReceiptPaper';
import { Empty, ErrorBanner, Modal, PageHeader, Spinner, useAsync } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { api, qs } from '../lib/api';
import { formatDate, formatMoney, methodLabel, toCents } from '../lib/format';
import type { PaymentMethod, Refund, Sale, Settings } from '../lib/types';
import { Receipt } from './PosPage';

export function SalesPage() {
  const { hasRole } = useAuth();
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [receipt, setReceiptNo] = useState('');
  const [open, setOpen] = useState<Sale | null>(null);
  const [returning, setReturning] = useState<Sale | null>(null);
  const settings = useAsync(() => api<Settings>('/settings'), []);
  const sales = useAsync(
    () => api<Sale[]>(`/sales${qs({ status, receipt: receipt.trim(), from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined })}`),
    [status, from, receipt],
  );
  const manager = hasRole('OWNER', 'MANAGER');

  const voidSale = async (sale: Sale) => {
    const reason = prompt(`Why are you voiding ${sale.receiptNo}? Stock and payments are reversed.`);
    if (!reason || reason.trim().length < 3) return;
    try {
      const updated = await api<Sale>(`/sales/${sale.id}/void`, { method: 'POST', body: { reason: reason.trim() } });
      sales.setData((sales.data ?? []).map((s) => (s.id === updated.id ? updated : s)));
    } catch (e) {
      alert((e as Error).message);
    }
  };

  return (
    <>
      <PageHeader title="Sales history" subtitle={manager ? 'All sales, voids and returns' : 'Your sales'} />
      <div className="row filters">
        <input type="search" placeholder="Receipt no. e.g. 123" value={receipt} onChange={(e) => setReceiptNo(e.target.value)} aria-label="Receipt number" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          <option value="COMPLETED">Completed</option>
          <option value="VOIDED">Voided</option>
        </select>
        <label className="inline">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      </div>
      <ErrorBanner error={sales.error} onRetry={sales.reload} />
      {sales.loading && !sales.data ? (
        <Spinner />
      ) : sales.data?.length === 0 ? (
        <Empty title="No sales found" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Receipt</th><th>Date</th><th>Cashier</th><th>Customer</th><th>Paid by</th><th className="num">Total</th><th>Status</th><th /></tr></thead>
            <tbody>
              {sales.data?.map((s) => {
                const refunded = toCents(s.refundedAmount ?? '0');
                const fully = refunded > 0 && refunded >= toCents(s.total);
                return (
                  <tr key={s.id} className={s.status === 'VOIDED' ? 'inactive' : ''}>
                    <td><button className="link" onClick={() => setOpen(s)}>{s.receiptNo}</button></td>
                    <td>{formatDate(s.createdAt)}</td>
                    <td>{s.createdBy.name}</td>
                    <td>{s.customer?.name ?? '—'}</td>
                    <td>{s.payments.map((p) => methodLabel[p.method]).join(' + ')}</td>
                    <td className="num">{formatMoney(s.total, s.currency)}</td>
                    <td>
                      {s.status === 'VOIDED' ? (
                        <span className="badge badge-bad">Voided</span>
                      ) : refunded > 0 ? (
                        <span className="badge badge-warn">{fully ? 'Returned' : `Part returned (${formatMoney(s.refundedAmount, s.currency)})`}</span>
                      ) : (
                        <span className="badge badge-good">Completed</span>
                      )}
                    </td>
                    <td className="actions">
                      {manager && s.status === 'COMPLETED' && !fully && (
                        <button className="btn btn-ghost btn-sm" onClick={() => setReturning(s)}>Return</button>
                      )}
                      {manager && s.status === 'COMPLETED' && refunded === 0 && (
                        <button className="btn btn-ghost btn-sm" onClick={() => voidSale(s)}>Void</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {open && <Receipt sale={open} storeName={settings.data?.storeName ?? 'Hufan'} onClose={() => setOpen(null)} />}
      {returning && (
        <RefundModal
          sale={returning}
          onClose={() => setReturning(null)}
          onDone={() => {
            setReturning(null);
            sales.reload();
          }}
        />
      )}
    </>
  );
}

/** Pick the items coming back, how the money goes back, and whether they can be resold. */
function RefundModal({ sale, onClose, onDone }: { sale: Sale; onClose: () => void; onDone: () => void }) {
  const [qty, setQty] = useState<Record<string, number>>({});
  const [restock, setRestock] = useState<Record<string, boolean>>({});
  const [method, setMethod] = useState<PaymentMethod>(sale.payments[0]?.method === 'ACCOUNT' ? 'ACCOUNT' : 'CASH');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Refund | null>(null);
  const [busy, setBusy] = useState(false);

  const methods: PaymentMethod[] = ['CASH', 'MOBILE_MONEY', 'CARD', 'BANK_TRANSFER', ...(sale.customer ? (['STORE_CREDIT', 'ACCOUNT'] as const) : [])];
  const chosen = sale.items.filter((i) => (qty[i.id] ?? 0) > 0);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<Refund>(`/sales/${sale.id}/refunds`, {
        method: 'POST',
        body: {
          items: chosen.map((i) => ({ saleItemId: i.id, quantity: qty[i.id], restock: restock[i.id] ?? true })),
          method,
          reason: reason.trim(),
          ...(reference.trim() ? { reference: reference.trim() } : {}),
        },
      });
      setDone(r);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Modal title={`Credit note ${done.creditNoteNo}`} onClose={onDone}>
        <div className="receipt">
          <ReceiptPaper
            title="Credit note"
            number={done.creditNoteNo}
            footer={<span>Keep this credit note with your original receipt.</span>}
          >
            <section>
              <PaperRow label="Date" value={formatDate(done.createdAt)} />
              <PaperRow label="Original receipt" value={sale.receiptNo} />
              {sale.customer && <PaperRow label="Customer" value={sale.customer.name} />}
            </section>
            <section>
              {chosen.map((i) => (
                <PaperRow key={i.id} label={i.productName} value={`× ${qty[i.id]}`} />
              ))}
            </section>
            <section>
              <PaperRow label="Refunded by" value={methodLabel[done.method]} />
              <PaperRow label="VAT included" value={formatMoney(done.taxAmount, sale.currency)} />
            </section>
            <PaperRow grand label="Refund" value={formatMoney(done.amount, sale.currency)} />
            <p className="paper-note">Reason: {done.reason}</p>
          </ReceiptPaper>
          <div className="row no-print receipt-actions">
            <button className="btn btn-primary" onClick={printPaper}>Print</button>
            <button className="btn btn-ghost" onClick={onDone}>Done</button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Return items from ${sale.receiptNo}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <ErrorBanner error={error} />
        <table>
          <thead><tr><th>Item</th><th className="num">Can return</th><th>Qty</th><th>Back on shelf</th></tr></thead>
          <tbody>
            {sale.items.map((i) => {
              const left = i.quantity - (i.refundedQty ?? 0);
              return (
                <tr key={i.id}>
                  <td>{i.productName}<br /><small className="muted">{formatMoney(i.lineTotal, sale.currency)} for {i.quantity}</small></td>
                  <td className="num">{left}</td>
                  <td>
                    <input type="number" min={0} max={left} disabled={left === 0} value={qty[i.id] ?? 0} onChange={(e) => setQty({ ...qty, [i.id]: Math.max(0, Math.min(left, Number(e.target.value) || 0)) })} aria-label={`Return quantity of ${i.productName}`} />
                  </td>
                  <td>
                    <label className="check">
                      <input type="checkbox" checked={restock[i.id] ?? true} onChange={(e) => setRestock({ ...restock, [i.id]: e.target.checked })} />
                      {(restock[i.id] ?? true) ? 'Restock' : 'Damaged'}
                    </label>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="grid-2">
          <label>Refund by
            <select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
              {methods.map((m) => <option key={m} value={m}>{methodLabel[m]}</option>)}
            </select>
          </label>
          <label>Reference (optional)<input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="M-Pesa / bank ref." /></label>
        </div>
        <label>Reason<input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} placeholder="e.g. Faulty sensor" /></label>
        <p className="muted small">The refund value is worked out by the server, including each item's share of any discount. A cash refund comes out of your open till.</p>
        <button className="btn btn-primary" disabled={busy || chosen.length === 0 || reason.trim().length < 3}>
          {busy ? 'Processing…' : 'Issue credit note'}
        </button>
      </form>
    </Modal>
  );
}
