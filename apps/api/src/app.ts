import 'reflect-metadata';
import { resolve } from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import { Database } from './common/database';
import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { ModulesContainer, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ApiExceptionFilter, ApiError, requestContext, ResponseInterceptor } from './common/http';
import { ProductionLogger } from './common/production-log';
import { rejectDevRoutes, validateProduction, rejectDevelopmentData } from './common/production';
import { ApiMetrics } from './common/telemetry';

export async function createApp() {
  validateProduction();
  const production = process.env.NODE_ENV === 'production';
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    abortOnError: false,
    rawBody: true,
    ...(production ? { logger: new ProductionLogger() } : {}),
  });
  try {
    rejectDevRoutes(app.get(ModulesContainer));
    if (production) await rejectDevelopmentData(app.get(Database));
  } catch (error) {
    await app.close();
    throw error;
  }

  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 0));
  app.use(
    helmet({
      strictTransportSecurity: production ? undefined : false,
      contentSecurityPolicy: production ? undefined : false,
    }),
  );
  if (process.env.NODE_ENV === 'development') {
    const db = app.get(Database);
    app.use((req: Request, res: Response, next: NextFunction) => {
      const mode = req.get('x-mobile-mode');
      const sheet = /^\/dev\/portraits\/([01])$/.exec(req.path);
      if (sheet) {
        if (mode !== 'mock-debug') {
          res.sendStatus(404);
          return;
        }
        res.set('Cache-Control', 'no-store');
        res.sendFile(resolve(__dirname, '../../mobile/assets/demo', `portraits-${sheet[1]}.png`));
        return;
      }
      if (mode === 'normal' && req.path.startsWith('/api/v1/')) {
        // A normal mobile client must never read a demo database.
        void db
          .selectFrom('users')
          .leftJoin('development_accounts as d', 'd.user_id', 'users.id')
          .select('users.id')
          .where((eb) =>
            eb.or([
              eb('d.source', '=', 'demo'),
              eb('users.avatar_url', 'like', 'asset://demo-avatar/%'),
            ]),
          )
          .limit(1)
          .executeTakeFirst()
          .then((found) => {
            if (found)
              res
                .status(403)
                .json({ code: 40302, message: '当前为演示库，请使用 Mock 调试版', data: null });
            else next();
          })
          .catch(next);
        return;
      }
      next();
    });
  }
  const metrics = app.get(ApiMetrics);
  app.use(requestContext(metrics.observe.bind(metrics)));
  app.enableCors({
    origin: (origin, callback) =>
      callback(null, Boolean(origin && origin === process.env.ADMIN_ORIGIN)),
  });
  app.useBodyParser('json', { limit: '1mb' });
  app.useBodyParser('urlencoded', { limit: '1mb', extended: true });
  app.setGlobalPrefix('api/v1', {
    exclude: [
      ...['health', 'health/live', 'health/ready', 'metrics'].map((path) => ({
        path,
        method: RequestMethod.GET,
      })),
      'dev/{*path}',
    ],
  });
  app.useGlobalInterceptors(new ResponseInterceptor());
  app.useGlobalFilters(new ApiExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidUnknownValues: true,
      validationError: { target: false, value: false },
      exceptionFactory: () => new ApiError(40001, '请求参数无效'),
    }),
  );

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('技能服务平台').setVersion('1.0').addBearerAuth().build(),
  );
  SwaggerModule.setup('api/docs', app, document);
  return app;
}
