import { useState } from 'react';
import { Empty, ErrorBanner, PageHeader, Spinner, useAsync } from '../components/ui';
import { api, qs } from '../lib/api';
import { formatDate, roleLabel } from '../lib/format';
import type { AuditEntry } from '../lib/types';

const ACTIONS: Record<string, string> = {
  SALE_VOID: 'Sale voided',
  SALE_DISCOUNT: 'Discount given',
  REFUND: 'Return / refund',
  PRICE_CHANGE: 'Price changed',
  PRODUCT_DEACTIVATED: 'Product deactivated',
  STOCK_ADJUSTMENT: 'Stock adjusted',
  EXPENSE_VOID: 'Expense voided',
  USER_CREATED: 'Staff added',
  ROLE_CHANGE: 'Role changed',
  USER_STATUS: 'Staff (de)activated',
  CASH_SESSION_CLOSED: 'Till closed',
  CASH_MOVEMENT: 'Cash drop / pay-in',
  MANUAL_JOURNAL: 'Manual journal',
  ACCOUNT_CHANGE: 'Account changed',
  CREDIT_LIMIT_CHANGE: 'Credit limit changed',
  PROMOTION_CHANGE: 'Promotion changed',
  SUPPLIER_PAYMENT: 'Supplier paid',
  CUSTOMER_PAYMENT: 'Customer payment',
  LOYALTY_REDEEMED: 'Points redeemed',
};

const describe = (d: Record<string, unknown> | null) =>
  d
    ? Object.entries(d)
        .filter(([, v]) => v !== null && typeof v !== 'object')
        .map(([k, v]) => `${k}: ${String(v)}`)
        .join(' · ')
    : '';

export function AuditPage() {
  const [action, setAction] = useState('');
  const list = useAsync(() => api<AuditEntry[]>(`/audit${qs({ action, take: 300 })}`), [action]);
  return (
    <>
      <PageHeader title="Audit trail" subtitle="Who did what and when. Entries cannot be edited or deleted." />
      <div className="row filters">
        <select value={action} onChange={(e) => setAction(e.target.value)} aria-label="Action">
          <option value="">All actions</option>
          {Object.entries(ACTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? <Spinner /> : list.data?.length === 0 ? <Empty title="Nothing recorded yet" /> : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th></tr></thead>
            <tbody>
              {list.data?.map((a) => (
                <tr key={a.id}>
                  <td>{formatDate(a.createdAt)}</td>
                  <td>{a.user ? <>{a.user.name}<br /><small className="muted">{roleLabel[a.user.role]}</small></> : '—'}</td>
                  <td><span className="badge">{ACTIONS[a.action] ?? a.action}</span></td>
                  <td><small>{describe(a.details)}</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
