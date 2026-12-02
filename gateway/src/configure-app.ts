import { randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './submissions/submissions.types';

function resolveRequestId(rawHeader: string | string[] | undefined): string {
  const candidate = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (trimmed.length > 0 && trimmed.length <= 128 && /^[\w.:-]+$/.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

/** Share the same parser, CORS policy, /v1 alias, trace ID, structured access log, and receipt timestamp between HTTP tests and production. */
export function configureApplication(app: NestExpressApplication): void {
  const configuredOrigins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
  if (configuredOrigins.length > 0) {
    app.enableCors({
      origin: configuredOrigins,
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Request-Id'],
      exposedHeaders: ['Location', 'Idempotency-Key', 'X-Request-Id'],
    });
  } else if (process.env.NODE_ENV !== 'production') {
    app.enableCors({
      origin: true,
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Request-Id'],
      exposedHeaders: ['Location', 'Idempotency-Key', 'X-Request-Id'],
    });
  }

  app.use((request: AuthenticatedRequest, response: Response, next: NextFunction) => {
    const startedMs = Date.now();
    request.receivedAt = startedMs;
    const requestId = resolveRequestId(request.headers['x-request-id']);
    request.requestId = requestId;
    response.setHeader('X-Request-Id', requestId);

    const shouldEmitAccessLog =
      process.env.LOG_HTTP_REQUESTS === 'true' ||
      (process.env.NODE_ENV !== 'test' && process.env.JEST_WORKER_ID === undefined);
    if (shouldEmitAccessLog) {
      response.on('finish', () => {
        const rawPath = (request.originalUrl || request.url || '/').split('?')[0];
        const status = response.statusCode;
        const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
        process.stdout.write(
          `${JSON.stringify({
            ts: new Date().toISOString(),
            level,
            service: 'gateway',
            event: 'http_request',
            requestId,
            method: request.method,
            path: rawPath,
            status,
            durationMs: Math.max(0, Date.now() - startedMs),
            userId: request.user?.id ?? null,
            role: request.user?.role ?? null,
          })}\n`,
        );
      });
    }

    // Path-versioned /v1/* alias (docs/engineering-rules.md §3) preserving request.originalUrl
    // so RFC 9457 `instance` reflects the exact path requested by the caller.
    if (request.url === '/v1' || request.url.startsWith('/v1/') || request.url.startsWith('/v1?')) {
      request.url = request.url.slice(3) || '/';
    }
    next();
  });
  // JSON escaping can expand a valid 64 KiB code string to six times its byte size.
  app.useBodyParser('json', { limit: '512kb' });
  // Binary parser strictly for TA test-case .zip uploads (C2; enforced at 2 MiB inside parser).
  app.useBodyParser('raw', {
    type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'],
    limit: '2100kb',
  });
}
