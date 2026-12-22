export type NinLookupResult = { success: boolean; status: 'PASSED' | 'FAILED' };
export type FaceEnrollmentResult = {
  livenessChecked: boolean;
  httpStatus?: number | null;
  responseCode?: string | number | null;
  errorCode?: string | number | null;
};
export type FaceVerificationResult = {
  isMatch: boolean;
  livenessChecked?: boolean | null;
  httpStatus?: number | null;
  responseCode?: string | number | null;
  errorCode?: string | number | null;
};

export type KycFaceStep = 'enrol' | 'verify';
export type KycFaceFailureDetails = {
  step: KycFaceStep;
  httpStatus: number | null;
  responseCode: string | number | null;
  errorCode: string | number | null;
  enrolLivenessChecked: boolean | null;
  verifyLivenessChecked: boolean | null;
  isMatch: boolean | null;
};

export class KycProviderError extends Error {
  public constructor(public readonly details: KycFaceFailureDetails) {
    super('Prembly KYC request failed');
    this.name = 'KycProviderError';
  }
}

export interface KycProvider {
  lookupNin(nin: string): Promise<NinLookupResult>;
  enrolFace(input: { subjectId: string; imageBase64: string }): Promise<FaceEnrollmentResult>;
  verifyFace(input: { subjectId: string; imageBase64: string }): Promise<FaceVerificationResult>;
}
