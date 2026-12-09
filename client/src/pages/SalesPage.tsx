import { useState } from 'react';
import { Empty, ErrorBanner, PageHeader, Spinner, useAsync } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { api, qs } from '../lib/api';
import { formatDate, formatMoney, methodLabel } from '../lib/format';
import type { Sale, Settings } from '../lib/types';
import { Receipt } from './PosPage';

export function SalesPage() {
  const { hasRole } = useAuth();
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [open, setOpen] = useState<Sale | null>(null);
  const settings = useAsync(() => api<Settings>('/settings'), []);
  const sales = useAsync(() => api<Sale[]>(`/sales${qs({ status, from: from ? `${from}T00:00:00` : undefined })}`), [status, from]);

  const voidSale = async (sale: Sale) => {
    const reason = prompt(`Why are you voiding ${sale.receiptNo}? Stock will be returned.`);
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
      <PageHeader title="Sales history" subtitle={hasRole('CASHIER') ? 'Your sales' : 'All sales'} />
      <div className="row filters">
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
        <Empty title="No sales yet" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Receipt</th><th>Date</th><th>Cashier</th><th>Paid by</th><th className="num">Total</th><th>Status</th><th /></tr></thead>
            <tbody>
              {sales.data?.map((s) => (
                <tr key={s.id} className={s.status === 'VOIDED' ? 'inactive' : ''}>
                  <td><button className="link" onClick={() => setOpen(s)}>{s.receiptNo}</button></td>
                  <td>{formatDate(s.createdAt)}</td>
                  <td>{s.createdBy.name}</td>
                  <td>{s.payments.map((p) => methodLabel[p.method]).join(' + ')}</td>
                  <td className="num">{formatMoney(s.total, s.currency)}</td>
                  <td><span className={`badge ${s.status === 'VOIDED' ? 'badge-bad' : 'badge-good'}`}>{s.status === 'VOIDED' ? 'Voided' : 'Completed'}</span></td>
                  <td className="actions">
                    {hasRole('OWNER', 'MANAGER') && s.status === 'COMPLETED' && (
                      <button className="btn btn-ghost btn-sm" onClick={() => voidSale(s)}>Void</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <Receipt sale={open} storeName={settings.data?.storeName ?? 'Hufan'} onClose={() => setOpen(null)} />}
    </>
  );
}
