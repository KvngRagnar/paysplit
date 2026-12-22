import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { AuthError } from '../src/auth/auth-service.js';
import type { AuthUser } from '../src/auth/auth-repository.js';
import { buildApp } from '../src/app.js';
import { registerSplitRoutes } from '../src/split/split-routes.js';
import { PaystackWebhookService, SplitOrchestrator, type ActiveRule, type SplitRepository, type SplitRunRecord, type TransferRecord } from '../src/split/split-orchestrator.js';

const uid = '11111111-1111-4111-8111-111111111111';
const benefId = '22222222-2222-4222-8222-222222222222';
const fakeDate = new Date('2026-12-22T00:00:00.000Z');
const acct = '9876543210';
const NAIRA = 100;

class MemorySplitRepository implements SplitRepository {
  owner = { userId: uid, kycTier: 2 };
  accountNumber = acct;
  rules: ActiveRule[] = [];
  credited = new Set<string>();
  cycles = new Set<string>();
  runs: SplitRunRecord[] = [];
  allocations: Array<{ id: string; destinationType: string; beneficiaryId: string | null; amountKobo: number; status: string; skipReason: string | null }> = [];
  transfers: TransferRecord[] = [];
  reversed: string[] = [];
  webhookKeys = new Set<string>();
  availableBalanceKobo = 0;
  serial = 0;
  private id(): string { this.serial += 1; return `33333333-3333-4333-8333-${String(this.serial).padStart(12, '0')}`; }
  async findCollectionOwner(accountNumber: string): Promise<{ userId: string; kycTier: number } | null> { return accountNumber === this.accountNumber ? this.owner : null; }
  async findCollectionAccountNumber(userId: string): Promise<string | null> { return userId === uid ? this.accountNumber : null; }
  async postPayIn(userId: string, reference: string, amount: number): Promise<boolean> { void userId; if (this.credited.has(reference)) return false; this.credited.add(reference); this.availableBalanceKobo += amount; return true; }
  async claimCycleAndCreateRun(userId: string, cycleKey: string, reference: string, amountKobo: number, status: string): Promise<SplitRunRecord | null> {
    const cycle = `${userId}:${cycleKey}`; if (this.cycles.has(cycle)) return null; this.cycles.add(cycle);
    const run = { id: this.id(), userId, cycleKey, status, amountKobo }; this.runs.push(run); void reference; return run;
  }
  async getActiveRules(userId: string): Promise<ActiveRule[]> { return userId === uid ? this.rules : []; }
  async getBeneficiary(userId: string, beneficiaryId: string): Promise<{ id: string; name: string; accountNumber: string; bankCode: string; recipientCode: string | null } | null> {
    return userId === uid && beneficiaryId === benefId ? { id: benefId, name: 'A Beneficiary', accountNumber: '0123456789', bankCode: '001', recipientCode: 'RCP_1' } : null;
  }
  async saveRecipient(): Promise<void> {}
  async postAllocation(_runId: string, id: string, destinationType: 'BENEFICIARY' | 'SAVINGS', beneficiaryId: string | null, amountKobo: number, status: string, skipReason: string | null): Promise<void> {
    this.availableBalanceKobo -= amountKobo;
    this.allocations.push({ id, destinationType, beneficiaryId, amountKobo, status, skipReason });
  }
  async createTransfer(allocationId: string, beneficiaryId: string, amountKobo: number, reference: string): Promise<TransferRecord> {
    const row: TransferRecord = { id: this.id(), reference, status: 'PENDING', beneficiaryId, amountKobo, providerTransferCode: null };
    this.transfers.push(row); void allocationId; return row;
  }
  async transitionTransfer(reference: string, event: 'transfer.success' | 'transfer.failed' | 'transfer.reversed', transferCode?: string): Promise<{ duplicate: boolean; transfer: TransferRecord | null }> {
    const row = this.transfers.find((item) => item.reference === reference); if (row === undefined) return { duplicate: false, transfer: null };
    const next = event === 'transfer.success' ? 'SUCCESS' : event === 'transfer.failed' ? 'FAILED' : 'REVERSED';
    if (row.status !== 'PENDING' && !(row.status === 'SUCCESS' && next === 'REVERSED')) return { duplicate: true, transfer: row };
    row.status = next; row.providerTransferCode = transferCode ?? row.providerTransferCode;
    if (next === 'FAILED' || next === 'REVERSED') this.reversed.push(reference);
    return { duplicate: false, transfer: row };
  }
  async markRunFinished(): Promise<void> {}
  async beginWebhook(_provider: string, eventKey: string): Promise<boolean> { if (this.webhookKeys.has(eventKey)) return false; this.webhookKeys.add(eventKey); return true; }
  async completeWebhook(): Promise<void> {}
  async releaseWebhook(eventKey: string): Promise<void> { this.webhookKeys.delete(eventKey); }
}

class FakeProvider {
  initiated: Array<{ reference: string; amountKobo: number }> = [];
  throwInitiation = false;
  async createTransferRecipient(): Promise<{ recipientCode: string; name: string; accountNumber: string; bankCode: string; currency: string }> {
    return { recipientCode: 'RCP_1', name: 'A Beneficiary', accountNumber: '0123456789', bankCode: '001', currency: 'NGN' };
  }
  async initiateTransfer(input: { amountKobo: number; reference: string }): Promise<{ reference: string; transferCode: string; amountKobo: number; currency: string; status: string }> {
    this.initiated.push({ reference: input.reference, amountKobo: input.amountKobo }); if (this.throwInitiation) throw new Error('network timeout');
    return { reference: input.reference, transferCode: 'TR_1', amountKobo: input.amountKobo, currency: 'NGN', status: 'pending' };
  }
  verifyWebhookSignature(_rawBody: Buffer, signature: string): boolean { return signature === 'valid-signature'; }
  signSandboxWebhook(): string { return 'valid-signature'; }
}

const user: AuthUser = { id: uid, email: 'user@example.test', passwordHash: '', emailVerifiedAt: null, status: 'ACTIVE', kycTier: 2 };
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });
const setup = (repository: MemorySplitRepository = new MemorySplitRepository(), provider: FakeProvider = new FakeProvider()): {
  app: FastifyInstance; repository: MemorySplitRepository; provider: FakeProvider; split: SplitOrchestrator; webhook: PaystackWebhookService;
} => {
  const split = new SplitOrchestrator(repository, provider, () => fakeDate);
  const webhook = new PaystackWebhookService(provider, repository, split);
  const app = buildApp(); apps.push(app);
  registerSplitRoutes(app, split, webhook, { authenticate: async (header) => {
    if (header === 'Bearer token') return user;
    throw new AuthError(401, 'UNAUTHORIZED', 'Authentication is required');
  } }, 'sandbox');
  return { app, repository, provider, split, webhook };
};

describe('split orchestration', () => {
  it('runs the 600,000 naira split in kobo and leaves the exact remainder', async () => {
    const { repository, provider, split } = setup();
    repository.owner.kycTier = 1;
    repository.rules = [
      { id: 'percentage', priority: 1, kind: 'PERCENTAGE', amount: 1000, destinationType: 'BENEFICIARY', beneficiaryId: benefId },
      { id: 'mother', priority: 1, kind: 'FIXED', amount: 100_000 * NAIRA, destinationType: 'BENEFICIARY', beneficiaryId: benefId },
      { id: 'brother', priority: 2, kind: 'FIXED', amount: 50_000 * NAIRA, destinationType: 'BENEFICIARY', beneficiaryId: benefId },
      { id: 'savings', priority: 3, kind: 'FIXED', amount: 200_000 * NAIRA, destinationType: 'SAVINGS', beneficiaryId: null },
    ];
    const result = await split.handlePayIn({ reference: 'payin-600', accountNumber: acct, amountKobo: 600_000 * NAIRA });
    expect(result.split).toBe(true);
    const allocatedKobo = repository.allocations.reduce((sum, allocation) => sum + allocation.amountKobo, 0);
    expect(allocatedKobo).toBe(41_000_000);
    expect(repository.allocations.find((allocation) => allocation.destinationType === 'SAVINGS')?.amountKobo).toBe(20_000_000);
    expect(provider.initiated.reduce((sum, transfer) => sum + transfer.amountKobo, 0)).toBe(21_000_000);
    expect(600_000 * NAIRA - allocatedKobo).toBe(19_000_000);
    expect(repository.availableBalanceKobo).toBe(19_000_000);
    expect(repository.allocations).toHaveLength(4);
    expect(repository.runs[0]?.status).toBe('PROCESSING');
  });

  it('credits only once for duplicate pay-in references and does not split a second pay-in in the cycle', async () => {
    const { repository, split } = setup();
    repository.rules = [{ id: 'save', priority: 1, kind: 'FIXED', amount: 100, destinationType: 'SAVINGS', beneficiaryId: null }];
    expect((await split.handlePayIn({ reference: 'same-ref', accountNumber: acct, amountKobo: 1000 })).split).toBe(true);
    expect(await split.handlePayIn({ reference: 'same-ref', accountNumber: acct, amountKobo: 1000 })).toEqual({ credited: false, split: false });
    expect((await split.handlePayIn({ reference: 'another-ref', accountNumber: acct, amountKobo: 1000 })).split).toBe(false);
    expect(repository.runs).toHaveLength(1);
    expect(repository.allocations).toHaveLength(1);
  });

  it('holds tier zero disbursement and keeps the incoming funds credited', async () => {
    const { repository, split, provider } = setup(); repository.owner.kycTier = 0;
    repository.rules = [{ id: 'send', priority: 0, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    const result = await split.handlePayIn({ reference: 'kyc-hold', accountNumber: acct, amountKobo: 500 });
    expect(result.status).toBe('HELD_KYC'); expect(repository.credited.has('kyc-hold')).toBe(true);
    expect(repository.allocations).toHaveLength(0); expect(provider.initiated).toHaveLength(0);
  });

  it('keeps timed out transfers pending with their original reference', async () => {
    const { repository, provider, split } = setup(); provider.throwInitiation = true;
    repository.rules = [{ id: 'send', priority: 0, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'timeout-ref', accountNumber: acct, amountKobo: 500 });
    expect(repository.transfers).toHaveLength(1); expect(repository.transfers[0]?.status).toBe('PENDING');
    expect(provider.initiated).toHaveLength(1);
  });

  it('dedupes signed webhooks, reverses failed transfers, and rejects bad signatures with 401', async () => {
    const { app, repository, split, webhook } = setup();
    repository.rules = [{ id: 'send', priority: 0, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'webhook-payin', accountNumber: acct, amountKobo: 500 });
    const reference = repository.transfers[0]?.reference;
    expect(reference).toBeDefined();
    const event = { event: 'transfer.failed', data: { reference, transfer_code: 'TR_FAIL', reason: 'declined' } };
    const rawBody = Buffer.from(JSON.stringify(event));
    const first = await webhook.handle(rawBody, 'valid-signature', event);
    const duplicate = await webhook.handle(rawBody, 'valid-signature', event);
    expect(first.duplicate).toBe(false); expect(duplicate.duplicate).toBe(true);
    expect(repository.reversed).toEqual([reference]);
    const bad = await app.inject({ method: 'POST', url: '/webhooks/paystack', payload: event, headers: { 'x-paystack-signature': 'bad' } });
    expect(bad.statusCode).toBe(401);
    const signed = webhook.signSandboxPayload({ event: 'paysplit.sandbox.payin', data: { reference: 'r', account_number: acct, amount: 100 } });
    const accepted = await app.inject({ method: 'POST', url: '/webhooks/paystack', payload: signed.rawBody, headers: { 'content-type': 'application/json', 'x-paystack-signature': signed.signature } });
    expect(accepted.statusCode).toBe(200);
  });

  it('sandbox pay-in is authenticated and clearly labeled', async () => {
    const { app } = setup();
    const response = await app.inject({ method: 'POST', url: '/sandbox/pay-in', payload: { amountKobo: 1000, reference: 'demo-1' }, headers: { authorization: 'Bearer token', 'idempotency-key': 'demo-1' } });
    expect(response.statusCode).toBe(202); expect(response.json().sandboxOnly).toBe(true);
    const unauthorized = await app.inject({ method: 'POST', url: '/sandbox/pay-in', payload: { amountKobo: 1000, reference: 'demo-2' } });
    expect(unauthorized.statusCode).toBe(401);
  });
});
