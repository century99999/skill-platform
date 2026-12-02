import 'reflect-metadata';
import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { ModulesContainer, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ApiExceptionFilter, ApiError, requestContext, ResponseInterceptor } from './common/http';
import { ProductionLogger } from './common/production-log';
import { rejectDevRoutes, validateProduction } from './common/production';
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
