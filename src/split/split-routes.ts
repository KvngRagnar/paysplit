import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthService } from '../auth/auth-service.js';
import { createAuthenticatePreHandler } from '../auth/auth-routes.js';
import { PaystackWebhookService, SplitOrchestrator, type WebhookPayload } from './split-orchestrator.js';
import { createIpRateLimiter } from '../security/rate-limit.js';

const sandboxPayInSchema = z.object({ amountKobo: z.number().int().positive().safe(), reference: z.string().min(1).max(100) }).strict();
const triggerCycleSchema = z.object({}).strict();
const sandboxTransferParamsSchema = z.object({ reference: z.string().regex(/^[a-z0-9_-]{16,50}$/) });
const sandboxTransferSettleSchema = z.object({ outcome: z.enum(['success', 'failed']), reason: z.string().trim().min(1).max(250).optional() }).strict();
const webhookSchema = z.object({ event: z.string().min(1), data: z.record(z.string(), z.unknown()) }).passthrough();

const sendError = (reply: FastifyReply, request: FastifyRequest, error: unknown): FastifyReply => {
  const message = error instanceof Error ? error.message : 'Request failed';
  if (message === 'Collection account not found') {
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message, requestId: request.id } });
  }
  if (['Invalid pay-in event', 'Webhook event is invalid', 'Pay-in webhook data is invalid', 'Unsupported webhook event'].includes(message)) {
    return reply.code(400).send({ error: { code: 'INVALID_EVENT', message: 'Payment event could not be processed', requestId: request.id } });
  }
  throw error;
};

export const registerSplitRoutes = (
  app: FastifyInstance,
  split: SplitOrchestrator,
  webhook: PaystackWebhookService,
  authService: Pick<AuthService, 'authenticate'>,
  collectionMode: 'sandbox' | 'paystack_dva',
  environment: 'development' | 'test' | 'production' = 'test',
  payoutMode: 'sandbox' | 'paystack' = 'sandbox',
  allowSandboxRoutes = false,
  adminUserIds: string[] = [],
): void => {
  const sandboxRoutesAllowed = environment !== 'production' || allowSandboxRoutes;
  const webhookRateLimit = createIpRateLimiter(60, 60_000, 'Too many webhook attempts');
  app.post('/webhooks/paystack', { onRequest: webhookRateLimit }, async (request, reply) => {
    const rawBody = request.rawBody;
    const signature = request.headers['x-paystack-signature'];
    if (rawBody === undefined || typeof signature !== 'string') {
      return reply.code(401).send({ error: { code: 'INVALID_SIGNATURE', message: 'Webhook signature is invalid', requestId: request.id } });
    }
    const parsed = webhookSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: 'INVALID_EVENT', message: 'Webhook event is invalid', requestId: request.id } });
    try {
      const result = await webhook.handle(rawBody, signature, parsed.data as WebhookPayload);
      return reply.code(200).send({ received: true, duplicate: result.duplicate });
    } catch (error) {
      if (error instanceof Error && error.message === 'Invalid webhook signature') {
        return reply.code(401).send({ error: { code: 'INVALID_SIGNATURE', message: 'Webhook signature is invalid', requestId: request.id } });
      }
      return sendError(reply, request, error);
    }
  });

  app.post('/sandbox/pay-in', { preHandler: createAuthenticatePreHandler(authService) }, async (request, reply) => {
    if (collectionMode !== 'sandbox' || !sandboxRoutesAllowed) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found', requestId: request.id } });
    }
    const userId = request.user?.id;
    if (userId === undefined) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Authentication is required', requestId: request.id } });
    const parsed = sandboxPayInSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: 'INVALID_BODY', message: 'Request body is invalid', requestId: request.id } });
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey !== parsed.data.reference) {
      return reply.code(400).send({ error: { code: 'INVALID_IDEMPOTENCY_KEY', message: 'Idempotency-Key must match reference', requestId: request.id } });
    }
    try {
      // The account number is resolved from the stored sandbox collection account by the same webhook handler.
      const accountNumber = await split.sandboxAccountNumber(userId);
      const signed = webhook.signSandboxPayload({
        event: 'paysplit.sandbox.payin',
        data: { reference: parsed.data.reference, account_number: accountNumber, amount: parsed.data.amountKobo },
      });
      const result = await webhook.handle(signed.rawBody, signed.signature, JSON.parse(signed.rawBody.toString('utf8')) as WebhookPayload);
      return reply.code(202).send({ sandboxOnly: 'SANDBOX ONLY', received: true, duplicate: result.duplicate });
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.post('/pay-cycles/trigger', { preHandler: createAuthenticatePreHandler(authService) }, async (request, reply) => {
    const userId = request.user?.id;
    if (userId === undefined) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Authentication is required', requestId: request.id } });
    if (!triggerCycleSchema.safeParse(request.body ?? {}).success) {
      return reply.code(400).send({ error: { code: 'INVALID_BODY', message: 'Request body is invalid', requestId: request.id } });
    }
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0 || idempotencyKey.length > 200) {
      return reply.code(400).send({ error: { code: 'INVALID_IDEMPOTENCY_KEY', message: 'Idempotency-Key is required', requestId: request.id } });
    }
    try {
      const result = await split.triggerCycle(userId, idempotencyKey);
      return reply.code(result.created ? 201 : 200).send({ payCycle: result.run, created: result.created });
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.post('/admin/transfers/retry-pending', { preHandler: createAuthenticatePreHandler(authService) }, async (request, reply) => {
    const adminAllowed = environment !== 'production' || adminUserIds.includes(request.user?.id ?? '');
    if (payoutMode !== 'sandbox' || !sandboxRoutesAllowed || !adminAllowed) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found', requestId: request.id } });
    }
    const result = await split.retryPendingTransfers();
    return reply.code(200).send({ retry: result });
  });

  app.post('/sandbox/transfers/:reference/settle', { preHandler: createAuthenticatePreHandler(authService) }, async (request, reply) => {
    if (payoutMode !== 'sandbox' || !sandboxRoutesAllowed) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found', requestId: request.id } });
    }
    const params = sandboxTransferParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Resource not found', requestId: request.id } });
    const parsed = sandboxTransferSettleSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: 'INVALID_BODY', message: 'Request body is invalid', requestId: request.id } });
    const userId = request.user?.id;
    if (userId === undefined || !await split.ownsTransferReference(userId, params.data.reference)) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Resource not found', requestId: request.id } });
    const event = parsed.data.outcome === 'success' ? 'transfer.success' : 'transfer.failed';
    const signed = webhook.signSandboxPayload({
      event,
      data: {
        reference: params.data.reference,
        transfer_code: `SANDBOX_${params.data.reference}`,
        ...(parsed.data.reason === undefined ? {} : { reason: parsed.data.reason }),
      },
    });
    try {
      const result = await webhook.handle(signed.rawBody, signed.signature, JSON.parse(signed.rawBody.toString('utf8')) as WebhookPayload);
      return reply.code(200).send({ sandboxOnly: 'SANDBOX ONLY', received: true, duplicate: result.duplicate });
    } catch (error) {
      return sendError(reply, request, error);
    }
  });
};
