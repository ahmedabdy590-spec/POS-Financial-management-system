import { Fragment, useState, type FormEvent, type ReactNode } from 'react';
import { Empty, ErrorBanner, Modal, PageHeader, Spinner, Stat, Tabs, useAsync } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { api, qs } from '../lib/api';
import { dayRange, formatDate, formatDay, formatMoney, fromCents, monthStart, toCents, today } from '../lib/format';
import type { Account, AccountType, JournalEntry, StatementLine } from '../lib/types';

type Tab = 'pl' | 'bs' | 'cf' | 'tb' | 'coa' | 'journals';

interface PL {
  disclaimer: string;
  revenue: { grossSales: string; returns: string; otherIncome: StatementLine[]; netRevenue: string };
  costOfSales: StatementLine[];
  totalCostOfSales: string;
  grossProfit: string;
  grossMarginPct: string;
  expenses: StatementLine[];
  totalExpenses: string;
  netProfit: string;
}
interface BS {
  disclaimer: string;
  assets: StatementLine[];
  totalAssets: string;
  liabilities: StatementLine[];
  totalLiabilities: string;
  equity: StatementLine[];
  retainedEarnings: string;
  totalEquity: string;
  totalLiabilitiesAndEquity: string;
  balanced: boolean;
}
interface CFRow { label: string; inflow: string; outflow: string; net: string }
interface CF {
  disclaimer: string;
  openingCash: string;
  operating: CFRow[];
  netOperating: string;
  investing: CFRow[];
  netInvesting: string;
  financing: CFRow[];
  netFinancing: string;
  netChange: string;
  closingCash: string;
}
interface TB {
  disclaimer: string;
  lines: { code: string; name: string; type: AccountType; debit: string; credit: string }[];
  totalDebit: string;
  totalCredit: string;
  balanced: boolean;
}
interface Ledger {
  account: Account;
  openingBalance: string;
  closingBalance: string;
  lines: { id: string; entryNumber: number; date: string; memo: string; source: string; debit: string; credit: string; balance: string }[];
}

const TYPE_LABEL: Record<AccountType, string> = { ASSET: 'Assets', LIABILITY: 'Liabilities', EQUITY: 'Equity', REVENUE: 'Revenue', EXPENSE: 'Expenses' };
const SOURCE_LABEL: Record<string, string> = {
  OPENING: 'Opening', SALE: 'Sale', SALE_VOID: 'Void', REFUND: 'Return', EXPENSE: 'Expense', EXPENSE_VOID: 'Expense void',
  STOCK_RECEIPT: 'GRN', STOCK_ADJUSTMENT: 'Stock adj.', OPENING_STOCK: 'Opening stock', SUPPLIER_PAYMENT: 'Supplier pay',
  CUSTOMER_PAYMENT: 'Customer pay', CASH_MOVEMENT: 'Cash drop/pay-in', CASH_VARIANCE: 'Till over/short', LOYALTY: 'Loyalty', MANUAL: 'Manual',
};

export function AccountingPage() {
  const [tab, setTab] = useState<Tab>('pl');
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const period = dayRange(range.from, range.to);
  const showRange = tab === 'pl' || tab === 'cf' || tab === 'journals';

  return (
    <>
      <PageHeader
        title="Accounting"
        subtitle="Financial statements generated from the double-entry ledger"
        actions={
          <>
            {!showRange && <span className="muted small">As of</span>}
            {showRange && <input type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />}
            <input type="date" value={range.to} min={showRange ? range.from : undefined} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" />
            <button className="btn btn-ghost btn-sm no-print" onClick={() => window.print()}>Print</button>
          </>
        }
      />
      <Tabs
        tabs={[
          { id: 'pl', label: 'Profit & loss' },
          { id: 'bs', label: 'Balance sheet' },
          { id: 'cf', label: 'Cash flow' },
          { id: 'tb', label: 'Trial balance' },
          { id: 'coa', label: 'Chart of accounts' },
          { id: 'journals', label: 'Journals' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'pl' && <ProfitAndLoss from={period.from} to={period.to} />}
      {tab === 'bs' && <BalanceSheet asOf={period.to} />}
      {tab === 'cf' && <CashFlow from={period.from} to={period.to} />}
      {tab === 'tb' && <TrialBalance asOf={period.to} />}
      {tab === 'coa' && <ChartOfAccounts />}
      {tab === 'journals' && <Journals from={period.from} to={period.to} />}
    </>
  );
}

function Statement({ title, children, disclaimer }: { title: string; children: ReactNode; disclaimer?: string }) {
  return (
    <section className="card statement">
      <h2>{title}</h2>
      <table>
        <tbody>{children}</tbody>
      </table>
      {disclaimer && <p className="disclaimer">{disclaimer}</p>}
    </section>
  );
}

const Row = ({ label, value, strong, indent, tone }: { label: string; value: string; strong?: boolean; indent?: boolean; tone?: 'good' | 'bad' }) => (
  <tr className={strong ? 'total-row' : ''}>
    <td className={indent ? 'indent' : ''}>{label}</td>
    <td className={`num ${tone === 'good' ? 'text-good' : tone === 'bad' ? 'text-bad' : ''}`}>{value}</td>
  </tr>
);
const Head = ({ label }: { label: string }) => (
  <tr className="section-row"><td colSpan={2}>{label}</td></tr>
);
const tone = (v: string) => (toCents(v) >= 0 ? 'good' : 'bad');

function ProfitAndLoss({ from, to }: { from: string; to: string }) {
  const r = useAsync(() => api<PL>(`/accounting/profit-and-loss${qs({ from, to })}`), [from, to]);
  if (r.error) return <ErrorBanner error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Spinner />;
  const d = r.data;
  return (
    <>
      <div className="stats">
        <Stat label="Net revenue" value={formatMoney(d.revenue.netRevenue)} tone="accent" />
        <Stat label="Gross profit" value={formatMoney(d.grossProfit)} tone={tone(d.grossProfit)} />
        <Stat label="Gross margin" value={`${d.grossMarginPct}%`} />
        <Stat label="Net profit" value={formatMoney(d.netProfit)} tone={tone(d.netProfit)} />
      </div>
      <Statement title={`Profit & loss · ${formatDay(from)} to ${formatDay(to)}`} disclaimer={d.disclaimer}>
        <Head label="Revenue (excl. VAT)" />
        <Row label="Sales" value={formatMoney(d.revenue.grossSales)} indent />
        <Row label="Less: returns" value={`−${formatMoney(d.revenue.returns)}`} indent />
        {d.revenue.otherIncome.map((l) => <Row key={l.code} label={l.name} value={formatMoney(l.amount)} indent />)}
        <Row label="Net revenue" value={formatMoney(d.revenue.netRevenue)} strong />
        <Head label="Cost of sales" />
        {d.costOfSales.map((l) => <Row key={l.code} label={`${l.code} ${l.name}`} value={formatMoney(l.amount)} indent />)}
        <Row label="Total cost of sales" value={formatMoney(d.totalCostOfSales)} strong />
        <Row label={`Gross profit (${d.grossMarginPct}%)`} value={formatMoney(d.grossProfit)} strong tone={tone(d.grossProfit)} />
        <Head label="Operating expenses" />
        {d.expenses.length === 0 && <Row label="None recorded" value="—" indent />}
        {d.expenses.map((l) => <Row key={l.code} label={`${l.code} ${l.name}`} value={formatMoney(l.amount)} indent />)}
        <Row label="Total expenses" value={formatMoney(d.totalExpenses)} strong />
        <Row label="Net profit" value={formatMoney(d.netProfit)} strong tone={tone(d.netProfit)} />
      </Statement>
    </>
  );
}

function BalanceSheet({ asOf }: { asOf: string }) {
  const r = useAsync(() => api<BS>(`/accounting/balance-sheet${qs({ asOf })}`), [asOf]);
  if (r.error) return <ErrorBanner error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Spinner />;
  const d = r.data;
  return (
    <>
      <div className={`banner ${d.balanced ? 'banner-good' : 'banner-error'}`}>
        {d.balanced ? 'Balanced: assets equal liabilities plus equity.' : 'Not balanced. Check manual journals.'}
      </div>
      <div className="grid-2">
        <Statement title={`Assets · ${formatDay(asOf)}`}>
          {d.assets.map((l) => <Row key={l.code} label={`${l.code} ${l.name}`} value={formatMoney(l.amount)} indent />)}
          <Row label="Total assets" value={formatMoney(d.totalAssets)} strong />
        </Statement>
        <Statement title="Liabilities and equity" disclaimer={d.disclaimer}>
          <Head label="Liabilities" />
          {d.liabilities.map((l) => <Row key={l.code} label={`${l.code} ${l.name}`} value={formatMoney(l.amount)} indent />)}
          <Row label="Total liabilities" value={formatMoney(d.totalLiabilities)} strong />
          <Head label="Equity" />
          {d.equity.map((l) => <Row key={l.code} label={`${l.code} ${l.name}`} value={formatMoney(l.amount)} indent />)}
          <Row label="Retained earnings (profit to date)" value={formatMoney(d.retainedEarnings)} indent />
          <Row label="Total equity" value={formatMoney(d.totalEquity)} strong />
          <Row label="Total liabilities and equity" value={formatMoney(d.totalLiabilitiesAndEquity)} strong />
        </Statement>
      </div>
    </>
  );
}

function CashFlow({ from, to }: { from: string; to: string }) {
  const r = useAsync(() => api<CF>(`/accounting/cash-flow${qs({ from, to })}`), [from, to]);
  if (r.error) return <ErrorBanner error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Spinner />;
  const d = r.data;
  const section = (title: string, rows: CFRow[], net: string) => (
    <>
      <Head label={title} />
      {rows.length === 0 && <Row label="No movement" value="—" indent />}
      {rows.map((x) => <Row key={x.label} label={x.label} value={formatMoney(x.net)} indent />)}
      <Row label={`Net ${title.toLowerCase()}`} value={formatMoney(net)} strong tone={tone(net)} />
    </>
  );
  return (
    <>
      <div className="stats">
        <Stat label="Opening cash" value={formatMoney(d.openingCash)} />
        <Stat label="Net change" value={formatMoney(d.netChange)} tone={tone(d.netChange)} />
        <Stat label="Closing cash" value={formatMoney(d.closingCash)} tone="accent" />
      </div>
      <Statement title={`Cash flow · ${formatDay(from)} to ${formatDay(to)}`} disclaimer={`${d.disclaimer} Cash means till, M-Pesa, card settlements and bank.`}>
        <Row label="Opening cash" value={formatMoney(d.openingCash)} strong />
        {section('Operating activities', d.operating, d.netOperating)}
        {section('Investing activities', d.investing, d.netInvesting)}
        {section('Financing activities', d.financing, d.netFinancing)}
        <Row label="Closing cash" value={formatMoney(d.closingCash)} strong />
      </Statement>
    </>
  );
}

function TrialBalance({ asOf }: { asOf: string }) {
  const r = useAsync(() => api<TB>(`/accounting/trial-balance${qs({ asOf })}`), [asOf]);
  if (r.error) return <ErrorBanner error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Spinner />;
  const d = r.data;
  return (
    <section className="card statement">
      <h2>Trial balance · {formatDay(asOf)} <span className={`badge ${d.balanced ? 'badge-good' : 'badge-bad'}`}>{d.balanced ? 'Balanced' : 'Out of balance'}</span></h2>
      <table>
        <thead><tr><th>Code</th><th>Account</th><th>Type</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.code}><td>{l.code}</td><td>{l.name}</td><td className="muted">{TYPE_LABEL[l.type]}</td><td className="num">{toCents(l.debit) ? formatMoney(l.debit) : ''}</td><td className="num">{toCents(l.credit) ? formatMoney(l.credit) : ''}</td></tr>
          ))}
          <tr className="total-row"><td /><td>Totals</td><td /><td className="num">{formatMoney(d.totalDebit)}</td><td className="num">{formatMoney(d.totalCredit)}</td></tr>
        </tbody>
      </table>
      <p className="disclaimer">{d.disclaimer}</p>
    </section>
  );
}

function ChartOfAccounts() {
  const { hasRole } = useAuth();
  const accounts = useAsync(() => api<Account[]>('/accounting/accounts'), []);
  const [ledger, setLedger] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ code: '', name: '', type: 'EXPENSE' as AccountType });
  const [error, setError] = useState<string | null>(null);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api('/accounting/accounts', { method: 'POST', body: { ...form, name: form.name.trim() } });
      setAdding(false);
      setForm({ code: '', name: '', type: 'EXPENSE' });
      accounts.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (accounts.error) return <ErrorBanner error={accounts.error} onRetry={accounts.reload} />;
  if (!accounts.data) return <Spinner />;
  return (
    <section className="card table-wrap">
      {hasRole('OWNER') && <div className="row"><button className="btn btn-ghost btn-sm" onClick={() => setAdding(true)}>Add account</button></div>}
      <table>
        <thead><tr><th>Code</th><th>Account</th><th>Type</th><th className="num">Balance</th><th /></tr></thead>
        <tbody>
          {(Object.keys(TYPE_LABEL) as AccountType[]).map((t) => (
            <Fragment key={t}>
              <tr className="section-row"><td colSpan={5}>{TYPE_LABEL[t]}</td></tr>
              {accounts.data!.filter((a) => a.type === t).map((a) => (
                <tr key={a.id} className={a.isActive ? '' : 'inactive'}>
                  <td>{a.code}</td>
                  <td>{a.name}{a.isSystem && <small className="muted"> · system</small>}{a.description && <><br /><small className="muted">{a.description}</small></>}</td>
                  <td className="muted">{TYPE_LABEL[a.type]}</td>
                  <td className="num">{formatMoney(a.balance)}</td>
                  <td className="actions"><button className="btn btn-ghost btn-sm" onClick={() => setLedger(a.code)}>Ledger</button></td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
      {ledger && <LedgerModal code={ledger} onClose={() => setLedger(null)} />}
      {adding && (
        <Modal title="Add account" onClose={() => setAdding(false)}>
          <form className="form" onSubmit={add}>
            <ErrorBanner error={error} />
            <div className="grid-2">
              <label>Code (4 digits)<input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} pattern="[1-6]\d{3}" required placeholder="6080" /></label>
              <label>Type
                <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as AccountType })}>
                  {(Object.keys(TYPE_LABEL) as AccountType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
                </select>
              </label>
            </div>
            <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} placeholder="e.g. Internet & Software" /></label>
            <p className="muted small">1xxx assets · 2xxx liabilities · 3xxx equity · 4xxx revenue · 5xxx cost of sales · 6xxx expenses</p>
            <button className="btn btn-primary">Add</button>
          </form>
        </Modal>
      )}
    </section>
  );
}

function LedgerModal({ code, onClose }: { code: string; onClose: () => void }) {
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const p = dayRange(range.from, range.to);
  const r = useAsync(() => api<Ledger>(`/accounting/ledger/${code}${qs(p)}`), [code, p.from, p.to]);
  return (
    <Modal title={r.data ? `${r.data.account.code} ${r.data.account.name}` : 'Ledger'} onClose={onClose}>
      <div className="row">
        <input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
        <input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" />
      </div>
      <ErrorBanner error={r.error} onRetry={r.reload} />
      {!r.data ? <Spinner /> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>#</th><th>Memo</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
            <tbody>
              <tr className="section-row"><td colSpan={5}>Opening balance</td><td className="num">{formatMoney(r.data.openingBalance)}</td></tr>
              {r.data.lines.map((l) => (
                <tr key={l.id}>
                  <td>{formatDate(l.date)}</td><td>{l.entryNumber}</td>
                  <td>{l.memo}<br /><small className="muted">{SOURCE_LABEL[l.source] ?? l.source}</small></td>
                  <td className="num">{toCents(l.debit) ? formatMoney(l.debit) : ''}</td>
                  <td className="num">{toCents(l.credit) ? formatMoney(l.credit) : ''}</td>
                  <td className="num">{formatMoney(l.balance)}</td>
                </tr>
              ))}
              <tr className="total-row"><td colSpan={5}>Closing balance</td><td className="num">{formatMoney(r.data.closingBalance)}</td></tr>
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

function Journals({ from, to }: { from: string; to: string }) {
  const { hasRole } = useAuth();
  const [source, setSource] = useState('');
  const r = useAsync(() => api<JournalEntry[]>(`/accounting/journals${qs({ from, to, source, take: 200 })}`), [from, to, source]);
  const [manual, setManual] = useState(false);
  return (
    <section className="card table-wrap">
      <div className="row">
        <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source">
          <option value="">All sources</option>
          {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {hasRole('OWNER') && <button className="btn btn-ghost btn-sm" onClick={() => setManual(true)}>Manual journal</button>}
      </div>
      <ErrorBanner error={r.error} onRetry={r.reload} />
      {!r.data ? <Spinner /> : r.data.length === 0 ? <Empty title="No journal entries in this period" /> : (
        <table className="journal">
          <thead><tr><th>#</th><th>Date</th><th>Entry</th><th>Account</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
          <tbody>
            {r.data.map((e) => (
              <Fragment key={e.id}>
                {e.lines.map((l, i) => (
                  <tr key={l.id} className={i === 0 ? 'entry-start' : ''}>
                    <td>{i === 0 ? e.number : ''}</td>
                    <td>{i === 0 ? formatDate(e.date) : ''}</td>
                    <td>{i === 0 ? <>{e.memo}<br /><small className="muted">{SOURCE_LABEL[e.source] ?? e.source} · {e.createdBy.name}</small></> : ''}</td>
                    <td className={toCents(l.credit) ? 'indent' : ''}>{l.account.code} {l.account.name}</td>
                    <td className="num">{toCents(l.debit) ? formatMoney(l.debit) : ''}</td>
                    <td className="num">{toCents(l.credit) ? formatMoney(l.credit) : ''}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
      {manual && <ManualJournal onClose={() => setManual(false)} onSaved={() => { setManual(false); r.reload(); }} />}
    </section>
  );
}

function ManualJournal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const accounts = useAsync(() => api<Account[]>('/accounting/accounts'), []);
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState([{ accountCode: '', debit: '', credit: '' }, { accountCode: '', debit: '', credit: '' }]);
  const [error, setError] = useState<string | null>(null);
  const dr = lines.reduce((s, l) => s + (l.debit ? toCents(l.debit) : 0), 0);
  const cr = lines.reduce((s, l) => s + (l.credit ? toCents(l.credit) : 0), 0);
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines(lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api('/accounting/journals', {
        method: 'POST',
        body: {
          memo: memo.trim(),
          lines: lines.filter((l) => l.accountCode && (l.debit || l.credit)).map((l) => ({
            accountCode: l.accountCode,
            ...(l.debit ? { debit: l.debit } : {}),
            ...(l.credit ? { credit: l.credit } : {}),
          })),
        },
      });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Modal title="Manual journal" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p className="muted small">For corrections an accountant asks for, such as owner drawings or capital introduced. Debits must equal credits. Every manual journal is recorded in the audit trail.</p>
        <ErrorBanner error={error} />
        <label>Description<input value={memo} onChange={(e) => setMemo(e.target.value)} required minLength={3} placeholder="e.g. Owner drawings, December" /></label>
        <table>
          <thead><tr><th>Account</th><th>Debit</th><th>Credit</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>
                  <select value={l.accountCode} onChange={(e) => set(i, { accountCode: e.target.value })} aria-label="Account">
                    <option value="">Choose…</option>
                    {accounts.data?.filter((a) => a.isActive).map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
                  </select>
                </td>
                <td><input inputMode="decimal" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} aria-label="Debit" /></td>
                <td><input inputMode="decimal" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} aria-label="Credit" /></td>
                <td>{lines.length > 2 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLines(lines.filter((_, idx) => idx !== i))}>✕</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLines([...lines, { accountCode: '', debit: '', credit: '' }])}>+ Add line</button>
        <p className={dr === cr && dr > 0 ? 'text-good' : 'text-bad'}>
          Debits {formatMoney(fromCents(dr))} · Credits {formatMoney(fromCents(cr))}{dr !== cr ? ` · difference ${formatMoney(fromCents(Math.abs(dr - cr)))}` : ''}
        </p>
        <button className="btn btn-primary" disabled={dr !== cr || dr === 0}>Post journal</button>
      </form>
    </Modal>
  );
}
