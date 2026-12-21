import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type {
  AuditLogInput,
  AuthRepository,
  AuthUser,
  NewPasswordResetToken,
  NewRefreshToken,
  RefreshTokenRecord,
} from './auth-repository.js';

type UserRow = AuthUser;
type RefreshTokenRow = RefreshTokenRecord;

export class PrismaAuthRepository implements AuthRepository {
  public constructor(private readonly prisma: PrismaClient) {}

  public async findUserByEmail(email: string): Promise<AuthUser | null> {
    const rows = await this.prisma.$queryRaw<UserRow[]>`
      SELECT "id", "email", "passwordHash", "emailVerifiedAt", "status", "kycTier"
      FROM "User" WHERE "email" = ${email} LIMIT 1
    `;
    return rows[0] ?? null;
  }

  public async findUserById(id: string): Promise<AuthUser | null> {
    const rows = await this.prisma.$queryRaw<UserRow[]>`
      SELECT "id", "email", "passwordHash", "emailVerifiedAt", "status", "kycTier"
      FROM "User" WHERE "id" = ${id}::uuid LIMIT 1
    `;
    return rows[0] ?? null;
  }

  public async createUser(email: string, passwordHash: string): Promise<AuthUser> {
    const rows = await this.prisma.$queryRaw<UserRow[]>`
      INSERT INTO "User" ("id", "email", "passwordHash")
      VALUES (${randomUUID()}::uuid, ${email}, ${passwordHash})
      RETURNING "id", "email", "passwordHash", "emailVerifiedAt", "status", "kycTier"
    `;
    const user = rows[0];
    if (user === undefined) throw new Error('User creation returned no row');
    return user;
  }

  public async createRefreshToken(input: NewRefreshToken): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO "RefreshToken" ("id", "userId", "familyId", "tokenHash", "expiresAt", "createdAt")
      VALUES (${randomUUID()}::uuid, ${input.userId}::uuid, ${input.familyId}::uuid, ${input.tokenHash}, ${input.expiresAt}, ${input.createdAt})
    `;
  }

  public async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const rows = await this.prisma.$queryRaw<RefreshTokenRow[]>`
      SELECT "id", "userId", "familyId", "tokenHash", "expiresAt", "revokedAt", "replacedByHash", "createdAt"
      FROM "RefreshToken" WHERE "tokenHash" = ${tokenHash} LIMIT 1
    `;
    return rows[0] ?? null;
  }

  public async rotateRefreshToken(input: {
    currentTokenId: string;
    now: Date;
    next: NewRefreshToken;
  }): Promise<boolean> {
    return this.prisma.$transaction(async (transaction: Prisma.TransactionClient) => {
      const updatedCount = await transaction.$executeRaw`
        UPDATE "RefreshToken"
        SET "revokedAt" = ${input.now}, "replacedByHash" = ${input.next.tokenHash}
        WHERE "id" = ${input.currentTokenId}::uuid AND "revokedAt" IS NULL AND "expiresAt" > ${input.now}
      `;
      if (updatedCount !== 1) return false;
      await transaction.$executeRaw`
        INSERT INTO "RefreshToken" ("id", "userId", "familyId", "tokenHash", "expiresAt", "createdAt")
        VALUES (
          ${randomUUID()}::uuid, ${input.next.userId}::uuid, ${input.next.familyId}::uuid,
          ${input.next.tokenHash}, ${input.next.expiresAt}, ${input.next.createdAt}
        )
      `;
      return true;
    });
  }

  public async revokeRefreshTokenByHash(tokenHash: string, now: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "RefreshToken" SET "revokedAt" = ${now}
      WHERE "tokenHash" = ${tokenHash} AND "revokedAt" IS NULL
    `;
  }

  public async revokeRefreshFamily(familyId: string, now: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "RefreshToken" SET "revokedAt" = ${now}
      WHERE "familyId" = ${familyId}::uuid AND "revokedAt" IS NULL
    `;
  }

  public async completePasswordReset(tokenHash: string, passwordHash: string, now: Date): Promise<string | null> {
    return this.prisma.$transaction(async (transaction: Prisma.TransactionClient) => {
      const rows = await transaction.$queryRaw<Array<{ id: string; userId: string }>>`
        SELECT "id", "userId" FROM "PasswordResetToken"
        WHERE "tokenHash" = ${tokenHash} AND "usedAt" IS NULL AND "expiresAt" > ${now}
        FOR UPDATE
      `;
      const token = rows[0];
      if (token === undefined) return null;
      const consumedCount = await transaction.$executeRaw`
        UPDATE "PasswordResetToken" SET "usedAt" = ${now}
        WHERE "id" = ${token.id}::uuid AND "usedAt" IS NULL AND "expiresAt" > ${now}
      `;
      if (consumedCount !== 1) return null;
      await transaction.$executeRaw`
        UPDATE "User" SET "passwordHash" = ${passwordHash} WHERE "id" = ${token.userId}::uuid
      `;
      await transaction.$executeRaw`
        UPDATE "RefreshToken" SET "revokedAt" = ${now}
        WHERE "userId" = ${token.userId}::uuid AND "revokedAt" IS NULL
      `;
      return token.userId;
    });
  }

  public async createPasswordResetToken(input: NewPasswordResetToken): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO "PasswordResetToken" ("id", "userId", "tokenHash", "expiresAt", "createdAt")
      VALUES (${randomUUID()}::uuid, ${input.userId}::uuid, ${input.tokenHash}, ${input.expiresAt}, ${input.createdAt})
    `;
  }

  public async createAuditLog(input: AuditLogInput): Promise<void> {
    const metadata = JSON.stringify(input.metadata);
    await this.prisma.$executeRaw`
      INSERT INTO "AuditLog" ("id", "actorUserId", "action", "targetType", "targetId", "requestId", "ip", "metadata", "createdAt")
      VALUES (
        ${randomUUID()}::uuid, ${input.actorUserId}::uuid, ${input.action}, ${input.targetType},
        ${input.targetId}, ${input.requestId}, ${input.ip}, ${metadata}::jsonb, ${input.createdAt}
      )
    `;
  }
}
