import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Roles } from '../common/auth-decorators.js';
import { IsOmittable } from '../common/validators.js';
import { Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class CreateCustomerDto {
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @IsOmittable() @Matches(/^\+?[0-9 ]{7,15}$/, { message: 'phone must be a valid phone number' }) phone?: string;
  @IsOmittable() @IsEmail() email?: string;
}

export class UpdateCustomerDto {
  @IsOmittable() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOmittable() @Matches(/^\+?[0-9 ]{7,15}$/, { message: 'phone must be a valid phone number' }) phone?: string;
  @IsOmittable() @IsEmail() email?: string;
}

export class CustomerQueryDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  list(q: CustomerQueryDto) {
    return this.prisma.customer.findMany({
      where: q.search
        ? {
            OR: [
              { name: { contains: q.search, mode: 'insensitive' } },
              { phone: { contains: q.search } },
            ],
          }
        : {},
      orderBy: { name: 'asc' },
      take: 200,
    });
  }

  create(dto: CreateCustomerDto) {
    return this.prisma.customer.create({ data: dto });
  }

  update(id: string, dto: UpdateCustomerDto) {
    return this.prisma.customer.update({ where: { id }, data: dto });
  }

  /** Past sales keep their totals; the customer link is cleared (onDelete: SetNull). */
  async remove(id: string) {
    await this.prisma.customer.delete({ where: { id } });
  }
}

@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get() list(@Query() q: CustomerQueryDto) {
    return this.customers.list(q);
  }

  @Post() create(@Body() dto: CreateCustomerDto) {
    return this.customers.create(dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCustomerDto) {
    return this.customers.update(id, dto);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.remove(id);
  }
}

@Module({ controllers: [CustomersController], providers: [CustomersService] })
export class CustomersModule {}
