import { useState, type FormEvent } from 'react';
import { Empty, ErrorBanner, PageHeader, Spinner, Stat, useAsync } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { formatDate, formatMoney, toCents } from '../lib/format';
import type { CashSession } from '../lib/types';

interface Current {
  session: CashSession | null;
  cashReceived?: string;
  changeGiven?: string;
  tillExpenses?: string;
  salesCount?: number;
  expectedCash?: string;
}

export function CashSessionPage() {
  const { hasRole } = useAuth();
  const current = useAsync(() => api<Current>('/cash-sessions/current'), []);
  const history = useAsync(() => (hasRole('OWNER', 'MANAGER') ? api<CashSession[]>('/cash-sessions') : Promise.resolve([])), []);
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<CashSession | null>(null);

  const open = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api('/cash-sessions/open', { method: 'POST', body: { openingFloat: amount } });
      setAmount('');
      setClosed(null);
      current.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const close = async (e: FormEvent) => {
    e.preventDefault();
    if (!current.data?.session) return;
    setError(null);
    try {
      const res = await api<CashSession>(`/cash-sessions/${current.data.session.id}/close`, {
        method: 'POST',
        body: { countedCash: amount, ...(notes.trim() ? { notes: notes.trim() } : {}) },
      });
      setClosed(res);
      setAmount('');
      setNotes('');
      current.reload();
      history.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (current.loading && !current.data) return <Spinner />;
  const s = current.data?.session;

  return (
    <>
      <PageHeader title="Cash session" subtitle="Open your till with a float, and count it when you close" />
      <ErrorBanner error={error ?? current.error} />
      {closed && (
        <div className={`banner ${toCents(closed.variance ?? '0') === 0 ? 'banner-good' : 'banner-warn'}`}>
          Session closed. Expected {formatMoney(closed.expectedCash ?? '0')}, counted {formatMoney(closed.countedCash ?? '0')}, variance{' '}
          <strong>{formatMoney(closed.variance ?? '0')}</strong>
          {toCents(closed.variance ?? '0') < 0 ? ' (short)' : toCents(closed.variance ?? '0') > 0 ? ' (over)' : ''}.
        </div>
      )}
      {s ? (
        <>
          <div className="stats">
            <Stat label="Opened" value={formatDate(s.openedAt)} />
            <Stat label="Opening float" value={formatMoney(s.openingFloat)} />
            <Stat label="Cash received" value={formatMoney(current.data?.cashReceived ?? '0')} />
            <Stat label="Change given" value={formatMoney(current.data?.changeGiven ?? '0')} />
            <Stat label="Paid out (expenses)" value={formatMoney(current.data?.tillExpenses ?? '0')} />
            <Stat label="Expected in drawer" value={formatMoney(current.data?.expectedCash ?? '0')} tone="accent" />
          </div>
          <form className="card form narrow" onSubmit={close}>
            <h2>Close session</h2>
            <label>Cash counted in the drawer (KES)
              <input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={amount} onChange={(e) => setAmount(e.target.value)} required />
            </label>
            <label>Notes (optional)<input value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
            <button className="btn btn-primary">Close and record count</button>
          </form>
        </>
      ) : (
        <form className="card form narrow" onSubmit={open}>
          <h2>Open a session</h2>
          <label>Opening float (KES)
            <input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={amount} onChange={(e) => setAmount(e.target.value)} required placeholder="e.g. 2000" />
          </label>
          <button className="btn btn-primary">Open till</button>
        </form>
      )}

      {hasRole('OWNER', 'MANAGER') && (
        <section className="card">
          <h2>All sessions</h2>
          {history.data?.length === 0 ? (
            <Empty title="No sessions yet" />
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Cashier</th><th>Opened</th><th>Closed</th><th className="num">Sales</th><th className="num">Expected</th><th className="num">Counted</th><th className="num">Variance</th></tr></thead>
                <tbody>
                  {history.data?.map((h) => (
                    <tr key={h.id}>
                      <td>{h.openedBy?.name}</td>
                      <td>{formatDate(h.openedAt)}</td>
                      <td>{h.closedAt ? formatDate(h.closedAt) : <span className="badge badge-good">Open</span>}</td>
                      <td className="num">{h._count?.sales ?? 0}</td>
                      <td className="num">{h.expectedCash ? formatMoney(h.expectedCash) : '—'}</td>
                      <td className="num">{h.countedCash ? formatMoney(h.countedCash) : '—'}</td>
                      <td className={`num ${h.variance && toCents(h.variance) < 0 ? 'text-bad' : ''}`}>{h.variance ? formatMoney(h.variance) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}
