import { Controller, Get, Inject } from '@nestjs/common';
import { Public } from './common/auth-decorators.js';
import { posConfig, type PosConfig } from './config/pos.config.js';
import { PrismaService } from './prisma/prisma.service.js';

@Controller()
export class AppController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(posConfig.KEY) private readonly config: PosConfig,
  ) {}

  /** Used by Render's health check and the client's startup check. */
  @Public()
  @Get('health')
  async health() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { status: 'ok', service: 'hufan-pos-api' };
  }

  /** Store settings the till needs (no secrets). */
  @Get('settings')
  settings() {
    return this.config;
  }
}
