import { useState, type FormEvent } from 'react';
import { ErrorBanner, PageHeader, Spinner, useAsync } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { api } from '../lib/api';
import { roleLabel } from '../lib/format';
import type { Role, User } from '../lib/types';

export function UsersPage() {
  const { user: me } = useAuth();
  const users = useAsync(() => api<User[]>('/users'), []);
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'CASHIER' as Role });
  const [error, setError] = useState<string | null>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api('/users', { method: 'POST', body: form });
      setForm({ name: '', email: '', password: '', role: 'CASHIER' });
      users.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const update = async (id: string, body: Partial<User>) => {
    try {
      await api(`/users/${id}`, { method: 'PATCH', body });
      users.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <>
      <PageHeader title="Staff" subtitle="Only the owner can add staff and change roles" />
      <ErrorBanner error={error ?? users.error} />
      <div className="grid-2">
        <form className="card form" onSubmit={create}>
          <h2>Add a staff member</h2>
          <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} /></label>
          <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
          <label>Temporary password<input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={8} autoComplete="new-password" /></label>
          <label>Role
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              <option value="CASHIER">Cashier</option>
              <option value="MANAGER">Manager</option>
              <option value="OWNER">Owner</option>
            </select>
          </label>
          <button className="btn btn-primary">Add</button>
        </form>
        <section className="card">
          {users.loading && !users.data ? <Spinner /> : (
            <ul className="list">
              {users.data?.map((u) => (
                <li key={u.id}>
                  <span><strong>{u.name}</strong><br /><small className="muted">{u.email}</small></span>
                  {u.id === me?.id ? (
                    <span className="badge">{roleLabel[u.role]} (you)</span>
                  ) : (
                    <span className="row">
                      <select value={u.role} onChange={(e) => update(u.id, { role: e.target.value as Role })} aria-label={`Role of ${u.name}`}>
                        <option value="CASHIER">Cashier</option>
                        <option value="MANAGER">Manager</option>
                        <option value="OWNER">Owner</option>
                      </select>
                      <button className="btn btn-ghost btn-sm" onClick={() => update(u.id, { isActive: !u.isActive })}>
                        {u.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
