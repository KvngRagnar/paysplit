import { describe, expect, it, vi } from 'vitest';
import { PremblyKycProvider } from '../src/kyc/prembly-kyc-provider.js';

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
    expect(await provider.verifyFace({ subjectId: 'user-id', imageBase64: 'c2FtcGxl' })).toEqual({ livenessChecked: true, isMatch: true });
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
});
