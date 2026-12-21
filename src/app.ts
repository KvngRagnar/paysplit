import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { registerPaystackRawBodyParser } from './plugins/paystack-raw-body.js';

export const buildApp = (): FastifyInstance => {
  const app = Fastify({ logger: false });
  registerPaystackRawBodyParser(app);
  app.setErrorHandler((error, request, reply) => {
    const candidateStatusCode = typeof error === 'object' && error !== null && 'statusCode' in error
      && typeof error.statusCode === 'number'
      ? error.statusCode
      : 500;
    const statusCode = candidateStatusCode >= 400 && candidateStatusCode < 500
      ? candidateStatusCode
      : 500;
    const code = statusCode === 400 ? 'INVALID_BODY' : statusCode === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR';
    const message = statusCode < 500 && error instanceof Error ? error.message : 'An internal error occurred';
    return reply.code(statusCode).send({ error: { code, message, requestId: request.id } });
  });
  app.get('/health', async () => ({ status: 'ok' }));
  return app;
};
