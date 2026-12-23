import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { jwtVerify } from 'jose';
import {
  AuthError,
  AuthService,
  hashOpaqueToken,
  type PasswordResetDelivery,
} from '../src/auth/auth-service.js';
import type {
  AuditLogInput,
  AuthRepository,
  AuthUser,
  NewPasswordResetToken,
  NewRefreshToken,
  RefreshTokenRecord,
} from '../src/auth/auth-repository.js';

const TEST_JWT_SECRET = '<JWT_SECRET_PLACEHOLDER_32_CHARS>';
const TEST_PASSWORD = '<TEST_PASSWORD_FOR_UNIT_TESTS>';
const requestContext = { requestId: 'test-request-id', ip: '127.0.0.1' };

class MemoryAuthRepository implements AuthRepository {
  public readonly users: AuthUser[] = [];
  public readonly refreshTokens: RefreshTokenRecord[] = [];
  public readonly passwordResetTokens: Array<NewPasswordResetToken & { id: string; usedAt: Date | null }> = [];
  public readonly auditLogs: AuditLogInput[] = [];

  public async findUserByEmail(email: string): Promise<AuthUser | null> {
    return this.users.find((user) => user.email === email) ?? null;
  }

  public async findUserById(id: string): Promise<AuthUser | null> {
    return this.users.find((user) => user.id === id) ?? null;
  }

  public async createUser(email: string, passwordHash: string): Promise<AuthUser> {
    const user: AuthUser = {
      id: randomUUID(), email, passwordHash, emailVerifiedAt: null, status: 'ACTIVE', kycTier: 0,
    };
    this.users.push(user);
    return user;
  }

  public async createRefreshToken(input: NewRefreshToken): Promise<void> {
    this.refreshTokens.push({ id: randomUUID(), ...input, revokedAt: null, replacedByHash: null });
  }

  public async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    return this.refreshTokens.find((token) => token.tokenHash === tokenHash) ?? null;
  }

  public async rotateRefreshToken(input: {
    currentTokenId: string;
    now: Date;
    next: NewRefreshToken;
  }): Promise<boolean> {
    const current = this.refreshTokens.find((token) => token.id === input.currentTokenId);
    if (current === undefined || current.revokedAt !== null || current.expiresAt <= input.now) return false;
    current.revokedAt = input.now;
    current.replacedByHash = input.next.tokenHash;
    this.refreshTokens.push({ id: randomUUID(), ...input.next, revokedAt: null, replacedByHash: null });
    return true;
  }

  public async revokeRefreshTokenByHash(tokenHash: string, now: Date): Promise<void> {
    for (const token of this.refreshTokens) {
      if (token.tokenHash === tokenHash && token.revokedAt === null) token.revokedAt = now;
    }
  }

  public async revokeRefreshFamily(familyId: string, now: Date): Promise<void> {
    for (const token of this.refreshTokens) {
      if (token.familyId === familyId && token.revokedAt === null) token.revokedAt = now;
    }
  }

  public async completePasswordReset(tokenHash: string, passwordHash: string, now: Date): Promise<string | null> {
    const token = this.passwordResetTokens.find((item) =>
      item.tokenHash === tokenHash && item.usedAt === null && item.expiresAt > now);
    if (token === undefined) return null;
    token.usedAt = now;
    const user = this.users.find((item) => item.id === token.userId);
    if (user === undefined) return null;
    user.passwordHash = passwordHash;
    for (const refreshToken of this.refreshTokens) {
      if (refreshToken.userId === user.id && refreshToken.revokedAt === null) refreshToken.revokedAt = now;
    }
    return user.id;
  }

  public async createPasswordResetToken(input: NewPasswordResetToken): Promise<void> {
    this.passwordResetTokens.push({ id: randomUUID(), ...input, usedAt: null });
  }

  public async createAuditLog(input: AuditLogInput): Promise<void> {
    this.auditLogs.push(input);
  }
}

const makeDelivery = (onSend: (email: string, token: string) => void = () => undefined): PasswordResetDelivery => ({
  async sendPasswordReset(email: string, token: string): Promise<void> {
    onSend(email, token);
  },
});

describe('AuthService', () => {
  it('hashes passwords with Argon2id and issues a 15-minute JWT with a hashed refresh token', async () => {
    const repository = new MemoryAuthRepository();
    const service = new AuthService(repository, TEST_JWT_SECRET, makeDelivery());
    const session = await service.signUp('USER@example.test', TEST_PASSWORD, requestContext);

    expect(session.user.email).toBe('user@example.test');
    expect(session.user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(repository.refreshTokens[0]?.tokenHash).toBe(hashOpaqueToken(session.refreshToken));
    expect(repository.refreshTokens[0]?.tokenHash).not.toBe(session.refreshToken);
    const verified = await jwtVerify(session.accessToken, new TextEncoder().encode(TEST_JWT_SECRET));
    expect(verified.payload.sub).toBe(session.user.id);
    expect(verified.payload.exp! - verified.payload.iat!).toBe(900);
  });

  it('uses a dummy Argon2id hash for unknown users and audits signin failure', async () => {
    const repository = new MemoryAuthRepository();
    const service = new AuthService(repository, TEST_JWT_SECRET, makeDelivery());
    await expect(service.signIn('missing@example.test', TEST_PASSWORD, requestContext)).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS', statusCode: 401,
    });
    expect(repository.auditLogs.at(-1)).toMatchObject({
      action: 'auth.signin.failed', actorUserId: null, targetId: 'unknown',
    });
  });

  it('rotates refresh tokens and revokes the whole family on reuse', async () => {
    const repository = new MemoryAuthRepository();
    const service = new AuthService(repository, TEST_JWT_SECRET, makeDelivery());
    const initialSession = await service.signUp('rotate@example.test', TEST_PASSWORD, requestContext);
    const rotatedSession = await service.refresh(initialSession.refreshToken, requestContext);
    expect(rotatedSession.refreshToken).not.toBe(initialSession.refreshToken);

    await expect(service.refresh(initialSession.refreshToken, requestContext)).rejects.toBeInstanceOf(AuthError);
    const family = repository.refreshTokens.filter((token) => token.familyId === repository.refreshTokens[0]?.familyId);
    expect(family.every((token) => token.revokedAt !== null)).toBe(true);
    expect(repository.auditLogs.at(-1)?.action).toBe('auth.refresh.reuse');
  });

  it('uses reset tokens once and revokes every active refresh token', async () => {
    const repository = new MemoryAuthRepository();
    let sentToken: string | undefined;
    const service = new AuthService(repository, TEST_JWT_SECRET, makeDelivery((_email, token) => { sentToken = token; }));
    const session = await service.signUp('reset@example.test', TEST_PASSWORD, requestContext);
    await service.requestPasswordReset('reset@example.test');
    expect(sentToken).toBeDefined();
    expect(repository.passwordResetTokens[0]?.tokenHash).toBe(hashOpaqueToken(sentToken!));
    expect(repository.passwordResetTokens[0]?.tokenHash).not.toBe(sentToken);

    await service.resetPassword(sentToken!, '<NEW_TEST_PASSWORD_VALUE>', requestContext);
    expect(repository.refreshTokens.every((token) => token.userId !== session.user.id || token.revokedAt !== null)).toBe(true);
    expect(repository.auditLogs.at(-1)?.action).toBe('auth.password.reset');
    await expect(service.resetPassword(sentToken!, '<NEW_TEST_PASSWORD_VALUE>', requestContext)).rejects.toMatchObject({
      code: 'INVALID_RESET_TOKEN',
    });
  });

  it('keeps passwords and issued tokens out of audit metadata', async () => {
    const repository = new MemoryAuthRepository();
    let resetToken: string | undefined;
    const password = '<AUDIT_PASSWORD_SENTINEL>';
    const service = new AuthService(repository, TEST_JWT_SECRET, makeDelivery((_email, token) => { resetToken = token; }));
    const session = await service.signUp('audit@example.test', password, requestContext);
    await service.requestPasswordReset('audit@example.test');
    expect(resetToken).toBeDefined();
    await service.resetPassword(resetToken!, '<AUDIT_NEW_PASSWORD_SENTINEL>', requestContext);
    const auditText = JSON.stringify(repository.auditLogs);
    expect(auditText).not.toContain(password);
    expect(auditText).not.toContain(session.accessToken);
    expect(auditText).not.toContain(session.refreshToken);
    expect(auditText).not.toContain(resetToken);
    expect(repository.auditLogs.every((entry) => Object.keys(entry.metadata).every((key) => !/password|token|nin|account|image|api.?key/i.test(key)))).toBe(true);
  });

  it('does not expose unknown emails through the reset delivery port', async () => {
    const repository = new MemoryAuthRepository();
    let sends = 0;
    const service = new AuthService(repository, TEST_JWT_SECRET, makeDelivery(() => { sends += 1; }));
    await service.requestPasswordReset('missing@example.test');
    expect(sends).toBe(0);
    await service.requestPasswordReset('missing@example.test');
    expect(sends).toBe(0);
  });

  it('revokes the presented refresh token on signout and writes an audit event', async () => {
    const repository = new MemoryAuthRepository();
    const service = new AuthService(repository, TEST_JWT_SECRET, makeDelivery());
    const session = await service.signUp('signout@example.test', TEST_PASSWORD, requestContext);
    await service.signOut(session.refreshToken, requestContext);
    expect(repository.refreshTokens[0]?.revokedAt).not.toBeNull();
    expect(repository.auditLogs.at(-1)?.action).toBe('auth.signout');
  });
});
