import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { PaystackApiError, TransferNotFoundError, type PaymentProvider } from '../providers/payment-provider.js';
import { calculateSplit } from '../domain/split-engine.js';
import { disbursementCapForTier } from './limits.js';

export type ActiveRule = {
  id: string;
  priority: number;
  kind: 'FIXED' | 'PERCENTAGE';
  amount: number;
  destinationType: 'BENEFICIARY' | 'SAVINGS';
  beneficiaryId: string | null;
};
export type TransferRecord = {
  id: string;
  reference: string;
  status: 'PENDING' | 'SUCCESS' | 'FAILED' | 'REVERSED';
  beneficiaryId: string;
  amountKobo: number;
  providerTransferCode: string | null;
};
export type SplitRunRecord = { id: string; userId: string; cycleKey: string; status: string; amountKobo: number };
export type PendingTransferRecord = {
  transferId: string;
  reference: string;
  amountKobo: number;
  beneficiaryId: string;
  userId: string;
  recipientCode: string | null;
  beneficiaryName: string;
  accountNumber: string;
  bankCode: string;
};
export type TransferWarning = {
  step: 'recipient' | 'transfer';
  transferId: string;
  paystackHttpStatus: number | null;
  paystackErrorMessage: string;
};
export interface TransferLogger { warn(fields: TransferWarning, message: string): void; }
export interface SplitNotificationSender {
  notify(userId: string, type: 'SPLIT_COMPLETED' | 'TRANSFER_FAILED', title: string, body: string): Promise<unknown>;
}

export interface SplitRepository {
  findCollectionOwner(accountNumber: string): Promise<{ userId: string; kycTier: number } | null>;
  findCollectionAccountNumber(userId: string): Promise<string | null>;
  postPayIn(userId: string, reference: string, amountKobo: number): Promise<boolean>;
  claimCycleAndCreateRun(userId: string, cycleKey: string, reference: string, amountKobo: number, status: string, snapshot: unknown): Promise<SplitRunRecord | null>;
  getActiveRules(userId: string): Promise<ActiveRule[]>;
  getBeneficiary(userId: string, beneficiaryId: string): Promise<{ id: string; name: string; accountNumber: string; bankCode: string; recipientCode: string | null } | null>;
  saveRecipient(userId: string, beneficiaryId: string, recipientCode: string): Promise<void>;
  postAllocation(runId: string, allocationId: string, destinationType: 'BENEFICIARY' | 'SAVINGS', beneficiaryId: string | null, amountKobo: number, status: string, skipReason: string | null): Promise<void>;
  createTransfer(allocationId: string, beneficiaryId: string, amountKobo: number, reference: string): Promise<TransferRecord>;
  listPendingTransfersWithoutProviderCode(limit: number): Promise<PendingTransferRecord[]>;
  setTransferProviderCode(transferId: string, providerTransferCode: string): Promise<void>;
  transitionTransfer(reference: string, event: 'transfer.success' | 'transfer.failed' | 'transfer.reversed', transferCode?: string, reason?: string): Promise<{ duplicate: boolean; transfer: TransferRecord | null; userId?: string | null }>;
  markRunFinished(runId: string, status: string): Promise<void>;
  beginWebhook(provider: string, eventKey: string, eventType: string): Promise<boolean>;
  completeWebhook(eventKey: string): Promise<void>;
  releaseWebhook(eventKey: string): Promise<void>;
  findUserKycTier(userId: string): Promise<number | null>;
  getAvailableBalanceKobo(userId: string): Promise<number>;
  getCycleRun(userId: string, cycleKey: string): Promise<SplitRunRecord | null>;
  listScheduledUserIds(cycleKey: string, dayOfMonth: number, catchUp: boolean): Promise<string[]>;
  ownsTransferReference(userId: string, reference: string): Promise<boolean>;
}

export type PayInEvent = { reference: string; accountNumber: string; amountKobo: number };
export type PayInResult = { credited: boolean; split: boolean; sandboxOnly?: 'SANDBOX ONLY'; status?: string };

export class SplitOrchestrator {
  public constructor(
    private readonly repository: SplitRepository,
    private readonly provider: Pick<PaymentProvider, 'createTransferRecipient' | 'initiateTransfer' | 'verifyTransfer'>,
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = randomUUID,
    private readonly logger: TransferLogger = { warn: () => undefined },
    private readonly notifier?: SplitNotificationSender,
  ) {}

  public async handlePayIn(event: PayInEvent): Promise<PayInResult> {
    if (!Number.isSafeInteger(event.amountKobo) || event.amountKobo <= 0 || event.reference.trim().length === 0) {
      throw new Error('Invalid pay-in event');
    }
    const owner = await this.repository.findCollectionOwner(event.accountNumber);
    if (owner === null) throw new Error('Collection account not found');
    const credited = await this.repository.postPayIn(owner.userId, event.reference, event.amountKobo);
    if (!credited) return { credited: false, split: false };

    const cycleKey = this.currentCycleKey();
    const result = await this.runCycle(owner, cycleKey, event.reference, event.amountKobo);
    return { credited: true, split: result.created, ...(result.created ? { status: result.status } : {}) };
  }

  public async triggerCycle(userId: string, idempotencyKey: string): Promise<{ run: SplitRunRecord; created: boolean }> {
    if (idempotencyKey.trim().length === 0 || idempotencyKey.length > 200) throw new Error('Invalid idempotency key');
    const cycleKey = this.currentCycleKey();
    const existing = await this.repository.getCycleRun(userId, cycleKey);
    if (existing !== null) return { run: existing, created: false };
    const kycTier = await this.repository.findUserKycTier(userId);
    if (kycTier === null) throw new Error('User not found');
    const amountKobo = await this.repository.getAvailableBalanceKobo(userId);
    const referenceHash = createHash('sha256').update(`${userId}:${cycleKey}:${idempotencyKey}`).digest('hex').slice(0, 24);
    const result = await this.runCycle({ userId, kycTier }, cycleKey, `cycle_${referenceHash}`, amountKobo);
    const run = result.run ?? await this.repository.getCycleRun(userId, cycleKey);
    if (run === null) throw new Error('Cycle claim could not be read');
    return { run, created: result.created };
  }

  public async runScheduledCycles(dayOfMonth: number, catchUp = false): Promise<number> {
    const cycleKey = this.currentCycleKey();
    const userIds = await this.repository.listScheduledUserIds(cycleKey, dayOfMonth, catchUp);
    let triggered = 0;
    for (const userId of userIds) {
      try {
        const result = await this.triggerCycle(userId, `schedule:${cycleKey}`);
        if (result.created) triggered += 1;
      } catch {
        // Each user is isolated so one invalid account cannot block other scheduled cycles.
      }
    }
    return triggered;
  }

  private currentCycleKey(): string {
    const date = this.now();
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  private async runCycle(owner: { userId: string; kycTier: number }, cycleKey: string, reference: string, amountKobo: number): Promise<{ created: boolean; run: SplitRunRecord | null; status: string }> {
    const rules = await this.repository.getActiveRules(owner.userId);
    const cap = disbursementCapForTier(owner.kycTier);
    const runAmount = Math.min(amountKobo, cap);
    const result = calculateSplit(runAmount, rules.map((rule) => ({
      id: rule.id,
      priority: rule.priority,
      kind: rule.kind.toLowerCase() as 'fixed' | 'percentage',
      amount: rule.amount,
      destination: `${rule.destinationType}:${rule.beneficiaryId ?? ''}`,
    })));
    const status = owner.kycTier < 1 ? 'HELD_KYC' : runAmount < amountKobo ? 'PARTIAL_TIER_LIMIT' : 'PROCESSING';
    const snapshot = { rules, disbursementCapKobo: cap, split: result };
    const run = await this.repository.claimCycleAndCreateRun(owner.userId, cycleKey, reference, amountKobo, status, snapshot);
    if (run === null) return { created: false, run: null, status };
    if (owner.kycTier < 1) return { created: true, run, status: 'HELD_KYC' };

    const ruleById = new Map(rules.map((rule) => [rule.id, rule]));
    const allocationByRule = new Map<string, string>();
    for (const allocation of result.allocations) {
      const rule = ruleById.get(allocation.ruleId);
      if (rule === undefined) continue;
      const id = this.newId();
      await this.repository.postAllocation(run.id, id, rule.destinationType, rule.beneficiaryId, allocation.allocatedKobo, 'ALLOCATED', null);
      if (rule.destinationType !== 'BENEFICIARY' || rule.beneficiaryId === null) continue;
      allocationByRule.set(rule.id, id);
    }
    for (const skipped of result.skipped) {
      const rule = ruleById.get(skipped.ruleId);
      if (rule === undefined) continue;
      await this.repository.postAllocation(run.id, this.newId(), rule.destinationType, rule.beneficiaryId, 0, 'SKIPPED', skipped.reason);
    }
    for (const [ruleId, allocationId] of allocationByRule) {
      const rule = ruleById.get(ruleId);
      if (rule?.beneficiaryId === null || rule?.beneficiaryId === undefined) continue;
      const beneficiary = await this.repository.getBeneficiary(owner.userId, rule.beneficiaryId);
      const amountKobo = result.allocations.find((item) => item.ruleId === ruleId)?.allocatedKobo ?? 0;
      const reference = `ps_${this.newId().replaceAll('-', '').slice(0, 42)}`;
      const transfer = await this.repository.createTransfer(allocationId, rule.beneficiaryId, amountKobo, reference);
      if (beneficiary === null) continue;
      let recipientCode = beneficiary.recipientCode;
      if (recipientCode === null) {
        let created: Awaited<ReturnType<PaymentProvider['createTransferRecipient']>>;
        try {
          created = await this.provider.createTransferRecipient({ name: beneficiary.name, accountNumber: beneficiary.accountNumber, bankCode: beneficiary.bankCode, currency: 'NGN' });
        } catch (error) {
          this.logTransferFailure('recipient', transfer.id, error);
          continue;
        }
        recipientCode = created.recipientCode;
        await this.repository.saveRecipient(owner.userId, beneficiary.id, recipientCode);
      }
      let initiated: Awaited<ReturnType<PaymentProvider['initiateTransfer']>>;
      try {
        initiated = await this.provider.initiateTransfer({ amountKobo, recipientCode, reference });
        // Provider acceptance is not settlement; webhook/status polling performs the terminal transition.
      } catch (error) {
        this.logTransferFailure('transfer', transfer.id, error);
        // Keep the original reference and PENDING state for reconciliation; never submit with a new reference.
        continue;
      }
      await this.repository.setTransferProviderCode(transfer.id, initiated.transferCode);
    }
    await this.repository.markRunFinished(run.id, 'PROCESSING');
    await this.notifySafely(owner.userId, 'SPLIT_COMPLETED', 'Split completed', `Your ${cycleKey} split was allocated from ${amountKobo} kobo of available balance.`);
    return { created: true, run, status };
  }

  public async retryPendingTransfers(limit = 100): Promise<{ checked: number; initiated: number; alreadyKnown: number }> {
    const transfers = await this.repository.listPendingTransfersWithoutProviderCode(limit);
    let initiated = 0;
    let alreadyKnown = 0;
    for (const transfer of transfers) {
      try {
        const known = await this.provider.verifyTransfer(transfer.reference);
        if (known.transferCode.length > 0) await this.repository.setTransferProviderCode(transfer.transferId, known.transferCode);
        alreadyKnown += 1;
        continue;
      } catch (error) {
        if (!(error instanceof TransferNotFoundError) && (!(error instanceof PaystackApiError) || !error.notFound)) {
          this.logTransferFailure('transfer', transfer.transferId, error);
          continue;
        }
      }

      let recipientCode = transfer.recipientCode;
      if (recipientCode === null) {
        let recipient: Awaited<ReturnType<PaymentProvider['createTransferRecipient']>>;
        try {
          recipient = await this.provider.createTransferRecipient({
            name: transfer.beneficiaryName, accountNumber: transfer.accountNumber, bankCode: transfer.bankCode, currency: 'NGN',
          });
        } catch (error) {
          this.logTransferFailure('recipient', transfer.transferId, error);
          continue;
        }
        recipientCode = recipient.recipientCode;
        await this.repository.saveRecipient(transfer.userId, transfer.beneficiaryId, recipientCode);
      }
      let result: Awaited<ReturnType<PaymentProvider['initiateTransfer']>>;
      try {
        result = await this.provider.initiateTransfer({ amountKobo: transfer.amountKobo, recipientCode, reference: transfer.reference, currency: 'NGN' });
      } catch (error) {
        this.logTransferFailure('transfer', transfer.transferId, error);
        continue;
      }
      await this.repository.setTransferProviderCode(transfer.transferId, result.transferCode);
      initiated += 1;
    }
    return { checked: transfers.length, initiated, alreadyKnown };
  }

  public async sandboxAccountNumber(userId: string): Promise<string> {
    const accountNumber = await this.repository.findCollectionAccountNumber(userId);
    if (accountNumber === null) throw new Error('Collection account not found');
    return accountNumber;
  }

  public ownsTransferReference(userId: string, reference: string): Promise<boolean> {
    return this.repository.ownsTransferReference(userId, reference);
  }

  public async handleTransferEvent(event: { event: 'transfer.success' | 'transfer.failed' | 'transfer.reversed'; reference: string; transferCode?: string; reason?: string }): Promise<boolean> {
    const result = await this.repository.transitionTransfer(event.reference, event.event, event.transferCode, event.reason);
    if (!result.duplicate && event.event === 'transfer.failed' && result.userId !== undefined && result.userId !== null) {
      await this.notifySafely(result.userId, 'TRANSFER_FAILED', 'Transfer failed', 'A beneficiary transfer failed and the allocated funds were returned to your available wallet.');
    }
    return result.duplicate;
  }

  private async notifySafely(userId: string, type: 'SPLIT_COMPLETED' | 'TRANSFER_FAILED', title: string, body: string): Promise<void> {
    if (this.notifier === undefined) return;
    try { await this.notifier.notify(userId, type, title, body); } catch { /* Notification delivery must not interrupt ledger processing. */ }
  }

  private logTransferFailure(step: TransferWarning['step'], transferId: string, error: unknown): void {
    const status = error instanceof PaystackApiError ? error.httpStatus : null;
    const message = error instanceof PaystackApiError
      ? error.providerMessage
      : error instanceof Error ? error.message : 'Unknown provider error';
    this.logger.warn({
      step, transferId, paystackHttpStatus: status,
      paystackErrorMessage: message.replace(/\b\d{10,}\b/g, '[REDACTED_ACCOUNT]'),
    }, 'Paystack transfer operation failed');
  }
}

export type WebhookPayload = { event: string; data: Record<string, unknown> };

export class PaystackWebhookService {
  public constructor(
    private readonly provider: Pick<PaymentProvider, 'verifyWebhookSignature' | 'signSandboxWebhook'>,
    private readonly repository: SplitRepository,
    private readonly split: SplitOrchestrator,
  ) {}

  public async handle(rawBody: Buffer, signature: string, payload: WebhookPayload): Promise<{ duplicate: boolean }> {
    if (!this.provider.verifyWebhookSignature(rawBody, signature)) throw new Error('Invalid webhook signature');
    const event = payload.event;
    const data = payload.data;
    const reference = typeof data.reference === 'string' ? data.reference : '';
    const eventKey = typeof data.id === 'string' ? `${event}:${data.id}` : `${event}:${reference}`;
    if (reference.length === 0 || eventKey.endsWith(':')) throw new Error('Webhook event is invalid');
    const claimed = await this.repository.beginWebhook('paystack', eventKey, event);
    if (!claimed) return { duplicate: true };
    try {
      if (event === 'transfer.success' || event === 'transfer.failed' || event === 'transfer.reversed') {
        const transferCode = typeof data.transfer_code === 'string' ? data.transfer_code : undefined;
        const reason = typeof data.reason === 'string' ? data.reason : undefined;
        await this.split.handleTransferEvent({ event, reference, ...(transferCode === undefined ? {} : { transferCode }), ...(reason === undefined ? {} : { reason }) });
      } else if (event === 'charge.success' || event === 'paysplit.sandbox.payin') {
        const customer = typeof data.customer === 'object' && data.customer !== null ? data.customer as Record<string, unknown> : {};
        const accountNumber = typeof data.account_number === 'string' ? data.account_number : customer.account_number;
        if (typeof accountNumber !== 'string' || typeof data.amount !== 'number') throw new Error('Pay-in webhook data is invalid');
        await this.split.handlePayIn({ reference, accountNumber, amountKobo: data.amount });
      } else {
        throw new Error('Unsupported webhook event');
      }
      await this.repository.completeWebhook(eventKey);
      return { duplicate: false };
    } catch (error) {
      await this.repository.releaseWebhook(eventKey);
      throw error;
    }
  }

  public signSandboxPayload(payload: WebhookPayload): { rawBody: Buffer; signature: string } {
    const rawBody = Buffer.from(JSON.stringify(payload));
    return { rawBody, signature: this.provider.signSandboxWebhook(rawBody) };
  }
}
