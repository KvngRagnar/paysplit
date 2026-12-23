import Fastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { registerPaystackRawBodyParser } from './plugins/paystack-raw-body.js';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';

export type AppSecurityOptions = { corsOrigins?: string[] };

const redactUrlCredentials = (value: string): string => value
  .replace(/\b(?:postgres(?:ql)?|mysql|redis):\/\/[^\s"'<>]+/gi, '[REDACTED_CONNECTION_STRING]')
  .replace(/\b(https?):\/\/[^/\s:@]+:[^/\s@]+@/gi, '$1://[REDACTED]@')
  .replace(/([?&](?:token|access_token|refresh_token|api[_-]?key|secret|password|authorization)=)[^&#\s]+/gi, '$1[REDACTED]')
  .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
  .replace(/\b((?:[A-Z0-9_]*(?:api[_-]?key|secret[_-]?key|password|token))\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]');

const bodyValues = (value: unknown): string[] => {
  if (typeof value === 'string') return value.length >= 4 ? [value] : [];
  if (typeof value === 'number' && Number.isFinite(value)) return [String(value)];
  if (Array.isArray(value)) return value.flatMap(bodyValues);
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(bodyValues);
  return [];
};

const redactBodyContent = (value: string, body: unknown): string =>
  bodyValues(body).reduce((result, sensitive) => result.replaceAll(sensitive, '[REDACTED_BODY_VALUE]'), value);

export const buildApp = (logger: FastifyServerOptions['logger'] = false, security: AppSecurityOptions = {}): FastifyInstance => {
  const app = Fastify({ logger });
  app.register(helmet, { contentSecurityPolicy: false, crossOriginEmbedderPolicy: false });
  app.register(cors, {
    origin: security.corsOrigins ?? [],
    credentials: false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
    maxAge: 600,
  });
  registerPaystackRawBodyParser(app);
  app.setErrorHandler((error, request, reply) => {
    const candidateStatusCode = typeof error === 'object' && error !== null && 'statusCode' in error
      && typeof error.statusCode === 'number'
      ? error.statusCode
      : 500;
    const statusCode = candidateStatusCode >= 400 && candidateStatusCode < 500
      ? candidateStatusCode
      : 500;
    const errorCode = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
    const code = errorCode === 'INVALID_JSON'
      ? 'INVALID_JSON'
      : statusCode === 400 ? 'INVALID_BODY' : statusCode === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR';
    const message = statusCode < 500 && error instanceof Error ? error.message : 'An internal error occurred';
    if (statusCode >= 500) {
      const errorName = error instanceof Error ? error.name : typeof error;
      const rawMessage = error instanceof Error ? error.message : 'Unexpected non-Error exception';
      const rawStack = error instanceof Error ? error.stack ?? '' : '';
      request.log.error({
        requestId: request.id,
        method: request.method,
        route: request.routeOptions.url ?? '[unmatched route]',
        errorName: redactBodyContent(redactUrlCredentials(errorName), request.body),
        message: redactBodyContent(redactUrlCredentials(rawMessage), request.body),
        stack: redactBodyContent(redactUrlCredentials(rawStack), request.body),
      }, 'Unexpected request error');
    }
    return reply.code(statusCode).send({ error: { code, message, requestId: request.id } });
  });
  app.get('/health', async () => ({ status: 'ok' }));
  return app;
};
