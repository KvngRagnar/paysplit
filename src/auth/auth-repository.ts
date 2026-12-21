export type AuthUser = {
  id: string;
  email: string;
  passwordHash: string;
  emailVerifiedAt: Date | null;
  status: string;
  kycTier: number;
};

export type RefreshTokenRecord = {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedByHash: string | null;
  createdAt: Date;
};

export type NewRefreshToken = {
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
};

export type NewPasswordResetToken = {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
};

export type AuditLogInput = {
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string;
  requestId: string;
  ip: string;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: Date;
};

export interface AuthRepository {
  findUserByEmail(email: string): Promise<AuthUser | null>;
  findUserById(id: string): Promise<AuthUser | null>;
  createUser(email: string, passwordHash: string): Promise<AuthUser>;
  createRefreshToken(input: NewRefreshToken): Promise<void>;
  findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;
  rotateRefreshToken(input: {
    currentTokenId: string;
    now: Date;
    next: NewRefreshToken;
  }): Promise<boolean>;
  revokeRefreshTokenByHash(tokenHash: string, now: Date): Promise<void>;
  revokeRefreshFamily(familyId: string, now: Date): Promise<void>;
  completePasswordReset(tokenHash: string, passwordHash: string, now: Date): Promise<string | null>;
  createPasswordResetToken(input: NewPasswordResetToken): Promise<void>;
  createAuditLog(input: AuditLogInput): Promise<void>;
}
