import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { Prisma } from '../generated/prisma/client.js';
import { Role } from '../generated/prisma/enums.js';
import { SalesService } from './sales.service.js';

const cashier = { id: 'u1', email: 'c@example.com', name: 'Cashier', role: Role.CASHIER };
const config = {
  storeName: 'Test',
  currency: 'KES',
  taxRate: '0.16',
  pricesIncludeTax: true,
  discountLimits: { OWNER: 100, MANAGER: 50, CASHIER: 10 },
  loyaltySpendPerPoint: 100,
  loyaltyPointValue: 1,
};
const product = { id: 'p1', name: 'Demo Servo', sku: 'DEMO-1', price: new Decimal('1160'), cost: new Decimal('700'), stock: 5, isActive: true };
const KEY = '11111111-1111-4111-8111-111111111111';

function makePrisma() {
  const tx = {
    product: {
      findMany: vi.fn().mockResolvedValue([product]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    sale: { create: vi.fn().mockImplementation(({ data }) => Promise.resolve({ ...data, id: 's1', number: 7 })) },
    inventoryMovement: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    customer: { update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    $executeRaw: vi.fn().mockResolvedValue(1),
  };
  const prisma = {
    sale: { findUnique: vi.fn().mockResolvedValue(null) },
    cashSession: { findFirst: vi.fn().mockResolvedValue({ id: 'cs1' }) },
    customer: { findUnique: vi.fn() },
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const ledger = { postSale: vi.fn(), post: vi.fn(), reverse: vi.fn() };
  const audit = { log: vi.fn() };
  const promotions = { claim: vi.fn() };
  const make = () => new SalesService(prisma as never, config, ledger as never, audit as never, promotions as never);
  return { prisma, tx, ledger, audit, make };
}

const dto = (over: Record<string, unknown> = {}) =>
  ({
    idempotencyKey: KEY,
    items: [{ productId: 'p1', quantity: 2 }],
    payments: [{ method: 'CASH', amount: '3000' }],
    ...over,
  }) as never;

describe('SalesService.checkout', () => {
  it('recalculates totals from database prices and records stock movements', async () => {
    const { tx, make } = makePrisma();
    const service = make();
    const sale = await service.checkout(cashier, dto());

    const data = tx.sale.create.mock.calls[0][0].data;
    expect(data.total).toBe('2320.00');
    expect(data.taxAmount).toBe('320.00');
    expect(data.changeDue).toBe('680.00');
    expect(data.items.create[0]).toMatchObject({ productName: 'Demo Servo', unitPrice: '1160.00', unitCost: '700', quantity: 2 });
    expect(tx.product.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', stock: { gte: 2 } },
      data: { stock: { decrement: 2 } },
    });
    expect(tx.inventoryMovement.createMany.mock.calls[0][0].data[0]).toMatchObject({ type: 'SALE', quantity: -2 });
    expect(sale.receiptNo).toBe('HUF-000007');
    expect(sale.replayed).toBe(false);
  });

  it('rejects insufficient stock before creating anything', async () => {
    const { tx, make } = makePrisma();
    const service = make();
    await expect(service.checkout(cashier, dto({ items: [{ productId: 'p1', quantity: 6 }] }))).rejects.toThrow(ConflictException);
    expect(tx.sale.create).not.toHaveBeenCalled();
  });

  it('rolls back when a parallel sale took the stock (guarded decrement fails)', async () => {
    const { tx, make } = makePrisma();
    tx.product.updateMany.mockResolvedValue({ count: 0 });
    const service = make();
    await expect(service.checkout(cashier, dto())).rejects.toThrow(ConflictException);
    expect(tx.sale.create).not.toHaveBeenCalled();
  });

  it('rejects a short payment', async () => {
    const { make } = makePrisma();
    const service = make();
    await expect(service.checkout(cashier, dto({ payments: [{ method: 'CASH', amount: '100' }] }))).rejects.toThrow(
      BadRequestException,
    );
  });

  it('requires an open cash session', async () => {
    const { prisma, make } = makePrisma();
    prisma.cashSession.findFirst.mockResolvedValue(null);
    const service = make();
    await expect(service.checkout(cashier, dto())).rejects.toThrow('Open a cash session');
  });

  it('returns the existing sale when the same key is sent again', async () => {
    const { prisma, tx, make } = makePrisma();
    prisma.sale.findUnique.mockResolvedValue({ id: 's1', number: 3, createdById: 'u1' });
    const service = make();
    const sale = await service.checkout(cashier, dto());
    expect(sale.replayed).toBe(true);
    expect(sale.receiptNo).toBe('HUF-000003');
    expect(tx.sale.create).not.toHaveBeenCalled();
  });

  it('returns the winning sale when two identical requests race', async () => {
    const { prisma, tx, make } = makePrisma();
    tx.sale.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint', { code: 'P2002', clientVersion: 'test' }),
    );
    prisma.sale.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 's9', number: 9, createdById: 'u1' });
    const service = make();
    const sale = await service.checkout(cashier, dto());
    expect(sale).toMatchObject({ id: 's9', replayed: true });
  });

  it('refuses a key that another user already used', async () => {
    const { prisma, make } = makePrisma();
    prisma.sale.findUnique.mockResolvedValue({ id: 's1', number: 3, createdById: 'someone-else' });
    const service = make();
    await expect(service.checkout(cashier, dto())).rejects.toThrow(ConflictException);
  });

  it('rejects the same product listed twice', async () => {
    const { make } = makePrisma();
    const service = make();
    await expect(
      service.checkout(cashier, dto({ items: [{ productId: 'p1', quantity: 1 }, { productId: 'p1', quantity: 1 }] })),
    ).rejects.toThrow(BadRequestException);
  });

  it('posts the sale to the ledger inside the transaction', async () => {
    const { ledger, make } = makePrisma();
    await make().checkout(cashier, dto());
    expect(ledger.postSale).toHaveBeenCalledTimes(1);
    const posting = ledger.postSale.mock.calls[0][1];
    expect(posting.cost.toString()).toBe('1400');
    expect(posting.changeDue.toString()).toBe('680');
  });

  it('stops a cashier giving more than their discount limit', async () => {
    const { tx, make } = makePrisma();
    await expect(make().checkout(cashier, dto({ discount: '500' }))).rejects.toThrow(ForbiddenException);
    expect(tx.sale.create).not.toHaveBeenCalled();
  });

  it('lets a manager give a bigger discount and audits it', async () => {
    const { audit, make } = makePrisma();
    await make().checkout({ ...cashier, role: Role.MANAGER }, dto({ discount: '500' }));
    expect(audit.log.mock.calls[0][1]).toMatchObject({ action: 'SALE_DISCOUNT' });
  });

  it('needs a customer for store credit or account payments', async () => {
    const { make } = makePrisma();
    await expect(
      make().checkout(cashier, dto({ payments: [{ method: 'ACCOUNT', amount: '2320' }] })),
    ).rejects.toThrow('Choose the customer');
  });

  it('refuses a sale that would pass the customer credit limit', async () => {
    const { prisma, tx, make } = makePrisma();
    prisma.customer.findUnique.mockResolvedValue({ id: 'c1' });
    tx.$executeRaw.mockResolvedValue(0);
    await expect(
      make().checkout(cashier, dto({ customerId: 'c1', payments: [{ method: 'ACCOUNT', amount: '2320' }] })),
    ).rejects.toThrow('credit limit');
  });
});
