import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { AuthService } from '../src/auth/auth-service.js';
import { registerAuthRoutes } from '../src/auth/auth-routes.js';
import { MailerPasswordResetDelivery } from '../src/auth/mailer-password-reset-delivery.js';
import type {
  AuditLogInput,
  AuthRepository,
  AuthUser,
  NewPasswordResetToken,
  NewRefreshToken,
  RefreshTokenRecord,
} from '../src/auth/auth-repository.js';
import { ConsoleMailer, type Mailer, type MailMessage } from '../src/mail/mailer.js';

const TEST_JWT_SECRET = '<JWT_SECRET_PLACEHOLDER_32_CHARS>';
const TEST_RESET_TOKEN = '<RESET_TOKEN_PLACEHOLDER>';
const user: AuthUser = {
  id: 'existing-user-id', email: 'existing@example.test', passwordHash: '<PASSWORD_HASH_PLACEHOLDER>',
  emailVerifiedAt: null, status: 'ACTIVE', kycTier: 0,
};

class ResetOnlyRepository implements AuthRepository {
  public readonly resetTokens: NewPasswordResetToken[] = [];

  public async findUserByEmail(email: string): Promise<AuthUser | null> {
    return email === user.email ? user : null;
  }
  public async findUserById(): Promise<AuthUser | null> { return null; }
  public async createUser(): Promise<AuthUser> { throw new Error('Not used by mail test'); }
  public async createRefreshToken(input: NewRefreshToken): Promise<void> { void input; }
  public async findRefreshTokenByHash(): Promise<RefreshTokenRecord | null> { return null; }
  public async rotateRefreshToken(): Promise<boolean> { return false; }
  public async revokeRefreshTokenByHash(): Promise<void> {}
  public async revokeRefreshFamily(): Promise<void> {}
  public async completePasswordReset(): Promise<string | null> { return null; }
  public async createPasswordResetToken(input: NewPasswordResetToken): Promise<void> { this.resetTokens.push(input); }
  public async createAuditLog(input: AuditLogInput): Promise<void> { void input; }
}

class FakeMailer implements Mailer {
  public readonly messages: MailMessage[] = [];
  public failure: Error | undefined;
  public failWithMessageBody = false;

  public async send(message: MailMessage): Promise<void> {
    this.messages.push(message);
    if (this.failWithMessageBody) throw new Error(message.text);
    if (this.failure !== undefined) throw this.failure;
  }
}

const makeResetApp = (repository: ResetOnlyRepository, mailer: Mailer): ReturnType<typeof buildApp> => {
  const service = new AuthService(
    repository,
    TEST_JWT_SECRET,
    new MailerPasswordResetDelivery(mailer, 'https://client.example.test'),
  );
  const app = buildApp();
  registerAuthRoutes(app, service);
  return app;
};

describe('password reset mail delivery', () => {
  it('sends a reset link only for an existing user and returns identical 202 responses', async () => {
    const repository = new ResetOnlyRepository();
    const mailer = new FakeMailer();
    const app = makeResetApp(repository, mailer);
    const existingResponse = await app.inject({
      method: 'POST', url: '/auth/password/forgot', payload: { email: user.email },
    });
    const unknownResponse = await app.inject({
      method: 'POST', url: '/auth/password/forgot', payload: { email: 'missing@example.test' },
    });

    expect(existingResponse.statusCode).toBe(202);
    expect(unknownResponse.statusCode).toBe(202);
    expect(existingResponse.body).toBe(unknownResponse.body);
    expect(mailer.messages).toHaveLength(1);
    expect(mailer.messages[0]?.to).toBe(user.email);
    expect(mailer.messages[0]?.text).toContain('/auth/password/reset?token=');
    expect(repository.resetTokens).toHaveLength(1);
    await app.close();
  });

  it('keeps the 202 response when delivery fails and logs no reset token', async () => {
    const repository = new ResetOnlyRepository();
    const mailer = new FakeMailer();
    mailer.failWithMessageBody = true;
    const app = makeResetApp(repository, mailer);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await app.inject({
        method: 'POST', url: '/auth/password/forgot', payload: { email: user.email },
      });
      expect(response.statusCode).toBe(202);
      expect(response.body).toBe(JSON.stringify({
        message: 'If an account exists, password reset instructions will be sent',
      }));
      expect(errorLog).toHaveBeenCalledWith('Password reset email delivery failed');
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain(mailer.messages[0]?.text);
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain(TEST_RESET_TOKEN);
    } finally {
      errorLog.mockRestore();
      await app.close();
    }
  });
});

describe('ConsoleMailer', () => {
  it('logs recipient and subject in production without logging the body', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      await new ConsoleMailer('production').send({
        to: user.email,
        subject: 'Password reset',
        text: `Reset at https://example.test/reset?token=${TEST_RESET_TOKEN}`,
        html: `<a href="https://example.test/reset?token=${TEST_RESET_TOKEN}">Reset</a>`,
      });
      expect(info).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(info.mock.calls)).not.toContain(TEST_RESET_TOKEN);
    } finally {
      info.mockRestore();
    }
  });

  it('redacts reset tokens from development body logs', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      await new ConsoleMailer('development').send({
        to: user.email,
        subject: 'Password reset',
        text: `Reset at https://example.test/reset?token=${TEST_RESET_TOKEN}`,
        html: `<a href="https://example.test/reset?token=${TEST_RESET_TOKEN}">Reset</a>`,
      });
      expect(info).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(info.mock.calls)).not.toContain(TEST_RESET_TOKEN);
      expect(JSON.stringify(info.mock.calls)).toContain('<REDACTED>');
    } finally {
      info.mockRestore();
    }
  });
});
