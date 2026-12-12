import { useState, type FormEvent } from 'react';
import { Empty, ErrorBanner, Modal, PageHeader, Spinner, Stat, useAsync } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { api, qs } from '../lib/api';
import { channelLabel, formatDate, formatDay, formatMoney, fromCents, methodLabel, toCents } from '../lib/format';
import type { Customer, CustomerProfile, MoneyChannel } from '../lib/types';

export function CustomersPage() {
  const { hasRole } = useAuth();
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const list = useAsync(() => api<Customer[]>(`/customers${qs({ search: search.trim() })}`), [search]);
  const owed = (list.data ?? []).reduce((s, c) => s + toCents(c.balance), 0);
  const credit = (list.data ?? []).reduce((s, c) => s + toCents(c.storeCredit), 0);

  return (
    <>
      <PageHeader
        title="Customers"
        subtitle="Loyalty, store credit and business accounts"
        actions={<button className="btn btn-primary" onClick={() => setAdding(true)}>Add customer</button>}
      />
      {hasRole('OWNER', 'MANAGER') && (
        <div className="stats">
          <Stat label="Customers shown" value={String(list.data?.length ?? 0)} />
          <Stat label="Owed to us (receivables)" value={formatMoney(fromCents(owed))} tone="accent" />
          <Stat label="Store credit we owe" value={formatMoney(fromCents(credit))} />
        </div>
      )}
      <div className="row filters">
        <input type="search" placeholder="Search name or phone…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? (
        <Spinner />
      ) : list.data?.length === 0 ? (
        <Empty title="No customers yet">Add customers at the till or here to track loyalty and credit.</Empty>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Customer</th><th>Type</th><th className="num">Points</th><th className="num">Store credit</th><th className="num">Owes</th><th className="num">Credit limit</th></tr></thead>
            <tbody>
              {list.data?.map((c) => (
                <tr key={c.id}>
                  <td><button className="link" onClick={() => setOpen(c.id)}>{c.name}</button><br /><small className="muted">{c.phone ?? ''}{c.kraPin ? ` · PIN ${c.kraPin}` : ''}</small></td>
                  <td>{c.type === 'BUSINESS' ? <span className="badge">Business</span> : 'Retail'}</td>
                  <td className="num">{c.loyaltyPoints}</td>
                  <td className="num">{formatMoney(c.storeCredit)}</td>
                  <td className={`num ${toCents(c.balance) > 0 ? 'text-bad' : ''}`}>{formatMoney(c.balance)}</td>
                  <td className="num">{toCents(c.creditLimit) > 0 ? formatMoney(c.creditLimit) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <CustomerForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); list.reload(); }} />}
      {open && <CustomerModal id={open} onClose={() => { setOpen(null); list.reload(); }} />}
    </>
  );
}

function CustomerForm({ customer, onClose, onSaved }: { customer?: Customer; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: customer?.name ?? '',
    phone: customer?.phone ?? '',
    email: customer?.email ?? '',
    type: customer?.type ?? 'RETAIL',
    kraPin: customer?.kraPin ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const body = {
      name: form.name.trim(),
      type: form.type,
      ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
      ...(form.email.trim() ? { email: form.email.trim() } : {}),
      ...(form.kraPin.trim() ? { kraPin: form.kraPin.trim() } : {}),
    };
    try {
      if (customer) await api(`/customers/${customer.id}`, { method: 'PATCH', body });
      else await api('/customers', { method: 'POST', body });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Modal title={customer ? `Edit ${customer.name}` : 'Add customer'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <ErrorBanner error={error} />
        <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} /></label>
        <div className="grid-2">
          <label>Phone<input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+2547…" /></label>
          <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
        </div>
        <div className="grid-2">
          <label>Type
            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as 'RETAIL' | 'BUSINESS' })}>
              <option value="RETAIL">Retail</option>
              <option value="BUSINESS">Business (B2B)</option>
            </select>
          </label>
          <label>KRA PIN (optional)<input value={form.kraPin} onChange={(e) => setForm({ ...form, kraPin: e.target.value.toUpperCase() })} placeholder="P051234567X" /></label>
        </div>
        <button className="btn btn-primary">Save</button>
      </form>
    </Modal>
  );
}

function CustomerModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { hasRole } = useAuth();
  const manager = hasRole('OWNER', 'MANAGER');
  const p = useAsync(() => api<CustomerProfile>(`/customers/${id}`), [id]);
  const [editing, setEditing] = useState(false);
  const [limit, setLimit] = useState('');
  const [pay, setPay] = useState({ amount: '', method: 'MOBILE_MONEY' as MoneyChannel, reference: '' });
  const [points, setPoints] = useState('');
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      p.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const c = p.data;
  return (
    <Modal title={c ? c.name : 'Customer'} onClose={onClose}>
      <ErrorBanner error={error ?? p.error} />
      {!c ? (
        <Spinner />
      ) : (
        <div className="stack">
          <p className="muted small">
            {c.type === 'BUSINESS' ? 'Business' : 'Retail'}{c.phone ? ` · ${c.phone}` : ''}{c.email ? ` · ${c.email}` : ''}{c.kraPin ? ` · PIN ${c.kraPin}` : ''}
            {manager && <> · <button className="link" onClick={() => setEditing(true)}>Edit</button></>}
          </p>
          <div className="stats">
            <Stat label="Lifetime value" value={formatMoney(c.stats.lifetimeValue)} tone="accent" />
            <Stat label="Visits" value={String(c.stats.visits)} />
            <Stat label="Average basket" value={formatMoney(c.stats.averageBasket)} />
            <Stat label="Loyalty points" value={`${c.loyaltyPoints} (${formatMoney(c.pointsValue)})`} />
            <Stat label="Store credit" value={formatMoney(c.storeCredit)} />
            <Stat label="Owes / limit" value={`${formatMoney(c.balance)} / ${formatMoney(c.creditLimit)}`} tone={toCents(c.balance) > 0 ? 'bad' : undefined} />
          </div>

          <div className="grid-2">
            {manager && (
              <form className="form" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/customers/${id}/payments`, { method: 'POST', body: { amount: pay.amount, method: pay.method, ...(pay.reference.trim() ? { reference: pay.reference.trim() } : {}) } })).then(() => setPay({ ...pay, amount: '', reference: '' })); }}>
                <h3>Receive account payment</h3>
                <div className="row">
                  <input inputMode="decimal" placeholder="Amount" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} required />
                  <select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value as MoneyChannel })}>
                    {(['MOBILE_MONEY', 'BANK', 'CASH'] as const).map((m) => <option key={m} value={m}>{channelLabel[m]}</option>)}
                  </select>
                </div>
                <input placeholder="Reference (optional)" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} />
                <button className="btn btn-ghost" disabled={toCents(c.balance) === 0}>Record payment</button>
              </form>
            )}
            <div className="stack">
              {manager && (
                <form className="form" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/customers/${id}/credit-limit`, { method: 'PATCH', body: { creditLimit: limit } })).then(() => setLimit('')); }}>
                  <h3>Credit limit</h3>
                  <div className="row">
                    <input inputMode="decimal" placeholder={c.creditLimit} value={limit} onChange={(e) => setLimit(e.target.value)} required />
                    <button className="btn btn-ghost">Set</button>
                  </div>
                  <small className="muted">Available: {formatMoney(c.availableCredit)}</small>
                </form>
              )}
              <form className="form" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/customers/${id}/redeem`, { method: 'POST', body: { points: Number(points) } })).then(() => setPoints('')); }}>
                <h3>Redeem points to store credit</h3>
                <div className="row">
                  <input type="number" min={1} max={c.loyaltyPoints} placeholder="Points" value={points} onChange={(e) => setPoints(e.target.value)} required />
                  <button className="btn btn-ghost" disabled={c.loyaltyPoints === 0}>Redeem</button>
                </div>
              </form>
            </div>
          </div>

          {c.favourites.length > 0 && (
            <p className="small"><strong>Favourites:</strong> {c.favourites.map((f) => `${f.name} (${f.quantity})`).join(', ')}</p>
          )}
          <h3>Recent purchases</h3>
          {c.sales.length === 0 ? (
            <Empty title="No purchases yet" />
          ) : (
            <table>
              <thead><tr><th>Receipt</th><th>Date</th><th>Status</th><th className="num">Total</th></tr></thead>
              <tbody>
                {c.sales.slice(0, 10).map((s) => (
                  <tr key={s.id} className={s.status === 'VOIDED' ? 'inactive' : ''}>
                    <td>{s.receiptNo}</td><td>{formatDate(s.createdAt)}</td>
                    <td>{s.status === 'VOIDED' ? 'Voided' : toCents(s.refundedAmount) > 0 ? 'Part returned' : 'Completed'}</td>
                    <td className="num">{formatMoney(s.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {(c.payments.length > 0 || c.refunds.length > 0) && (
            <>
              <h3>Payments and credit notes</h3>
              <ul className="list">
                {c.payments.map((x) => <li key={x.id}><span>Payment · {channelLabel[x.method]}{x.reference ? ` · ${x.reference}` : ''} · {formatDay(x.createdAt)}</span><span className="num text-good">{formatMoney(x.amount)}</span></li>)}
                {c.refunds.map((r) => <li key={r.creditNoteNo}><span>{r.creditNoteNo} · {methodLabel[r.method]} · {formatDay(r.createdAt)}</span><span className="num">{formatMoney(r.amount)}</span></li>)}
              </ul>
            </>
          )}
        </div>
      )}
      {editing && c && <CustomerForm customer={c} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); p.reload(); }} />}
    </Modal>
  );
}
