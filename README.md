# Hufan POS: Financial Management System

A single-store point-of-sale and finance system for **Hufan AI & Robotics**. It records sales, manages stock, tracks expenses and cash sessions, and shows basic financial performance.

| Part | Tech | Folder |
| --- | --- | --- |
| API | NestJS 12 + TypeScript, Prisma 7, PostgreSQL, Passport JWT, bcrypt, class-validator | `server/` |
| Client | React 19 + Vite, React Router, Context + useReducer | `client/` |
| Hosting (planned) | Neon (database), Render (API), Vercel (client) | |

**Live URLs:** _not deployed yet_.

## Features

- **Roles:** OWNER, MANAGER and CASHIER, enforced on the server by JWT and role guards. Public sign-up always creates a CASHIER.
- **Checkout** runs as one database transaction. It checks stock, recalculates every price, discount and VAT figure on the server (the browser's totals are never trusted), saves item snapshots (name, price, cost) and payments, writes stock movements and decrements stock. Insufficient stock is rejected, and an idempotency key stops a double click from creating two sales.
- **Money** is stored as `Decimal(12,2)` and calculated with decimal.js using half-up rounding. Floats are never used.
- **Tax:** Kenya defaults: KES, 16% VAT, with prices that include VAT. These live in `.env` (`CURRENCY`, `TAX_RATE`, `PRICES_INCLUDE_TAX`).
- **Payments:** CASH, CARD and MOBILE_MONEY. Only the method, amount and a reference (such as an M-Pesa code) are stored. Card numbers, CVVs and PINs are never stored.
- **Corrections** are voids that restore stock and keep the original record. Completed sales are never edited.
- **Cash sessions:** an opening float, then expected cash vs counted cash and the variance at close.
- **Reports:** sales, VAT, cost of goods sold, gross and net profit, payments by method, top products and low stock. These are operational summaries, not certified accounting or tax advice.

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
This runs the unit tests: money and VAT maths, payments, checkout rules, role guards and auth.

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
| Stock | `GET /inventory/movements`, `POST /inventory/adjustments` | OWNER, MANAGER |
| Customers | `/customers` | create/read: all; edit/delete: OWNER, MANAGER |
| Sales | `POST /sales/checkout`, `GET /sales`, `GET /sales/:id`, `POST /sales/:id/void` | all (cashiers see their own); void: OWNER, MANAGER |
| Cash | `POST /cash-sessions/open`, `GET /cash-sessions/current`, `POST /cash-sessions/:id/close`, `GET /cash-sessions` | all; list: OWNER, MANAGER |
| Expenses | `/expenses` | OWNER, MANAGER |
| Reports | `GET /reports/summary?from=&to=` | OWNER, MANAGER |
