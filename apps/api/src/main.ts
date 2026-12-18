import 'dotenv/config';
import 'reflect-metadata';
import { type INestApplication, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import compression from 'compression';
import { AppModule } from './app.module';

/** The configured API, not yet listening. Local dev listens on a port (below); Vercel serves it from vercel-entry.js. */
export async function createApp(): Promise<INestApplication> {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.startsWith('change-me')) {
    if (process.env.VERCEL_ENV === 'production') throw new Error('JWT_SECRET must be set to a real secret in production');
    Logger.warn('JWT_SECRET is not set to a real secret — fine for local dev only', 'Bootstrap');
  }
  const app = await NestFactory.create(AppModule);
  // On Vercel the web and the API are one site: the API is served under /api (vercel.json).
  if (process.env.VERCEL) app.setGlobalPrefix('api');
  // Vercel caps a function's response at 4.5 MB; a month of the worksheet is ~5.5 MB of JSON, ~0.4 MB gzipped.
  app.use(compression());
  app.enableCors({ origin: (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(','), credentials: false, exposedHeaders: ['Content-Disposition'] });
  app.enableShutdownHooks();
  return app;
}

async function bootstrap() {
  const app = await createApp();
  const port = Number.parseInt(process.env.PORT ?? process.env.API_PORT ?? '3000', 10);
  await app.listen(port);
  Logger.log(`API listening on http://localhost:${port}`, 'Bootstrap');
}

if (require.main === module) void bootstrap();
