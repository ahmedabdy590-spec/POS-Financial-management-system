# Hufan POS: Financial Management System

A single-store point-of-sale and financial management system for **Hufan AI & Robotics**. Every sale, return, delivery, expense and payment posts a balanced double-entry journal, so the profit and loss, balance sheet and cash flow come straight from the till.

| Part | Tech | Folder |
| --- | --- | --- |
| API | NestJS 12 + TypeScript, Prisma 7, PostgreSQL, Passport JWT, bcrypt, class-validator | `server/` |
| Client | React 19 + Vite, React Router, Context + useReducer | `client/` |
| Hosting | Neon (database), Render (API), Vercel (client) | |

**Live:** client https://pos-financial-management-system-cli.vercel.app · API https://hufan-pos-api-nxdi.onrender.com/health

## Features

- **Roles:** OWNER, MANAGER and CASHIER, enforced on the server by JWT and role guards. Public sign-up always creates a CASHIER.
- **Checkout** runs as one database transaction. It checks stock, recalculates every price, discount and VAT figure on the server (the browser's totals are never trusted), saves item snapshots (name, price, cost) and payments, writes stock movements and decrements stock. Insufficient stock is rejected, and an idempotency key stops a double click from creating two sales.
- **Money** is stored as `Decimal(12,2)` and calculated with decimal.js using half-up rounding. Floats are never used.
- **Tax:** Kenya defaults: KES, 16% VAT, with prices that include VAT. These live in `.env` (`CURRENCY`, `TAX_RATE`, `PRICES_INCLUDE_TAX`).
- **Payments:** cash, M-Pesa, card, bank transfer, store credit and on account (customer credit), split across up to four tenders. Only the method, amount and a reference (such as an M-Pesa code) are stored. Card numbers, CVVs and PINs are never stored.
- **Till:** barcode scan with Enter-to-add, held (parked) carts, promo codes, VAT-exempt items, and manual discounts limited by role (cashier 10%, manager 50%, owner any), all audited.
- **Branded receipts:** Hufan logo header and faint logo watermark, a scannable barcode of the receipt number, and an 80mm black-on-white print layout for thermal printers. Contact details are in `client/src/lib/store.ts`.
- **Corrections** are never edits: voids and returns. Returns issue credit notes (CN-000001), refund each item's share of any discount, can restock or write off, and go back by cash, M-Pesa, card, bank, store credit or the customer's account. Expenses are voided, not deleted.
- **Cash sessions:** opening float, cash drops to the bank and pay-ins, petty cash, expected vs counted cash, the over/short posted to the ledger, and a printable X/Z-report per shift.
- **General ledger:** a Kenyan retail chart of accounts (1xxx assets to 6xxx expenses) and automatic double-entry postings for sales (cash, VAT output, revenue, cost of goods), voids, returns, expenses, goods received (inventory and VAT input against accounts payable), stock adjustments, supplier and customer payments, cash drops, till variances and loyalty. On first start after the upgrade, existing stock, sales and expenses are backfilled into the books. Owner-only manual journals must balance.
- **Statements:** profit and loss, balance sheet (with a balanced check), cash flow (direct method), trial balance and a ledger per account.
- **Purchasing:** suppliers (KRA PIN, VAT registered), purchase orders, goods received notes with partial deliveries, weighted-average cost, supplier payments, and reorder suggestions from 30-day sales pace.
- **Customers:** retail and business customers, credit limits enforced at the till, account payments, store credit, loyalty points (1 per KES 100) that can be redeemed, and a profile with lifetime value and favourites.
- **Analytics:** busiest hours and weekdays, margin by category, staff performance, dead stock and repeat customers.
- **Audit trail** (owner only): voids, returns, discounts, price and role changes, stock adjustments, cash movements, credit limits, payments and manual journals.
- Every report and statement is labelled as an operational summary, not certified accounting or tax advice.

Not built yet (planned): KRA eTIMS invoice signing, M-Pesa STK push, payroll (PAYE, NSSF, SHIF), multi-currency and offline mode.

## Run it locally (Windows PowerShell)

You need Node 22+ and PostgreSQL (17 is installed on this PC).

1. Create the database once, in pgAdmin or psql: `CREATE DATABASE hufan_pos;`
2. API settings: copy `server/.env.example` to `server/.env` and fill in your own values. Never commit `.env`.
3. Install, migrate and seed the API, from the `server` folder:
   ```powershell
   npm install
   npx prisma migrate deploy
   npx prisma db seed
   npm run start:dev
   ```
4. Client, from the `client` folder (copy `client/.env.example` to `client/.env` first):
   ```powershell
   npm install
   npm run dev
   ```
5. Open http://localhost:5173 and sign in with a demo user you set in `server/.env`.

## Tests

From `server/`:

```powershell
npm test
```
This runs the unit tests: money and VAT maths (including exempt items, promos and refunds), ledger postings, weighted-average cost, checkout rules (discount limits, credit limits), role guards and auth.

The e2e tests need a **throwaway** PostgreSQL database, because they delete all its data:

```powershell
$env:TEST_DATABASE_URL = "postgresql://...your-test-db..."; npm run test:e2e
```

## API overview (all under `/api`, except `/health`)

| Area | Routes | Who |
| --- | --- | --- |
| Auth | `POST /auth/register`, `POST /auth/login`, `GET /auth/me` | public / signed in |
| Staff | `GET/POST /users`, `PATCH /users/:id` | OWNER |
| Catalog | `/categories`, `/products` (search, category filter, low stock) | read: all; write: OWNER, MANAGER |
| Stock | `GET /inventory/movements`, `POST /inventory/adjustments` (count corrections) | OWNER, MANAGER |
| Customers | `/customers` | create/read: all; edit/delete: OWNER, MANAGER |
| Sales | `POST /sales/checkout`, `GET /sales`, `GET /sales/:id`, `POST /sales/:id/void` | all (cashiers see their own); void: OWNER, MANAGER |
| Cash | `POST /cash-sessions/open`, `GET /cash-sessions/current`, `POST /cash-sessions/:id/close`, `GET /cash-sessions` | all; list: OWNER, MANAGER |
| Expenses | `/expenses` | OWNER, MANAGER |
| Returns | `POST /sales/:id/refunds`, `GET /refunds` | OWNER, MANAGER |
| Held carts | `GET/POST /held-carts`, `DELETE /held-carts/:id` (resume) | own carts |
| Promotions | `GET/POST/PATCH /promotions`, `POST /promotions/check` | manage: OWNER, MANAGER; check: all |
| Cash extras | `POST /cash-sessions/current/movements`, `GET /cash-sessions/:id/z-report` | all (own) |
| Customers+ | `GET /customers/:id`, `PATCH /customers/:id/credit-limit`, `POST /customers/:id/payments`, `POST /customers/:id/redeem` | mixed |
| Purchasing | `/purchasing/suppliers`, `/purchasing/orders`, `/purchasing/receipts`, `/purchasing/suppliers/:id/payments`, `/purchasing/reorder` | OWNER, MANAGER |
| Accounting | `/accounting/accounts`, `/accounting/journals`, `/accounting/trial-balance`, `/accounting/profit-and-loss`, `/accounting/balance-sheet`, `/accounting/cash-flow`, `/accounting/ledger/:code` | OWNER, MANAGER (manual journals and new accounts: OWNER) |
| Audit | `GET /audit` | OWNER |
| Reports | `GET /reports/summary`, `GET /reports/analytics` | OWNER, MANAGER |
