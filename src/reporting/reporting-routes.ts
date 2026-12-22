import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createAuthenticatePreHandler } from '../auth/auth-routes.js';
import type { AuthService } from '../auth/auth-service.js';
import type { ReportingRepository } from './reporting-repository.js';

const uuidSchema = z.string().uuid();
const listQuerySchema = z.object({ cursor: uuidSchema.optional(), limit: z.coerce.number().int().min(1).max(100).default(20) }).strict();
const transferQuerySchema = listQuerySchema.extend({ status: z.enum(['PENDING', 'SUCCESS', 'FAILED', 'REVERSED']).optional() });
const dateString = z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Expected a valid date');
const transactionQuerySchema = listQuerySchema.extend({ from: dateString.optional(), to: dateString.optional(), type: z.string().trim().min(1).max(64).optional() });
const statementQuerySchema = z.object({ from: dateString, to: dateString }).strict();

const invalidQuery = (reply: FastifyReply, request: FastifyRequest): FastifyReply =>
  reply.code(400).send({ error: { code: 'INVALID_QUERY', message: 'Query parameters are invalid', requestId: request.id } });
const notFound = (reply: FastifyReply, request: FastifyRequest): FastifyReply =>
  reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Resource not found', requestId: request.id } });
const ownerId = (request: FastifyRequest): string | null => request.user?.id ?? null;

export const registerReportingRoutes = (
  app: FastifyInstance,
  repository: ReportingRepository,
  authService: Pick<AuthService, 'authenticate'>,
): void => {
  const authenticate = createAuthenticatePreHandler(authService);

  app.get('/transfers', { preHandler: authenticate }, async (request, reply) => {
    const parsed = transferQuerySchema.safeParse(request.query);
    const userId = ownerId(request);
    if (!parsed.success) return invalidQuery(reply, request);
    if (userId === null) return notFound(reply, request);
    const page = await repository.listTransfers(userId, {
      limit: parsed.data.limit,
      ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
      ...(parsed.data.status === undefined ? {} : { status: parsed.data.status }),
    });
    return reply.code(200).send({ transfers: page.items, nextCursor: page.nextCursor });
  });

  app.get('/transfers/:id', { preHandler: authenticate }, async (request, reply) => {
    const id = uuidSchema.safeParse((request.params as { id?: unknown }).id);
    const userId = ownerId(request);
    if (!id.success) return notFound(reply, request);
    if (userId === null) return notFound(reply, request);
    const transfer = await repository.getTransfer(userId, id.data);
    return transfer === null ? notFound(reply, request) : reply.code(200).send({ transfer });
  });

  app.get('/pay-cycles', { preHandler: authenticate }, async (request, reply) => {
    const parsed = listQuerySchema.safeParse(request.query);
    const userId = ownerId(request);
    if (!parsed.success) return invalidQuery(reply, request);
    if (userId === null) return notFound(reply, request);
    const page = await repository.listPayCycles(userId, {
      limit: parsed.data.limit, ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
    });
    return reply.code(200).send({ payCycles: page.items, nextCursor: page.nextCursor });
  });

  app.get('/pay-cycles/:id', { preHandler: authenticate }, async (request, reply) => {
    const id = uuidSchema.safeParse((request.params as { id?: unknown }).id);
    const userId = ownerId(request);
    if (!id.success) return notFound(reply, request);
    if (userId === null) return notFound(reply, request);
    const payCycle = await repository.getPayCycle(userId, id.data);
    return payCycle === null ? notFound(reply, request) : reply.code(200).send({ payCycle });
  });

  app.get('/transactions', { preHandler: authenticate }, async (request, reply) => {
    const parsed = transactionQuerySchema.safeParse(request.query);
    const userId = ownerId(request);
    if (!parsed.success) return invalidQuery(reply, request);
    if (userId === null) return notFound(reply, request);
    const from = parsed.data.from === undefined ? undefined : new Date(parsed.data.from);
    const to = parsed.data.to === undefined ? undefined : new Date(parsed.data.to);
    if (from !== undefined && to !== undefined && from > to) return invalidQuery(reply, request);
    const page = await repository.listTransactions(userId, {
      limit: parsed.data.limit,
      ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
      ...(parsed.data.type === undefined ? {} : { type: parsed.data.type }),
      ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }),
    });
    return reply.code(200).send({ transactions: page.items, nextCursor: page.nextCursor });
  });

  app.get('/transactions/:id/receipt', { preHandler: authenticate }, async (request, reply) => {
    const id = uuidSchema.safeParse((request.params as { id?: unknown }).id);
    const userId = ownerId(request);
    if (!id.success) return notFound(reply, request);
    if (userId === null) return notFound(reply, request);
    const receipt = await repository.getReceipt(userId, id.data);
    return receipt === null ? notFound(reply, request) : reply.code(200).send({ receipt });
  });

  app.get('/statements', { preHandler: authenticate }, async (request, reply) => {
    const parsed = statementQuerySchema.safeParse(request.query);
    const userId = ownerId(request);
    if (!parsed.success) return invalidQuery(reply, request);
    if (userId === null) return notFound(reply, request);
    const from = new Date(parsed.data.from);
    const to = new Date(parsed.data.to);
    if (from > to) return invalidQuery(reply, request);
    const statement = await repository.getStatement(userId, from, to);
    return reply.code(200).send({ statement });
  });
};
