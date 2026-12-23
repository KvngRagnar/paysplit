import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { registerAuthRoutes } from '../src/auth/auth-routes.js';
import type { AuthUser } from '../src/auth/auth-repository.js';
import type { AuthService, AuthSession } from '../src/auth/auth-service.js';

const user: AuthUser = {
  id: 'user-test-id',
  email: 'user@example.test',
  passwordHash: '<PASSWORD_HASH_PLACEHOLDER>',
  emailVerifiedAt: null,
  status: 'ACTIVE',
  kycTier: 0,
};
const session: AuthSession = {
  user,
  accessToken: '<ACCESS_TOKEN_PLACEHOLDER>',
  refreshToken: '<REFRESH_TOKEN_PLACEHOLDER>',
};

const makeService = (): {
  service: AuthService;
  passwordReset: ReturnType<typeof vi.fn>;
  signUp: ReturnType<typeof vi.fn>;
} => {
  const passwordReset = vi.fn(async (): Promise<void> => undefined);
  const signUp = vi.fn(async (): Promise<AuthSession> => session);
  const service = {
    signUp,
    signIn: vi.fn(async (): Promise<AuthSession> => session),
    refresh: vi.fn(async (): Promise<AuthSession> => session),
    signOut: vi.fn(async (): Promise<void> => undefined),
    requestPasswordReset: passwordReset,
    resetPassword: vi.fn(async (): Promise<void> => undefined),
    authenticate: vi.fn(async (): Promise<AuthUser> => user),
  } as unknown as AuthService;
  return { service, passwordReset, signUp };
};

describe('auth routes', () => {
  it('registers signup, signin, refresh, signout, reset, forgot, and protected /me', async () => {
    const app = buildApp();
    const { service } = makeService();
    registerAuthRoutes(app, service);
    const endpoints: Array<{ url: string; payload?: object; expectedStatus: number }> = [
      { url: '/auth/signup', payload: { email: user.email, password: '<TEST_PASSWORD_FOR_UNIT_TESTS>' }, expectedStatus: 201 },
      { url: '/auth/signin', payload: { email: user.email, password: '<TEST_PASSWORD_FOR_UNIT_TESTS>' }, expectedStatus: 200 },
      { url: '/auth/refresh', payload: { refreshToken: session.refreshToken }, expectedStatus: 200 },
      { url: '/auth/signout', payload: { refreshToken: session.refreshToken }, expectedStatus: 204 },
      { url: '/auth/password/forgot', payload: { email: user.email }, expectedStatus: 202 },
      {
        url: '/auth/password/reset',
        payload: { resetToken: '<RESET_TOKEN_PLACEHOLDER>', newPassword: '<NEW_TEST_PASSWORD_VALUE>' },
        expectedStatus: 200,
      },
    ];
    for (const endpoint of endpoints) {
      const response = await app.inject({
        method: 'POST', url: endpoint.url,
        ...(endpoint.payload === undefined ? {} : { payload: endpoint.payload }),
      });
      expect(response.statusCode).toBe(endpoint.expectedStatus);
    }
    const me = await app.inject({ method: 'GET', url: '/me', headers: { authorization: 'Bearer <ACCESS_TOKEN_PLACEHOLDER>' } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).not.toHaveProperty('passwordHash');
    await app.close();
  });

  it('validates request bodies and uses one error response shape', async () => {
    const app = buildApp();
    const { service, signUp } = makeService();
    registerAuthRoutes(app, service);
    const response = await app.inject({ method: 'POST', url: '/auth/signup', payload: { email: user.email } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({ code: 'INVALID_BODY', message: 'Request body is invalid' });
    expect(signUp).not.toHaveBeenCalled();
    await app.close();
  });

  it('returns the same 202 response for a password reset request without account disclosure', async () => {
    const app = buildApp();
    const { service, passwordReset } = makeService();
    registerAuthRoutes(app, service);
    const first = await app.inject({ method: 'POST', url: '/auth/password/forgot', payload: { email: user.email } });
    const second = await app.inject({ method: 'POST', url: '/auth/password/forgot', payload: { email: 'missing@example.test' } });
    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(202);
    expect(first.body).toBe(second.body);
    expect(passwordReset).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it('rate limits a burst of registered /auth/* requests', async () => {
    const app = buildApp();
    registerAuthRoutes(app, makeService().service);
    let responseStatus = 0;
    for (let index = 0; index < 21; index += 1) {
      const response = await app.inject({ method: 'POST', url: '/auth/signup', payload: { email: `limit-${index}@example.test`, password: '<TEST_PASSWORD_FOR_UNIT_TESTS>' } });
      responseStatus = response.statusCode;
    }
    expect(responseStatus).toBe(429);
    await app.close();
  });
});
