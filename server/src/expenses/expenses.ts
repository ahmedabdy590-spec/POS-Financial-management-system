import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsDate, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { IsMoney, IsOmittable } from '../common/validators.js';
import { money, toDecimal } from '../common/money.js';
import { CashSessionStatus, Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const EXPENSE_CATEGORIES = ['Rent', 'Utilities', 'Salaries', 'Stock transport', 'Marketing', 'Repairs', 'Supplies', 'Other'];

export class CreateExpenseDto {
  @IsString() @MinLength(2) @MaxLength(60) category: string;
  @IsOmittable() @IsString() @MaxLength(300) description?: string;
  @IsMoney() amount: string;
  @IsOmittable() @Type(() => Date) @IsDate() spentAt?: Date;
  /** Cash taken from the till: counts against your open cash session. */
  @IsOmittable() @IsBoolean() paidFromTill?: boolean;
}

export class UpdateExpenseDto {
  @IsOmittable() @IsString() @MinLength(2) @MaxLength(60) category?: string;
  @IsOmittable() @IsString() @MaxLength(300) description?: string;
  @IsOmittable() @IsMoney() amount?: string;
  @IsOmittable() @Type(() => Date) @IsDate() spentAt?: Date;
}

export class ExpenseQueryDto {
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
  @IsOptional() @IsString() category?: string;
}

@Injectable()
export class ExpensesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: ExpenseQueryDto) {
    const expenses = await this.prisma.expense.findMany({
      where: {
        ...(q.category ? { category: q.category } : {}),
        spentAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) },
      },
      include: { createdBy: { select: { name: true } } },
      orderBy: { spentAt: 'desc' },
      take: 500,
    });
    const total = expenses.reduce((sum, e) => sum.plus(e.amount.toString()), toDecimal(0));
    return { total: money(total), count: expenses.length, categories: EXPENSE_CATEGORIES, expenses };
  }

  async create(user: AuthUser, dto: CreateExpenseDto) {
    let cashSessionId: string | undefined;
    if (dto.paidFromTill) {
      const session = await this.prisma.cashSession.findFirst({
        where: { openedById: user.id, status: CashSessionStatus.OPEN },
      });
      if (!session) throw new BadRequestException('Open a cash session before paying from the till');
      cashSessionId = session.id;
    }
    return this.prisma.expense.create({
      data: { ...dto, paidFromTill: dto.paidFromTill ?? false, cashSessionId, createdById: user.id },
    });
  }

  async update(id: string, dto: UpdateExpenseDto) {
    const expense = await this.prisma.expense.findUniqueOrThrow({
      where: { id },
      include: { cashSession: true },
    });
    if (expense.cashSession?.status === CashSessionStatus.CLOSED) {
      throw new BadRequestException('This expense belongs to a closed cash session and cannot be changed');
    }
    return this.prisma.expense.update({ where: { id }, data: dto });
  }

  async remove(id: string) {
    const expense = await this.prisma.expense.findUniqueOrThrow({
      where: { id },
      include: { cashSession: true },
    });
    if (expense.cashSession?.status === CashSessionStatus.CLOSED) {
      throw new BadRequestException('This expense belongs to a closed cash session and cannot be deleted');
    }
    await this.prisma.expense.delete({ where: { id } });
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

  @Patch(':id') update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateExpenseDto) {
    return this.expenses.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.remove(id);
  }
}

@Module({ controllers: [ExpensesController], providers: [ExpensesService] })
export class ExpensesModule {}
