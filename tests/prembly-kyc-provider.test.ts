import { describe, expect, it, vi } from 'vitest';
import { PremblyKycProvider } from '../src/kyc/prembly-kyc-provider.js';
import { KycService, type KycFaceWarning } from '../src/kyc/kyc-service.js';
import type { KycRepository, KycStatusRecord } from '../src/kyc/kyc-repository.js';

const reply = (payload: unknown): Response => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });

describe('PremblyKycProvider', () => {
  it('uses the Prembly endpoints and X-API-Key header while returning only verification flags', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ status: true, response_code: '00', data: { photo: 'provider-photo' } }))
      .mockResolvedValueOnce(reply({ status: true, response_code: '00' }))
      .mockResolvedValueOnce(reply({ status: true, data: { liveness_checked: true, is_match: true, photo: 'provider-photo' } }));
    const provider = new PremblyKycProvider('<PREMBLY_API_KEY>', fetchMock);
    expect(await provider.lookupNin('12345678901')).toEqual({ success: true, status: 'PASSED' });
    await provider.enrolFace({ subjectId: 'user-id', imageBase64: 'c2FtcGxl' });
    expect(await provider.verifyFace({ subjectId: 'user-id', imageBase64: 'c2FtcGxl' })).toEqual({
      livenessChecked: true, isMatch: true, httpStatus: 200, responseCode: null, errorCode: null,
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.prembly.com/api/v1/verification/api/nin/',
      'https://api.prembly.com/api/v1/verification/biometrics/face/enroll/',
      'https://api.prembly.com/api/v1/verification/biometrics/face/verify/',
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get('X-API-Key')).toBe('<PREMBLY_API_KEY>');
    }
    const enrollment = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(enrollment).toMatchObject({ subject_id: 'user-id', consent: true, consent_reference: 'paysplit-kyc-user-id', check_liveness: true, overwrite: true });
    const verification = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)) as Record<string, unknown>;
    expect(verification).toMatchObject({ subject_id: 'user-id', confidence_threshold: 80 });
  });

  it('treats any NIN response other than true and response code 00 as failed', async () => {
    const provider = new PremblyKycProvider('<PREMBLY_API_KEY>', vi.fn<typeof fetch>().mockResolvedValue(reply({ status: true, response_code: '01' })));
    expect(await provider.lookupNin('12345678901')).toEqual({ success: false, status: 'FAILED' });
  });

  it('warns with face diagnostics only and never logs the image or API key', async () => {
    const apiKey = '<PREMBLY_API_KEY>';
    const image = 'unique-private-image-payload';
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ status: true, response_code: '00' }))
      .mockResolvedValueOnce(reply({ status: true, response_code: '00', data: { liveness_checked: false, is_match: true } }));
    const provider = new PremblyKycProvider(apiKey, fetchMock);
    const repository: KycRepository = {
      getStatus: async (): Promise<KycStatusRecord> => ({ ninStatus: 'PASSED', faceStatus: 'FAILED', status: 'FAILED', kycTier: 0 }),
      saveNinResult: async (): Promise<void> => undefined,
      saveFaceResult: async (): Promise<KycStatusRecord> => ({ ninStatus: 'PASSED', faceStatus: 'LIVENESS_FAILED', status: 'FAILED', kycTier: 0 }),
    };
    const warnings: KycFaceWarning[] = [];
    const service = new KycService(repository, provider, { warn: (fields): void => { warnings.push(fields); } });
    await expect(service.submitFace('11111111-1111-4111-8111-111111111111', image, { requestId: 'request-id', ip: '127.0.0.1' }))
      .rejects.toMatchObject({ code: 'FACE_VERIFICATION_FAILED' });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toEqual({
      step: 'verify', httpStatus: 200, responseCode: '00', errorCode: 'LIVENESS_FAILED', liveness_checked: false, is_match: true,
    });
    const logOutput = JSON.stringify(warnings);
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('X-API-Key')).toBe(apiKey);
    expect(logOutput).not.toContain(image);
    expect(logOutput).not.toContain(apiKey);
    expect(logOutput).not.toContain('11111111-1111-4111-8111-111111111111');
  });
});
