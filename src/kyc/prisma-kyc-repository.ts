import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { AuditLogInput } from '../auth/auth-repository.js';
import type { KycRepository, KycStatusRecord } from './kyc-repository.js';

type Tx = Prisma.TransactionClient;
type StatusRow = { ninStatus: string; faceStatus: string; status: string; kycTier: number };

export class PrismaKycRepository implements KycRepository {
  public constructor(private readonly prisma: PrismaClient) {}

  public async getStatus(userId: string): Promise<KycStatusRecord> {
    const rows = await this.prisma.$queryRaw<StatusRow[]>`
      SELECT COALESCE(kyc."ninStatus", 'NOT_STARTED') AS "ninStatus",
        COALESCE(kyc."faceStatus", 'NOT_STARTED') AS "faceStatus",
        COALESCE(kyc."status", 'PENDING') AS "status", user."kycTier"
      FROM "User" AS user LEFT JOIN "KycCase" AS kyc ON kyc."userId" = user."id"
      WHERE user."id" = ${userId}::uuid LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) throw new Error('KYC user not found');
    return row;
  }

  public async saveNinResult(userId: string, ninHash: string, ninLast4: string, ninStatus: string, audit: AuditLogInput): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const caseId = randomUUID();
      await tx.$executeRaw`
        INSERT INTO "KycCase" ("id", "userId", "ninHash", "ninLast4", "ninStatus", "status")
        VALUES (${caseId}::uuid, ${userId}::uuid, ${ninHash}, ${ninLast4}, ${ninStatus}, ${ninStatus === 'FAILED' ? 'FAILED' : 'PENDING'})
        ON CONFLICT ("userId") DO UPDATE SET "ninHash" = EXCLUDED."ninHash", "ninLast4" = EXCLUDED."ninLast4",
          "ninStatus" = EXCLUDED."ninStatus",
          "status" = CASE WHEN EXCLUDED."ninStatus" <> 'PASSED' THEN 'FAILED'
            WHEN "KycCase"."faceStatus" = 'PASSED' THEN 'VERIFIED' ELSE 'PENDING' END,
          "updatedAt" = CURRENT_TIMESTAMP
      `;
      await tx.$executeRaw`
        UPDATE "User" SET "kycTier" = 1 WHERE "id" = ${userId}::uuid
          AND EXISTS (SELECT 1 FROM "KycCase" WHERE "userId" = ${userId}::uuid AND "ninStatus" = 'PASSED' AND "faceStatus" = 'PASSED')
      `;
      await this.insertAudit(tx, audit);
    });
  }

  public async saveFaceResult(userId: string, faceStatus: string, audit: AuditLogInput): Promise<KycStatusRecord> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "KycCase" ("id", "userId", "faceStatus", "status")
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${faceStatus}, ${faceStatus === 'PASSED' ? 'PENDING' : 'FAILED'})
        ON CONFLICT ("userId") DO UPDATE SET "faceStatus" = EXCLUDED."faceStatus",
          "status" = CASE WHEN EXCLUDED."faceStatus" <> 'PASSED' THEN 'FAILED'
            WHEN "KycCase"."ninStatus" = 'PASSED' THEN 'VERIFIED' ELSE 'PENDING' END,
          "updatedAt" = CURRENT_TIMESTAMP
      `;
      await tx.$executeRaw`
        UPDATE "User" SET "kycTier" = 1 WHERE "id" = ${userId}::uuid
          AND EXISTS (SELECT 1 FROM "KycCase" WHERE "userId" = ${userId}::uuid AND "ninStatus" = 'PASSED' AND "faceStatus" = 'PASSED')
      `;
      await this.insertAudit(tx, audit);
      const rows = await tx.$queryRaw<StatusRow[]>`
        SELECT kyc."ninStatus", kyc."faceStatus", kyc."status", user."kycTier"
        FROM "User" AS user JOIN "KycCase" AS kyc ON kyc."userId" = user."id"
        WHERE user."id" = ${userId}::uuid LIMIT 1
      `;
      const row = rows[0]; if (row === undefined) throw new Error('KYC case update returned no row'); return row;
    });
  }

  private async insertAudit(tx: Tx, audit: AuditLogInput): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO "AuditLog" ("id", "actorUserId", "action", "targetType", "targetId", "requestId", "ip", "metadata", "createdAt")
      VALUES (${randomUUID()}::uuid, ${audit.actorUserId}::uuid, ${audit.action}, ${audit.targetType}, ${audit.targetId}, ${audit.requestId}, ${audit.ip}, ${JSON.stringify(audit.metadata)}::jsonb, ${audit.createdAt})
    `;
  }
}
