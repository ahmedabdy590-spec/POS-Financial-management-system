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
import { Decimal } from 'decimal.js';
import { IsEnum, IsString, MaxLength, MinLength } from 'class-validator';
import { AuditService } from '../accounting/audit.service.js';
import { ACC } from '../accounting/chart.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { cashSessionVariance, money, toDecimal } from '../common/money.js';
import { IsMoney, IsOmittable } from '../common/validators.js';
import { CashMovementType, CashSessionStatus, PaymentMethod, Role, SaleStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class OpenSessionDto {
  @IsMoney() openingFloat: string;
}

export class CloseSessionDto {
  @IsMoney() countedCash: string;
  @IsOmittable() @IsString() @MaxLength(300) notes?: string;
}

export class CashMovementDto {
  /** DROP = cash taken to the bank or safe. PAY_IN = cash added to the till. */
  @IsEnum(CashMovementType) type: CashMovementType;
  @IsMoney() amount: string;
  @IsString() @MinLength(3) @MaxLength(200) reason: string;
}

const dec = (v: { toString(): string } | null | undefined) => toDecimal((v ?? 0).toString());

@Injectable()
export class CashSessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  /** Cash figures for a session from stored sales, refunds, till expenses, drops and pay-ins. */
  async summarize(sessionId: string) {
    const [cashPayments, change, tillExpenses, refunds, movements, salesCount] = await Promise.all([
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
        where: { cashSessionId: sessionId, paidFromTill: true, voidedAt: null },
      }),
      this.prisma.refund.aggregate({ _sum: { amount: true }, where: { cashSessionId: sessionId, method: 'CASH' } }),
      this.prisma.cashMovement.groupBy({ by: ['type'], _sum: { amount: true }, where: { cashSessionId: sessionId } }),
      this.prisma.sale.count({ where: { cashSessionId: sessionId, status: SaleStatus.COMPLETED } }),
    ]);
    const mv = (t: CashMovementType) => dec(movements.find((m) => m.type === t)?._sum.amount);
    return {
      cashReceived: money(dec(cashPayments._sum.amount)),
      changeGiven: money(dec(change._sum.changeDue)),
      tillExpenses: money(dec(tillExpenses._sum.amount)),
      cashRefunds: money(dec(refunds._sum.amount)),
      payIns: money(mv('PAY_IN')),
      drops: money(mv('DROP')),
      salesCount,
    };
  }

  private expected(openingFloat: { toString(): string }, f: Awaited<ReturnType<CashSessionsService['summarize']>>) {
    return cashSessionVariance({ openingFloat: openingFloat.toString(), ...f, countedCash: 0 }).expectedCash;
  }

  async current(user: AuthUser) {
    const session = await this.prisma.cashSession.findFirst({
      where: { openedById: user.id, status: CashSessionStatus.OPEN },
      include: { movements: { orderBy: { createdAt: 'desc' }, include: { user: { select: { name: true } } } } },
    });
    if (!session) return { session: null };
    const figures = await this.summarize(session.id);
    return { session, ...figures, expectedCash: money(this.expected(session.openingFloat, figures)) };
  }

  async open(user: AuthUser, dto: OpenSessionDto) {
    const existing = await this.prisma.cashSession.findFirst({
      where: { openedById: user.id, status: CashSessionStatus.OPEN },
    });
    if (existing) throw new ConflictException('You already have an open cash session');
    return this.prisma.cashSession.create({ data: { openingFloat: dto.openingFloat, openedById: user.id } });
  }

  /** Cash drop (till to bank/safe) or pay-in (owner adds cash). Both are posted to the ledger. */
  async movement(user: AuthUser, dto: CashMovementDto) {
    const session = await this.prisma.cashSession.findFirst({
      where: { openedById: user.id, status: CashSessionStatus.OPEN },
    });
    if (!session) throw new BadRequestException('Open a cash session first');
    if (dto.type === 'DROP') {
      const figures = await this.summarize(session.id);
      if (toDecimal(dto.amount).greaterThan(this.expected(session.openingFloat, figures))) {
        throw new BadRequestException('You cannot drop more cash than the till should hold');
      }
    }
    return this.prisma.$transaction(async (tx) => {
      const movement = await tx.cashMovement.create({
        data: { cashSessionId: session.id, type: dto.type, amount: dto.amount, reason: dto.reason, userId: user.id },
      });
      await this.ledger.post(tx, {
        source: 'CASH_MOVEMENT',
        sourceId: movement.id,
        memo: `${dto.type === 'DROP' ? 'Cash drop' : 'Cash pay-in'}: ${dto.reason}`,
        userId: user.id,
        lines:
          dto.type === 'DROP'
            ? [
                { account: ACC.BANK, debit: dto.amount },
                { account: ACC.CASH, credit: dto.amount },
              ]
            : [
                { account: ACC.CASH, debit: dto.amount },
                { account: ACC.OWNER_CAPITAL, credit: dto.amount },
              ],
      });
      await this.audit.log(tx, {
        userId: user.id,
        action: 'CASH_MOVEMENT',
        entity: 'CashSession',
        entityId: session.id,
        details: { type: dto.type, amount: dto.amount, reason: dto.reason },
      });
      return movement;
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
    const result = cashSessionVariance({ openingFloat: session.openingFloat.toString(), ...figures, countedCash: dto.countedCash });
    await this.prisma.$transaction(async (tx) => {
      // status: OPEN in the where clause stops two people closing the same session twice.
      const closed = await tx.cashSession.updateMany({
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
      if (!result.variance.isZero()) {
        const amount = result.variance.abs();
        const short = result.variance.isNegative();
        await this.ledger.post(tx, {
          source: 'CASH_VARIANCE',
          sourceId: id,
          memo: short ? 'Till short at close' : 'Till over at close',
          userId: user.id,
          lines: short
            ? [
                { account: ACC.CASH_OVER_SHORT, debit: amount },
                { account: ACC.CASH, credit: amount },
              ]
            : [
                { account: ACC.CASH, debit: amount },
                { account: ACC.CASH_OVER_SHORT, credit: amount },
              ],
        });
      }
      await this.audit.log(tx, {
        userId: user.id,
        action: 'CASH_SESSION_CLOSED',
        entity: 'CashSession',
        entityId: id,
        details: { expected: money(result.expectedCash), counted: money(result.countedCash), variance: money(result.variance) },
      });
    });
    return { ...(await this.prisma.cashSession.findUniqueOrThrow({ where: { id } })), ...figures };
  }

  /** End-of-shift Z-report: everything that happened in one cash session. */
  async zReport(user: AuthUser, id: string) {
    const session = await this.prisma.cashSession.findUnique({
      where: { id },
      include: {
        openedBy: { select: { name: true } },
        closedBy: { select: { name: true } },
        movements: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!session) throw new NotFoundException('Cash session not found');
    if (user.role === Role.CASHIER && session.openedById !== user.id) {
      throw new ForbiddenException('You can only see your own Z-reports');
    }
    const completed = { cashSessionId: id, status: SaleStatus.COMPLETED };
    const [figures, sales, voids, payments, refunds, expenses, items] = await Promise.all([
      this.summarize(id),
      this.prisma.sale.aggregate({
        where: completed,
        _sum: { total: true, taxAmount: true, discount: true, changeDue: true, subtotal: true },
        _count: true,
      }),
      this.prisma.sale.aggregate({ where: { cashSessionId: id, status: SaleStatus.VOIDED }, _sum: { total: true }, _count: true }),
      this.prisma.payment.groupBy({ by: ['method'], where: { sale: completed }, _sum: { amount: true }, _count: true }),
      this.prisma.refund.groupBy({
        by: ['method'],
        where: { sale: { cashSessionId: id } },
        _sum: { amount: true, taxAmount: true },
        _count: true,
      }),
      this.prisma.expense.findMany({
        where: { cashSessionId: id, voidedAt: null },
        select: { category: true, amount: true, description: true },
      }),
      this.prisma.saleItem.groupBy({
        by: ['productName'],
        where: { sale: completed },
        _sum: { quantity: true, lineTotal: true },
        orderBy: { _sum: { lineTotal: 'desc' } },
        take: 10,
      }),
    ]);
    const change = dec(sales._sum.changeDue);
    const refundTotal = refunds.reduce((s, r) => s.plus(dec(r._sum.amount)), new Decimal(0));
    const refundTax = refunds.reduce((s, r) => s.plus(dec(r._sum.taxAmount)), new Decimal(0));
    const gross = dec(sales._sum.total);
    const vat = dec(sales._sum.taxAmount);
    const expected = this.expected(session.openingFloat, figures);

    return {
      title: `Z-Report #${id.slice(0, 8).toUpperCase()}`,
      disclaimer: 'Shift summary from the POS. Not a fiscal (eTIMS) document.',
      session: {
        id: session.id,
        status: session.status,
        openedBy: session.openedBy.name,
        openedAt: session.openedAt,
        closedBy: session.closedBy?.name ?? null,
        closedAt: session.closedAt,
        notes: session.notes,
      },
      sales: {
        count: sales._count,
        grossBeforeDiscount: money(dec(sales._sum.subtotal)),
        discounts: money(dec(sales._sum.discount)),
        grossSales: money(gross),
        vat: money(vat),
        netSales: money(gross.minus(vat)),
        voidedCount: voids._count,
        voidedTotal: money(dec(voids._sum.total)),
        refundsCount: refunds.reduce((s, r) => s + r._count, 0),
        refundsTotal: money(refundTotal),
        netAfterRefunds: money(gross.minus(refundTotal)),
        vatAfterRefunds: money(vat.minus(refundTax)),
      },
      tenders: Object.values(PaymentMethod).map((m) => {
        const row = payments.find((p) => p.method === m);
        let amount = dec(row?._sum.amount);
        if (m === 'CASH') amount = amount.minus(change);
        const refunded = dec(refunds.find((r) => r.method === m)?._sum.amount);
        return { method: m, count: row?._count ?? 0, amount: money(amount), refunds: money(refunded), net: money(amount.minus(refunded)) };
      }),
      cash: {
        openingFloat: money(dec(session.openingFloat)),
        cashSales: money(dec(figures.cashReceived).minus(figures.changeGiven)),
        cashRefunds: figures.cashRefunds,
        pettyCash: figures.tillExpenses,
        payIns: figures.payIns,
        drops: figures.drops,
        expectedCash: money(session.expectedCash ? dec(session.expectedCash) : expected),
        countedCash: session.countedCash ? money(dec(session.countedCash)) : null,
        variance: session.variance ? money(dec(session.variance)) : null,
      },
      movements: session.movements,
      expenses: expenses.map((e) => ({ ...e, amount: e.amount.toString() })),
      topItems: items.map((i) => ({ name: i.productName, quantity: i._sum.quantity ?? 0, total: money(dec(i._sum.lineTotal)) })),
      printedAt: new Date(),
    };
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

  @Post('current/movements') movement(@CurrentUser() user: AuthUser, @Body() dto: CashMovementDto) {
    return this.sessions.movement(user, dto);
  }

  @Post(':id/close')
  @HttpCode(200)
  close(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CloseSessionDto) {
    return this.sessions.close(user, id, dto);
  }

  @Get(':id/z-report') zReport(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sessions.zReport(user, id);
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
