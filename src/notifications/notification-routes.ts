import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createAuthenticatePreHandler } from '../auth/auth-routes.js';
import type { AuthService } from '../auth/auth-service.js';
import type { NotificationService } from './notification-service.js';

const uuid = z.string().uuid();
const userId = (request: FastifyRequest): string | null => request.user?.id ?? null;
const notFound = (reply: FastifyReply, request: FastifyRequest): FastifyReply =>
  reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Resource not found', requestId: request.id } });

export const registerNotificationRoutes = (
  app: FastifyInstance,
  service: NotificationService,
  authService: Pick<AuthService, 'authenticate'>,
): void => {
  const authenticate = createAuthenticatePreHandler(authService);
  app.get('/notifications', { preHandler: authenticate }, async (request, reply) => {
    const owner = userId(request);
    if (owner === null) return notFound(reply, request);
    return reply.code(200).send({ notifications: await service.list(owner) });
  });
  app.post('/notifications/:id/read', { preHandler: authenticate }, async (request, reply) => {
    const owner = userId(request);
    const id = uuid.safeParse((request.params as { id?: unknown }).id);
    if (owner === null || !id.success) return notFound(reply, request);
    if (!await service.markRead(owner, id.data)) return notFound(reply, request);
    return reply.code(200).send({ read: true });
  });
};
