import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { AuthError } from '../src/auth/auth-service.js';
import type { AuthUser } from '../src/auth/auth-repository.js';
import { buildApp } from '../src/app.js';
import { registerSplitRoutes } from '../src/split/split-routes.js';
import { PaystackApiError } from '../src/providers/payment-provider.js';
import { PaystackWebhookService, SplitOrchestrator, type ActiveRule, type SplitRepository, type SplitRunRecord, type TransferRecord, type TransferLogger, type TransferWarning } from '../src/split/split-orchestrator.js';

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
  settled: string[] = [];
  webhookKeys = new Set<string>();
  availableBalanceKobo = 0;
  scheduledUserIds: string[] = [];
  recipientCode: string | null = 'RCP_1';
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
    return userId === uid && beneficiaryId === benefId ? { id: benefId, name: 'A Beneficiary', accountNumber: '0123456789', bankCode: '001', recipientCode: this.recipientCode } : null;
  }
  async saveRecipient(_userId: string, _beneficiaryId: string, recipientCode: string): Promise<void> { this.recipientCode = recipientCode; }
  async postAllocation(_runId: string, id: string, destinationType: 'BENEFICIARY' | 'SAVINGS', beneficiaryId: string | null, amountKobo: number, status: string, skipReason: string | null): Promise<void> {
    this.availableBalanceKobo -= amountKobo;
    this.allocations.push({ id, destinationType, beneficiaryId, amountKobo, status, skipReason });
  }
  async createTransfer(allocationId: string, beneficiaryId: string, amountKobo: number, reference: string): Promise<TransferRecord> {
    const row: TransferRecord = { id: this.id(), reference, status: 'PENDING', beneficiaryId, amountKobo, providerTransferCode: null };
    this.transfers.push(row); void allocationId; return row;
  }
  async listPendingTransfersWithoutProviderCode(): Promise<Array<{ transferId: string; reference: string; amountKobo: number; beneficiaryId: string; userId: string; recipientCode: string | null; beneficiaryName: string; accountNumber: string; bankCode: string }>> {
    return this.transfers.filter((transfer) => transfer.status === 'PENDING' && transfer.providerTransferCode === null).map((transfer) => ({
      transferId: transfer.id, reference: transfer.reference, amountKobo: transfer.amountKobo, beneficiaryId: transfer.beneficiaryId,
      userId: uid, recipientCode: this.recipientCode, beneficiaryName: 'A Beneficiary', accountNumber: '0123456789', bankCode: '001',
    }));
  }
  async setTransferProviderCode(transferId: string, providerTransferCode: string): Promise<void> {
    const transfer = this.transfers.find((item) => item.id === transferId);
    if (transfer !== undefined && transfer.providerTransferCode === null) transfer.providerTransferCode = providerTransferCode;
  }
  async transitionTransfer(reference: string, event: 'transfer.success' | 'transfer.failed' | 'transfer.reversed', transferCode?: string): Promise<{ duplicate: boolean; transfer: TransferRecord | null; userId?: string | null }> {
    const row = this.transfers.find((item) => item.reference === reference); if (row === undefined) return { duplicate: false, transfer: null, userId: null };
    const next = event === 'transfer.success' ? 'SUCCESS' : event === 'transfer.failed' ? 'FAILED' : 'REVERSED';
    if (row.status !== 'PENDING' && !(row.status === 'SUCCESS' && next === 'REVERSED')) return { duplicate: true, transfer: row, userId: null };
    row.status = next; row.providerTransferCode = transferCode ?? row.providerTransferCode;
    if (next === 'FAILED' || next === 'REVERSED') this.reversed.push(reference);
    if (next === 'SUCCESS') this.settled.push(reference);
    return { duplicate: false, transfer: row, userId: uid };
  }
  async markRunFinished(): Promise<void> {}
  async beginWebhook(_provider: string, eventKey: string): Promise<boolean> { if (this.webhookKeys.has(eventKey)) return false; this.webhookKeys.add(eventKey); return true; }
  async completeWebhook(): Promise<void> {}
  async releaseWebhook(eventKey: string): Promise<void> { this.webhookKeys.delete(eventKey); }
  async findUserKycTier(userId: string): Promise<number | null> { return userId === uid ? this.owner.kycTier : null; }
  async getAvailableBalanceKobo(userId: string): Promise<number> { return userId === uid ? this.availableBalanceKobo : 0; }
  async getCycleRun(userId: string, cycleKey: string): Promise<SplitRunRecord | null> { return this.runs.find((run) => run.userId === userId && run.cycleKey === cycleKey) ?? null; }
  async listScheduledUserIds(cycleKey: string, dayOfMonth: number, catchUp: boolean): Promise<string[]> {
    void dayOfMonth;
    void catchUp;
    return this.scheduledUserIds.filter((userId) => !this.cycles.has(`${userId}:${cycleKey}`));
  }
  async ownsTransferReference(userId: string, reference: string): Promise<boolean> {
    return userId === uid && this.transfers.some((transfer) => transfer.reference === reference);
  }
}

class FakeProvider {
  initiated: Array<{ reference: string; amountKobo: number }> = [];
  throwInitiation = false;
  throwRecipient = false;
  recipientCalls = 0;
  verifiedReferences: string[] = [];
  knownReferences = new Set<string>();
  async createTransferRecipient(): Promise<{ recipientCode: string; name: string; accountNumber: string; bankCode: string; currency: string }> {
    this.recipientCalls += 1;
    if (this.throwRecipient) throw new PaystackApiError(422, 'Recipient could not be created');
    return { recipientCode: 'RCP_1', name: 'A Beneficiary', accountNumber: '0123456789', bankCode: '001', currency: 'NGN' };
  }
  async initiateTransfer(input: { amountKobo: number; reference: string }): Promise<{ reference: string; transferCode: string; amountKobo: number; currency: string; status: string }> {
    this.initiated.push({ reference: input.reference, amountKobo: input.amountKobo }); if (this.throwInitiation) throw new Error('network timeout');
    return { reference: input.reference, transferCode: 'TR_1', amountKobo: input.amountKobo, currency: 'NGN', status: 'pending' };
  }
  async verifyTransfer(reference: string): Promise<{ reference: string; transferCode: string; amountKobo: number; currency: string; status: string }> {
    this.verifiedReferences.push(reference);
    if (!this.knownReferences.has(reference)) throw new PaystackApiError(404, 'Transfer not found', true);
    return { reference, transferCode: 'TR_KNOWN', amountKobo: 1, currency: 'NGN', status: 'pending' };
  }
  verifyWebhookSignature(_rawBody: Buffer, signature: string): boolean { return signature === 'valid-signature'; }
  signSandboxWebhook(): string { return 'valid-signature'; }
}

const user: AuthUser = { id: uid, email: 'user@example.test', passwordHash: '', emailVerifiedAt: null, status: 'ACTIVE', kycTier: 2 };
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });
const setup = (repository: MemorySplitRepository = new MemorySplitRepository(), provider: FakeProvider = new FakeProvider(), logger?: TransferLogger,
  notifier?: { notify(userId: string, type: 'SPLIT_COMPLETED' | 'TRANSFER_FAILED', title: string, body: string): Promise<unknown> }): {
  app: FastifyInstance; repository: MemorySplitRepository; provider: FakeProvider; split: SplitOrchestrator; webhook: PaystackWebhookService;
} => {
  const split = new SplitOrchestrator(repository, provider, () => fakeDate, undefined, logger, notifier);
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

  it('triggers the current cycle idempotently from the available wallet', async () => {
    const { app, repository } = setup();
    repository.availableBalanceKobo = 1_000;
    repository.rules = [{ id: 'save', priority: 1, kind: 'FIXED', amount: 200, destinationType: 'SAVINGS', beneficiaryId: null }];
    const missingKey = await app.inject({ method: 'POST', url: '/pay-cycles/trigger', payload: {} , headers: { authorization: 'Bearer token' } });
    expect(missingKey.statusCode).toBe(400);
    const first = await app.inject({ method: 'POST', url: '/pay-cycles/trigger', payload: {}, headers: { authorization: 'Bearer token', 'idempotency-key': 'manual-cycle-1' } });
    expect(first.statusCode).toBe(201);
    expect(first.json().payCycle.amountKobo).toBe(1_000);
    const duplicate = await app.inject({ method: 'POST', url: '/pay-cycles/trigger', payload: {}, headers: { authorization: 'Bearer token', 'idempotency-key': 'manual-cycle-1' } });
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json().created).toBe(false);
    expect(repository.runs).toHaveLength(1);
    expect(repository.allocations).toHaveLength(1);
  });

  it('runs startup catch-up for enabled users whose cycle day has passed and skips an already claimed cycle', async () => {
    const { repository, split } = setup();
    repository.availableBalanceKobo = 500;
    repository.scheduledUserIds = [uid];
    const first = await split.runScheduledCycles(22, true);
    const second = await split.runScheduledCycles(22, true);
    expect(first).toBe(1);
    expect(second).toBe(0);
    expect(repository.runs).toHaveLength(1);
  });

  it('notifies once when a split completes and once when a transfer fails', async () => {
    const notify = vi.fn(async () => undefined);
    const { repository, split } = setup(undefined, undefined, undefined, { notify });
    repository.rules = [{ id: 'send', priority: 1, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'notify-split', accountNumber: acct, amountKobo: 500 });
    expect(notify).toHaveBeenCalledWith(uid, 'SPLIT_COMPLETED', 'Split completed', expect.any(String));
    const transfer = repository.transfers[0]!;
    await split.handleTransferEvent({ event: 'transfer.failed', reference: transfer.reference, reason: 'rejected' });
    expect(notify).toHaveBeenCalledWith(uid, 'TRANSFER_FAILED', 'Transfer failed', expect.any(String));
  });

  it('keeps timed out transfers pending with their original reference', async () => {
    const warnings: TransferWarning[] = [];
    const repository = new MemorySplitRepository();
    const provider = new FakeProvider(); provider.throwInitiation = true;
    const { split } = setup(repository, provider, { warn: (fields): void => { warnings.push(fields); } });
    repository.rules = [{ id: 'send', priority: 0, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'timeout-ref', accountNumber: acct, amountKobo: 500 });
    expect(repository.transfers).toHaveLength(1); expect(repository.transfers[0]?.status).toBe('PENDING');
    expect(provider.initiated).toHaveLength(1);
    expect(warnings).toMatchObject([{ step: 'transfer', transferId: repository.transfers[0]?.id, paystackHttpStatus: null, paystackErrorMessage: 'network timeout' }]);
  });

  it('logs recipient creation failures and leaves the transfer pending', async () => {
    const warnings: TransferWarning[] = [];
    const repository = new MemorySplitRepository();
    repository.recipientCode = null;
    const provider = new FakeProvider(); provider.throwRecipient = true;
    const { split } = setup(repository, provider, { warn: (fields): void => { warnings.push(fields); } });
    repository.rules = [{ id: 'send', priority: 0, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'recipient-failure', accountNumber: acct, amountKobo: 500 });
    expect(repository.transfers[0]?.status).toBe('PENDING');
    expect(repository.transfers[0]?.providerTransferCode).toBeNull();
    expect(provider.initiated).toHaveLength(0);
    expect(warnings).toMatchObject([{ step: 'recipient', transferId: repository.transfers[0]?.id, paystackHttpStatus: 422, paystackErrorMessage: 'Recipient could not be created' }]);
  });

  it('retries a pending transfer by verifying first and reuses its stable reference', async () => {
    const repository = new MemorySplitRepository();
    repository.recipientCode = null;
    const provider = new FakeProvider(); provider.throwRecipient = true;
    const { split } = setup(repository, provider);
    repository.rules = [{ id: 'send', priority: 0, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'retry-pending', accountNumber: acct, amountKobo: 500 });
    const stableReference = repository.transfers[0]!.reference;
    provider.throwRecipient = false;
    await expect(split.retryPendingTransfers()).resolves.toEqual({ checked: 1, initiated: 1, alreadyKnown: 0 });
    await expect(split.retryPendingTransfers()).resolves.toEqual({ checked: 0, initiated: 0, alreadyKnown: 0 });
    expect(provider.verifiedReferences).toEqual([stableReference]);
    expect(provider.initiated).toEqual([{ reference: stableReference, amountKobo: 100 }]);
    expect(provider.recipientCalls).toBe(2);
    expect(repository.transfers[0]?.providerTransferCode).toBe('TR_1');
  });

  it('does not re-initiate when Paystack already knows the stable reference', async () => {
    const repository = new MemorySplitRepository();
    repository.recipientCode = null;
    const provider = new FakeProvider(); provider.throwRecipient = true;
    const { split } = setup(repository, provider);
    repository.rules = [{ id: 'send', priority: 0, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'already-known', accountNumber: acct, amountKobo: 500 });
    const stableReference = repository.transfers[0]!.reference;
    provider.throwRecipient = false;
    provider.knownReferences.add(stableReference);
    await expect(split.retryPendingTransfers()).resolves.toEqual({ checked: 1, initiated: 0, alreadyKnown: 1 });
    expect(provider.verifiedReferences).toEqual([stableReference]);
    expect(provider.initiated).toHaveLength(0);
    expect(repository.transfers[0]?.providerTransferCode).toBe('TR_KNOWN');
  });

  it('exposes retry-pending only to authenticated sandbox or development callers', async () => {
    const repository = new MemorySplitRepository();
    const { app, split, webhook } = setup(repository);
    const authorized = await app.inject({ method: 'POST', url: '/admin/transfers/retry-pending', headers: { authorization: 'Bearer token' } });
    expect(authorized.statusCode).toBe(200);
    expect(authorized.json().retry).toEqual({ checked: 0, initiated: 0, alreadyKnown: 0 });
    const denied = await app.inject({ method: 'POST', url: '/admin/transfers/retry-pending' });
    expect(denied.statusCode).toBe(401);

    const productionApp = buildApp(); apps.push(productionApp);
    registerSplitRoutes(productionApp, split, webhook, { authenticate: async () => user }, 'sandbox', 'production');
    const hidden = await productionApp.inject({ method: 'POST', url: '/admin/transfers/retry-pending', headers: { authorization: 'Bearer token' } });
    expect(hidden.statusCode).toBe(404);

    const explicitlyAllowedApp = buildApp(); apps.push(explicitlyAllowedApp);
    registerSplitRoutes(explicitlyAllowedApp, split, webhook, { authenticate: async () => user }, 'sandbox', 'production', 'sandbox', true);
    const noAdmin = await explicitlyAllowedApp.inject({ method: 'POST', url: '/admin/transfers/retry-pending', headers: { authorization: 'Bearer token' } });
    expect(noAdmin.statusCode).toBe(404);
    const adminApp = buildApp(); apps.push(adminApp);
    registerSplitRoutes(adminApp, split, webhook, { authenticate: async () => user }, 'sandbox', 'production', 'sandbox', true, [user.id]);
    const allowed = await adminApp.inject({ method: 'POST', url: '/admin/transfers/retry-pending', headers: { authorization: 'Bearer token' } });
    expect(allowed.statusCode).toBe(200);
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

  it('marks a pending transfer successful when its success webhook arrives', async () => {
    const { repository, split, webhook } = setup();
    repository.rules = [{ id: 'send', priority: 0, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'success-webhook', accountNumber: acct, amountKobo: 500 });
    const transfer = repository.transfers[0]!;
    const event = { event: 'transfer.success', data: { reference: transfer.reference, transfer_code: 'TR_SUCCESS' } };
    await webhook.handle(Buffer.from(JSON.stringify(event)), 'valid-signature', event);
    expect(transfer.status).toBe('SUCCESS');
    expect(transfer.providerTransferCode).toBe('TR_SUCCESS');
  });

  it('sandbox pay-in is authenticated and clearly labeled', async () => {
    const { app } = setup();
    const response = await app.inject({ method: 'POST', url: '/sandbox/pay-in', payload: { amountKobo: 1000, reference: 'demo-1' }, headers: { authorization: 'Bearer token', 'idempotency-key': 'demo-1' } });
    expect(response.statusCode).toBe(202); expect(response.json().sandboxOnly).toBe('SANDBOX ONLY');
    const unauthorized = await app.inject({ method: 'POST', url: '/sandbox/pay-in', payload: { amountKobo: 1000, reference: 'demo-2' } });
    expect(unauthorized.statusCode).toBe(401);
  });

  it('settles sandbox transfers through the webhook once and posts settlement state', async () => {
    const { app, repository, split } = setup();
    repository.rules = [{ id: 'send', priority: 0, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'sandbox-settle-success', accountNumber: acct, amountKobo: 500 });
    const transfer = repository.transfers[0]!;
    const path = `/sandbox/transfers/${transfer.reference}/settle`;
    const first = await app.inject({ method: 'POST', url: path, payload: { outcome: 'success' }, headers: { authorization: 'Bearer token' } });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ sandboxOnly: 'SANDBOX ONLY', duplicate: false });
    expect(transfer.status).toBe('SUCCESS');
    expect(repository.settled).toEqual([transfer.reference]);
    const duplicate = await app.inject({ method: 'POST', url: path, payload: { outcome: 'success' }, headers: { authorization: 'Bearer token' } });
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json().duplicate).toBe(true);
    expect(repository.settled).toEqual([transfer.reference]);
  });

  it('settles sandbox transfer failures through the webhook and posts a reversal', async () => {
    const { app, repository, split } = setup();
    repository.rules = [{ id: 'send', priority: 0, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'sandbox-settle-failed', accountNumber: acct, amountKobo: 500 });
    const transfer = repository.transfers[0]!;
    const response = await app.inject({
      method: 'POST', url: `/sandbox/transfers/${transfer.reference}/settle`, payload: { outcome: 'failed', reason: 'sandbox test failure' },
      headers: { authorization: 'Bearer token' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().sandboxOnly).toBe('SANDBOX ONLY');
    expect(transfer.status).toBe('FAILED');
    expect(repository.reversed).toEqual([transfer.reference]);
  });

  it('hides another user transfer from the sandbox settle endpoint', async () => {
    const { repository, split, webhook } = setup();
    repository.rules = [{ id: 'send', priority: 1, kind: 'FIXED', amount: 100, destinationType: 'BENEFICIARY', beneficiaryId: benefId }];
    await split.handlePayIn({ reference: 'sandbox-owner-check', accountNumber: acct, amountKobo: 500 });
    const transfer = repository.transfers[0]!;
    const otherUserApp = buildApp(); apps.push(otherUserApp);
    registerSplitRoutes(otherUserApp, split, webhook, { authenticate: async () => ({ ...user, id: '44444444-4444-4444-8444-444444444444' }) }, 'sandbox');
    const response = await otherUserApp.inject({
      method: 'POST', url: `/sandbox/transfers/${transfer.reference}/settle`, payload: { outcome: 'success' },
      headers: { authorization: 'Bearer other-user-token' },
    });
    expect(response.statusCode).toBe(404);
    expect(transfer.status).toBe('PENDING');
  });

  it('rate limits a burst of registered Paystack webhook requests', async () => {
    const { app } = setup();
    let responseStatus = 0;
    for (let index = 0; index < 61; index += 1) {
      responseStatus = (await app.inject({
        method: 'POST', url: '/webhooks/paystack', payload: { event: 'transfer.success', data: { reference: 'some-reference' } },
        headers: { 'x-paystack-signature': 'bad' },
      })).statusCode;
    }
    expect(responseStatus).toBe(429);
  });
});
