import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Brand } from '../components/Layout';
import { ErrorBanner } from '../components/ui';
import { useAuth } from '../context/AuthContext';

export function LoginPage({ mode = 'login' }: { mode?: 'login' | 'register' }) {
  const { login, register, status } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status === 'signedIn') return <Navigate to="/" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') await login(form.email, form.password);
      else await register(form.name, form.email, form.password);
      navigate((location.state as { from?: string } | null)?.from ?? '/', { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value });

  return (
    <div className="auth-page">
      <div className="auth-glow" aria-hidden />
      <form className="card auth-card" onSubmit={submit}>
        <Brand />
        <h1>{mode === 'login' ? 'Sign in to your till' : 'Create a cashier account'}</h1>
        <p className="muted">
          {mode === 'login'
            ? 'Point of sale and finance for Hufan AI & Robotics.'
            : 'New accounts start as Cashier. The owner can change roles later.'}
        </p>
        <ErrorBanner error={error} />
        {mode === 'register' && (
          <label>
            Full name
            <input value={form.name} onChange={set('name')} required minLength={2} autoComplete="name" />
          </label>
        )}
        <label>
          Email
          <input type="email" value={form.email} onChange={set('email')} required autoComplete="email" />
        </label>
        <label>
          Password
          <input
            type="password"
            value={form.password}
            onChange={set('password')}
            required
            minLength={mode === 'register' ? 8 : 1}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          />
        </label>
        <button className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
        <p className="muted center">
          {mode === 'login' ? (
            <>
              New cashier? <Link to="/register">Create an account</Link>
            </>
          ) : (
            <>
              Have an account? <Link to="/login">Sign in</Link>
            </>
          )}
        </p>
      </form>
    </div>
  );
}
