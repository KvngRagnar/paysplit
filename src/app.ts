import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { registerPaystackRawBodyParser } from './plugins/paystack-raw-body.js';

export const buildApp = (): FastifyInstance => {
  const app = Fastify({ logger: false });
  registerPaystackRawBodyParser(app);
  app.get('/health', async () => ({ status: 'ok' }));
  return app;
};
