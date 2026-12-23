import type { preHandlerHookHandler } from 'fastify';

export const createIpRateLimiter = (maxRequests: number, windowMs: number, message: string): preHandlerHookHandler => {
  const attempts = new Map<string, { startedAt: number; count: number }>();
  return async (request, reply): Promise<void> => {
    const now = Date.now();
    let state = attempts.get(request.ip);
    if (state === undefined || now - state.startedAt >= windowMs) {
      state = { startedAt: now, count: 0 };
      attempts.set(request.ip, state);
    }
    state.count += 1;
    if (attempts.size > 5_000) {
      for (const [ip, entry] of attempts) if (now - entry.startedAt >= windowMs) attempts.delete(ip);
    }
    if (state.count <= maxRequests) return;
    reply.header('retry-after', String(Math.max(1, Math.ceil((windowMs - (now - state.startedAt)) / 1_000))));
    reply.code(429).send({ error: { code: 'RATE_LIMITED', message, requestId: request.id } });
  };
};
