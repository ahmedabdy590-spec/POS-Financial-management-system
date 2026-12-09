import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { Empty, ErrorBanner, PageHeader, Spinner, Stat, useAsync } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { api, qs } from '../lib/api';
import { formatMoney, methodLabel, toCents } from '../lib/format';
import type { CashSession, PaymentMethod, ReportSummary, Sale } from '../lib/types';

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => today().slice(0, 8) + '01';

function ManagerDashboard() {
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const { data, error, loading, reload } = useAsync(
    () =>
      api<ReportSummary>(
        `/reports/summary${qs({ from: `${range.from}T00:00:00`, to: `${range.to}T23:59:59.999` })}`,
      ),
    [range.from, range.to],
  );
  const c = data?.currency ?? 'KES';
  const maxDay = Math.max(1, ...(data?.daily.map((d) => toCents(d.total)) ?? [1]));

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle="Business performance for the selected period"
        actions={
          <>
            <input type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
            <input type="date" value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" />
          </>
        }
      />
      <ErrorBanner error={error} onRetry={reload} />
      {loading && !data ? (
        <Spinner />
      ) : data ? (
        <>
          <div className="stats">
            <Stat label="Sales (incl. VAT)" value={formatMoney(data.sales.grossSales, c)} tone="accent" />
            <Stat label="Net sales (excl. VAT)" value={formatMoney(data.sales.netSales, c)} />
            <Stat label="VAT collected" value={formatMoney(data.sales.vat, c)} />
            <Stat label="Gross profit" value={formatMoney(data.profit.grossProfit, c)} tone={toCents(data.profit.grossProfit) >= 0 ? 'good' : 'bad'} />
            <Stat label="Expenses" value={formatMoney(data.profit.expenses, c)} />
            <Stat label="Net profit" value={formatMoney(data.profit.netProfit, c)} tone={toCents(data.profit.netProfit) >= 0 ? 'good' : 'bad'} />
          </div>

          <div className="grid-2">
            <section className="card">
              <h2>Daily sales</h2>
              {data.daily.length === 0 ? (
                <Empty title="No sales in this period" />
              ) : (
                <div className="bars">
                  {data.daily.map((d) => (
                    <div key={d.day} className="bar-row">
                      <span className="muted">{d.day.slice(5)}</span>
                      <div className="bar-track">
                        <div className="bar" style={{ width: `${(toCents(d.total) / maxDay) * 100}%` }} />
                      </div>
                      <span>{formatMoney(d.total, c)}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="card">
              <h2>Summary</h2>
              <dl className="kv">
                <dt>Completed sales</dt><dd>{data.sales.count}</dd>
                <dt>Voided sales</dt><dd>{data.sales.voidedCount}</dd>
                <dt>Average sale</dt><dd>{formatMoney(data.sales.averageSale, c)}</dd>
                <dt>Discounts given</dt><dd>{formatMoney(data.sales.discounts, c)}</dd>
                <dt>Cost of goods sold</dt><dd>{formatMoney(data.profit.costOfGoodsSold, c)}</dd>
                <dt>Stock value (at cost)</dt><dd>{formatMoney(data.inventory.stockValueAtCost, c)}</dd>
                {(Object.keys(data.paymentsByMethod) as PaymentMethod[]).map((m) => (
                  <Fragment key={m}><dt>{methodLabel[m]} received</dt><dd>{formatMoney(data.paymentsByMethod[m], c)}</dd></Fragment>
                ))}
              </dl>
            </section>

            <section className="card">
              <h2>Top products</h2>
              {data.topProducts.length === 0 ? (
                <Empty title="Nothing sold yet" />
              ) : (
                <table>
                  <thead><tr><th>Product</th><th className="num">Qty</th><th className="num">Revenue</th></tr></thead>
                  <tbody>
                    {data.topProducts.map((p) => (
                      <tr key={p.productName}><td>{p.productName}</td><td className="num">{p.quantity}</td><td className="num">{formatMoney(p.revenue, c)}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="card">
              <h2>Low stock</h2>
              {data.inventory.lowStock.length === 0 ? (
                <Empty title="All stock levels are healthy" />
              ) : (
                <ul className="list">
                  {data.inventory.lowStock.map((p) => (
                    <li key={p.id}>
                      <span>{p.name} <small className="muted">{p.sku}</small></span>
                      <span className="badge badge-warn">{p.stock} left</span>
                    </li>
                  ))}
                </ul>
              )}
              <Link to="/products?lowStock=true" className="btn btn-ghost btn-sm">Manage stock</Link>
            </section>
          </div>
          <p className="disclaimer">{data.disclaimer}</p>
        </>
      ) : null}
    </>
  );
}

function CashierDashboard() {
  const { user } = useAuth();
  const session = useAsync(() => api<{ session: CashSession | null; expectedCash?: string; salesCount?: number }>('/cash-sessions/current'), []);
  const sales = useAsync(() => api<Sale[]>(`/sales${qs({ from: `${today()}T00:00:00`, take: 10 })}`), []);
  return (
    <>
      <PageHeader title={`Welcome, ${user?.name}`} subtitle="Your till at a glance" />
      <ErrorBanner error={session.error ?? sales.error} />
      <div className="stats">
        <Stat label="Cash session" value={session.data?.session ? 'Open' : 'Closed'} tone={session.data?.session ? 'good' : 'bad'} />
        <Stat label="Sales this session" value={String(session.data?.salesCount ?? 0)} />
        <Stat label="Expected cash in drawer" value={formatMoney(session.data?.expectedCash ?? '0')} tone="accent" />
      </div>
      <div className="row">
        <Link className="btn btn-primary" to={session.data?.session ? '/pos' : '/cash'}>
          {session.data?.session ? 'Start selling' : 'Open a cash session'}
        </Link>
      </div>
    </>
  );
}

export function DashboardPage() {
  const { hasRole } = useAuth();
  return hasRole('OWNER', 'MANAGER') ? <ManagerDashboard /> : <CashierDashboard />;
}
