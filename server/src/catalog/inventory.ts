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
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { MovementType, Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class StockAdjustmentDto {
  @IsUUID() productId: string;
  /** PURCHASE = stock received (positive). ADJUSTMENT = count correction (+/-). RETURN = customer return (positive). */
  @IsIn([MovementType.PURCHASE, MovementType.ADJUSTMENT, MovementType.RETURN])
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
  constructor(private readonly prisma: PrismaService) {}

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
      await tx.inventoryMovement.create({
        data: {
          productId: dto.productId,
          type: dto.type,
          quantity: dto.quantity,
          reason: dto.reason,
          userId: user.id,
        },
      });
      return tx.product.findUniqueOrThrow({ where: { id: dto.productId } });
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
