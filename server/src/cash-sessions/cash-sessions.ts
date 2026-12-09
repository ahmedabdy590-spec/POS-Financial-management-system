import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { IsString, MaxLength } from 'class-validator';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { IsMoney, IsOmittable } from '../common/validators.js';
import { cashSessionVariance, money, toDecimal } from '../common/money.js';
import { CashSessionStatus, PaymentMethod, Role, SaleStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class OpenSessionDto {
  @IsMoney() openingFloat: string;
}

export class CloseSessionDto {
  @IsMoney() countedCash: string;
  @IsOmittable() @IsString() @MaxLength(300) notes?: string;
}

@Injectable()
export class CashSessionsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Cash figures for a session, from stored sales and till expenses. */
  async summarize(sessionId: string) {
    const [cashPayments, change, tillExpenses, salesCount] = await Promise.all([
      this.prisma.payment.aggregate({
        _sum: { amount: true },
        where: { method: PaymentMethod.CASH, sale: { cashSessionId: sessionId, status: SaleStatus.COMPLETED } },
      }),
      this.prisma.sale.aggregate({
        _sum: { changeDue: true },
        where: { cashSessionId: sessionId, status: SaleStatus.COMPLETED },
      }),
      this.prisma.expense.aggregate({
        _sum: { amount: true },
        where: { cashSessionId: sessionId, paidFromTill: true },
      }),
      this.prisma.sale.count({ where: { cashSessionId: sessionId, status: SaleStatus.COMPLETED } }),
    ]);
    return {
      cashReceived: (cashPayments._sum.amount ?? 0).toString(),
      changeGiven: (change._sum.changeDue ?? 0).toString(),
      tillExpenses: (tillExpenses._sum.amount ?? 0).toString(),
      salesCount,
    };
  }

  async current(user: AuthUser) {
    const session = await this.prisma.cashSession.findFirst({
      where: { openedById: user.id, status: CashSessionStatus.OPEN },
    });
    if (!session) return { session: null };
    const figures = await this.summarize(session.id);
    const expectedNow = toDecimal(session.openingFloat.toString())
      .plus(figures.cashReceived)
      .minus(figures.changeGiven)
      .minus(figures.tillExpenses);
    return { session, ...figures, expectedCash: money(expectedNow) };
  }

  async open(user: AuthUser, dto: OpenSessionDto) {
    const existing = await this.prisma.cashSession.findFirst({
      where: { openedById: user.id, status: CashSessionStatus.OPEN },
    });
    if (existing) throw new ConflictException('You already have an open cash session');
    return this.prisma.cashSession.create({
      data: { openingFloat: dto.openingFloat, openedById: user.id },
    });
  }

  async close(user: AuthUser, id: string, dto: CloseSessionDto) {
    const session = await this.prisma.cashSession.findUnique({ where: { id } });
    if (!session) throw new NotFoundException('Cash session not found');
    if (session.status !== CashSessionStatus.OPEN) throw new BadRequestException('This session is already closed');
    if (session.openedById !== user.id && user.role === Role.CASHIER) {
      throw new ForbiddenException('You can only close your own cash session');
    }
    const figures = await this.summarize(id);
    const result = cashSessionVariance({
      openingFloat: session.openingFloat.toString(),
      ...figures,
      countedCash: dto.countedCash,
    });
    // status: OPEN in the where clause stops two people closing the same session twice.
    const closed = await this.prisma.cashSession.updateMany({
      where: { id, status: CashSessionStatus.OPEN },
      data: {
        status: CashSessionStatus.CLOSED,
        closedById: user.id,
        closedAt: new Date(),
        expectedCash: money(result.expectedCash),
        countedCash: money(result.countedCash),
        variance: money(result.variance),
        notes: dto.notes,
      },
    });
    if (closed.count === 0) throw new BadRequestException('This session is already closed');
    return { ...(await this.prisma.cashSession.findUniqueOrThrow({ where: { id } })), ...figures };
  }

  list() {
    return this.prisma.cashSession.findMany({
      include: {
        openedBy: { select: { name: true } },
        closedBy: { select: { name: true } },
        _count: { select: { sales: true } },
      },
      orderBy: { openedAt: 'desc' },
      take: 100,
    });
  }
}

@Controller('cash-sessions')
export class CashSessionsController {
  constructor(private readonly sessions: CashSessionsService) {}

  @Get('current') current(@CurrentUser() user: AuthUser) {
    return this.sessions.current(user);
  }

  @Post('open') open(@CurrentUser() user: AuthUser, @Body() dto: OpenSessionDto) {
    return this.sessions.open(user, dto);
  }

  @Post(':id/close')
  @HttpCode(200)
  close(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseSessionDto) {
    return this.sessions.close(user, id, dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Get()
  list() {
    return this.sessions.list();
  }
}

@Module({
  controllers: [CashSessionsController],
  providers: [CashSessionsService],
  exports: [CashSessionsService],
})
export class CashSessionsModule {}
