import type { AppConfig } from '../config.js';
import type { FaceVerificationResult, KycProvider, NinLookupResult } from './kyc-provider.js';

const PREMBLY_BASE_URL = 'https://api.prembly.com';
type PremblyPayload = Record<string, unknown> & { status?: unknown; response_code?: unknown; data?: unknown };

const objectValue = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};

const responseData = (payload: PremblyPayload): Record<string, unknown> => {
  const data = objectValue(payload.data);
  return Object.keys(data).length > 0 ? data : payload;
};

export class PremblyKycProvider implements KycProvider {
  public constructor(
    private readonly apiKey: AppConfig['PREMBLY_API_KEY'],
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  public async lookupNin(nin: string): Promise<NinLookupResult> {
    const payload = await this.post('/api/v1/verification/api/nin/', { number_nin: nin });
    const success = payload.status === true && payload.response_code === '00';
    return { success, status: success ? 'PASSED' : 'FAILED' };
  }

  public async enrolFace(input: { subjectId: string; imageBase64: string }): Promise<void> {
    const payload = await this.post('/api/v1/verification/biometrics/face/enroll/', {
      subject_id: input.subjectId,
      image: input.imageBase64,
      consent: true,
      consent_reference: `paysplit-kyc-${input.subjectId}`,
      check_liveness: true,
      overwrite: true,
    });
    if (payload.status === false || (typeof payload.response_code === 'string' && payload.response_code !== '00')) {
      throw new Error('KYC face enrollment failed');
    }
  }

  public async verifyFace(input: { subjectId: string; imageBase64: string }): Promise<FaceVerificationResult> {
    const payload = await this.post('/api/v1/verification/biometrics/face/verify/', {
      subject_id: input.subjectId,
      image: input.imageBase64,
      confidence_threshold: 80,
    });
    const data = responseData(payload);
    return { livenessChecked: data.liveness_checked === true, isMatch: data.is_match === true };
  }

  private async post(path: string, body: Record<string, unknown>): Promise<PremblyPayload> {
    if (this.apiKey === undefined) throw new Error('PREMBLY_API_KEY is not configured');
    let response: Response;
    try {
      response = await this.fetchImpl(`${PREMBLY_BASE_URL}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error('Prembly request failed');
    }
    if (!response.ok) throw new Error('Prembly request failed');
    try {
      const payload: unknown = await response.json();
      if (typeof payload !== 'object' || payload === null) throw new Error('Prembly response invalid');
      return payload as PremblyPayload;
    } catch {
      throw new Error('Prembly response invalid');
    }
  }
}
