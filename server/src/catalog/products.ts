import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Injectable,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AuditService } from '../accounting/audit.service.js';
import { ACC } from '../accounting/chart.js';
import { LedgerService } from '../accounting/ledger.service.js';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { toDecimal } from '../common/money.js';
import { IsMoney, IsOmittable } from '../common/validators.js';
import { Prisma } from '../generated/prisma/client.js';
import { MovementType, Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class CreateProductDto {
  @IsString() @MinLength(2) @MaxLength(40) sku: string;
  @IsOmittable() @IsString() @MaxLength(60) barcode?: string;
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @IsOmittable() @IsString() @MaxLength(500) description?: string;
  @IsMoney() price: string;
  @IsMoney() cost: string;
  /** Opening stock. Recorded as a PURCHASE movement. */
  @IsOmittable() @IsInt() @Min(0) @Max(1_000_000) stock?: number;
  @IsOmittable() @IsInt() @Min(0) @Max(1_000_000) lowStockLevel?: number;
  @IsOmittable() @IsUUID() categoryId?: string;
  @IsOmittable() @IsUUID() supplierId?: string;
  /** Zero-rated or exempt from VAT. */
  @IsOmittable() @IsBoolean() taxExempt?: boolean;
}

/** Stock is not editable here: use /inventory/adjustments so the ledger stays complete. */
export class UpdateProductDto {
  @IsOmittable() @IsString() @MinLength(2) @MaxLength(40) sku?: string;
  @IsOmittable() @IsString() @MaxLength(60) barcode?: string;
  @IsOmittable() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOmittable() @IsString() @MaxLength(500) description?: string;
  @IsOmittable() @IsMoney() price?: string;
  @IsOmittable() @IsMoney() cost?: string;
  @IsOmittable() @IsInt() @Min(0) @Max(1_000_000) lowStockLevel?: number;
  @IsOmittable() @IsUUID() categoryId?: string;
  @IsOmittable() @IsUUID() supplierId?: string;
  @IsOmittable() @IsBoolean() taxExempt?: boolean;
  @IsOmittable() @IsBoolean() isActive?: boolean;
}

export class ProductQueryDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  includeInactive?: boolean;
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  lowStock?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
}

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async list(q: ProductQueryDto) {
    const where: Prisma.ProductWhereInput = {
      ...(q.includeInactive ? {} : { isActive: true }),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.search
        ? {
            OR: [
              { name: { contains: q.search, mode: 'insensitive' } },
              { sku: { contains: q.search, mode: 'insensitive' } },
              { barcode: { equals: q.search } },
            ],
          }
        : {}),
    };
    const products = await this.prisma.product.findMany({
      where,
      include: { category: { select: { id: true, name: true } }, supplier: { select: { id: true, name: true } } },
      orderBy: { name: 'asc' },
      take: q.take ?? 200,
    });
    return q.lowStock ? products.filter((p) => p.stock <= p.lowStockLevel) : products;
  }

  async get(id: string) {
    return this.prisma.product.findUniqueOrThrow({
      where: { id },
      include: { category: { select: { id: true, name: true } } },
    });
  }

  async create(user: AuthUser, dto: CreateProductDto) {
    const { stock = 0, ...data } = dto;
    return this.prisma.$transaction(async (tx) => {
      const product = await tx.product.create({ data: { ...data, stock } });
      if (stock > 0) {
        await tx.inventoryMovement.create({
          data: {
            productId: product.id,
            type: MovementType.PURCHASE,
            quantity: stock,
            unitCost: product.cost,
            reason: 'Opening stock',
            userId: user.id,
          },
        });
        // Opening stock enters the books against Opening Balance Equity.
        const value = toDecimal(product.cost.toString()).times(stock);
        await this.ledger.post(tx, {
          source: 'OPENING_STOCK',
          sourceId: product.id,
          memo: `Opening stock: ${product.name}`,
          userId: user.id,
          lines: [
            { account: ACC.INVENTORY, debit: value },
            { account: ACC.OPENING_EQUITY, credit: value },
          ],
        });
      }
      return product;
    });
  }

  async update(user: AuthUser, id: string, dto: UpdateProductDto) {
    if ('stock' in dto) throw new BadRequestException('Use a stock adjustment to change stock');
    const before = await this.prisma.product.findUniqueOrThrow({ where: { id } });
    // Cost is the weighted average from goods received; changing it by hand would put
    // the stock value out of step with the Inventory account.
    if (dto.cost !== undefined && !toDecimal(dto.cost).equals(before.cost.toString()) && before.stock > 0) {
      throw new BadRequestException('Cost changes come from goods received notes while the product has stock');
    }
    const product = await this.prisma.product.update({ where: { id }, data: dto });
    if (dto.price !== undefined && !toDecimal(dto.price).equals(before.price.toString())) {
      await this.audit.log(this.prisma, {
        userId: user.id,
        action: 'PRICE_CHANGE',
        entity: 'Product',
        entityId: id,
        details: { sku: before.sku, from: before.price.toString(), to: product.price.toString() },
      });
    }
    return product;
  }

  /** Products are never hard-deleted: old receipts still point at them. */
  async deactivate(user: AuthUser, id: string) {
    const product = await this.prisma.product.update({ where: { id }, data: { isActive: false } });
    await this.audit.log(this.prisma, { userId: user.id, action: 'PRODUCT_DEACTIVATED', entity: 'Product', entityId: id, details: { sku: product.sku } });
    return product;
  }
}

@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get() list(@Query() q: ProductQueryDto) {
    return this.products.list(q);
  }

  @Get(':id') get(@Param('id', ParseUUIDPipe) id: string) {
    return this.products.get(id);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateProductDto) {
    return this.products.create(user, dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductDto) {
    return this.products.update(user, id, dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Delete(':id')
  deactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.deactivate(user, id);
  }
}
