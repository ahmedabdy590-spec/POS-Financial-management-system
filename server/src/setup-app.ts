import { INestApplication, ValidationPipe } from '@nestjs/common';
import { PrismaExceptionFilter } from './common/prisma-exception.filter.js';

/** Shared by main.ts and the e2e tests so both run the same pipeline. */
export function setupApp(app: INestApplication) {
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true, // strip unknown fields (e.g. a "total" or "role" sent by the browser)
      forbidNonWhitelisted: true, // ...and reject the request so mistakes are visible
      transform: true,
    }),
  );
  app.useGlobalFilters(new PrismaExceptionFilter());
  app.setGlobalPrefix('api', { exclude: ['health'] });
}
