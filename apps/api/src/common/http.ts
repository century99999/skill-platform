import { randomUUID } from 'node:crypto';
import {
  ArgumentsHost,
  CallHandler,
  Catch,
  ExceptionFilter,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { map, Observable } from 'rxjs';
import { trackUnhandled } from './error-tracking';
import { writeProductionLog } from './production-log';

export type Actor = { sub: string; role: 'user' | 'admin'; sid: string };
export type ApiRequest = Request & { requestId: string; actor?: Actor; loggingUserId?: string };

const statuses = {
  40001: 400,
  40101: 401,
  40301: 403,
  40302: 403,
  40303: 403,
  40901: 409,
  42901: 429,
  46001: 422,
  46002: 422,
  50000: 500,
} as const;
type ErrorCode = keyof typeof statuses;

const errorCodes: Record<number, ErrorCode> = {
  400: 40001,
  401: 40101,
  403: 40302,
  404: 40001,
  405: 40001,
  409: 40901,
  413: 40001,
  415: 40001,
  422: 40001,
  429: 42901,
};

export class ApiError extends HttpException {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message, statuses[code]);
  }
}

const logger = new Logger('HTTP');

export function requestContext(
  observe: (request: ApiRequest, route: string, status: number, milliseconds: number) => void,
) {
  return (req: ApiRequest, res: Response, next: NextFunction) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1_000_000;
      const route = typeof req.route?.path === 'string' ? req.route.path : '(unmatched)';
      observe(req, route, res.statusCode, ms);
      if (process.env.NODE_ENV === 'production') {
        writeProductionLog('info', 'HTTP request', {
          context: 'HTTP',
          request_id: req.requestId,
          user_id: req.actor?.sub ?? req.loggingUserId,
          method: req.method,
          route,
          status: res.statusCode,
          duration_ms: Math.round(ms * 100) / 100,
        });
      } else {
        logger.log(
          `${req.method} ${route} ${res.statusCode} ${ms.toFixed(1)}ms request_id=${req.requestId}`,
        );
      }
    });
    next();
  };
}

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<ApiRequest>();
    return next.handle().pipe(
      map((data: unknown) => ({
        code: 0,
        message: 'ok',
        data: data ?? null,
        request_id: request.requestId,
      })),
    );
  }
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const request = http.getRequest<ApiRequest>();
    const response = http.getResponse<Response>();
    const status =
      error instanceof HttpException
        ? error.getStatus()
        : isMalformedBody(error)
          ? error.status
          : 500;
    const code = error instanceof ApiError ? error.code : (errorCodes[status] ?? 50000);
    const message =
      status >= 500
        ? '服务器错误'
        : error instanceof HttpException
          ? error.message
          : '请求内容无效';
    if (status >= 500) {
      logger.error(`request_id=${request.requestId} status=${status}`);
      trackUnhandled(error, request);
    }
    response.status(status).json({ code, message, data: null, request_id: request.requestId });
  }
}

function isMalformedBody(error: unknown): error is { status: 400 | 413 } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'type' in error &&
    'status' in error &&
    ((error.type === 'entity.parse.failed' && error.status === 400) ||
      (error.type === 'entity.too.large' && error.status === 413))
  );
}
