import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsDate,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsMoney, IsOmittable } from '../common/validators.js';
import { PaymentMethod, SaleStatus } from '../generated/prisma/enums.js';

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
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) take?: number;
}
