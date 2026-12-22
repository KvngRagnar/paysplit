import { afterEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { AuthError } from '../src/auth/auth-service.js';
import type { AuthUser } from '../src/auth/auth-repository.js';
import { registerCoreRoutes } from '../src/core/core-routes.js';
import { CoreService } from '../src/core/core-service.js';
import type {
  BeneficiaryRecord, BeneficiaryWrite, CollectionAccountRecord, CollectionAccountWrite, CoreRepository,
  PayCycleSettingRecord, SplitRuleRecord, SplitRuleWrite, WalletBalanceRecord,
} from '../src/core/core-repository.js';
import { SandboxCollectionProvider } from '../src/providers/sandbox-collection-provider.js';

const userA = '11111111-1111-4111-8111-111111111111';
const userB = '22222222-2222-4222-8222-222222222222';
const accountNo = '0123456789';
const now = new Date('2026-12-22T12:00:00.000Z');

class MemoryRepository implements CoreRepository {
  beneficiaries: BeneficiaryRecord[] = [];
  rules: SplitRuleRecord[] = [];
  settings = new Map<string, PayCycleSettingRecord>();
  accounts = new Map<string, CollectionAccountRecord>();
  wallets: WalletBalanceRecord[] = [];
  private serial = 0;
  private id(): string { this.serial += 1; return `33333333-3333-4333-8333-${String(this.serial).padStart(12, '0')}`; }
  async listBeneficiaries(uid: string): Promise<BeneficiaryRecord[]> { return this.beneficiaries.filter((x) => x.userId === uid && x.deletedAt === null); }
  async findBeneficiary(uid: string, id: string): Promise<BeneficiaryRecord | null> { return this.beneficiaries.find((x) => x.userId === uid && x.id === id && x.deletedAt === null) ?? null; }
  async createBeneficiary(uid: string, input: BeneficiaryWrite): Promise<BeneficiaryRecord> {
    const row: BeneficiaryRecord = { id: this.id(), userId: uid, ...input, paystackRecipientCode: null, createdAt: now, deletedAt: null };
    this.beneficiaries.push(row); return row;
  }
  async updateBeneficiary(uid: string, id: string, input: BeneficiaryWrite): Promise<BeneficiaryRecord | null> {
    const row = await this.findBeneficiary(uid, id); if (row === null) return null; Object.assign(row, input); return row;
  }
  async softDeleteBeneficiary(uid: string, id: string, deletedAt: Date): Promise<boolean> {
    const row = await this.findBeneficiary(uid, id); if (row === null) return false; row.deletedAt = deletedAt; return true;
  }
  async listSplitRules(uid: string): Promise<SplitRuleRecord[]> { return this.rules.filter((x) => x.userId === uid); }
  async findSplitRule(uid: string, id: string): Promise<SplitRuleRecord | null> { return this.rules.find((x) => x.userId === uid && x.id === id) ?? null; }
  async saveSplitRule(uid: string, input: SplitRuleWrite, id?: string): Promise<SplitRuleRecord | null> {
    if (input.beneficiaryId !== null && await this.findBeneficiary(uid, input.beneficiaryId) === null) {
      throw new Error('beneficiary should have been checked by service');
    }
    const pct = this.rules.filter((x) => x.userId === uid && x.active && x.kind === 'PERCENTAGE' && x.id !== id)
      .reduce((sum, x) => sum + Number(x.amount), 0);
    if (input.active && input.kind === 'PERCENTAGE' && pct + Number(input.amount) > 10_000) {
      const { CoreRepositoryError } = await import('../src/core/core-repository.js'); throw new CoreRepositoryError('PERCENTAGE_LIMIT');
    }
    if (id !== undefined) { const row = await this.findSplitRule(uid, id); if (row === null) return null; Object.assign(row, input, { updatedAt: now }); return row; }
    const row: SplitRuleRecord = { id: this.id(), userId: uid, ...input, createdAt: now, updatedAt: now }; this.rules.push(row); return row;
  }
  async deleteSplitRule(uid: string, id: string): Promise<boolean> { const i = this.rules.findIndex((x) => x.userId === uid && x.id === id); if (i < 0) return false; this.rules.splice(i, 1); return true; }
  async listWalletBalances(uid: string): Promise<WalletBalanceRecord[]> { void uid; return this.wallets; }
  async getPayCycleSetting(uid: string): Promise<PayCycleSettingRecord | null> { return this.settings.get(uid) ?? null; }
  async putPayCycleSetting(uid: string, dayOfMonth: number, enabled: boolean): Promise<PayCycleSettingRecord> {
    const old = this.settings.get(uid); const row = { id: old?.id ?? this.id(), userId: uid, dayOfMonth, enabled, createdAt: old?.createdAt ?? now, updatedAt: now }; this.settings.set(uid, row); return row;
  }
  async getCollectionAccount(uid: string): Promise<CollectionAccountRecord | null> { return this.accounts.get(uid) ?? null; }
  async createCollectionAccountIfMissing(uid: string, input: CollectionAccountWrite): Promise<CollectionAccountRecord> {
    const existing = this.accounts.get(uid); if (existing !== undefined) return existing;
    const row = { id: this.id(), userId: uid, ...input, createdAt: now }; this.accounts.set(uid, row); return row;
  }
}

const userFor = (id: string): AuthUser => ({ id, email: `${id}@example.test`, passwordHash: 'unused', emailVerifiedAt: null, status: 'ACTIVE', kycTier: 0 });
const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

const setup = (repository: MemoryRepository = new MemoryRepository()): { app: FastifyInstance; repository: MemoryRepository } => {
  const app = Fastify(); apps.push(app);
  const service = new CoreService(repository, { resolveAccount: async ({ accountNumber }: { accountNumber: string; bankCode: string }): Promise<{ accountNumber: string; accountName: string }> => ({ accountNumber, accountName: 'Resolved Account Name' }) }, new SandboxCollectionProvider(), () => now);
  registerCoreRoutes(app, service, { authenticate: async (header) => {
    if (header === 'Bearer user-a') return userFor(userA);
    if (header === 'Bearer user-b') return userFor(userB);
    throw new AuthError(401, 'UNAUTHORIZED', 'Authentication is required');
  } });
  return { app, repository };
};
const call = async (app: FastifyInstance, method: string, url: string, payload?: unknown, token = 'user-a'): Promise<import('light-my-request').Response> =>
  await app.inject({ method, url, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }), headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) } });

describe('core domain routes', () => {
  it('supports beneficiary CRUD and never returns the full account number', async () => {
    const { app } = setup();
    const created = await call(app, 'POST', '/beneficiaries', { name: 'Rent', bankCode: '001', accountNumber: accountNo });
    expect(created.statusCode).toBe(201);
    expect(created.body).not.toContain(accountNo);
    expect(created.json().beneficiary.accountLast4).toBe('6789');
    expect(created.json().beneficiary.accountName).toBe('Resolved Account Name');
    const id = created.json().beneficiary.id as string;
    const list = await call(app, 'GET', '/beneficiaries'); expect(list.body).not.toContain(accountNo);
    expect((await call(app, 'PATCH', `/beneficiaries/${id}`, { name: 'Updated' })).statusCode).toBe(200);
    expect((await call(app, 'DELETE', `/beneficiaries/${id}`)).statusCode).toBe(204);
    expect((await call(app, 'GET', '/beneficiaries')).json().beneficiaries).toHaveLength(0);
  });
  it('returns 404 for beneficiary and split rule ids owned by another user', async () => {
    const { app, repository } = setup();
    const beneficiary = await repository.createBeneficiary(userB, { name: 'Other', bankCode: '001', accountNumber: accountNo, accountLast4: '6789', accountName: 'Other', verifiedAt: now });
    const rule = await repository.saveSplitRule(userB, { destinationType: 'SAVINGS', beneficiaryId: null, kind: 'FIXED', amount: 1n, priority: 0, active: true });
    expect((await call(app, 'PATCH', `/beneficiaries/${beneficiary.id}`, { name: 'Nope' })).statusCode).toBe(404);
    expect((await call(app, 'DELETE', `/beneficiaries/${beneficiary.id}`)).statusCode).toBe(404);
    expect((await call(app, 'PATCH', `/split-rules/${rule?.id}`, { amount: 2 })).statusCode).toBe(404);
    expect((await call(app, 'DELETE', `/split-rules/${rule?.id}`)).statusCode).toBe(404);
  });
  it('validates split rule writes, owns beneficiaries, and supports CRUD', async () => {
    const { app } = setup();
    expect((await call(app, 'POST', '/split-rules', { destinationType: 'SAVINGS', kind: 'FIXED', amount: 0, priority: 0, active: true })).statusCode).toBe(400);
    expect((await call(app, 'POST', '/split-rules', { destinationType: 'SAVINGS', kind: 'PERCENTAGE', amount: 10_001, priority: 0, active: true })).statusCode).toBe(400);
    expect((await call(app, 'POST', '/split-rules', { destinationType: 'BENEFICIARY', beneficiaryId: userB, kind: 'FIXED', amount: 1, priority: 0, active: true })).statusCode).toBe(404);
    const created = await call(app, 'POST', '/split-rules', { destinationType: 'SAVINGS', kind: 'PERCENTAGE', amount: 6000, priority: 1, active: true });
    expect(created.statusCode).toBe(201);
    expect((await call(app, 'POST', '/split-rules', { destinationType: 'SAVINGS', kind: 'PERCENTAGE', amount: 4001, priority: 1, active: true })).statusCode).toBe(400);
    const id = created.json().splitRule.id as string;
    expect((await call(app, 'PATCH', `/split-rules/${id}`, { amount: 5000 })).statusCode).toBe(200);
    expect((await call(app, 'GET', '/split-rules')).json().splitRules).toHaveLength(1);
    expect((await call(app, 'DELETE', `/split-rules/${id}`)).statusCode).toBe(204);
  });
  it('supports wallet, pay-cycle settings, and sandbox collection account routes', async () => {
    const { app, repository } = setup(); repository.wallets.push({ id: 'wallet', type: 'SAVINGS', currency: 'NGN', balanceKobo: '1250' });
    expect((await call(app, 'GET', '/wallets')).json().wallets[0].balanceKobo).toBe('1250');
    expect((await call(app, 'GET', '/pay-cycle-settings')).json().setting).toBeNull();
    expect((await call(app, 'PUT', '/pay-cycle-settings', { dayOfMonth: 29, enabled: true })).statusCode).toBe(400);
    expect((await call(app, 'PUT', '/pay-cycle-settings', { dayOfMonth: 28, enabled: true })).statusCode).toBe(200);
    const provisioned = await call(app, 'POST', '/collection-account');
    expect(provisioned.statusCode).toBe(201); expect(provisioned.body).toContain('SANDBOX ONLY');
    expect((await call(app, 'GET', '/collection-account')).statusCode).toBe(200);
  });
  it('logs unexpected split-rule repository errors and returns the generic internal error', async () => {
    const logs: string[] = [];
    const app = buildApp({ level: 'error', stream: { write: (chunk: string): void => { logs.push(chunk); } } });
    apps.push(app);
    const repository = new MemoryRepository();
    repository.saveSplitRule = async (): Promise<SplitRuleRecord | null> => { throw new Error('Unexpected split rule write failure 77777'); };
    const service = new CoreService(repository, { resolveAccount: async ({ accountNumber }: { accountNumber: string }): Promise<{ accountNumber: string; accountName: string }> => ({ accountNumber, accountName: 'Resolved Account Name' }) });
    registerCoreRoutes(app, service, { authenticate: async () => userFor(userA) });

    const response = await call(app, 'POST', '/split-rules', { destinationType: 'SAVINGS', kind: 'FIXED', amount: 77777, priority: 0, active: true });
    expect(response.statusCode).toBe(500);
    expect(response.json().error).toMatchObject({ code: 'INTERNAL_ERROR', message: 'An internal error occurred' });
    const output = logs.join('');
    expect(output).toContain('requestId');
    expect(output).toContain('/split-rules');
    expect(output).toContain('Error');
    expect(output).toContain('Unexpected split rule write failure');
    expect(output).toContain('stack');
    expect(output).not.toContain('77777');
  });
  it('requires authentication and rejects unresolved beneficiary accounts', async () => {
    const { app } = setup();
    expect((await app.inject({ method: 'GET', url: '/beneficiaries' })).statusCode).toBe(401);
    const app2 = Fastify(); apps.push(app2);
    const service = new CoreService(new MemoryRepository(), { resolveAccount: async (): Promise<{ accountNumber: string; accountName: string }> => { throw new Error('unresolved'); } });
    registerCoreRoutes(app2, service, { authenticate: async () => userFor(userA) });
    expect((await call(app2, 'POST', '/beneficiaries', { name: 'x', bankCode: '001', accountNumber: accountNo })).statusCode).toBe(422);
  });
});
