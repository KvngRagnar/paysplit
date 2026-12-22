export type NinLookupResult = { success: boolean; status: 'PASSED' | 'FAILED' };
export type FaceVerificationResult = { livenessChecked: boolean; isMatch: boolean };

export interface KycProvider {
  lookupNin(nin: string): Promise<NinLookupResult>;
  enrolFace(input: { subjectId: string; imageBase64: string }): Promise<void>;
  verifyFace(input: { subjectId: string; imageBase64: string }): Promise<FaceVerificationResult>;
}
