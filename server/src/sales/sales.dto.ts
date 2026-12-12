import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsMoney, IsOmittable } from '../common/validators.js';
import { PaymentMethod, PromotionType, SaleStatus } from '../generated/prisma/enums.js';

export class CheckoutItemDto {
  @IsUUID() productId: string;
  @IsInt() @Min(1) @Max(10_000) quantity: number;
  @IsOmittable() @IsMoney() lineDiscount?: string;
}

/** Card numbers, CVVs and PINs are never accepted: only the method, amount and a reference. */
export class CheckoutPaymentDto {
  @IsEnum(PaymentMethod) method: PaymentMethod;
  @IsMoney() amount: string;
  /** e.g. M-Pesa confirmation code or card terminal slip number. */
  @IsOmittable() @IsString() @MaxLength(60) reference?: string;
}

/**
 * Prices and totals are NOT accepted from the browser.
 * The server reads prices from the database and recalculates everything.
 */
export class CheckoutDto {
  /** A new random UUID per checkout attempt. Re-sending the same key returns the same sale. */
  @IsUUID() idempotencyKey: string;

  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  items: CheckoutItemDto[];

  @IsOmittable() @IsMoney() discount?: string;
  @IsOmittable() @IsUUID() customerId?: string;
  @IsOmittable() @IsString() @MaxLength(30) promoCode?: string;

  @ValidateNested({ each: true })
  @Type(() => CheckoutPaymentDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  payments: CheckoutPaymentDto[];
}

export class VoidSaleDto {
  @IsString() @MinLength(3) @MaxLength(200) reason: string;
}

export class SaleQueryDto {
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
  @IsOptional() @IsEnum(SaleStatus) status?: SaleStatus;
  /** Receipt number, e.g. 123 or HUF-000123. */
  @IsOptional() @IsString() @MaxLength(20) receipt?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
}

export class RefundItemDto {
  @IsUUID() saleItemId: string;
  @IsInt() @Min(1) @Max(10_000) quantity: number;
  /** true = goes back on the shelf; false = damaged / written off. */
  @IsBoolean() restock: boolean;
}

export const REFUND_METHODS = ['CASH', 'MOBILE_MONEY', 'CARD', 'BANK_TRANSFER', 'STORE_CREDIT', 'ACCOUNT'] as const;

export class RefundDto {
  @ValidateNested({ each: true })
  @Type(() => RefundItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  items: RefundItemDto[];
  @IsIn(REFUND_METHODS) method: PaymentMethod;
  @IsString() @MinLength(3) @MaxLength(200) reason: string;
  @IsOmittable() @IsString() @MaxLength(60) reference?: string;
}

export class HoldCartDto {
  @IsString() @MinLength(1) @MaxLength(60) label: string;
  /** The cart as the till keeps it. Prices are re-read from the database at checkout. */
  @IsObject() payload: Record<string, unknown>;
}

export class CreatePromotionDto {
  @Matches(/^[A-Z0-9_-]{3,30}$/i, { message: 'code must be 3-30 letters, digits, - or _' }) code: string;
  @IsOmittable() @IsString() @MaxLength(200) description?: string;
  @IsEnum(PromotionType) type: PromotionType;
  @IsMoney() value: string;
  @IsOmittable() @IsMoney() minSpend?: string;
  @IsOmittable() @Type(() => Date) @IsDate() startsAt?: Date;
  @IsOmittable() @Type(() => Date) @IsDate() endsAt?: Date;
  @IsOmittable() @IsInt() @Min(1) @Max(1_000_000) usageLimit?: number;
}

export class UpdatePromotionDto {
  @IsOmittable() @IsString() @MaxLength(200) description?: string;
  @IsOmittable() @IsMoney() value?: string;
  @IsOmittable() @IsMoney() minSpend?: string;
  @IsOmittable() @Type(() => Date) @IsDate() startsAt?: Date;
  @IsOmittable() @Type(() => Date) @IsDate() endsAt?: Date;
  @IsOmittable() @IsInt() @Min(1) @Max(1_000_000) usageLimit?: number;
  @IsOmittable() @IsBoolean() isActive?: boolean;
}

export class CheckPromotionDto {
  @IsString() @MaxLength(30) code: string;
  @IsMoney() subtotal: string;
}
