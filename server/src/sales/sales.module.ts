import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { PeriodQueryDto } from '../accounting/accounting.module.js';
import { type AuthUser, CurrentUser, Roles } from '../common/auth-decorators.js';
import { Prisma } from '../generated/prisma/client.js';
import { Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PromotionsController, PromotionsService } from './promotions.js';
import { CheckoutDto, HoldCartDto, RefundDto, SaleQueryDto, VoidSaleDto } from './sales.dto.js';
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

  @Roles(Role.OWNER, Role.MANAGER)
  @Post(':id/refunds')
  refund(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RefundDto) {
    return this.sales.refund(user, id, dto);
  }
}

@Roles(Role.OWNER, Role.MANAGER)
@Controller('refunds')
export class RefundsController {
  constructor(private readonly sales: SalesService) {}

  @Get() list(@Query() q: PeriodQueryDto) {
    return this.sales.listRefunds(q);
  }
}

/** Parked carts: a cashier can serve the next customer and come back to this one. */
@Controller('held-carts')
export class HeldCartsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get() list(@CurrentUser() user: AuthUser) {
    return this.prisma.heldCart.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } });
  }

  @Post() async hold(@CurrentUser() user: AuthUser, @Body() dto: HoldCartDto) {
    if (JSON.stringify(dto.payload).length > 50_000) throw new BadRequestException('This cart is too large to hold');
    if ((await this.prisma.heldCart.count({ where: { userId: user.id } })) >= 20) {
      throw new BadRequestException('You already have 20 held carts. Resume or discard one first');
    }
    return this.prisma.heldCart.create({
      data: { label: dto.label, payload: dto.payload as Prisma.InputJsonValue, userId: user.id },
    });
  }

  /** Resuming deletes the parked copy and returns it. */
  @Delete(':id') async take(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const cart = await this.prisma.heldCart.findFirst({ where: { id, userId: user.id } });
    if (!cart) throw new NotFoundException('Held cart not found');
    await this.prisma.heldCart.delete({ where: { id } });
    return cart;
  }
}

@Module({
  controllers: [SalesController, RefundsController, HeldCartsController, PromotionsController],
  providers: [SalesService, PromotionsService],
})
export class SalesModule {}
