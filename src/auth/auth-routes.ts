import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { AuthError, type AuthService } from './auth-service.js';
import type { AuthUser } from './auth-repository.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

const signupSchema = z.object({ email: z.string().email().max(254), password: z.string().min(12).max(128) }).strict();
const signinSchema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(128) }).strict();
const refreshSchema = z.object({ refreshToken: z.string().min(1).max(128) }).strict();
const signoutSchema = z.object({ refreshToken: z.string().min(1).max(128) }).strict();
const forgotPasswordSchema = z.object({ email: z.string().email().max(254) }).strict();
const resetPasswordSchema = z.object({ resetToken: z.string().min(1).max(128), newPassword: z.string().min(12).max(128) }).strict();

type ParsedBody<T> = { valid: true; value: T } | { valid: false };

const parseBody = <T>(schema: z.ZodType<T>, request: FastifyRequest, reply: FastifyReply): ParsedBody<T> => {
  const result = schema.safeParse(request.body);
  if (result.success) return { valid: true, value: result.data };
  reply.code(400).send({ error: { code: 'INVALID_BODY', message: 'Request body is invalid', requestId: request.id } });
  return { valid: false };
};

const sendError = (reply: FastifyReply, requestId: string, error: unknown): FastifyReply => {
  if (error instanceof AuthError) {
    return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, requestId } });
  }
  return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred', requestId } });
};

const publicUser = (user: AuthUser): Omit<AuthUser, 'passwordHash'> => ({
  id: user.id,
  email: user.email,
  emailVerifiedAt: user.emailVerifiedAt,
  status: user.status,
  kycTier: user.kycTier,
});

const authContext = (request: FastifyRequest): { requestId: string; ip: string } => ({
  requestId: request.id,
  ip: request.ip,
});

const makeAuthRateLimiter = (): preHandlerHookHandler => {
  const attempts = new Map<string, { windowStartedAt: number; count: number }>();
  const windowMs = 60_000;
  const maxAttempts = 20;
  return async (request, reply): Promise<void> => {
    const now = Date.now();
    let state = attempts.get(request.ip);
    if (state === undefined || now - state.windowStartedAt >= windowMs) {
      state = { windowStartedAt: now, count: 0 };
      attempts.set(request.ip, state);
    }
    state.count += 1;
    if (attempts.size > 5_000) {
      for (const [ip, entry] of attempts) if (now - entry.windowStartedAt >= windowMs) attempts.delete(ip);
    }
    if (state.count <= maxAttempts) return;
    const retryAfterSeconds = Math.ceil((windowMs - (now - state.windowStartedAt)) / 1_000);
    reply.header('retry-after', String(retryAfterSeconds));
    reply.code(429).send({
      error: { code: 'RATE_LIMITED', message: 'Too many authentication attempts', requestId: request.id },
    });
  };
};

export const createAuthenticatePreHandler = (service: Pick<AuthService, 'authenticate'>): preHandlerHookHandler =>
  async (request, reply): Promise<void> => {
    try {
      request.user = await service.authenticate(request.headers.authorization);
    } catch (error) {
      sendError(reply, request.id, error);
    }
  };

export const registerAuthRoutes = (app: FastifyInstance, service: AuthService): void => {
  const rateLimit = makeAuthRateLimiter();
  const authenticate = createAuthenticatePreHandler(service);

  app.post('/auth/signup', { preHandler: rateLimit }, async (request, reply) => {
    const parsed = parseBody(signupSchema, request, reply);
    if (!parsed.valid) return;
    try {
      const session = await service.signUp(parsed.value.email, parsed.value.password, authContext(request));
      return reply.code(201).send({
        tokenType: 'Bearer', expiresIn: 900, accessToken: session.accessToken, refreshToken: session.refreshToken,
        user: publicUser(session.user),
      });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.post('/auth/signin', { preHandler: rateLimit }, async (request, reply) => {
    const parsed = parseBody(signinSchema, request, reply);
    if (!parsed.valid) return;
    try {
      const session = await service.signIn(parsed.value.email, parsed.value.password, authContext(request));
      return reply.code(200).send({
        tokenType: 'Bearer', expiresIn: 900, accessToken: session.accessToken, refreshToken: session.refreshToken,
        user: publicUser(session.user),
      });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.post('/auth/refresh', { preHandler: rateLimit }, async (request, reply) => {
    const parsed = parseBody(refreshSchema, request, reply);
    if (!parsed.valid) return;
    try {
      const session = await service.refresh(parsed.value.refreshToken, authContext(request));
      return reply.code(200).send({
        tokenType: 'Bearer', expiresIn: 900, accessToken: session.accessToken, refreshToken: session.refreshToken,
        user: publicUser(session.user),
      });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.post('/auth/signout', { preHandler: rateLimit }, async (request, reply) => {
    const parsed = parseBody(signoutSchema, request, reply);
    if (!parsed.valid) return;
    try {
      await service.signOut(parsed.value.refreshToken, authContext(request));
      return reply.code(204).send();
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.post('/auth/password/forgot', { preHandler: rateLimit }, async (request, reply) => {
    const parsed = parseBody(forgotPasswordSchema, request, reply);
    if (!parsed.valid) return;
    try {
      await service.requestPasswordReset(parsed.value.email);
    } catch {
      // Keep response status and body identical regardless of account existence or delivery outcome.
    }
    return reply.code(202).send({ message: 'If an account exists, password reset instructions will be sent' });
  });

  app.post('/auth/password/reset', { preHandler: rateLimit }, async (request, reply) => {
    const parsed = parseBody(resetPasswordSchema, request, reply);
    if (!parsed.valid) return;
    try {
      await service.resetPassword(parsed.value.resetToken, parsed.value.newPassword, authContext(request));
      return reply.code(200).send({ message: 'Password reset successful' });
    } catch (error) {
      return sendError(reply, request.id, error);
    }
  });

  app.get('/me', { preHandler: authenticate }, async (request, reply) => {
    const user = request.user;
    if (user === undefined) return sendError(reply, request.id, new AuthError(401, 'UNAUTHORIZED', 'Authentication is required'));
    return reply.code(200).send({ user: publicUser(user) });
  });
};
