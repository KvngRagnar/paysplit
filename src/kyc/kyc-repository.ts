import type { AuditLogInput } from '../auth/auth-repository.js';

export type KycStatusRecord = { ninStatus: string; faceStatus: string; status: string; kycTier: number };

export interface KycRepository {
  getStatus(userId: string): Promise<KycStatusRecord>;
  saveNinResult(userId: string, ninHash: string, ninLast4: string, ninStatus: string, audit: AuditLogInput): Promise<void>;
  saveFaceResult(userId: string, faceStatus: string, audit: AuditLogInput): Promise<KycStatusRecord>;
}
