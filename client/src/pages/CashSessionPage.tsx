import { useState, type FormEvent } from 'react';
import { Empty, ErrorBanner, Modal, PageHeader, Spinner, Stat, useAsync } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { formatDate, formatMoney, methodLabel, toCents } from '../lib/format';
import type { CashSession, PaymentMethod } from '../lib/types';

interface Current {
  session: (CashSession & { movements: { id: string; type: 'DROP' | 'PAY_IN'; amount: string; reason: string; createdAt: string }[] }) | null;
  cashReceived?: string;
  changeGiven?: string;
  tillExpenses?: string;
  cashRefunds?: string;
  payIns?: string;
  drops?: string;
  salesCount?: number;
  expectedCash?: string;
}

interface ZReport {
  title: string;
  disclaimer: string;
  session: { status: string; openedBy: string; openedAt: string; closedBy: string | null; closedAt: string | null; notes: string | null };
  sales: Record<string, string | number>;
  tenders: { method: PaymentMethod; count: number; amount: string; refunds: string; net: string }[];
  cash: Record<string, string | null>;
  expenses: { category: string; amount: string; description: string | null }[];
  topItems: { name: string; quantity: number; total: string }[];
  printedAt: string;
}

export function CashSessionPage() {
  const { hasRole } = useAuth();
  const current = useAsync(() => api<Current>('/cash-sessions/current'), []);
  const history = useAsync(() => (hasRole('OWNER', 'MANAGER') ? api<CashSession[]>('/cash-sessions') : Promise.resolve([])), []);
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [move, setMove] = useState({ type: 'DROP' as 'DROP' | 'PAY_IN', amount: '', reason: '' });
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<CashSession | null>(null);
  const [zFor, setZFor] = useState<string | null>(null);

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

  const recordMove = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api('/cash-sessions/current/movements', { method: 'POST', body: { ...move, reason: move.reason.trim() } });
      setMove({ ...move, amount: '', reason: '' });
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
  const d = current.data;

  return (
    <>
      <PageHeader title="Cash session" subtitle="Open your till with a float, record drops, and count it at close" />
      <ErrorBanner error={error ?? current.error} />
      {closed && (
        <div className={`banner ${toCents(closed.variance ?? '0') === 0 ? 'banner-good' : 'banner-warn'}`}>
          <span>
            Session closed. Expected {formatMoney(closed.expectedCash ?? '0')}, counted {formatMoney(closed.countedCash ?? '0')}, variance{' '}
            <strong>{formatMoney(closed.variance ?? '0')}</strong>
            {toCents(closed.variance ?? '0') < 0 ? ' (short)' : toCents(closed.variance ?? '0') > 0 ? ' (over)' : ''}.
          </span>
          <button className="btn btn-ghost btn-sm" onClick={() => setZFor(closed.id)}>Z-report</button>
        </div>
      )}
      {s ? (
        <>
          <div className="stats">
            <Stat label="Opened" value={formatDate(s.openedAt)} />
            <Stat label="Opening float" value={formatMoney(s.openingFloat)} />
            <Stat label="Cash received" value={formatMoney(d?.cashReceived ?? '0')} />
            <Stat label="Change given" value={formatMoney(d?.changeGiven ?? '0')} />
            <Stat label="Cash refunds" value={formatMoney(d?.cashRefunds ?? '0')} />
            <Stat label="Petty cash paid" value={formatMoney(d?.tillExpenses ?? '0')} />
            <Stat label="Drops to bank" value={formatMoney(d?.drops ?? '0')} />
            <Stat label="Pay-ins" value={formatMoney(d?.payIns ?? '0')} />
            <Stat label="Expected in drawer" value={formatMoney(d?.expectedCash ?? '0')} tone="accent" />
          </div>
          <div className="grid-2">
            <form className="card form" onSubmit={recordMove}>
              <h2>Cash drop or pay-in</h2>
              <div className="grid-2">
                <label>Type
                  <select value={move.type} onChange={(e) => setMove({ ...move, type: e.target.value as 'DROP' | 'PAY_IN' })}>
                    <option value="DROP">Drop: till to bank / safe</option>
                    <option value="PAY_IN">Pay-in: cash added to till</option>
                  </select>
                </label>
                <label>Amount (KES)
                  <input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={move.amount} onChange={(e) => setMove({ ...move, amount: e.target.value })} required />
                </label>
              </div>
              <label>Reason<input value={move.reason} onChange={(e) => setMove({ ...move, reason: e.target.value })} required minLength={3} placeholder="e.g. Midday bank deposit" /></label>
              <button className="btn btn-ghost">Record</button>
              {s.movements.length > 0 && (
                <ul className="list">
                  {s.movements.map((m) => (
                    <li key={m.id}><span>{m.type === 'DROP' ? 'Drop' : 'Pay-in'} · {m.reason}</span><span className="num">{formatMoney(m.amount)}</span></li>
                  ))}
                </ul>
              )}
            </form>
            <form className="card form" onSubmit={close}>
              <h2>Close session</h2>
              <label>Cash counted in the drawer (KES)
                <input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={amount} onChange={(e) => setAmount(e.target.value)} required />
              </label>
              <label>Notes (optional)<input value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
              <div className="row">
                <button className="btn btn-primary">Close and record count</button>
                <button type="button" className="btn btn-ghost" onClick={() => setZFor(s.id)}>X-report (so far)</button>
              </div>
              <p className="muted small">Any shortage or overage is posted to the Cash Over/Short account.</p>
            </form>
          </div>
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
                <thead><tr><th>Cashier</th><th>Opened</th><th>Closed</th><th className="num">Sales</th><th className="num">Expected</th><th className="num">Counted</th><th className="num">Variance</th><th /></tr></thead>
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
                      <td className="actions"><button className="btn btn-ghost btn-sm" onClick={() => setZFor(h.id)}>{h.status === 'CLOSED' ? 'Z-report' : 'X-report'}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {zFor && <ZReportModal id={zFor} onClose={() => setZFor(null)} />}
    </>
  );
}

const SALES_LABELS: [string, string, boolean][] = [
  ['count', 'Sales', false],
  ['grossBeforeDiscount', 'Gross before discounts', true],
  ['discounts', 'Discounts', true],
  ['grossSales', 'Sales incl. VAT', true],
  ['vat', 'VAT', true],
  ['netSales', 'Net sales', true],
  ['voidedCount', 'Voided sales', false],
  ['voidedTotal', 'Voided value', true],
  ['refundsCount', 'Returns', false],
  ['refundsTotal', 'Returns value', true],
  ['netAfterRefunds', 'Takings after returns', true],
  ['vatAfterRefunds', 'VAT after returns', true],
];

const CASH_LABELS: [string, string][] = [
  ['openingFloat', 'Opening float'],
  ['cashSales', 'Cash sales (net of change)'],
  ['cashRefunds', 'Cash refunds'],
  ['pettyCash', 'Petty cash paid out'],
  ['payIns', 'Pay-ins'],
  ['drops', 'Drops'],
  ['expectedCash', 'Expected cash'],
  ['countedCash', 'Counted cash'],
  ['variance', 'Variance'],
];

function ZReportModal({ id, onClose }: { id: string; onClose: () => void }) {
  const z = useAsync(() => api<ZReport>(`/cash-sessions/${id}/z-report`), [id]);
  const r = z.data;
  return (
    <Modal title={r ? (r.session.status === 'CLOSED' ? r.title : r.title.replace('Z-Report', 'X-Report')) : 'Report'} onClose={onClose}>
      <ErrorBanner error={z.error} onRetry={z.reload} />
      {!r ? (
        <Spinner />
      ) : (
        <div className="receipt zreport">
          <p className="center">
            <strong>{r.session.status === 'CLOSED' ? 'END OF SHIFT · Z-REPORT' : 'SHIFT SO FAR · X-REPORT'}</strong>
            <br />
            <small className="muted">
              {r.session.openedBy} · {formatDate(r.session.openedAt)}
              {r.session.closedAt && ` → ${formatDate(r.session.closedAt)}`}
            </small>
          </p>
          <h3>Sales</h3>
          <dl className="kv">
            {SALES_LABELS.map(([k, label, isMoney]) => (
              <FragmentRow key={k} label={label} value={isMoney ? formatMoney(String(r.sales[k])) : String(r.sales[k])} />
            ))}
          </dl>
          <h3>Tenders</h3>
          <table>
            <thead><tr><th>Method</th><th className="num">#</th><th className="num">Taken</th><th className="num">Refunded</th><th className="num">Net</th></tr></thead>
            <tbody>
              {r.tenders.filter((t) => t.count > 0 || toCents(t.refunds) > 0).map((t) => (
                <tr key={t.method}><td>{methodLabel[t.method]}</td><td className="num">{t.count}</td><td className="num">{formatMoney(t.amount)}</td><td className="num">{formatMoney(t.refunds)}</td><td className="num">{formatMoney(t.net)}</td></tr>
              ))}
            </tbody>
          </table>
          <h3>Cash drawer</h3>
          <dl className="kv">
            {CASH_LABELS.map(([k, label]) => (
              <FragmentRow key={k} label={label} value={r.cash[k] === null ? '—' : formatMoney(r.cash[k] as string)} />
            ))}
          </dl>
          {r.topItems.length > 0 && (
            <>
              <h3>Top items</h3>
              <table><tbody>{r.topItems.map((i) => <tr key={i.name}><td>{i.quantity} × {i.name}</td><td className="num">{formatMoney(i.total)}</td></tr>)}</tbody></table>
            </>
          )}
          {r.session.notes && <p className="small">Notes: {r.session.notes}</p>}
          <p className="center muted small">{r.disclaimer}<br />Printed {formatDate(r.printedAt)}</p>
          <div className="row no-print">
            <button className="btn btn-primary" onClick={() => window.print()}>Print</button>
            <button className="btn btn-ghost" onClick={onClose}>Close</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function FragmentRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}
