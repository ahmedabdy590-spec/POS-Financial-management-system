import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AuditService } from '../accounting/audit.service.js';
import type { Tx } from '../accounting/ledger.service.js';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { money, promotionDiscount, toDecimal } from '../common/money.js';
import type { Promotion } from '../generated/prisma/client.js';
import { Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CheckPromotionDto, CreatePromotionDto, UpdatePromotionDto } from './sales.dto.js';

/** Why a promotion cannot be used right now, or null if it can. Pure: unit tested. */
export function promotionProblem(p: Pick<Promotion, 'isActive' | 'startsAt' | 'endsAt' | 'usageLimit' | 'usedCount'> & { minSpend: { toString(): string } }, subtotal: Decimal, now = new Date()) {
  if (!p.isActive) return 'This promo code is no longer active';
  if (p.startsAt && p.startsAt > now) return 'This promo code has not started yet';
  if (p.endsAt && p.endsAt < now) return 'This promo code has expired';
  if (p.usageLimit !== null && p.usedCount >= p.usageLimit) return 'This promo code has been fully used';
  if (subtotal.lessThan(p.minSpend.toString())) return `This promo code needs a spend of at least ${p.minSpend.toString()}`;
  return null;
}

@Injectable()
export class PromotionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list() {
    return this.prisma.promotion.findMany({ orderBy: { createdAt: 'desc' } });
  }

  async create(user: AuthUser, dto: CreatePromotionDto) {
    if (dto.type === 'PERCENT' && toDecimal(dto.value).greaterThan(100)) {
      throw new BadRequestException('A percent promotion cannot be more than 100');
    }
    const promo = await this.prisma.promotion.create({ data: { ...dto, code: dto.code.toUpperCase() } });
    await this.audit.log(this.prisma, { userId: user.id, action: 'PROMOTION_CHANGE', entity: 'Promotion', entityId: promo.id, details: { created: { ...dto } } });
    return promo;
  }

  async update(user: AuthUser, id: string, dto: UpdatePromotionDto) {
    const existing = await this.prisma.promotion.findUniqueOrThrow({ where: { id } });
    if (existing.type === 'PERCENT' && dto.value && toDecimal(dto.value).greaterThan(100)) {
      throw new BadRequestException('A percent promotion cannot be more than 100');
    }
    const promo = await this.prisma.promotion.update({ where: { id }, data: dto });
    await this.audit.log(this.prisma, { userId: user.id, action: 'PROMOTION_CHANGE', entity: 'Promotion', entityId: id, details: { ...dto } });
    return promo;
  }

  /** Preview for the till: what this code would take off. */
  async check(dto: CheckPromotionDto) {
    const promo = await this.prisma.promotion.findUnique({ where: { code: dto.code.trim().toUpperCase() } });
    if (!promo) throw new BadRequestException('Unknown promo code');
    const subtotal = toDecimal(dto.subtotal);
    const problem = promotionProblem(promo, subtotal);
    if (problem) throw new BadRequestException(problem);
    return { code: promo.code, description: promo.description, discount: money(promotionDiscount(promo.type, promo.value.toString(), subtotal, new Decimal(0))) };
  }

  /** Inside checkout: validates the code and claims one use (guarded against the usage limit). */
  async claim(tx: Tx, code: string, subtotal: Decimal, alreadyDiscounted: Decimal) {
    const promo = await tx.promotion.findUnique({ where: { code: code.trim().toUpperCase() } });
    if (!promo) throw new BadRequestException('Unknown promo code');
    const problem = promotionProblem(promo, subtotal);
    if (problem) throw new BadRequestException(problem);
    const claimed =
      promo.usageLimit === null
        ? await tx.promotion.updateMany({ where: { id: promo.id }, data: { usedCount: { increment: 1 } } })
        : await tx.promotion.updateMany({
            where: { id: promo.id, usedCount: { lt: promo.usageLimit } },
            data: { usedCount: { increment: 1 } },
          });
    if (claimed.count === 0) throw new BadRequestException('This promo code has been fully used');
    return { promo, discount: promotionDiscount(promo.type, promo.value.toString(), subtotal, alreadyDiscounted) };
  }
}

@Controller('promotions')
export class PromotionsController {
  constructor(private readonly promotions: PromotionsService) {}

  @Roles(Role.OWNER, Role.MANAGER)
  @Get()
  list() {
    return this.promotions.list();
  }

  @Post('check')
  @HttpCode(200)
  check(@Body() dto: CheckPromotionDto) {
    return this.promotions.check(dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePromotionDto) {
    return this.promotions.create(user, dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePromotionDto) {
    return this.promotions.update(user, id, dto);
  }
}
