import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { AuthError } from '../src/auth/auth-service.js';
import type { AuthUser } from '../src/auth/auth-repository.js';
import { KycService } from '../src/kyc/kyc-service.js';
import type { KycProvider } from '../src/kyc/kyc-provider.js';
import type { KycRepository, KycStatusRecord } from '../src/kyc/kyc-repository.js';
import { registerKycRoutes } from '../src/kyc/kyc-routes.js';

const userA = '11111111-1111-4111-8111-111111111111';
const userB = '22222222-2222-4222-8222-222222222222';
const nin = '12345678901';
const image = 'c2FtcGxlLWltYWdl';

class MemoryKycRepository implements KycRepository {
  cases = new Map<string, KycStatusRecord>();
  hashes = new Map<string, { hash: string; last4: string }>();
  audits: Array<{ action: string; metadata: Record<string, string | number | boolean | null> }> = [];
  private get(userId: string): KycStatusRecord { return this.cases.get(userId) ?? { ninStatus: 'NOT_STARTED', faceStatus: 'NOT_STARTED', status: 'PENDING', kycTier: 0 }; }
  async getStatus(userId: string): Promise<KycStatusRecord> { return { ...this.get(userId) }; }
  async saveNinResult(userId: string, ninHash: string, ninLast4: string, ninStatus: string, audit: { action: string; metadata: Record<string, string | number | boolean | null> }): Promise<void> {
    this.hashes.set(userId, { hash: ninHash, last4: ninLast4 });
    const current = this.get(userId);
    const status = ninStatus === 'FAILED' ? 'FAILED' : current.faceStatus === 'PASSED' ? 'VERIFIED' : 'PENDING';
    this.cases.set(userId, { ...current, ninStatus, status, kycTier: ninStatus === 'PASSED' && current.faceStatus === 'PASSED' ? 1 : current.kycTier });
    this.audits.push(audit);
  }
  async saveFaceResult(userId: string, faceStatus: string, audit: { action: string; metadata: Record<string, string | number | boolean | null> }): Promise<KycStatusRecord> {
    const current = this.get(userId);
    const verified = faceStatus === 'PASSED' && current.ninStatus === 'PASSED';
    const record = { ...current, faceStatus, status: faceStatus !== 'PASSED' ? 'FAILED' : verified ? 'VERIFIED' : 'PENDING', kycTier: verified ? 1 : current.kycTier };
    this.cases.set(userId, record); this.audits.push(audit); return { ...record };
  }
}

class FakeKycProvider implements KycProvider {
  ninSuccess = true;
  enrollmentLivenessChecked = true;
  enrollmentErrorCode: string | null = null;
  isMatch = true;
  verifyCalls = 0;
  timeoutNin = false;
  seenNin: string | undefined;
  seenImage: string | undefined;
  async lookupNin(value: string): Promise<{ success: boolean; status: 'PASSED' | 'FAILED' }> {
    this.seenNin = value; if (this.timeoutNin) throw new Error('timeout');
    return { success: this.ninSuccess, status: this.ninSuccess ? 'PASSED' : 'FAILED' };
  }
  async enrolFace(input: { subjectId: string; imageBase64: string }): Promise<{ livenessChecked: boolean; httpStatus: number; responseCode: string; errorCode: string | null }> {
    void input.subjectId; this.seenImage = input.imageBase64;
    return { livenessChecked: this.enrollmentLivenessChecked, httpStatus: 201, responseCode: '00', errorCode: this.enrollmentErrorCode };
  }
  async verifyFace(input: { subjectId: string; imageBase64: string }): Promise<{ isMatch: boolean }> {
    void input.subjectId; this.seenImage = input.imageBase64; this.verifyCalls += 1; return { isMatch: this.isMatch };
  }
}

const userFor = (id: string): AuthUser => ({ id, email: `${id}@example.test`, passwordHash: '', emailVerifiedAt: null, status: 'ACTIVE', kycTier: 0 });
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); vi.restoreAllMocks(); });
const setup = (repository = new MemoryKycRepository(), provider = new FakeKycProvider(), notifier?: { notify(userId: string, type: 'KYC_RESULT', title: string, body: string): Promise<unknown> }): { app: FastifyInstance; repository: MemoryKycRepository; provider: FakeKycProvider } => {
  const app = buildApp(); apps.push(app);
  registerKycRoutes(app, new KycService(repository, provider, undefined, notifier), { authenticate: async (header) => {
    if (header === 'Bearer user-a') return userFor(userA);
    if (header === 'Bearer user-b') return userFor(userB);
    throw new AuthError(401, 'UNAUTHORIZED', 'Authentication is required');
  } });
  return { app, repository, provider };
};
const inject = async (app: FastifyInstance, method: string, url: string, payload?: unknown, token = 'user-a'): Promise<import('light-my-request').Response> =>
  await app.inject({ method, url, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }), headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) } });

describe('KYC routes', () => {
  it('creates a KYC result notification after saving the verification result', async () => {
    const notify = vi.fn(async () => undefined);
    const { app } = setup(undefined, undefined, { notify });
    const response = await inject(app, 'POST', '/kyc/nin', { nin });
    expect(response.statusCode).toBe(200);
    expect(notify).toHaveBeenCalledWith(userA, 'KYC_RESULT', 'Verification result', 'Your identity verification status is PASSED.');
  });
  it('rate limits a burst of registered /kyc/* requests', async () => {
    const { app } = setup();
    let responseStatus = 0;
    for (let index = 0; index < 9; index += 1) responseStatus = (await inject(app, 'GET', '/kyc/status')).statusCode;
    expect(responseStatus).toBe(429);
  });
  it('passes both checks, stores only a NIN hash and last four digits, and raises tier 1', async () => {
    const { app, repository, provider } = setup();
    expect((await inject(app, 'POST', '/kyc/nin', { nin })).statusCode).toBe(200);
    const face = await inject(app, 'POST', '/kyc/face', { image });
    expect(face.statusCode).toBe(200);
    expect(face.body).not.toContain(nin); expect(face.body).not.toContain(image);
    const status = await inject(app, 'GET', '/kyc/status');
    expect(status.json().kyc).toEqual({ ninStatus: 'PASSED', faceStatus: 'PASSED', status: 'VERIFIED', kycTier: 1 });
    expect(repository.hashes.get(userA)?.last4).toBe('8901');
    expect(repository.hashes.get(userA)?.hash).not.toBe(nin);
    expect(provider.seenImage).toBe(image);
    expect(JSON.stringify(repository.audits)).not.toContain(nin);
    expect(JSON.stringify(repository.audits)).not.toContain(image);
    expect(JSON.stringify(repository.audits)).not.toContain('FULL_ACCOUNT_NUMBER_SENTINEL');
    expect(JSON.stringify(repository.audits)).not.toContain('<PREMBLY_API_KEY>');
  });

  it('audits NIN failure without raising the tier or returning the NIN', async () => {
    const provider = new FakeKycProvider(); provider.ninSuccess = false;
    const { app, repository } = setup(new MemoryKycRepository(), provider);
    const response = await inject(app, 'POST', '/kyc/nin', { nin });
    expect(response.statusCode).toBe(422); expect(response.body).not.toContain(nin);
    expect((await inject(app, 'GET', '/kyc/status')).json().kyc.kycTier).toBe(0);
    expect(repository.audits[0]?.action).toBe('KYC_NIN_VERIFICATION');
  });

  it('rejects liveness failure and face mismatch without raising the tier', async () => {
    const livenessProvider = new FakeKycProvider(); livenessProvider.enrollmentLivenessChecked = false;
    const livenessSetup = setup(new MemoryKycRepository(), livenessProvider);
    await inject(livenessSetup.app, 'POST', '/kyc/nin', { nin });
    expect((await inject(livenessSetup.app, 'POST', '/kyc/face', { image })).statusCode).toBe(422);
    expect((await inject(livenessSetup.app, 'GET', '/kyc/status')).json().kyc.kycTier).toBe(0);

    const mismatchProvider = new FakeKycProvider(); mismatchProvider.isMatch = false;
    const mismatchSetup = setup(new MemoryKycRepository(), mismatchProvider);
    await inject(mismatchSetup.app, 'POST', '/kyc/nin', { nin });
    expect((await inject(mismatchSetup.app, 'POST', '/kyc/face', { image })).statusCode).toBe(422);
    expect((await inject(mismatchSetup.app, 'GET', '/kyc/status')).json().kyc.kycTier).toBe(0);
  });

  it('passes when verify omits liveness_checked but enrol confirmed liveness', async () => {
    const provider = new FakeKycProvider();
    const { app } = setup(new MemoryKycRepository(), provider);
    await inject(app, 'POST', '/kyc/nin', { nin });
    const response = await inject(app, 'POST', '/kyc/face', { image });
    expect(response.statusCode).toBe(200);
    expect(response.json().kyc).toMatchObject({ faceStatus: 'PASSED', kycTier: 1 });
  });

  it('rejects an enrol error code of LIVENESS_FAILED without calling verify', async () => {
    const provider = new FakeKycProvider(); provider.enrollmentErrorCode = 'LIVENESS_FAILED';
    const { app } = setup(new MemoryKycRepository(), provider);
    await inject(app, 'POST', '/kyc/nin', { nin });
    expect((await inject(app, 'POST', '/kyc/face', { image })).statusCode).toBe(422);
    expect(provider.verifyCalls).toBe(0);
  });

  it('audits a provider timeout and leaves tier 0', async () => {
    const provider = new FakeKycProvider(); provider.timeoutNin = true;
    const { app, repository } = setup(new MemoryKycRepository(), provider);
    expect((await inject(app, 'POST', '/kyc/nin', { nin })).statusCode).toBe(502);
    expect((await inject(app, 'GET', '/kyc/status')).json().kyc.kycTier).toBe(0);
    expect(repository.audits).toHaveLength(1);
  });

  it('scopes status to the authenticated user and does not log NINs or images', async () => {
    const repository = new MemoryKycRepository();
    repository.cases.set(userB, { ninStatus: 'PASSED', faceStatus: 'PASSED', status: 'VERIFIED', kycTier: 1 });
    const app = setup(repository).app;
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const own = await inject(app, 'GET', '/kyc/status');
    expect(own.json().kyc.kycTier).toBe(0);
    expect(own.body).not.toContain(nin); expect(own.body).not.toContain(image);
    expect(log.mock.calls.flat().join(' ')).not.toContain(nin);
    expect(log.mock.calls.flat().join(' ')).not.toContain(image);
  });
});
