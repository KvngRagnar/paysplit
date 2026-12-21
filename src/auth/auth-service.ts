import { createHash, randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { SignJWT, jwtVerify } from 'jose';
import type { AuthRepository, AuthUser } from './auth-repository.js';

const REFRESH_TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1_000;
const RESET_TOKEN_LIFETIME_MS = 30 * 60 * 1_000;

export type AuthRequestContext = { requestId: string; ip: string };
export type AuthSession = { user: AuthUser; accessToken: string; refreshToken: string };

export interface PasswordResetDelivery {
  sendPasswordReset(email: string, resetToken: string): Promise<void>;
}

export class AuthError extends Error {
  public constructor(public readonly statusCode: number, public readonly code: string, message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

export const hashOpaqueToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export class AuthService {
  private readonly secretKey: Uint8Array;
  private readonly dummyPasswordHash: Promise<string>;

  public constructor(
    private readonly repository: AuthRepository,
    jwtSecret: string,
    private readonly passwordResetDelivery: PasswordResetDelivery,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
    this.secretKey = new TextEncoder().encode(jwtSecret);
    this.dummyPasswordHash = argon2.hash(randomBytes(32).toString('base64url'), { type: argon2.argon2id });
  }

  public async signUp(email: string, password: string, context: AuthRequestContext): Promise<AuthSession> {
    const normalizedEmail = email.toLowerCase();
    if (await this.repository.findUserByEmail(normalizedEmail) !== null) {
      await this.writeAudit(null, 'auth.signup.failed', 'user', 'unknown', context, { reason: 'email_unavailable' });
      throw new AuthError(409, 'EMAIL_UNAVAILABLE', 'Unable to create an account with these details');
    }
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    let user: AuthUser;
    try {
      user = await this.repository.createUser(normalizedEmail, passwordHash);
    } catch {
      await this.writeAudit(null, 'auth.signup.failed', 'user', 'unknown', context, { reason: 'create_failed' });
      throw new AuthError(409, 'EMAIL_UNAVAILABLE', 'Unable to create an account with these details');
    }
    await this.writeAudit(user.id, 'auth.signup', 'user', user.id, context, {});
    return this.issueSession(user, randomUUID());
  }

  public async signIn(email: string, password: string, context: AuthRequestContext): Promise<AuthSession> {
    const user = await this.repository.findUserByEmail(email.toLowerCase());
    const passwordHash = user?.passwordHash ?? await this.dummyPasswordHash;
    let validPassword = false;
    try {
      validPassword = await argon2.verify(passwordHash, password);
    } catch {
      validPassword = false;
    }
    if (user === null || !validPassword || user.status !== 'ACTIVE') {
      await this.writeAudit(user?.id ?? null, 'auth.signin.failed', 'user', user?.id ?? 'unknown', context, {
        reason: 'invalid_credentials',
      });
      throw new AuthError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    await this.writeAudit(user.id, 'auth.signin', 'user', user.id, context, {});
    return this.issueSession(user, randomUUID());
  }

  public async refresh(refreshToken: string, context: AuthRequestContext): Promise<AuthSession> {
    const tokenHash = hashOpaqueToken(refreshToken);
    const existing = await this.repository.findRefreshTokenByHash(tokenHash);
    if (existing === null) throw this.invalidRefreshToken();
    const now = this.now();
    if (existing.revokedAt !== null || existing.expiresAt <= now) {
      if (existing.replacedByHash !== null) await this.handleRefreshReuse(existing, context);
      throw this.invalidRefreshToken();
    }

    const user = await this.repository.findUserById(existing.userId);
    if (user === null || user.status !== 'ACTIVE') throw this.invalidRefreshToken();
    const nextRawToken = randomBytes(32).toString('base64url');
    const next: NewRefreshTokenData = {
      userId: user.id,
      familyId: existing.familyId,
      tokenHash: hashOpaqueToken(nextRawToken),
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_LIFETIME_MS),
      createdAt: now,
    };
    const rotated = await this.repository.rotateRefreshToken({ currentTokenId: existing.id, now, next });
    if (!rotated) {
      const latest = await this.repository.findRefreshTokenByHash(tokenHash);
      if (latest?.replacedByHash !== null && latest?.replacedByHash !== undefined) {
        await this.handleRefreshReuse(latest, context);
      }
      throw this.invalidRefreshToken();
    }
    return { user, accessToken: await this.createAccessToken(user), refreshToken: nextRawToken };
  }

  public async signOut(refreshToken: string, context: AuthRequestContext): Promise<void> {
    const tokenHash = hashOpaqueToken(refreshToken);
    const existing = await this.repository.findRefreshTokenByHash(tokenHash);
    await this.repository.revokeRefreshTokenByHash(tokenHash, this.now());
    await this.writeAudit(existing?.userId ?? null, 'auth.signout', 'user', existing?.userId ?? 'unknown', context, {});
  }

  public async requestPasswordReset(email: string): Promise<void> {
    const user = await this.repository.findUserByEmail(email.toLowerCase());
    if (user === null) return;
    const resetToken = randomBytes(32).toString('base64url');
    const now = this.now();
    await this.repository.createPasswordResetToken({
      userId: user.id,
      tokenHash: hashOpaqueToken(resetToken),
      expiresAt: new Date(now.getTime() + RESET_TOKEN_LIFETIME_MS),
      createdAt: now,
    });
    try {
      await this.passwordResetDelivery.sendPasswordReset(user.email, resetToken);
    } catch {
      // Delivery failures are intentionally indistinguishable from unknown email addresses.
    }
  }

  public async resetPassword(resetToken: string, newPassword: string, context: AuthRequestContext): Promise<void> {
    const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
    const now = this.now();
    const userId = await this.repository.completePasswordReset(hashOpaqueToken(resetToken), passwordHash, now);
    if (userId === null) throw new AuthError(400, 'INVALID_RESET_TOKEN', 'Password reset link is invalid or expired');
    await this.writeAudit(userId, 'auth.password.reset', 'user', userId, context, {});
  }

  public async authenticate(authorizationHeader: string | undefined): Promise<AuthUser> {
    const match = authorizationHeader?.match(/^Bearer ([^\s]+)$/i);
    if (match?.[1] === undefined) throw new AuthError(401, 'UNAUTHORIZED', 'Authentication is required');
    try {
      const verified = await jwtVerify(match[1], this.secretKey, { algorithms: ['HS256'] });
      const userId = verified.payload.sub;
      if (userId === undefined) throw this.invalidAccessToken();
      const user = await this.repository.findUserById(userId);
      if (user === null || user.status !== 'ACTIVE') throw this.invalidAccessToken();
      return user;
    } catch {
      throw this.invalidAccessToken();
    }
  }

  private async issueSession(user: AuthUser, familyId: string): Promise<AuthSession> {
    const refreshToken = randomBytes(32).toString('base64url');
    const now = this.now();
    await this.repository.createRefreshToken({
      userId: user.id,
      familyId,
      tokenHash: hashOpaqueToken(refreshToken),
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_LIFETIME_MS),
      createdAt: now,
    });
    return { user, accessToken: await this.createAccessToken(user), refreshToken };
  }

  private async createAccessToken(user: AuthUser): Promise<string> {
    return new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(this.secretKey);
  }

  private async handleRefreshReuse(token: { familyId: string; userId: string }, context: AuthRequestContext): Promise<void> {
    const now = this.now();
    await this.repository.revokeRefreshFamily(token.familyId, now);
    await this.writeAudit(token.userId, 'auth.refresh.reuse', 'user', token.userId, context, { reason: 'rotated_token_reused' });
  }

  private async writeAudit(
    actorUserId: string | null,
    action: string,
    targetType: string,
    targetId: string,
    context: AuthRequestContext,
    metadata: Record<string, string | number | boolean | null>,
  ): Promise<void> {
    await this.repository.createAuditLog({ actorUserId, action, targetType, targetId, requestId: context.requestId, ip: context.ip, metadata, createdAt: this.now() });
  }

  private invalidRefreshToken(): AuthError {
    return new AuthError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
  }

  private invalidAccessToken(): AuthError {
    return new AuthError(401, 'UNAUTHORIZED', 'Authentication is required');
  }
}

type NewRefreshTokenData = {
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
};
