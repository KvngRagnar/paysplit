import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createAuthenticatePreHandler } from '../auth/auth-routes.js';
import { CoreService, CoreServiceError } from './core-service.js';
import type { AuthService } from '../auth/auth-service.js';
import type { BeneficiaryRecord, SplitRuleRecord } from './core-repository.js';

const beneficiaryCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  bankCode: z.string().trim().min(1).max(20),
  accountNumber: z.string().regex(/^\d{10}$/),
}).strict();
const beneficiaryPatchSchema = beneficiaryCreateSchema.partial().strict().refine((value) => Object.keys(value).length > 0);
const splitRuleCreateSchema = z.object({
  destinationType: z.enum(['BENEFICIARY', 'SAVINGS']),
  beneficiaryId: z.string().uuid().optional(),
  kind: z.enum(['FIXED', 'PERCENTAGE']),
  amount: z.number().int().safe(),
  priority: z.number().int().min(-10_000).max(10_000).default(0),
  active: z.boolean().default(true),
}).strict();
const splitRulePatchSchema = splitRuleCreateSchema.partial().strict().refine((value) => Object.keys(value).length > 0);
const payCycleSettingSchema = z.object({
  dayOfMonth: z.number().int().min(1).max(28),
  enabled: z.boolean(),
}).strict();
const idSchema = z.object({ id: z.string().uuid() });

type BodyResult<T> = { valid: true; value: T } | { valid: false };

const parseBody = <T>(schema: z.ZodType<T>, request: FastifyRequest, reply: FastifyReply): BodyResult<T> => {
  const result = schema.safeParse(request.body);
  if (result.success) return { valid: true, value: result.data };
  reply.code(400).send({ error: { code: 'INVALID_BODY', message: 'Request body is invalid', requestId: request.id } });
  return { valid: false };
};

const getId = (request: FastifyRequest, reply: FastifyReply): string | null => {
  const result = idSchema.safeParse(request.params);
  if (result.success) return result.data.id;
  reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Resource not found', requestId: request.id } });
  return null;
};

const getUserId = (request: FastifyRequest): string => {
  const userId = request.user?.id;
  if (userId === undefined) throw new CoreServiceError(401, 'UNAUTHORIZED', 'Authentication is required');
  return userId;
};

const sendError = (reply: FastifyReply, requestId: string, error: unknown): FastifyReply => {
  if (error instanceof CoreServiceError) {
    return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, requestId } });
  }
  return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred', requestId } });
};

const beneficiaryResponse = (item: BeneficiaryRecord): Record<string, unknown> => ({
  id: item.id,
  name: item.name,
  bankCode: item.bankCode,
  accountLast4: item.accountLast4,
  accountName: item.accountName,
  paystackRecipientCode: item.paystackRecipientCode,
  verifiedAt: item.verifiedAt,
  createdAt: item.createdAt,
  deletedAt: item.deletedAt,
});

const splitRuleResponse = (item: SplitRuleRecord): Record<string, unknown> => ({
  id: item.id,
  destinationType: item.destinationType,
  beneficiaryId: item.beneficiaryId,
  kind: item.kind,
  amount: item.amount.toString(),
  priority: item.priority,
  active: item.active,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});

export const registerCoreRoutes = (app: FastifyInstance, service: CoreService, authService: Pick<AuthService, 'authenticate'>): void => {
  const authenticate = createAuthenticatePreHandler(authService);

  app.get('/beneficiaries', { preHandler: authenticate }, async (request, reply) => {
    try {
      const items = await service.listBeneficiaries(getUserId(request));
      return reply.code(200).send({ beneficiaries: items.map(beneficiaryResponse) });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.post('/beneficiaries', { preHandler: authenticate }, async (request, reply) => {
    const parsed = parseBody(beneficiaryCreateSchema, request, reply);
    if (!parsed.valid) return;
    try {
      const item = await service.createBeneficiary(getUserId(request), parsed.value);
      return reply.code(201).send({ beneficiary: beneficiaryResponse(item) });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.patch('/beneficiaries/:id', { preHandler: authenticate }, async (request, reply) => {
    const id = getId(request, reply);
    if (id === null) return;
    const parsed = parseBody(beneficiaryPatchSchema, request, reply);
    if (!parsed.valid) return;
    try {
      const item = await service.updateBeneficiary(getUserId(request), id, parsed.value);
      return reply.code(200).send({ beneficiary: beneficiaryResponse(item) });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.delete('/beneficiaries/:id', { preHandler: authenticate }, async (request, reply) => {
    const id = getId(request, reply);
    if (id === null) return;
    try {
      await service.deleteBeneficiary(getUserId(request), id);
      return reply.code(204).send();
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.get('/split-rules', { preHandler: authenticate }, async (request, reply) => {
    try {
      const items = await service.listSplitRules(getUserId(request));
      return reply.code(200).send({ splitRules: items.map(splitRuleResponse) });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.post('/split-rules', { preHandler: authenticate }, async (request, reply) => {
    const parsed = parseBody(splitRuleCreateSchema, request, reply);
    if (!parsed.valid) return;
    try {
      const item = await service.createSplitRule(getUserId(request), parsed.value);
      return reply.code(201).send({ splitRule: splitRuleResponse(item) });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.patch('/split-rules/:id', { preHandler: authenticate }, async (request, reply) => {
    const id = getId(request, reply);
    if (id === null) return;
    const parsed = parseBody(splitRulePatchSchema, request, reply);
    if (!parsed.valid) return;
    try {
      const item = await service.updateSplitRule(getUserId(request), id, parsed.value);
      return reply.code(200).send({ splitRule: splitRuleResponse(item) });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.delete('/split-rules/:id', { preHandler: authenticate }, async (request, reply) => {
    const id = getId(request, reply);
    if (id === null) return;
    try {
      await service.deleteSplitRule(getUserId(request), id);
      return reply.code(204).send();
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.get('/wallets', { preHandler: authenticate }, async (request, reply) => {
    try {
      const wallets = await service.listWalletBalances(getUserId(request));
      return reply.code(200).send({ wallets });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.get('/pay-cycle-settings', { preHandler: authenticate }, async (request, reply) => {
    try {
      const setting = await service.getPayCycleSetting(getUserId(request));
      return reply.code(200).send({ setting });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.put('/pay-cycle-settings', { preHandler: authenticate }, async (request, reply) => {
    const parsed = parseBody(payCycleSettingSchema, request, reply);
    if (!parsed.valid) return;
    try {
      const setting = await service.putPayCycleSetting(getUserId(request), parsed.value.dayOfMonth, parsed.value.enabled);
      return reply.code(200).send({ setting });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.get('/collection-account', { preHandler: authenticate }, async (request, reply) => {
    try {
      const account = await service.getCollectionAccount(getUserId(request));
      return reply.code(200).send({ account });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.post('/collection-account', { preHandler: authenticate }, async (request, reply) => {
    if (request.body !== undefined && request.body !== null && Object.keys(request.body as object).length > 0) {
      return reply.code(400).send({ error: { code: 'INVALID_BODY', message: 'Request body is invalid', requestId: request.id } });
    }
    try {
      const account = await service.provisionCollectionAccount(getUserId(request));
      return reply.code(201).send({ account });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });
};
