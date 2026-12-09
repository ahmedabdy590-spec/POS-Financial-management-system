import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsString, Matches, ValidateIf } from 'class-validator';

/**
 * A money amount such as "1160" or "1160.50". Numbers are turned into strings
 * so nothing is ever handled as a floating-point value on the server.
 */
export function IsMoney() {
  return applyDecorators(
    Transform(({ value }) => (typeof value === 'number' ? String(value) : value)),
    IsString(),
    Matches(/^\d{1,10}(\.\d{1,2})?$/, {
      message: '$property must be a positive amount with at most 2 decimal places',
    }),
  );
}

/** May be left out, but must not be null (unlike @IsOptional). */
export const IsOmittable = () => ValidateIf((_obj, value) => value !== undefined);
