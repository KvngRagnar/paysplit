import type { FastifyInstance } from 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

/** Retains exact JSON bytes for Paystack signature verification before parsing. */
export const registerPaystackRawBodyParser = (app: FastifyInstance): void => {
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request, body, done) => {
    const rawBody = Buffer.from(body);
    request.rawBody = rawBody;
    if (rawBody.length === 0) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(rawBody.toString('utf8')) as unknown);
    } catch {
      const error = new Error('Request body contains invalid JSON') as Error & { statusCode: number; code: string };
      error.statusCode = 400;
      error.code = 'INVALID_JSON';
      done(error);
    }
  });
};
