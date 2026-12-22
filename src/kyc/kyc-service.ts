import { createHash } from 'node:crypto';
import type { AuditLogInput } from '../auth/auth-repository.js';
import { KycProviderError, type KycFaceStep, type KycProvider } from './kyc-provider.js';
import type { KycRepository, KycStatusRecord } from './kyc-repository.js';

export class KycServiceError extends Error {
  public constructor(public readonly statusCode: number, public readonly code: string, message: string) {
    super(message);
    this.name = 'KycServiceError';
  }
}

export type KycRequestContext = { requestId: string; ip: string };
export type KycFaceWarning = {
  step: KycFaceStep;
  httpStatus: number | null;
  responseCode: string | number | null;
  errorCode: string | number | null;
  liveness_checked: boolean | null;
  is_match: boolean | null;
};
export interface KycLogger {
  warn(fields: KycFaceWarning, message: string): void;
}

export class KycService {
  public constructor(
    private readonly repository: KycRepository,
    private readonly provider: KycProvider,
    private readonly logger: KycLogger = { warn: () => undefined },
  ) {}

  public async submitNin(userId: string, nin: string, context: KycRequestContext): Promise<KycStatusRecord> {
    const ninHash = createHash('sha256').update(nin).digest('hex');
    let status: 'PASSED' | 'FAILED' = 'FAILED';
    let providerFailure = false;
    try {
      const result = await this.provider.lookupNin(nin);
      status = result.success ? 'PASSED' : 'FAILED';
    } catch {
      providerFailure = true;
    }
    const audit = this.audit(userId, 'KYC_NIN_VERIFICATION', status, context);
    await this.repository.saveNinResult(userId, ninHash, nin.slice(-4), status, audit);
    if (providerFailure) throw new KycServiceError(502, 'KYC_PROVIDER_UNAVAILABLE', 'NIN verification is temporarily unavailable');
    if (status !== 'PASSED') throw new KycServiceError(422, 'NIN_VERIFICATION_FAILED', 'NIN verification failed');
    return this.repository.getStatus(userId);
  }

  public async submitFace(userId: string, imageBase64: string, context: KycRequestContext): Promise<KycStatusRecord> {
    let status = 'FAILED';
    let providerFailure = false;
    try {
      await this.provider.enrolFace({ subjectId: userId, imageBase64 });
    } catch (error) {
      providerFailure = true;
      this.logFaceFailure('enrol', error);
    }
    if (!providerFailure) {
      try {
        const result = await this.provider.verifyFace({ subjectId: userId, imageBase64 });
        if (!result.livenessChecked) {
          status = 'LIVENESS_FAILED';
          this.logFaceFailure('verify', undefined, result, 'LIVENESS_FAILED');
        } else if (!result.isMatch) {
          status = 'MISMATCH';
          this.logFaceFailure('verify', undefined, result, 'FACE_MISMATCH');
        } else status = 'PASSED';
      } catch (error) {
        providerFailure = true;
        this.logFaceFailure('verify', error);
      }
    }
    const audit = this.audit(userId, 'KYC_FACE_VERIFICATION', status, context);
    const record = await this.repository.saveFaceResult(userId, status, audit);
    if (providerFailure) throw new KycServiceError(502, 'KYC_PROVIDER_UNAVAILABLE', 'Face verification is temporarily unavailable');
    if (status !== 'PASSED') throw new KycServiceError(422, 'FACE_VERIFICATION_FAILED', 'Face verification failed');
    return record;
  }

  public getStatus(userId: string): Promise<KycStatusRecord> {
    return this.repository.getStatus(userId);
  }

  private audit(userId: string, action: string, status: string, context: KycRequestContext): AuditLogInput {
    return {
      actorUserId: userId,
      action,
      targetType: 'KycCase',
      targetId: userId,
      requestId: context.requestId,
      ip: context.ip,
      metadata: { status },
      createdAt: new Date(),
    };
  }

  private logFaceFailure(
    step: KycFaceStep,
    error?: unknown,
    result?: { httpStatus?: number | null; responseCode?: string | number | null; errorCode?: string | number | null; livenessChecked?: boolean; isMatch?: boolean },
    fallbackErrorCode = 'PROVIDER_ERROR',
  ): void {
    const details = error instanceof KycProviderError ? error.details : undefined;
    this.logger.warn({
      step: details?.step ?? step,
      httpStatus: details?.httpStatus ?? result?.httpStatus ?? null,
      responseCode: details?.responseCode ?? result?.responseCode ?? null,
      errorCode: details?.errorCode ?? result?.errorCode ?? fallbackErrorCode,
      liveness_checked: details?.livenessChecked ?? result?.livenessChecked ?? null,
      is_match: details?.isMatch ?? result?.isMatch ?? null,
    }, 'Prembly face step failed');
  }
}
