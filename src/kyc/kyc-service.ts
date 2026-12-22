import { createHash } from 'node:crypto';
import type { AuditLogInput } from '../auth/auth-repository.js';
import { KycProviderError, type FaceEnrollmentResult, type FaceVerificationResult, type KycFaceStep, type KycProvider } from './kyc-provider.js';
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
  errorCodeStep: KycFaceStep;
  httpStatus: number | null;
  responseCode: string | number | null;
  errorCode: string | number | null;
  enrol_liveness_checked: boolean | null;
  verify_liveness_checked: boolean | null;
  is_match: boolean | null;
};
export interface KycLogger {
  warn(fields: KycFaceWarning, message: string): void;
}
export interface KycResultNotifier { notify(userId: string, type: 'KYC_RESULT', title: string, body: string): Promise<unknown>; }

export class KycService {
  public constructor(
    private readonly repository: KycRepository,
    private readonly provider: KycProvider,
    private readonly logger: KycLogger = { warn: () => undefined },
    private readonly notifier?: KycResultNotifier,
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
    await this.notifyResult(userId, status);
    if (providerFailure) throw new KycServiceError(502, 'KYC_PROVIDER_UNAVAILABLE', 'NIN verification is temporarily unavailable');
    if (status !== 'PASSED') throw new KycServiceError(422, 'NIN_VERIFICATION_FAILED', 'NIN verification failed');
    return this.repository.getStatus(userId);
  }

  public async submitFace(userId: string, imageBase64: string, context: KycRequestContext): Promise<KycStatusRecord> {
    let status = 'FAILED';
    let providerFailure = false;
    let enrollment: FaceEnrollmentResult | undefined;
    try {
      enrollment = await this.provider.enrolFace({ subjectId: userId, imageBase64 });
    } catch (error) {
      this.logFaceFailure('enrol', error);
      if (this.isLivenessFailure(error)) status = 'LIVENESS_FAILED';
      else providerFailure = true;
    }
    if (enrollment !== undefined) {
      if (!enrollment.livenessChecked || this.isLivenessCode(enrollment.errorCode) || this.isLivenessCode(enrollment.responseCode)) {
        status = 'LIVENESS_FAILED';
        this.logFaceFailure('enrol', undefined, enrollment, undefined, 'LIVENESS_FAILED');
      }
    }
    if (!providerFailure && status !== 'LIVENESS_FAILED') {
      try {
        const result = await this.provider.verifyFace({ subjectId: userId, imageBase64 });
        if (!result.isMatch) {
          status = 'MISMATCH';
          this.logFaceFailure('verify', undefined, enrollment, result, 'FACE_MISMATCH');
        } else status = 'PASSED';
      } catch (error) {
        providerFailure = true;
        this.logFaceFailure('verify', error, enrollment);
      }
    }
    const audit = this.audit(userId, 'KYC_FACE_VERIFICATION', status, context);
    const record = await this.repository.saveFaceResult(userId, status, audit);
    await this.notifyResult(userId, status);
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

  private async notifyResult(userId: string, status: string): Promise<void> {
    if (this.notifier === undefined) return;
    try {
      await this.notifier.notify(userId, 'KYC_RESULT', 'Verification result', `Your identity verification status is ${status}.`);
    } catch (error) {
      this.logger.warn({ step: 'enrol', errorCodeStep: 'enrol', httpStatus: null, responseCode: null, errorCode: error instanceof Error ? error.name : 'UNKNOWN', enrol_liveness_checked: null, verify_liveness_checked: null, is_match: null }, 'KYC notification creation failed');
    }
  }

  private logFaceFailure(
    step: KycFaceStep,
    error?: unknown,
    enrollment?: FaceEnrollmentResult,
    verification?: FaceVerificationResult,
    fallbackErrorCode = 'PROVIDER_ERROR',
  ): void {
    const details = error instanceof KycProviderError ? error.details : undefined;
    const errorCodeStep = details?.step ?? step;
    const stepResult = errorCodeStep === 'enrol' ? enrollment : verification;
    this.logger.warn({
      step: errorCodeStep,
      errorCodeStep,
      httpStatus: details?.httpStatus ?? stepResult?.httpStatus ?? null,
      responseCode: details?.responseCode ?? stepResult?.responseCode ?? null,
      errorCode: details?.errorCode ?? stepResult?.errorCode ?? fallbackErrorCode,
      enrol_liveness_checked: details?.enrolLivenessChecked ?? enrollment?.livenessChecked ?? null,
      verify_liveness_checked: details?.verifyLivenessChecked ?? verification?.livenessChecked ?? null,
      is_match: details?.isMatch ?? verification?.isMatch ?? null,
    }, 'Prembly face step failed');
  }

  private isLivenessFailure(error: unknown): boolean {
    return error instanceof KycProviderError
      && (error.details.enrolLivenessChecked === false || this.isLivenessCode(error.details.errorCode) || this.isLivenessCode(error.details.responseCode));
  }

  private isLivenessCode(value: string | number | null | undefined): boolean {
    return typeof value === 'string' && value.toUpperCase() === 'LIVENESS_FAILED';
  }
}
