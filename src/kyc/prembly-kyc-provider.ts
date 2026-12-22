import type { AppConfig } from '../config.js';
import { KycProviderError, type FaceVerificationResult, type KycFaceStep, type KycProvider, type NinLookupResult } from './kyc-provider.js';

const PREMBLY_BASE_URL = 'https://api.prembly.com';
type PremblyPayload = Record<string, unknown> & { status?: unknown; response_code?: unknown; data?: unknown };
type PremblyResponse = { payload: PremblyPayload; httpStatus: number };

const objectValue = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};

const responseData = (payload: PremblyPayload): Record<string, unknown> => {
  const data = objectValue(payload.data);
  return Object.keys(data).length > 0 ? data : payload;
};
const codeValue = (value: unknown): string | number | null =>
  typeof value === 'string' || typeof value === 'number' ? value : null;
const faceFields = (payload: PremblyPayload): Pick<FaceVerificationResult, 'livenessChecked' | 'isMatch'> => {
  const data = responseData(payload);
  return { livenessChecked: data.liveness_checked === true, isMatch: data.is_match === true };
};

export class PremblyKycProvider implements KycProvider {
  public constructor(
    private readonly apiKey: AppConfig['PREMBLY_API_KEY'],
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  public async lookupNin(nin: string): Promise<NinLookupResult> {
    const { payload } = await this.post('/api/v1/verification/api/nin/', { number_nin: nin });
    const success = payload.status === true && payload.response_code === '00';
    return { success, status: success ? 'PASSED' : 'FAILED' };
  }

  public async enrolFace(input: { subjectId: string; imageBase64: string }): Promise<void> {
    const { payload, httpStatus } = await this.post('/api/v1/verification/biometrics/face/enroll/', {
      subject_id: input.subjectId,
      image: input.imageBase64,
      consent: true,
      consent_reference: `paysplit-kyc-${input.subjectId}`,
      check_liveness: true,
      overwrite: true,
    }, 'enrol');
    if (payload.status === false || (typeof payload.response_code === 'string' && payload.response_code !== '00')) {
      throw new KycProviderError({
        step: 'enrol', httpStatus, responseCode: codeValue(payload.response_code),
        errorCode: codeValue(payload.error_code ?? payload.code), livenessChecked: null, isMatch: null,
      });
    }
  }

  public async verifyFace(input: { subjectId: string; imageBase64: string }): Promise<FaceVerificationResult> {
    const { payload, httpStatus } = await this.post('/api/v1/verification/biometrics/face/verify/', {
      subject_id: input.subjectId,
      image: input.imageBase64,
      confidence_threshold: 80,
    }, 'verify');
    return {
      ...faceFields(payload),
      httpStatus,
      responseCode: codeValue(payload.response_code),
      errorCode: codeValue(payload.error_code ?? payload.code),
    };
  }

  private async post(path: string, body: Record<string, unknown>, step?: KycFaceStep): Promise<PremblyResponse> {
    if (this.apiKey === undefined) {
      if (step !== undefined) throw new KycProviderError({ step, httpStatus: null, responseCode: null, errorCode: 'CONFIG_MISSING', livenessChecked: null, isMatch: null });
      throw new Error('PREMBLY_API_KEY is not configured');
    }
    let response: Response;
    try {
      response = await this.fetchImpl(`${PREMBLY_BASE_URL}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      if (step !== undefined) throw new KycProviderError({ step, httpStatus: null, responseCode: null, errorCode: 'NETWORK_ERROR', livenessChecked: null, isMatch: null });
      throw new Error('Prembly request failed');
    }
    let payload: PremblyPayload;
    try {
      const parsed: unknown = await response.json();
      if (typeof parsed !== 'object' || parsed === null) throw new Error('Prembly response invalid');
      payload = parsed as PremblyPayload;
    } catch {
      if (step !== undefined) throw new KycProviderError({ step, httpStatus: response.status, responseCode: null, errorCode: 'INVALID_RESPONSE', livenessChecked: null, isMatch: null });
      throw new Error('Prembly response invalid');
    }
    if (!response.ok) {
      if (step !== undefined) {
        throw new KycProviderError({
          step, httpStatus: response.status, responseCode: codeValue(payload.response_code),
          errorCode: codeValue(payload.error_code ?? payload.code), ...faceFields(payload),
        });
      }
      throw new Error('Prembly request failed');
    }
    return { payload, httpStatus: response.status };
  }
}
