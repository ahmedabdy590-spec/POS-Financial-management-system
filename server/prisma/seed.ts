// Demo data for local development. Run with: npx prisma db seed
// Every product here is clearly FAKE demo data. Demo users come from .env, never from code.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import bcrypt from 'bcrypt';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { MovementType, Role } from '../src/generated/prisma/enums.js';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL ?? '' }),
});

const categories = ['Robotics Kits', 'Sensors', 'Microcontrollers', 'AI Accessories', 'Tools & Parts'];

// [sku, name, category, price (KES, VAT inclusive), cost, stock]
const products: [string, string, string, string, string, number][] = [
  ['DEMO-KIT-001', 'Hufan Demo Starter Robot Kit', 'Robotics Kits', '5800.00', '3900.00', 12],
  ['DEMO-KIT-002', 'Hufan Demo Line-Follower Kit', 'Robotics Kits', '3480.00', '2200.00', 8],
  ['DEMO-SEN-001', 'Demo Ultrasonic Distance Sensor', 'Sensors', '450.00', '250.00', 40],
  ['DEMO-SEN-002', 'Demo Infrared Obstacle Sensor', 'Sensors', '290.00', '150.00', 3],
  ['DEMO-SEN-003', 'Demo Temperature & Humidity Sensor', 'Sensors', '580.00', '320.00', 25],
  ['DEMO-MCU-001', 'Demo Microcontroller Board', 'Microcontrollers', '1740.00', '1100.00', 20],
  ['DEMO-MCU-002', 'Demo Wi-Fi Dev Board', 'Microcontrollers', '1160.00', '700.00', 15],
  ['DEMO-AI-001', 'Demo AI Camera Module', 'AI Accessories', '4640.00', '3100.00', 6],
  ['DEMO-AI-002', 'Demo Voice Recognition Module', 'AI Accessories', '2320.00', '1500.00', 4],
  ['DEMO-TLS-001', 'Demo Servo Motor', 'Tools & Parts', '696.00', '400.00', 30],
  ['DEMO-TLS-002', 'Demo Jumper Wire Pack', 'Tools & Parts', '232.00', '90.00', 60],
  ['DEMO-TLS-003', 'Demo Rechargeable Battery Pack', 'Tools & Parts', '1392.00', '850.00', 2],
];

async function seedUser(role: Role, prefix: string, name: string) {
  const email = process.env[`SEED_${prefix}_EMAIL`];
  const password = process.env[`SEED_${prefix}_PASSWORD`];
  if (!email || !password) {
    console.log(`  - skipped ${role}: set SEED_${prefix}_EMAIL and SEED_${prefix}_PASSWORD in server/.env`);
    return null;
  }
  const user = await prisma.user.upsert({
    where: { email: email.toLowerCase() },
    update: {},
    create: { email: email.toLowerCase(), name, role, passwordHash: await bcrypt.hash(password, 12) },
  });
  console.log(`  - ${role}: ${user.email}`);
  return user;
}

async function main() {
  console.log('Seeding Hufan POS demo data...');
  const owner = await seedUser(Role.OWNER, 'OWNER', 'Demo Owner');
  await seedUser(Role.MANAGER, 'MANAGER', 'Demo Manager');
  await seedUser(Role.CASHIER, 'CASHIER', 'Demo Cashier');

  const categoryIds = new Map<string, string>();
  for (const name of categories) {
    const c = await prisma.category.upsert({ where: { name }, update: {}, create: { name } });
    categoryIds.set(name, c.id);
  }

  // Once the books have started, new demo stock must be posted too (Inventory vs Opening Balance Equity).
  // Before that, the API backfills the ledger from stock on its first start.
  const booksStarted = (await prisma.journalEntry.count()) > 0;
  const [inventoryAcc, equityAcc] = await Promise.all([
    prisma.account.findUnique({ where: { code: '1200' } }),
    prisma.account.findUnique({ where: { code: '3900' } }),
  ]);

  let created = 0;
  for (const [sku, name, category, price, cost, stock] of products) {
    const exists = await prisma.product.findUnique({ where: { sku } });
    if (exists) continue;
    const product = await prisma.product.create({
      data: { sku, name, price, cost, stock, categoryId: categoryIds.get(category) },
    });
    if (owner && stock > 0) {
      await prisma.inventoryMovement.create({
        data: { productId: product.id, type: MovementType.PURCHASE, quantity: stock, unitCost: cost, reason: 'Demo opening stock', userId: owner.id },
      });
      if (booksStarted && inventoryAcc && equityAcc) {
        const value = (Number(cost) * stock).toFixed(2);
        await prisma.journalEntry.create({
          data: {
            source: 'OPENING_STOCK',
            sourceId: product.id,
            memo: `Opening stock: ${name}`,
            createdById: owner.id,
            lines: {
              create: [
                { accountId: inventoryAcc.id, debit: value, credit: '0' },
                { accountId: equityAcc.id, debit: '0', credit: value },
              ],
            },
          },
        });
      }
    }
    created++;
  }
  console.log(`  - ${categories.length} categories, ${created} new demo products`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
