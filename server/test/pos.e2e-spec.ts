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

    await prisma.$executeRawUnsafe(
      'TRUNCATE "Payment","SaleItem","InventoryMovement","Sale","Expense","CashSession","Product","Category","Customer","User" CASCADE',
    );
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
      await api().post('/api/expenses').set(as('owner')).send({ category: 'Rent', amount: '15000.50' }).expect(201);
      await api().post('/api/expenses').set(as('owner')).send({ category: 'Utilities', amount: '2499.50' }).expect(201);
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
});
