import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Post,
  Query,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, NotEquals } from 'class-validator';
import { AuditService } from '../accounting/audit.service.js';
import { ACC } from '../accounting/chart.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { toDecimal } from '../common/money.js';
import { MovementType, Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class StockAdjustmentDto {
  @IsUUID() productId: string;
  /**
   * Count corrections only (+ found, - lost or damaged). Stock from suppliers comes in
   * through goods received notes, and customer returns through refunds.
   */
  @IsIn([MovementType.ADJUSTMENT])
  type: MovementType;
  @IsInt() @NotEquals(0) @Min(-100_000) @Max(100_000) quantity: number;
  @IsString() @MinLength(3) @MaxLength(200) reason: string;
}

export class MovementQueryDto {
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
}

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  movements(q: MovementQueryDto) {
    return this.prisma.inventoryMovement.findMany({
      where: q.productId ? { productId: q.productId } : {},
      include: {
        product: { select: { name: true, sku: true } },
        user: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: q.take ?? 100,
    });
  }

  async adjust(user: AuthUser, dto: StockAdjustmentDto) {
    if (dto.type !== MovementType.ADJUSTMENT && dto.quantity < 0) {
      throw new BadRequestException(`${dto.type} quantity must be positive`);
    }
    return this.prisma.$transaction(async (tx) => {
      // Conditional update: stock can never go below zero, even with two requests at once.
      const updated = await tx.product.updateMany({
        where: { id: dto.productId, ...(dto.quantity < 0 ? { stock: { gte: -dto.quantity } } : {}) },
        data: { stock: { increment: dto.quantity } },
      });
      if (updated.count === 0) {
        const exists = await tx.product.findUnique({ where: { id: dto.productId } });
        throw new BadRequestException(exists ? 'Not enough stock for this adjustment' : 'Product not found');
      }
      const product = await tx.product.findUniqueOrThrow({ where: { id: dto.productId } });
      const movement = await tx.inventoryMovement.create({
        data: {
          productId: dto.productId,
          type: dto.type,
          quantity: dto.quantity,
          unitCost: product.cost,
          reason: dto.reason,
          userId: user.id,
        },
      });
      // Shrinkage or stock found, valued at average cost.
      const value = toDecimal(product.cost.toString()).times(Math.abs(dto.quantity));
      const gain = dto.quantity > 0;
      await this.ledger.post(tx, {
        source: 'STOCK_ADJUSTMENT',
        sourceId: movement.id,
        memo: `Stock ${gain ? 'found' : 'written off'}: ${product.name} (${dto.reason})`,
        userId: user.id,
        lines: gain
          ? [
              { account: ACC.INVENTORY, debit: value },
              { account: ACC.STOCK_ADJUSTMENTS, credit: value },
            ]
          : [
              { account: ACC.STOCK_ADJUSTMENTS, debit: value },
              { account: ACC.INVENTORY, credit: value },
            ],
      });
      await this.audit.log(tx, {
        userId: user.id,
        action: 'STOCK_ADJUSTMENT',
        entity: 'Product',
        entityId: product.id,
        details: { sku: product.sku, quantity: dto.quantity, reason: dto.reason, value: value.toFixed(2) },
      });
      return product;
    });
  }
}

@Roles(Role.OWNER, Role.MANAGER)
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('movements') movements(@Query() q: MovementQueryDto) {
    return this.inventory.movements(q);
  }

  @Post('adjustments')
  adjust(@CurrentUser() user: AuthUser, @Body() dto: StockAdjustmentDto) {
    return this.inventory.adjust(user, dto);
  }
}
