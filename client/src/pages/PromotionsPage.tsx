import { useState, type FormEvent } from 'react';
import { Empty, ErrorBanner, PageHeader, Spinner, useAsync } from '../components/ui';
import { api } from '../lib/api';
import { formatDay, formatMoney } from '../lib/format';
import type { Promotion } from '../lib/types';

const blank = { code: '', description: '', type: 'PERCENT' as 'PERCENT' | 'AMOUNT', value: '', minSpend: '', endsAt: '', usageLimit: '' };

export function PromotionsPage() {
  const list = useAsync(() => api<Promotion[]>('/promotions'), []);
  const [form, setForm] = useState(blank);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api('/promotions', {
        method: 'POST',
        body: {
          code: form.code.trim(),
          type: form.type,
          value: form.value,
          ...(form.description.trim() ? { description: form.description.trim() } : {}),
          ...(form.minSpend ? { minSpend: form.minSpend } : {}),
          ...(form.endsAt ? { endsAt: new Date(`${form.endsAt}T23:59:59`).toISOString() } : {}),
          ...(form.usageLimit ? { usageLimit: Number(form.usageLimit) } : {}),
        },
      });
      setForm(blank);
      list.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const toggle = async (p: Promotion) => {
    await api(`/promotions/${p.id}`, { method: 'PATCH', body: { isActive: !p.isActive } }).catch((e: Error) => alert(e.message));
    list.reload();
  };

  return (
    <>
      <PageHeader title="Promotions" subtitle="Promo codes the till can apply on top of manual discounts" />
      <div className="grid-2">
        <form className="card form" onSubmit={submit}>
          <h2>New promo code</h2>
          <ErrorBanner error={error} />
          <div className="grid-2">
            <label>Code<input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} required pattern="[A-Za-z0-9_\-]{3,30}" placeholder="ROBOWEEK" /></label>
            <label>Type
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as 'PERCENT' | 'AMOUNT' })}>
                <option value="PERCENT">Percent off</option>
                <option value="AMOUNT">KES off</option>
              </select>
            </label>
          </div>
          <div className="grid-2">
            <label>{form.type === 'PERCENT' ? 'Percent' : 'Amount (KES)'}<input inputMode="decimal" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} required /></label>
            <label>Minimum spend (optional)<input inputMode="decimal" value={form.minSpend} onChange={(e) => setForm({ ...form, minSpend: e.target.value })} /></label>
          </div>
          <div className="grid-2">
            <label>Ends on (optional)<input type="date" value={form.endsAt} onChange={(e) => setForm({ ...form, endsAt: e.target.value })} /></label>
            <label>Max uses (optional)<input type="number" min={1} value={form.usageLimit} onChange={(e) => setForm({ ...form, usageLimit: e.target.value })} /></label>
          </div>
          <label>Description (optional)<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          <button className="btn btn-primary">Create</button>
        </form>
        <div className="card">
          <h2>How it works</h2>
          <p className="muted">The cashier types the code at checkout. The server checks it is active, in date, within its use limit and above the minimum spend, then takes the discount off before VAT is worked out. Each use is counted safely even if two tills use the last one at once.</p>
          <p className="muted">Manual discounts are limited by role: cashiers 10%, managers 50%. Larger ones need the owner, and every discount is in the audit trail.</p>
        </div>
      </div>
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? <Spinner /> : list.data?.length === 0 ? <Empty title="No promo codes yet" /> : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Code</th><th>Discount</th><th>Min spend</th><th>Ends</th><th className="num">Used</th><th>Status</th><th /></tr></thead>
            <tbody>
              {list.data?.map((p) => (
                <tr key={p.id} className={p.isActive ? '' : 'inactive'}>
                  <td><strong>{p.code}</strong>{p.description && <><br /><small className="muted">{p.description}</small></>}</td>
                  <td>{p.type === 'PERCENT' ? `${Number(p.value)}%` : formatMoney(p.value)}</td>
                  <td>{Number(p.minSpend) ? formatMoney(p.minSpend) : '—'}</td>
                  <td>{p.endsAt ? formatDay(p.endsAt) : '—'}</td>
                  <td className="num">{p.usedCount}{p.usageLimit ? ` / ${p.usageLimit}` : ''}</td>
                  <td><span className={`badge ${p.isActive ? 'badge-good' : ''}`}>{p.isActive ? 'Active' : 'Off'}</span></td>
                  <td className="actions"><button className="btn btn-ghost btn-sm" onClick={() => toggle(p)}>{p.isActive ? 'Turn off' : 'Turn on'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
