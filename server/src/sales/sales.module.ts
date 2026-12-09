import {
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { Role } from '../generated/prisma/enums.js';
import { CheckoutDto, SaleQueryDto, VoidSaleDto } from './sales.dto.js';
import { SalesService } from './sales.service.js';

@Controller('sales')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  /** 201 for a new sale; 200 when the same idempotency key is re-sent. */
  @Post('checkout')
  async checkout(@CurrentUser() user: AuthUser, @Body() dto: CheckoutDto, @Res() res: Response) {
    const sale = await this.sales.checkout(user, dto);
    res.status(sale.replayed ? 200 : 201).json(sale);
  }

  @Get() list(@CurrentUser() user: AuthUser, @Query() q: SaleQueryDto) {
    return this.sales.list(user, q);
  }

  @Get(':id') get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sales.get(user, id);
  }

  @Roles(Role.OWNER, Role.MANAGER)
  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidSaleDto) {
    return this.sales.void(user, id, dto);
  }
}

@Module({ controllers: [SalesController], providers: [SalesService] })
export class SalesModule {}
