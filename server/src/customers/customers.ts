import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { IsEmail, IsEnum, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuditService } from '../accounting/audit.service.js';
import { ACC, channelAccount } from '../accounting/chart.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { money, toDecimal } from '../common/money.js';
import { IsMoney, IsOmittable } from '../common/validators.js';
import { posConfig, type PosConfig } from '../config/pos.config.js';
import { CustomerType, MoneyChannel, Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

const PHONE = /^\+?[0-9 ]{7,15}$/;
const KRA_PIN = /^[A-Z]\d{9}[A-Z]$/i;

export class CreateCustomerDto {
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @IsOmittable() @Matches(PHONE, { message: 'phone must be a valid phone number' }) phone?: string;
  @IsOmittable() @IsEmail() email?: string;
  @IsOmittable() @IsEnum(CustomerType) type?: CustomerType;
  @IsOmittable() @Matches(KRA_PIN, { message: 'kraPin must look like P051234567X' }) kraPin?: string;
}

export class UpdateCustomerDto {
  @IsOmittable() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOmittable() @Matches(PHONE, { message: 'phone must be a valid phone number' }) phone?: string;
  @IsOmittable() @IsEmail() email?: string;
  @IsOmittable() @IsEnum(CustomerType) type?: CustomerType;
  @IsOmittable() @Matches(KRA_PIN, { message: 'kraPin must look like P051234567X' }) kraPin?: string;
}

export class CreditLimitDto {
  @IsMoney() creditLimit: string;
}

export class CustomerPaymentDto {
  @IsMoney() amount: string;
  @IsEnum(MoneyChannel) method: MoneyChannel;
  @IsOmittable() @IsString() @MaxLength(60) reference?: string;
}

export class RedeemPointsDto {
  @IsInt() @Min(1) @Max(1_000_000) points: number;
}

export class CustomerQueryDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

const dec = (v: { toString(): string } | null | undefined) => toDecimal((v ?? 0).toString());

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    @Inject(posConfig.KEY) private readonly config: PosConfig,
  ) {}

  list(q: CustomerQueryDto) {
    return this.prisma.customer.findMany({
      where: q.search
        ? { OR: [{ name: { contains: q.search, mode: 'insensitive' } }, { phone: { contains: q.search } }] }
        : {},
      orderBy: { name: 'asc' },
      take: 200,
    });
  }

  /** Customer profile: balances, lifetime value, favourite products and history. */
  async profile(id: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id } });
    if (!customer) throw new NotFoundException('Customer not found');
    const [sales, stats, favourites, payments, refunds] = await Promise.all([
      this.prisma.sale.findMany({
        where: { customerId: id },
        select: { id: true, number: true, total: true, status: true, createdAt: true, refundedAmount: true, loyaltyEarned: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      this.prisma.sale.aggregate({ where: { customerId: id, status: 'COMPLETED' }, _sum: { total: true, refundedAmount: true }, _count: true, _max: { createdAt: true } }),
      this.prisma.saleItem.groupBy({
        by: ['productName'],
        where: { sale: { customerId: id, status: 'COMPLETED' } },
        _sum: { quantity: true },
        orderBy: { _sum: { quantity: 'desc' } },
        take: 5,
      }),
      this.prisma.customerPayment.findMany({ where: { customerId: id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      this.prisma.refund.findMany({ where: { customerId: id }, select: { number: true, amount: true, method: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 50 }),
    ]);
    const lifetime = dec(stats._sum.total).minus(dec(stats._sum.refundedAmount));
    return {
      ...customer,
      availableCredit: money(Decimal.max(dec(customer.creditLimit).minus(customer.balance.toString()), 0)),
      pointsValue: money(toDecimal(customer.loyaltyPoints).times(this.config.loyaltyPointValue)),
      stats: {
        visits: stats._count,
        lifetimeValue: money(lifetime),
        averageBasket: stats._count ? money(lifetime.dividedBy(stats._count)) : '0.00',
        lastVisit: stats._max.createdAt,
      },
      favourites: favourites.map((f) => ({ name: f.productName, quantity: f._sum.quantity ?? 0 })),
      sales: sales.map((s) => ({ ...s, receiptNo: `HUF-${String(s.number).padStart(6, '0')}` })),
      payments,
      refunds: refunds.map((r) => ({ ...r, creditNoteNo: `CN-${String(r.number).padStart(6, '0')}` })),
    };
  }

  create(dto: CreateCustomerDto) {
    return this.prisma.customer.create({ data: { ...dto, kraPin: dto.kraPin?.toUpperCase() } });
  }

  update(id: string, dto: UpdateCustomerDto) {
    return this.prisma.customer.update({ where: { id }, data: { ...dto, kraPin: dto.kraPin?.toUpperCase() } });
  }

  async setCreditLimit(user: AuthUser, id: string, dto: CreditLimitDto) {
    const before = await this.prisma.customer.findUniqueOrThrow({ where: { id } });
    if (toDecimal(dto.creditLimit).lessThan(before.balance.toString())) {
      throw new BadRequestException(`The customer already owes ${before.balance.toString()}; the limit cannot be lower`);
    }
    const customer = await this.prisma.customer.update({ where: { id }, data: { creditLimit: dto.creditLimit } });
    await this.audit.log(this.prisma, {
      userId: user.id,
      action: 'CREDIT_LIMIT_CHANGE',
      entity: 'Customer',
      entityId: id,
      details: { from: before.creditLimit.toString(), to: dto.creditLimit },
    });
    return customer;
  }

  /** The customer pays down their account (accounts receivable). */
  async receivePayment(user: AuthUser, id: string, dto: CustomerPaymentDto) {
    return this.prisma.$transaction(async (tx) => {
      const ok = await tx.customer.updateMany({
        where: { id, balance: { gte: dto.amount } },
        data: { balance: { decrement: dto.amount } },
      });
      if (ok.count === 0) {
        const c = await tx.customer.findUnique({ where: { id } });
        throw new BadRequestException(c ? `${c.name} only owes ${c.balance.toString()}` : 'Customer not found');
      }
      const customer = await tx.customer.findUniqueOrThrow({ where: { id } });
      const payment = await tx.customerPayment.create({
        data: { customerId: id, amount: dto.amount, method: dto.method, reference: dto.reference, createdById: user.id },
      });
      await this.ledger.post(tx, {
        source: 'CUSTOMER_PAYMENT',
        sourceId: payment.id,
        memo: `Payment from ${customer.name}${dto.reference ? ` (${dto.reference})` : ''}`,
        userId: user.id,
        lines: [
          { account: channelAccount(dto.method), debit: dto.amount },
          { account: ACC.RECEIVABLES, credit: dto.amount },
        ],
      });
      await this.audit.log(tx, {
        userId: user.id,
        action: 'CUSTOMER_PAYMENT',
        entity: 'Customer',
        entityId: id,
        details: { amount: dto.amount, method: dto.method },
      });
      return payment;
    });
  }

  /** Loyalty points become store credit the customer can spend at the till. */
  async redeemPoints(user: AuthUser, id: string, dto: RedeemPointsDto) {
    const value = toDecimal(dto.points).times(this.config.loyaltyPointValue);
    return this.prisma.$transaction(async (tx) => {
      const ok = await tx.customer.updateMany({
        where: { id, loyaltyPoints: { gte: dto.points } },
        data: { loyaltyPoints: { decrement: dto.points }, storeCredit: { increment: money(value) } },
      });
      if (ok.count === 0) throw new BadRequestException('The customer does not have that many points');
      const customer = await tx.customer.findUniqueOrThrow({ where: { id } });
      await this.ledger.post(tx, {
        source: 'LOYALTY',
        sourceId: id,
        memo: `${dto.points} points redeemed by ${customer.name}`,
        userId: user.id,
        lines: [
          { account: ACC.LOYALTY, debit: value },
          { account: ACC.STORE_CREDIT, credit: value },
        ],
      });
      await this.audit.log(tx, {
        userId: user.id,
        action: 'LOYALTY_REDEEMED',
        entity: 'Customer',
        entityId: id,
        details: { points: dto.points, value: money(value) },
      });
      return customer;
    });
  }

  /** Only customers with nothing owed either way can be removed; past sales keep their totals. */
  async remove(id: string) {
    const c = await this.prisma.customer.findUniqueOrThrow({ where: { id } });
    if (!dec(c.balance).isZero() || !dec(c.storeCredit).isZero()) {
      throw new BadRequestException('This customer has an account balance or store credit and cannot be removed');
    }
    await this.prisma.customer.delete({ where: { id } });
  }
}

@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get() list(@Query() q: CustomerQueryDto) {
    return this.customers.list(q);
  }

  @Get(':id') profile(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.profile(id);
  }

  @Post() create(@Body() dto: CreateCustomerDto) {
    return this.customers.create(dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCustomerDto) {
    return this.customers.update(id, dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Patch(':id/credit-limit')
  creditLimit(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreditLimitDto) {
    return this.customers.setCreditLimit(user, id, dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Post(':id/payments')
  pay(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CustomerPaymentDto) {
    return this.customers.receivePayment(user, id, dto);
  }

  @Post(':id/redeem')
  @HttpCode(200)
  redeem(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RedeemPointsDto) {
    return this.customers.redeemPoints(user, id, dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.remove(id);
  }
}

@Module({ controllers: [CustomersController], providers: [CustomersService] })
export class CustomersModule {}
