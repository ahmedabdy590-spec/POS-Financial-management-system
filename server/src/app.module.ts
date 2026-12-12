import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AccountingModule } from './accounting/accounting.module.js';
import { AppController } from './app.controller.js';
import { AuthModule } from './auth/auth.module.js';
import { CashSessionsModule } from './cash-sessions/cash-sessions.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { posConfig } from './config/pos.config.js';
import { CustomersModule } from './customers/customers.js';
import { ExpensesModule } from './expenses/expenses.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { PurchasingModule } from './purchasing/purchasing.js';
import { ReportsModule } from './reports/reports.js';
import { SalesModule } from './sales/sales.module.js';
import { UsersModule } from './users/users.js';

/** Stops the app at startup if a required setting is missing or unsafe. */
function validateEnv(env: Record<string, unknown>) {
  for (const key of ['DATABASE_URL', 'JWT_SECRET']) {
    if (typeof env[key] !== 'string' || env[key] === '') {
      throw new Error(`${key} is missing. Copy server/.env.example to server/.env and fill it in.`);
    }
  }
  if ((env.JWT_SECRET as string).length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters long.');
  }
  return env;
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [posConfig], validate: validateEnv }),
    PrismaModule,
    AccountingModule,
    AuthModule,
    UsersModule,
    CatalogModule,
    CustomersModule,
    ExpensesModule,
    CashSessionsModule,
    SalesModule,
    PurchasingModule,
    ReportsModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
