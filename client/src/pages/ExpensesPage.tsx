import { useState, type FormEvent } from 'react';
import { Empty, ErrorBanner, PageHeader, Spinner, Stat, useAsync } from '../components/ui';
import { api, qs } from '../lib/api';
import { formatDate, formatMoney } from '../lib/format';
import type { Expense } from '../lib/types';

interface ExpenseList {
  total: string;
  count: number;
  categories: string[];
  expenses: Expense[];
}

export function ExpensesPage() {
  const [category, setCategory] = useState('');
  const list = useAsync(() => api<ExpenseList>(`/expenses${qs({ category })}`), [category]);
  const [form, setForm] = useState({ category: 'Rent', amount: '', description: '', paidFromTill: false });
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
          category: form.category,
          amount: form.amount,
          paidFromTill: form.paidFromTill,
          ...(form.description.trim() ? { description: form.description.trim() } : {}),
        },
      });
      setForm({ ...form, amount: '', description: '' });
      list.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!confirm('Delete this expense?')) return;
    await api(`/expenses/${id}`, { method: 'DELETE' }).catch((err: Error) => alert(err.message));
    list.reload();
  };

  return (
    <>
      <PageHeader title="Expenses" subtitle="Rent, utilities, salaries and other running costs" />
      <div className="grid-2">
        <form className="card form" onSubmit={submit}>
          <h2>Record an expense</h2>
          <ErrorBanner error={error} />
          <label>Category
            <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              {(list.data?.categories ?? ['Rent', 'Other']).map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label>Amount (KES)
            <input inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
          </label>
          <label>Note (optional)<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          <label className="check">
            <input type="checkbox" checked={form.paidFromTill} onChange={(e) => setForm({ ...form, paidFromTill: e.target.checked })} />
            Paid with cash from my open till
          </label>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save expense'}</button>
        </form>
        <div className="stack">
          <Stat label="Total shown" value={formatMoney(list.data?.total ?? '0')} tone="accent" />
          <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
            <option value="">All categories</option>
            {list.data?.categories.map((c) => <option key={c}>{c}</option>)}
          </select>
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
            <thead><tr><th>Date</th><th>Category</th><th>Note</th><th>By</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>
              {list.data?.expenses.map((x) => (
                <tr key={x.id}>
                  <td>{formatDate(x.spentAt)}</td>
                  <td>{x.category}{x.paidFromTill && <span className="badge">till</span>}</td>
                  <td>{x.description ?? '—'}</td>
                  <td>{x.createdBy.name}</td>
                  <td className="num">{formatMoney(x.amount)}</td>
                  <td className="actions"><button className="btn btn-ghost btn-sm" onClick={() => remove(x.id)}>Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
