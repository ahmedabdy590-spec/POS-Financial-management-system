import { useState, type FormEvent } from 'react';
import { Empty, ErrorBanner, PageHeader, Spinner, Stat, useAsync } from '../components/ui';
import { api, qs } from '../lib/api';
import { channelLabel, formatDate, formatMoney } from '../lib/format';
import type { Expense, MoneyChannel } from '../lib/types';

interface ExpenseList {
  total: string;
  count: number;
  accounts: { code: string; name: string }[];
  expenses: Expense[];
}

export function ExpensesPage() {
  const [category, setCategory] = useState('');
  const list = useAsync(() => api<ExpenseList>(`/expenses${qs({ category })}`), [category]);
  const [form, setForm] = useState({ accountCode: '6000', amount: '', description: '', paidWith: 'CASH' as MoneyChannel, reference: '', paidFromTill: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/expenses', {
        method: 'POST',
        body: {
          accountCode: form.accountCode,
          amount: form.amount,
          paidFromTill: form.paidFromTill,
          ...(form.paidFromTill ? {} : { paidWith: form.paidWith }),
          ...(form.reference.trim() ? { reference: form.reference.trim() } : {}),
          ...(form.description.trim() ? { description: form.description.trim() } : {}),
        },
      });
      setForm({ ...form, amount: '', description: '', reference: '' });
      list.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const voidExpense = async (x: Expense) => {
    const reason = prompt(`Why are you voiding this ${x.category} expense? A reversing entry is posted; the record stays.`);
    if (!reason || reason.trim().length < 3) return;
    await api(`/expenses/${x.id}/void`, { method: 'POST', body: { reason: reason.trim() } }).catch((err: Error) => alert(err.message));
    list.reload();
  };

  return (
    <>
      <PageHeader title="Expenses" subtitle="Running costs, posted to the general ledger by account" />
      <div className="grid-2">
        <form className="card form" onSubmit={submit}>
          <h2>Record an expense</h2>
          <ErrorBanner error={error} />
          <label>Expense account
            <select value={form.accountCode} onChange={(e) => setForm({ ...form, accountCode: e.target.value })}>
              {(list.data?.accounts ?? []).map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}
            </select>
          </label>
          <div className="grid-2">
            <label>Amount (KES)
              <input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
            </label>
            <label>Paid with
              <select value={form.paidFromTill ? 'CASH' : form.paidWith} disabled={form.paidFromTill} onChange={(e) => setForm({ ...form, paidWith: e.target.value as MoneyChannel })}>
                {(['CASH', 'MOBILE_MONEY', 'BANK'] as const).map((c) => <option key={c} value={c}>{channelLabel[c]}</option>)}
              </select>
            </label>
          </div>
          <div className="grid-2">
            <label>Reference (optional)<input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder="Receipt / M-Pesa code" /></label>
            <label>Note (optional)<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          </div>
          <label className="check">
            <input type="checkbox" checked={form.paidFromTill} onChange={(e) => setForm({ ...form, paidFromTill: e.target.checked })} />
            Petty cash from my open till
          </label>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save expense'}</button>
        </form>
        <div className="stack">
          <Stat label="Total shown (excl. voided)" value={formatMoney(list.data?.total ?? '0')} tone="accent" />
          <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by account">
            <option value="">All accounts</option>
            {list.data?.accounts.map((a) => <option key={a.code} value={a.name}>{a.name}</option>)}
          </select>
          <p className="muted small">Expenses are never edited or deleted. A mistake is voided, which posts a reversing journal and keeps the history.</p>
        </div>
      </div>
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? (
        <Spinner />
      ) : list.data?.expenses.length === 0 ? (
        <Empty title="No expenses recorded" />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Account</th><th>Paid with</th><th>Note</th><th>By</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>
              {list.data?.expenses.map((x) => (
                <tr key={x.id} className={x.voidedAt ? 'inactive' : ''}>
                  <td>{formatDate(x.spentAt)}</td>
                  <td>{x.account ? `${x.account.code} · ` : ''}{x.category}{x.paidFromTill && <span className="badge">till</span>}</td>
                  <td>{channelLabel[x.paidWith]}{x.reference ? ` · ${x.reference}` : ''}</td>
                  <td>{x.voidedAt ? <span className="badge badge-bad">Voided: {x.voidReason}</span> : (x.description ?? '—')}</td>
                  <td>{x.createdBy.name}</td>
                  <td className="num">{formatMoney(x.amount)}</td>
                  <td className="actions">{!x.voidedAt && <button className="btn btn-ghost btn-sm" onClick={() => voidExpense(x)}>Void</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
