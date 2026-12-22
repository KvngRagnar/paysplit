import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import type { AuthService } from '../auth/auth-service.js';
import { createAuthenticatePreHandler } from '../auth/auth-routes.js';
import { KycService, KycServiceError } from './kyc-service.js';

const ninSchema = z.object({ nin: z.string().regex(/^\d{11}$/) }).strict();
const imageSchema = z.object({ image: z.string().min(4).max(1_398_104).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/) }).strict();

const makeRateLimit = (): preHandlerHookHandler => {
  const attempts = new Map<string, { startedAt: number; count: number }>();
  return async (request, reply): Promise<void> => {
    const now = Date.now();
    let entry = attempts.get(request.ip);
    if (entry === undefined || now - entry.startedAt >= 60_000) {
      entry = { startedAt: now, count: 0 };
      attempts.set(request.ip, entry);
    }
    entry.count += 1;
    if (entry.count <= 8) return;
    reply.header('retry-after', String(Math.ceil((60_000 - (now - entry.startedAt)) / 1_000)));
    reply.code(429).send({ error: { code: 'RATE_LIMITED', message: 'Too many KYC attempts', requestId: request.id } });
  };
};

const userId = (request: FastifyRequest): string | null => request.user?.id ?? null;
const context = (request: FastifyRequest): { requestId: string; ip: string } => ({ requestId: request.id, ip: request.ip });
const statusResponse = (status: { ninStatus: string; faceStatus: string; status: string; kycTier: number }): Record<string, unknown> => ({
  ninStatus: status.ninStatus,
  faceStatus: status.faceStatus,
  status: status.status,
  kycTier: status.kycTier,
});
const sendError = (reply: FastifyReply, request: FastifyRequest, error: unknown): FastifyReply => {
  if (error instanceof KycServiceError) {
    return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, requestId: request.id } });
  }
  return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred', requestId: request.id } });
};

export const registerKycRoutes = (app: FastifyInstance, service: KycService, authService: Pick<AuthService, 'authenticate'>): void => {
  const rateLimit = makeRateLimit();
  const protectedKyc = [createAuthenticatePreHandler(authService), rateLimit];

  app.post('/kyc/nin', { preHandler: protectedKyc }, async (request, reply) => {
    const parsed = ninSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: 'INVALID_BODY', message: 'Request body is invalid', requestId: request.id } });
    const ownerId = userId(request);
    if (ownerId === null) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Authentication is required', requestId: request.id } });
    try {
      return reply.code(200).send({ kyc: statusResponse(await service.submitNin(ownerId, parsed.data.nin, context(request))) });
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.post('/kyc/face', { bodyLimit: 1_500_000, preHandler: protectedKyc }, async (request, reply) => {
    const parsed = imageSchema.safeParse(request.body);
    if (!parsed.success || Buffer.from(parsed.success ? parsed.data.image : '', 'base64').byteLength > 1_048_576) {
      return reply.code(400).send({ error: { code: 'INVALID_BODY', message: 'Request body is invalid', requestId: request.id } });
    }
    const ownerId = userId(request);
    if (ownerId === null) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Authentication is required', requestId: request.id } });
    try {
      return reply.code(200).send({ kyc: statusResponse(await service.submitFace(ownerId, parsed.data.image, context(request))) });
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.get('/kyc/status', { preHandler: [createAuthenticatePreHandler(authService), rateLimit] }, async (request, reply) => {
    const ownerId = userId(request);
    if (ownerId === null) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Authentication is required', requestId: request.id } });
    try {
      return reply.code(200).send({ kyc: statusResponse(await service.getStatus(ownerId)) });
    } catch (error) {
      return sendError(reply, request, error);
    }
  });
};
