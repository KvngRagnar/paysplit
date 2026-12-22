export type NinLookupResult = { success: boolean; status: 'PASSED' | 'FAILED' };
export type FaceVerificationResult = {
  livenessChecked: boolean;
  isMatch: boolean;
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
  livenessChecked: boolean | null;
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
  enrolFace(input: { subjectId: string; imageBase64: string }): Promise<void>;
  verifyFace(input: { subjectId: string; imageBase64: string }): Promise<FaceVerificationResult>;
}
