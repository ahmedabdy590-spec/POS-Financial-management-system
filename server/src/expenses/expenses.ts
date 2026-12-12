import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsDate, IsEnum, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { AuditService } from '../accounting/audit.service.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { money, toDecimal } from '../common/money.js';
import { IsMoney, IsOmittable } from '../common/validators.js';
import { CashSessionStatus, MoneyChannel, Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class CreateExpenseDto {
  /** Expense account code from the chart of accounts, e.g. 6000 Rent. */
  @Matches(/^[56]\d{3}$/, { message: 'accountCode must be an expense account (5xxx or 6xxx)' }) accountCode: string;
  @IsOmittable() @IsString() @MaxLength(300) description?: string;
  @IsMoney() amount: string;
  @IsOmittable() @Type(() => Date) @IsDate() spentAt?: Date;
  /** How it was paid. Cash taken from the till also needs paidFromTill. */
  @IsOmittable() @IsEnum(MoneyChannel) paidWith?: MoneyChannel;
  @IsOmittable() @IsString() @MaxLength(60) reference?: string;
  /** Petty cash from the till: counts against your open cash session. */
  @IsOmittable() @IsBoolean() paidFromTill?: boolean;
}

export class VoidExpenseDto {
  @IsString() @MinLength(3) @MaxLength(200) reason: string;
}

export class ExpenseQueryDto {
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
  @IsOptional() @IsString() category?: string;
}

@Injectable()
export class ExpensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async list(q: ExpenseQueryDto) {
    const [expenses, accounts] = await Promise.all([
      this.prisma.expense.findMany({
        where: {
          ...(q.category ? { category: q.category } : {}),
          spentAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) },
        },
        include: {
          createdBy: { select: { name: true } },
          voidedBy: { select: { name: true } },
          account: { select: { code: true, name: true } },
        },
        orderBy: { spentAt: 'desc' },
        take: 500,
      }),
      this.prisma.account.findMany({
        where: { type: 'EXPENSE', isActive: true, code: { startsWith: '6' } },
        select: { code: true, name: true },
        orderBy: { code: 'asc' },
      }),
    ]);
    const total = expenses.filter((e) => !e.voidedAt).reduce((sum, e) => sum.plus(e.amount.toString()), toDecimal(0));
    return { total: money(total), count: expenses.length, accounts, expenses };
  }

  async create(user: AuthUser, dto: CreateExpenseDto) {
    const account = await this.prisma.account.findUnique({ where: { code: dto.accountCode } });
    if (!account || account.type !== 'EXPENSE' || !account.isActive) throw new BadRequestException('Choose an active expense account');
    const paidWith = dto.paidFromTill ? MoneyChannel.CASH : (dto.paidWith ?? MoneyChannel.CASH);
    let cashSessionId: string | undefined;
    if (dto.paidFromTill) {
      const session = await this.prisma.cashSession.findFirst({
        where: { openedById: user.id, status: CashSessionStatus.OPEN },
      });
      if (!session) throw new BadRequestException('Open a cash session before paying from the till');
      cashSessionId = session.id;
    }
    return this.prisma.$transaction(async (tx) => {
      const expense = await tx.expense.create({
        data: {
          category: account.name,
          accountId: account.id,
          description: dto.description,
          amount: dto.amount,
          spentAt: dto.spentAt,
          paidWith,
          reference: dto.reference,
          paidFromTill: dto.paidFromTill ?? false,
          cashSessionId,
          createdById: user.id,
        },
      });
      await this.ledger.postExpense(tx, {
        id: expense.id,
        accountCode: account.code,
        amount: dto.amount,
        channel: paidWith,
        memo: `Expense: ${account.name}${dto.description ? ` - ${dto.description}` : ''}`,
        userId: user.id,
        date: dto.spentAt,
      });
      return expense;
    });
  }

  /** Expenses are never edited or deleted: a void posts a reversing journal and keeps the record. */
  async void(user: AuthUser, id: string, dto: VoidExpenseDto) {
    return this.prisma.$transaction(async (tx) => {
      const expense = await tx.expense.findUnique({ where: { id }, include: { cashSession: true } });
      if (!expense) throw new NotFoundException('Expense not found');
      if (expense.cashSession?.status === CashSessionStatus.CLOSED) {
        throw new BadRequestException('This petty-cash expense belongs to a closed cash session and cannot be voided');
      }
      const marked = await tx.expense.updateMany({
        where: { id, voidedAt: null },
        data: { voidedAt: new Date(), voidedById: user.id, voidReason: dto.reason },
      });
      if (marked.count === 0) throw new BadRequestException('This expense is already voided');
      await this.ledger.reverse(tx, { source: 'EXPENSE', sourceId: id }, 'EXPENSE_VOID', `Void expense: ${dto.reason}`, user.id);
      await this.audit.log(tx, {
        userId: user.id,
        action: 'EXPENSE_VOID',
        entity: 'Expense',
        entityId: id,
        details: { amount: expense.amount.toString(), category: expense.category, reason: dto.reason },
      });
      return tx.expense.findUniqueOrThrow({ where: { id } });
    });
  }
}

@Roles(Role.OWNER, Role.MANAGER)
@Controller('expenses')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Get() list(@Query() q: ExpenseQueryDto) {
    return this.expenses.list(q);
  }

  @Post() create(@CurrentUser() user: AuthUser, @Body() dto: CreateExpenseDto) {
    return this.expenses.create(user, dto);
  }

  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidExpenseDto) {
    return this.expenses.void(user, id, dto);
  }
}

@Module({ controllers: [ExpensesController], providers: [ExpensesService] })
export class ExpensesModule {}
