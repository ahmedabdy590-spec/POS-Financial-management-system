import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Roles } from '../common/auth-decorators.js';
import { Prisma } from '../generated/prisma/client.js';
import { Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Tx } from './ledger.service.js';

export type AuditAction =
  | 'SALE_VOID'
  | 'SALE_DISCOUNT'
  | 'REFUND'
  | 'PRICE_CHANGE'
  | 'PRODUCT_DEACTIVATED'
  | 'STOCK_ADJUSTMENT'
  | 'EXPENSE_VOID'
  | 'USER_CREATED'
  | 'ROLE_CHANGE'
  | 'USER_STATUS'
  | 'CASH_SESSION_CLOSED'
  | 'CASH_MOVEMENT'
  | 'MANUAL_JOURNAL'
  | 'ACCOUNT_CHANGE'
  | 'CREDIT_LIMIT_CHANGE'
  | 'PROMOTION_CHANGE'
  | 'SUPPLIER_PAYMENT'
  | 'CUSTOMER_PAYMENT'
  | 'LOYALTY_REDEEMED';

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  log(
    db: Tx | PrismaService,
    e: { userId: string; action: AuditAction; entity: string; entityId?: string; details?: Prisma.InputJsonValue },
  ) {
    return db.auditLog.create({ data: e });
  }
}

export class AuditQueryDto {
  @IsOptional() @IsString() @MaxLength(40) action?: string;
  @IsOptional() @IsString() @MaxLength(40) entity?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
}

@Roles(Role.OWNER)
@Controller('audit')
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  list(@Query() q: AuditQueryDto) {
    return this.prisma.auditLog.findMany({
      where: { ...(q.action ? { action: q.action } : {}), ...(q.entity ? { entity: q.entity } : {}) },
      include: { user: { select: { name: true, role: true } } },
      orderBy: { createdAt: 'desc' },
      take: q.take ?? 200,
    });
  }
}
