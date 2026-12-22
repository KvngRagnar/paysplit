import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { AuditLogInput } from '../auth/auth-repository.js';
import type { KycRepository, KycStatusRecord } from './kyc-repository.js';

type KycCaseRow = { ninStatus: string; faceStatus: string; status: string };
type KycCaseDelegate = {
  findUnique(args: { where: { userId: string } }): Promise<KycCaseRow | null>;
  upsert(args: { where: { userId: string }; create: Record<string, unknown>; update: Record<string, unknown> }): Promise<KycCaseRow>;
  update(args: { where: { userId: string }; data: Record<string, unknown> }): Promise<KycCaseRow>;
};
type KycPrismaApi = {
  kycCase: KycCaseDelegate;
  user: {
    findUnique(args: { where: { id: string }; select: Record<string, unknown> }): Promise<({ kycTier: number; kycCase: KycCaseRow | null }) | null>;
    update(args: { where: { id: string }; data: { kycTier: number } }): Promise<unknown>;
  };
  auditLog: { create(args: { data: Record<string, unknown> }): Promise<unknown> };
};

const prismaApi = (client: PrismaClient | Prisma.TransactionClient): KycPrismaApi => client as unknown as KycPrismaApi;
const auditData = (audit: AuditLogInput): Record<string, unknown> => ({
  id: randomUUID(),
  actorUserId: audit.actorUserId,
  action: audit.action,
  targetType: audit.targetType,
  targetId: audit.targetId,
  requestId: audit.requestId,
  ip: audit.ip,
  metadata: audit.metadata,
  createdAt: audit.createdAt,
});

export class PrismaKycRepository implements KycRepository {
  public constructor(private readonly prisma: PrismaClient) {}

  public async getStatus(userId: string): Promise<KycStatusRecord> {
    const user = await prismaApi(this.prisma).user.findUnique({
      where: { id: userId },
      select: { kycTier: true, kycCase: { select: { ninStatus: true, faceStatus: true, status: true } } },
    });
    if (user === null) throw new Error('KYC user not found');
    return {
      ninStatus: user.kycCase?.ninStatus ?? 'NOT_STARTED',
      faceStatus: user.kycCase?.faceStatus ?? 'NOT_STARTED',
      status: user.kycCase?.status ?? 'PENDING',
      kycTier: user.kycTier,
    };
  }

  public async saveNinResult(userId: string, ninHash: string, ninLast4: string, ninStatus: string, audit: AuditLogInput): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      const tx = prismaApi(transaction);
      await tx.kycCase.upsert({
        where: { userId },
        create: { id: randomUUID(), userId, ninHash, ninLast4, ninStatus, faceStatus: 'NOT_STARTED', status: 'PENDING' },
        update: { ninHash, ninLast4, ninStatus },
      });
      await this.recomputeStatusAndTier(tx, userId);
      await tx.auditLog.create({ data: auditData(audit) });
    });
  }

  public async saveFaceResult(userId: string, faceStatus: string, audit: AuditLogInput): Promise<KycStatusRecord> {
    return this.prisma.$transaction(async (transaction) => {
      const tx = prismaApi(transaction);
      await tx.kycCase.upsert({
        where: { userId },
        create: { id: randomUUID(), userId, ninStatus: 'NOT_STARTED', faceStatus, status: 'PENDING' },
        update: { faceStatus },
      });
      const status = await this.recomputeStatusAndTier(tx, userId);
      await tx.auditLog.create({ data: auditData(audit) });
      return status;
    });
  }

  private async recomputeStatusAndTier(tx: KycPrismaApi, userId: string): Promise<KycStatusRecord> {
    const kycCase = await tx.kycCase.findUnique({ where: { userId } });
    if (kycCase === null) throw new Error('KYC case update returned no row');
    const verified = kycCase.ninStatus === 'PASSED' && kycCase.faceStatus === 'PASSED';
    const failed = kycCase.ninStatus === 'FAILED' || (kycCase.faceStatus !== 'NOT_STARTED' && kycCase.faceStatus !== 'PASSED');
    const status = verified ? 'VERIFIED' : failed ? 'FAILED' : 'PENDING';
    await tx.kycCase.update({ where: { userId }, data: { status } });
    if (verified) await tx.user.update({ where: { id: userId }, data: { kycTier: 1 } });
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { kycTier: true, kycCase: { select: { ninStatus: true, faceStatus: true, status: true } } },
    });
    if (user === null || user.kycCase === null) throw new Error('KYC user not found');
    return { ...user.kycCase, kycTier: user.kycTier };
  }
}
