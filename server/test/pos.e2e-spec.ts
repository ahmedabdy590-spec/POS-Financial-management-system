// End-to-end tests against a REAL, throwaway PostgreSQL database.
// They delete all data first, so they only run when TEST_DATABASE_URL is set.
// Never point TEST_DATABASE_URL at a database you care about.
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';

const TEST_DB = process.env.TEST_DATABASE_URL;

describe.skipIf(!TEST_DB)('Hufan POS (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: import('../src/prisma/prisma.service.js').PrismaService;
  const tokens: Record<'owner' | 'cashier', string> = { owner: '', cashier: '' };
  let productId = '';
  let sessionId = '';
  let saleId = '';
  const PASSWORD = 'e2e-only-password';

  const api = () => request(app.getHttpServer());
  const as = (who: keyof typeof tokens) => ({ Authorization: `Bearer ${tokens[who]}` });
  const checkout = (body: object, who: keyof typeof tokens = 'cashier') =>
    api().post('/api/sales/checkout').set(as(who)).send(body);

  /** Empties every table except the chart of accounts (created at start-up) and Prisma's own. */
  async function wipe() {
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations', 'Account')`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(',')} CASCADE`);
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    process.env.JWT_SECRET ??= 'e2e-test-secret-that-is-at-least-32-characters';
    const { AppModule } = await import('../src/app.module.js');
    const { setupApp } = await import('../src/setup-app.js');
    const { PrismaService } = await import('../src/prisma/prisma.service.js');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    await wipe();
    const hash = await bcrypt.hash(PASSWORD, 4);
    await prisma.user.createMany({
      data: [
        { name: 'Owner', email: 'owner@e2e.test', role: 'OWNER', passwordHash: hash },
        { name: 'Cashier', email: 'cashier@e2e.test', role: 'CASHIER', passwordHash: hash },
      ],
    });
    for (const who of ['owner', 'cashier'] as const) {
      const res = await api().post('/api/auth/login').send({ email: `${who}@e2e.test`, password: PASSWORD }).expect(200);
      tokens[who] = res.body.accessToken;
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('auth and roles', () => {
    it('rejects requests without a token', () => api().get('/api/products').expect(401));

    it('rejects a wrong password with 401', () =>
      api().post('/api/auth/login').send({ email: 'owner@e2e.test', password: 'nope' }).expect(401));

    it('public registration cannot create an OWNER', async () => {
      await api()
        .post('/api/auth/register')
        .send({ name: 'Mallory', email: 'mallory@e2e.test', password: 'password123', role: 'OWNER' })
        .expect(400); // unknown field "role" is rejected by the ValidationPipe
      const res = await api()
        .post('/api/auth/register')
        .send({ name: 'Mallory', email: 'mallory@e2e.test', password: 'password123' })
        .expect(201);
      expect(res.body.user.role).toBe('CASHIER');
    });

    it('stops a cashier from creating products', () =>
      api()
        .post('/api/products')
        .set(as('cashier'))
        .send({ sku: 'X-1', name: 'Nope', price: '10', cost: '5' })
        .expect(403));

    it('stops a cashier from reading reports and expenses', async () => {
      await api().get('/api/reports/summary').set(as('cashier')).expect(403);
      await api().get('/api/expenses').set(as('cashier')).expect(403);
    });
  });

  describe('catalog', () => {
    it('lets the owner create a product with opening stock', async () => {
      const cat = await api().post('/api/categories').set(as('owner')).send({ name: 'Sensors' }).expect(201);
      const res = await api()
        .post('/api/products')
        .set(as('owner'))
        .send({ sku: 'E2E-SERVO', name: 'E2E Servo', price: '1160', cost: '700', stock: 5, categoryId: cat.body.id })
        .expect(201);
      productId = res.body.id;
      expect(res.body.price).toBe('1160');
      const moves = await api().get(`/api/inventory/movements?productId=${productId}`).set(as('owner')).expect(200);
      expect(moves.body[0]).toMatchObject({ type: 'PURCHASE', quantity: 5 });
    });

    it('rejects a float-like price with too many decimals', () =>
      api().post('/api/products').set(as('owner')).send({ sku: 'BAD', name: 'Bad', price: '1.999', cost: '1' }).expect(400));

    it('finds products by search', async () => {
      const res = await api().get('/api/products?search=servo').set(as('cashier')).expect(200);
      expect(res.body).toHaveLength(1);
    });
  });

  describe('checkout', () => {
    it('refuses to sell without an open cash session', () =>
      checkout({
        idempotencyKey: randomUUID(),
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: '1160' }],
      }).expect(400));

    it('opens a cash session', async () => {
      const res = await api().post('/api/cash-sessions/open').set(as('cashier')).send({ openingFloat: '1000' }).expect(201);
      sessionId = res.body.id;
      await api().post('/api/cash-sessions/open').set(as('cashier')).send({ openingFloat: '1000' }).expect(409);
    });

    it('ignores a total sent by the browser', () =>
      checkout({
        idempotencyKey: randomUUID(),
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: '1' }],
        total: '1',
      }).expect(400));

    it('completes a sale, recalculating totals on the server', async () => {
      const key = randomUUID();
      const res = await checkout({
        idempotencyKey: key,
        items: [{ productId, quantity: 2 }],
        payments: [{ method: 'CASH', amount: '3000' }],
      }).expect(201);
      saleId = res.body.id;
      expect(res.body).toMatchObject({ total: '2320', taxAmount: '320', changeDue: '680', status: 'COMPLETED' });
      expect(res.body.items[0]).toMatchObject({ productName: 'E2E Servo', unitCost: '700', quantity: 2 });
      expect(res.body.receiptNo).toMatch(/^HUF-\d{6}$/);

      const product = await api().get(`/api/products/${productId}`).set(as('cashier')).expect(200);
      expect(product.body.stock).toBe(3);

      // The same key again (double click): 200 with the SAME sale, no second sale.
      const again = await checkout({
        idempotencyKey: key,
        items: [{ productId, quantity: 2 }],
        payments: [{ method: 'CASH', amount: '3000' }],
      }).expect(200);
      expect(again.body.id).toBe(saleId);
      expect(await prisma.sale.count()).toBe(1);
    });

    it('creates exactly one sale when the same key is sent twice at once', async () => {
      const body = {
        idempotencyKey: randomUUID(),
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'MOBILE_MONEY', amount: '1160', reference: 'QWE123RTY' }],
      };
      const [a, b] = await Promise.all([checkout(body), checkout(body)]);
      expect([a.status, b.status].sort()).toEqual([200, 201]);
      expect(a.body.id).toBe(b.body.id);
      expect(await prisma.sale.count()).toBe(2);
    });

    it('rejects insufficient stock and changes nothing', async () => {
      const before = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      const res = await checkout({
        idempotencyKey: randomUUID(),
        items: [{ productId, quantity: 99 }],
        payments: [{ method: 'CASH', amount: '200000' }],
      }).expect(409);
      expect(res.body.message).toContain('Not enough stock');
      const after = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(after.stock).toBe(before.stock);
      expect(await prisma.sale.count()).toBe(2);
    });

    it('rejects a short payment', () =>
      checkout({
        idempotencyKey: randomUUID(),
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amount: '100' }],
      }).expect(400));

    it('a cashier sees only their own sales and cannot void', async () => {
      const list = await api().get('/api/sales').set(as('cashier')).expect(200);
      expect(list.body).toHaveLength(2);
      await api().post(`/api/sales/${saleId}/void`).set(as('cashier')).send({ reason: 'test' }).expect(403);
    });

    it('a manager or owner voids a sale, restoring stock without editing its totals', async () => {
      const before = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      const res = await api().post(`/api/sales/${saleId}/void`).set(as('owner')).send({ reason: 'Customer changed mind' }).expect(200);
      expect(res.body).toMatchObject({ status: 'VOIDED', total: '2320' });
      const after = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(after.stock).toBe(before.stock + 2);
      await api().post(`/api/sales/${saleId}/void`).set(as('owner')).send({ reason: 'again' }).expect(400);
    });
  });

  describe('expenses, cash session and reports', () => {
    it('records an expense and totals it', async () => {
      await api().post('/api/expenses').set(as('owner')).send({ accountCode: '6000', amount: '15000.50' }).expect(201);
      await api().post('/api/expenses').set(as('owner')).send({ accountCode: '6010', amount: '2499.50', paidWith: 'BANK' }).expect(201);
      await api().post('/api/expenses').set(as('owner')).send({ accountCode: '4000', amount: '1' }).expect(400);
      const res = await api().get('/api/expenses').set(as('owner')).expect(200);
      expect(res.body.total).toBe('17500.00');
    });

    it('closes the cash session with the right variance', async () => {
      // Only the voided sale was cash, so expected = opening float 1000.
      const res = await api()
        .post(`/api/cash-sessions/${sessionId}/close`)
        .set(as('cashier'))
        .send({ countedCash: '950' })
        .expect(200);
      expect(res.body).toMatchObject({ status: 'CLOSED', expectedCash: '1000', countedCash: '950', variance: '-50' });
      await api().post(`/api/cash-sessions/${sessionId}/close`).set(as('cashier')).send({ countedCash: '950' }).expect(400);
    });

    it('reports profit from stored sales, cost snapshots and expenses', async () => {
      const res = await api().get('/api/reports/summary').set(as('owner')).expect(200);
      expect(res.body.disclaimer).toContain('Not certified accounting');
      // One completed sale: 1160 incl. 160 VAT, cost 700.
      expect(res.body.sales).toMatchObject({ count: 1, voidedCount: 1, grossSales: '1160.00', vat: '160.00', netSales: '1000.00' });
      expect(res.body.profit).toMatchObject({
        costOfGoodsSold: '700.00',
        grossProfit: '300.00',
        expenses: '17500.00',
        netProfit: '-17200.00',
      });
      expect(res.body.paymentsByMethod.MOBILE_MONEY).toBe('1160.00');
    });
  });

  describe('ledger after the first trading day', () => {
    it('keeps the books balanced and posts the till shortage', async () => {
      const tb = await api().get('/api/accounting/trial-balance').set(as('owner')).expect(200);
      expect(tb.body.balanced).toBe(true);
      const ledger = await api().get('/api/accounting/ledger/5200').set(as('owner')).expect(200);
      expect(ledger.body.closingBalance).toBe('50.00');
      const pl = await api().get('/api/accounting/profit-and-loss').set(as('owner')).expect(200);
      expect(pl.body.revenue.grossSales).toBe('1000.00');
      expect(pl.body.netProfit).toBe(String((1000 - 700 - 50 - 17500).toFixed(2)));
    });
  });

  describe('returns, promos, credit, loyalty and purchasing', () => {
    let customerId = '';
    let promoSaleId = '';
    let supplierId = '';
    let poId = '';
    let rentExpenseId = '';

    it('opens a new shift and sets up a business customer with credit', async () => {
      const s = await api().post('/api/cash-sessions/open').set(as('cashier')).send({ openingFloat: '2000' }).expect(201);
      sessionId = s.body.id;
      const c = await api()
        .post('/api/customers')
        .set(as('cashier'))
        .send({ name: 'Demo Robotics Club', phone: '+254700000001', type: 'BUSINESS', kraPin: 'P051234567X' })
        .expect(201);
      customerId = c.body.id;
      await api().patch(`/api/customers/${customerId}/credit-limit`).set(as('cashier')).send({ creditLimit: '5000' }).expect(403);
      await api().patch(`/api/customers/${customerId}/credit-limit`).set(as('owner')).send({ creditLimit: '2000' }).expect(200);
    });

    it('applies a promo code once and sells on account', async () => {
      await api()
        .post('/api/promotions')
        .set(as('owner'))
        .send({ code: 'tenoff', type: 'PERCENT', value: '10', minSpend: '1000', usageLimit: 1 })
        .expect(201);
      const check = await api().post('/api/promotions/check').set(as('cashier')).send({ code: 'TENOFF', subtotal: '1160' }).expect(200);
      expect(check.body.discount).toBe('116.00');

      const res = await checkout({
        idempotencyKey: randomUUID(),
        items: [{ productId, quantity: 1 }],
        customerId,
        promoCode: 'tenoff',
        payments: [{ method: 'ACCOUNT', amount: '1044' }],
      }).expect(201);
      promoSaleId = res.body.id;
      expect(res.body).toMatchObject({ total: '1044', taxAmount: '144', promoDiscount: '116', loyaltyEarned: 10 });

      await checkout({
        idempotencyKey: randomUUID(),
        items: [{ productId, quantity: 1 }],
        promoCode: 'TENOFF',
        payments: [{ method: 'CASH', amount: '1160' }],
      }).expect(400);
    });

    it('blocks a cashier discount above their limit and a sale above the credit limit', async () => {
      const big = await checkout({
        idempotencyKey: randomUUID(),
        items: [{ productId, quantity: 1 }],
        discount: '500',
        payments: [{ method: 'CASH', amount: '660' }],
      }).expect(403);
      expect(big.body.message).toContain('limit');
      const over = await checkout({
        idempotencyKey: randomUUID(),
        items: [{ productId, quantity: 1 }],
        customerId,
        payments: [{ method: 'ACCOUNT', amount: '1160' }],
      }).expect(400);
      expect(over.body.message).toContain('credit limit');
    });

    it('takes a customer payment against their account', async () => {
      await api().post(`/api/customers/${customerId}/payments`).set(as('owner')).send({ amount: '2000', method: 'MOBILE_MONEY' }).expect(400);
      await api().post(`/api/customers/${customerId}/payments`).set(as('owner')).send({ amount: '1044', method: 'MOBILE_MONEY', reference: 'SAB12CD34' }).expect(201);
      const c = await api().get(`/api/customers/${customerId}`).set(as('owner')).expect(200);
      expect(c.body).toMatchObject({ balance: '0', loyaltyPoints: 10 });
    });

    it('refunds an item to store credit with a credit note and restocks it', async () => {
      const sale = await api().get(`/api/sales/${promoSaleId}`).set(as('owner')).expect(200);
      const itemId = sale.body.items[0].id;
      const before = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      await api()
        .post(`/api/sales/${promoSaleId}/refunds`)
        .set(as('cashier'))
        .send({ items: [{ saleItemId: itemId, quantity: 1, restock: true }], method: 'STORE_CREDIT', reason: 'Wrong model' })
        .expect(403);
      const res = await api()
        .post(`/api/sales/${promoSaleId}/refunds`)
        .set(as('owner'))
        .send({ items: [{ saleItemId: itemId, quantity: 1, restock: true }], method: 'STORE_CREDIT', reason: 'Wrong model' })
        .expect(201);
      expect(res.body).toMatchObject({ amount: '1044', taxAmount: '144' });
      expect(res.body.creditNoteNo).toMatch(/^CN-\d{6}$/);
      const after = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(after.stock).toBe(before.stock + 1);
      const c = await prisma.customer.findUniqueOrThrow({ where: { id: customerId } });
      expect(c.storeCredit.toString()).toBe('1044');
      expect(c.loyaltyPoints).toBe(0);
      await api()
        .post(`/api/sales/${promoSaleId}/refunds`)
        .set(as('owner'))
        .send({ items: [{ saleItemId: itemId, quantity: 1, restock: true }], method: 'CASH', reason: 'Again' })
        .expect(400);
      await api().post(`/api/sales/${promoSaleId}/void`).set(as('owner')).send({ reason: 'not allowed now' }).expect(400);
    });

    it('spends store credit at the till and redeems loyalty points', async () => {
      const res = await checkout({
        idempotencyKey: randomUUID(),
        items: [{ productId, quantity: 1 }],
        customerId,
        payments: [
          { method: 'STORE_CREDIT', amount: '1044' },
          { method: 'CASH', amount: '116' },
        ],
      }).expect(201);
      expect(res.body.loyaltyEarned).toBe(1);
      await api().post(`/api/customers/${customerId}/redeem`).set(as('cashier')).send({ points: 5 }).expect(400);
      const r = await api().post(`/api/customers/${customerId}/redeem`).set(as('cashier')).send({ points: 1 }).expect(200);
      expect(r.body).toMatchObject({ loyaltyPoints: 0, storeCredit: '1' });
    });

    it('parks and resumes a held cart', async () => {
      const held = await api()
        .post('/api/held-carts')
        .set(as('cashier'))
        .send({ label: 'Customer in blue', payload: { lines: [{ productId, quantity: 2 }] } })
        .expect(201);
      expect((await api().get('/api/held-carts').set(as('cashier')).expect(200)).body).toHaveLength(1);
      await api().delete(`/api/held-carts/${held.body.id}`).set(as('owner')).expect(404);
      const resumed = await api().delete(`/api/held-carts/${held.body.id}`).set(as('cashier')).expect(200);
      expect(resumed.body.payload.lines[0].quantity).toBe(2);
      expect((await api().get('/api/held-carts').set(as('cashier')).expect(200)).body).toHaveLength(0);
    });

    it('records a cash drop and prints a Z-report', async () => {
      await api().post('/api/cash-sessions/current/movements').set(as('cashier')).send({ type: 'DROP', amount: '999999', reason: 'too much' }).expect(400);
      await api().post('/api/cash-sessions/current/movements').set(as('cashier')).send({ type: 'DROP', amount: '1000', reason: 'Bank deposit' }).expect(201);
      const z = await api().get(`/api/cash-sessions/${sessionId}/z-report`).set(as('cashier')).expect(200);
      expect(z.body.cash).toMatchObject({ openingFloat: '2000.00', cashSales: '116.00', drops: '1000.00', expectedCash: '1116.00' });
      expect(z.body.sales.count).toBe(2);
      expect(z.body.sales.refundsTotal).toBe('1044.00');
    });

    it('voids an expense instead of deleting it', async () => {
      const list = await api().get('/api/expenses').set(as('owner')).expect(200);
      rentExpenseId = list.body.expenses.find((e: { amount: string }) => e.amount === '15000.5').id;
      await api().post(`/api/expenses/${rentExpenseId}/void`).set(as('owner')).send({ reason: 'Entered twice' }).expect(200);
      await api().post(`/api/expenses/${rentExpenseId}/void`).set(as('owner')).send({ reason: 'Entered twice' }).expect(400);
      const after = await api().get('/api/expenses').set(as('owner')).expect(200);
      expect(after.body.total).toBe('2499.50');
    });

    it('orders from a supplier, receives part of it at a new cost, and pays the supplier', async () => {
      const sup = await api().post('/api/purchasing/suppliers').set(as('owner')).send({ name: 'Demo Parts Ltd', vatRegistered: true }).expect(201);
      supplierId = sup.body.id;
      const po = await api()
        .post('/api/purchasing/orders')
        .set(as('owner'))
        .send({ supplierId, items: [{ productId, quantity: 10, unitCost: '800' }] })
        .expect(201);
      poId = po.body.id;
      expect(po.body.poNo).toMatch(/^PO-/);
      await api().post(`/api/purchasing/orders/${poId}/send`).set(as('owner')).expect(200);

      const before = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      const grn = await api()
        .post('/api/purchasing/receipts')
        .set(as('owner'))
        .send({ purchaseOrderId: poId, supplierInvoice: 'INV-77', items: [{ productId, quantity: 6, unitCost: '800' }] })
        .expect(201);
      expect(grn.body).toMatchObject({ netAmount: '4800', vatAmount: '768', total: '5568' });
      const after = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(after.stock).toBe(before.stock + 6);
      const expectedCost = ((before.stock * Number(before.cost) + 6 * 800) / (before.stock + 6)).toFixed(2);
      expect(after.cost.toFixed(2)).toBe(expectedCost);

      await api()
        .post('/api/purchasing/receipts')
        .set(as('owner'))
        .send({ purchaseOrderId: poId, items: [{ productId, quantity: 5, unitCost: '800' }] })
        .expect(400);
      const orders = await api().get('/api/purchasing/orders').set(as('owner')).expect(200);
      expect(orders.body[0].status).toBe('PARTIAL');

      await api().post(`/api/purchasing/suppliers/${supplierId}/payments`).set(as('owner')).send({ amount: '9999', method: 'BANK' }).expect(400);
      await api().post(`/api/purchasing/suppliers/${supplierId}/payments`).set(as('owner')).send({ amount: '5568', method: 'BANK', reference: 'EFT-1' }).expect(201);
      const s = await api().get(`/api/purchasing/suppliers/${supplierId}`).set(as('owner')).expect(200);
      expect(s.body.balance).toBe('0');
    });

    it('writes off damaged stock through an adjustment', async () => {
      await api().post('/api/inventory/adjustments').set(as('owner')).send({ productId, type: 'PURCHASE', quantity: 5, reason: 'old way' }).expect(400);
      await api().post('/api/inventory/adjustments').set(as('owner')).send({ productId, type: 'ADJUSTMENT', quantity: -1, reason: 'Dropped and broken' }).expect(201);
      const reorder = await api().get('/api/purchasing/reorder').set(as('owner')).expect(200);
      expect(Array.isArray(reorder.body)).toBe(true);
    });
  });

  describe('accounting statements and audit trail', () => {
    it('only accepts balanced manual journals, from the owner', async () => {
      await api()
        .post('/api/accounting/journals')
        .set(as('owner'))
        .send({ memo: 'Bad', lines: [{ accountCode: '3100', debit: '500' }, { accountCode: '1030', credit: '400' }] })
        .expect(400);
      await api()
        .post('/api/accounting/journals')
        .set(as('cashier'))
        .send({ memo: 'Drawings', lines: [{ accountCode: '3100', debit: '500' }, { accountCode: '1030', credit: '500' }] })
        .expect(403);
      await api()
        .post('/api/accounting/journals')
        .set(as('owner'))
        .send({ memo: 'Owner drawings', lines: [{ accountCode: '3100', debit: '500' }, { accountCode: '1030', credit: '500' }] })
        .expect(201);
    });

    it('produces a balanced trial balance and balance sheet', async () => {
      const tb = await api().get('/api/accounting/trial-balance').set(as('owner')).expect(200);
      expect(tb.body.balanced).toBe(true);
      expect(tb.body.totalDebit).toBe(tb.body.totalCredit);
      const bs = await api().get('/api/accounting/balance-sheet').set(as('owner')).expect(200);
      expect(bs.body.balanced).toBe(true);
      expect(bs.body.totalAssets).toBe(bs.body.totalLiabilitiesAndEquity);
    });

    it('matches the Inventory account to stock on hand at cost', async () => {
      const inv = await api().get('/api/accounting/ledger/1200').set(as('owner')).expect(200);
      const products = await prisma.product.findMany();
      const stockValue = products.reduce((s, p) => s + p.stock * Number(p.cost), 0);
      // Weighted-average rounding can leave a few cents.
      expect(Math.abs(Number(inv.body.closingBalance) - stockValue)).toBeLessThan(1);
    });

    it('shows the P&L, cash flow and analytics', async () => {
      const pl = await api().get('/api/accounting/profit-and-loss').set(as('owner')).expect(200);
      expect(pl.body.disclaimer).toContain('not certified');
      expect(Number(pl.body.revenue.returns)).toBe(900);
      const cf = await api().get('/api/accounting/cash-flow').set(as('owner')).expect(200);
      expect(cf.body.closingCash).toBe((Number(cf.body.openingCash) + Number(cf.body.netChange)).toFixed(2));
      await api().get('/api/reports/analytics').set(as('owner')).expect(200);
      await api().get('/api/accounting/profit-and-loss').set(as('cashier')).expect(403);
    });

    it('keeps an owner-only audit trail of sensitive actions', async () => {
      await api().get('/api/audit').set(as('cashier')).expect(403);
      const res = await api().get('/api/audit').set(as('owner')).expect(200);
      const actions = new Set(res.body.map((a: { action: string }) => a.action));
      for (const a of ['SALE_VOID', 'REFUND', 'EXPENSE_VOID', 'MANUAL_JOURNAL', 'CASH_SESSION_CLOSED', 'SUPPLIER_PAYMENT', 'CREDIT_LIMIT_CHANGE']) {
        expect(actions.has(a)).toBe(true);
      }
    });
  });

  describe('upgrading an existing store', () => {
    it('backfills the ledger from sales and stock recorded before accounting existed', async () => {
      const { LedgerService } = await import('../src/accounting/ledger.service.js');
      const ledger = app.get(LedgerService);
      await prisma.journalLine.deleteMany();
      await prisma.journalEntry.deleteMany();
      // Pretend refunds, receipts and payments never happened (they did not exist before the upgrade).
      await prisma.refundItem.deleteMany();
      await prisma.refund.deleteMany();
      await ledger.backfill();
      const entries = await prisma.journalEntry.count();
      expect(entries).toBeGreaterThan(0);
      const tb = await api().get('/api/accounting/trial-balance').set(as('owner')).expect(200);
      expect(tb.body.balanced).toBe(true);
    });
  });
});
