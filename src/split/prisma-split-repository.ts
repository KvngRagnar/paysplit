import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { ActiveRule, PendingTransferRecord, SplitRepository, SplitRunRecord, TransferRecord } from './split-orchestrator.js';

type Tx = Prisma.TransactionClient;
type OwnerRow = { userId: string; kycTier: number };
type BeneficiaryRow = { id: string; name: string; accountNumber: string; bankCode: string; recipientCode: string | null };
type SplitRunDbRow = Omit<SplitRunRecord, 'amountKobo'> & { amountKobo: bigint };
type TransferDbRow = Omit<TransferRecord, 'amountKobo'> & { amountKobo: bigint };

const safeKoboNumber = (amount: bigint): number => {
  const value = Number(amount);
  if (!Number.isSafeInteger(value)) throw new RangeError('Kobo amount exceeds the safe integer range');
  return value;
};

const transferRecord = (row: TransferDbRow): TransferRecord => ({ ...row, amountKobo: safeKoboNumber(row.amountKobo) });

export class PrismaSplitRepository implements SplitRepository {
  public constructor(private readonly prisma: PrismaClient) {}

  public async findCollectionOwner(accountNumber: string): Promise<OwnerRow | null> {
    const rows = await this.prisma.$queryRaw<OwnerRow[]>`
      SELECT "collection"."userId", "owner"."kycTier" FROM "CollectionAccount" AS "collection"
      JOIN "User" AS "owner" ON "owner"."id" = "collection"."userId"
      WHERE "collection"."accountNumber" = ${accountNumber} LIMIT 1
    `;
    return rows[0] ?? null;
  }

  public async findCollectionAccountNumber(userId: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<Array<{ accountNumber: string }>>`SELECT "accountNumber" FROM "CollectionAccount" WHERE "userId" = ${userId}::uuid LIMIT 1`;
    return rows[0]?.accountNumber ?? null;
  }

  public async findUserKycTier(userId: string): Promise<number | null> {
    const rows = await this.prisma.$queryRaw<Array<{ kycTier: number }>>`SELECT "kycTier" FROM "User" WHERE "id" = ${userId}::uuid LIMIT 1`;
    return rows[0]?.kycTier ?? null;
  }

  public async getAvailableBalanceKobo(userId: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ balance: bigint }>>`
      SELECT COALESCE(SUM("entry"."creditKobo" - "entry"."debitKobo"), 0)::bigint AS "balance"
      FROM "LedgerEntry" AS "entry"
      JOIN "LedgerAccount" AS "account" ON "account"."id" = "entry"."accountId"
      JOIN "Wallet" AS "wallet" ON "wallet"."id" = "account"."walletId"
      WHERE "account"."userId" = ${userId}::uuid AND "wallet"."type" = 'AVAILABLE'
    `;
    return safeKoboNumber(rows[0]?.balance ?? 0n);
  }

  public async getCycleRun(userId: string, cycleKey: string): Promise<SplitRunRecord | null> {
    const rows = await this.prisma.$queryRaw<SplitRunDbRow[]>`
      SELECT "id", "userId", "cycleKey", "status", "amountKobo" FROM "SplitRun"
      WHERE "userId" = ${userId}::uuid AND "cycleKey" = ${cycleKey} LIMIT 1
    `;
    const run = rows[0];
    return run === undefined ? null : { ...run, amountKobo: safeKoboNumber(run.amountKobo) };
  }

  public async listScheduledUserIds(cycleKey: string, dayOfMonth: number, catchUp: boolean): Promise<string[]> {
    const rows = catchUp
      ? await this.prisma.$queryRaw<Array<{ userId: string }>>`
        SELECT "setting"."userId" FROM "PayCycleSetting" AS "setting"
        WHERE "setting"."enabled" = TRUE AND "setting"."dayOfMonth" <= ${dayOfMonth}
          AND NOT EXISTS (SELECT 1 FROM "PayCycle" AS "cycle" WHERE "cycle"."userId" = "setting"."userId" AND "cycle"."cycleKey" = ${cycleKey})
      `
      : await this.prisma.$queryRaw<Array<{ userId: string }>>`
        SELECT "setting"."userId" FROM "PayCycleSetting" AS "setting"
        WHERE "setting"."enabled" = TRUE AND "setting"."dayOfMonth" = ${dayOfMonth}
          AND NOT EXISTS (SELECT 1 FROM "PayCycle" AS "cycle" WHERE "cycle"."userId" = "setting"."userId" AND "cycle"."cycleKey" = ${cycleKey})
      `;
    return rows.map((row) => row.userId);
  }

  public async ownsTransferReference(userId: string, reference: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT "transfer"."id" FROM "Transfer" AS "transfer"
      JOIN "SplitAllocation" AS "allocation" ON "allocation"."id" = "transfer"."allocationId"
      JOIN "SplitRun" AS "run" ON "run"."id" = "allocation"."splitRunId"
      WHERE "run"."userId" = ${userId}::uuid AND "transfer"."reference" = ${reference} LIMIT 1
    `;
    return rows.length > 0;
  }

  public async postPayIn(userId: string, reference: string, amountKobo: number): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const id = randomUUID();
      const idempotencyKey = `pay-in:${reference}`;
      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "LedgerTransaction" ("id", "idempotencyKey", "source", "sourceReference", "currency")
        VALUES (${id}::uuid, ${idempotencyKey}, 'PAY_IN', ${reference}, 'NGN')
        ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING "id"
      `;
      if (inserted.length === 0) return false;
      const clearing = await this.ensureLedgerAccount(tx, null, null, 'PROVIDER_COLLECTION_CLEARING', 'DEBIT');
      const available = await this.ensureWalletAccount(tx, userId, 'AVAILABLE');
      await tx.$executeRaw`INSERT INTO "LedgerEntry" ("transactionId", "accountId", "debitKobo") VALUES (${id}::uuid, ${clearing}::uuid, ${amountKobo})`;
      await tx.$executeRaw`INSERT INTO "LedgerEntry" ("transactionId", "accountId", "creditKobo") VALUES (${id}::uuid, ${available}::uuid, ${amountKobo})`;
      return true;
    });
  }

  public async claimCycleAndCreateRun(userId: string, cycleKey: string, reference: string, amountKobo: number, status: string, snapshot: unknown): Promise<SplitRunRecord | null> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "PayCycle" ("id", "userId", "cycleKey", "status")
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${cycleKey}, ${status})
        ON CONFLICT ("userId", "cycleKey") DO NOTHING RETURNING "id"
      `;
      if (claimed.length === 0) return null;
      const id = randomUUID();
      const rows = await tx.$queryRaw<SplitRunDbRow[]>`
        INSERT INTO "SplitRun" ("id", "userId", "cycleKey", "payInReference", "amountKobo", "status", "rulesSnapshot")
        VALUES (${id}::uuid, ${userId}::uuid, ${cycleKey}, ${reference}, ${amountKobo}, ${status}, ${JSON.stringify(snapshot)}::jsonb)
        RETURNING "id", "userId", "cycleKey", "status", "amountKobo"
      `;
      const run = rows[0];
      return run === undefined ? null : { ...run, amountKobo: safeKoboNumber(run.amountKobo) };
    });
  }

  public async getActiveRules(userId: string): Promise<ActiveRule[]> {
    const rows = await this.prisma.$queryRaw<Array<Omit<ActiveRule, 'amount'> & { amount: bigint }>>`
      SELECT "id", "priority", "kind", "amount", "destinationType", "beneficiaryId"
      FROM "SplitRule" WHERE "userId" = ${userId}::uuid AND "active" = TRUE ORDER BY "priority", "id"
    `;
    return rows.map((row) => ({ ...row, amount: safeKoboNumber(row.amount) }));
  }

  public async getBeneficiary(userId: string, beneficiaryId: string): Promise<BeneficiaryRow | null> {
    const rows = await this.prisma.$queryRaw<BeneficiaryRow[]>`
      SELECT "id", "name", "accountNumber", "bankCode", "paystackRecipientCode" AS "recipientCode"
      FROM "Beneficiary" WHERE "userId" = ${userId}::uuid AND "id" = ${beneficiaryId}::uuid AND "deletedAt" IS NULL LIMIT 1
    `;
    return rows[0] ?? null;
  }

  public async saveRecipient(userId: string, beneficiaryId: string, recipientCode: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "Beneficiary" SET "paystackRecipientCode" = ${recipientCode}
      WHERE "userId" = ${userId}::uuid AND "id" = ${beneficiaryId}::uuid AND "deletedAt" IS NULL
    `;
  }

  public async postAllocation(runId: string, allocationId: string, destinationType: 'BENEFICIARY' | 'SAVINGS', beneficiaryId: string | null, amountKobo: number, status: string, skipReason: string | null): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "SplitAllocation" ("id", "splitRunId", "destinationType", "beneficiaryId", "amountKobo", "status", "skipReason")
        VALUES (${allocationId}::uuid, ${runId}::uuid, ${destinationType}::"SplitDestinationType", ${beneficiaryId}::uuid, ${amountKobo}, ${status}, ${skipReason})
      `;
      if (amountKobo === 0) return;
      const ledgerId = randomUUID();
      const idempotencyKey = `split:${allocationId}`;
      await tx.$executeRaw`
        INSERT INTO "LedgerTransaction" ("id", "idempotencyKey", "source", "sourceReference", "currency")
        VALUES (${ledgerId}::uuid, ${idempotencyKey}, 'SPLIT_ALLOCATION', ${allocationId}, 'NGN')
      `;
      const available = await this.ensureWalletAccount(tx, (await this.runUser(tx, runId)), 'AVAILABLE');
      const destination = destinationType === 'SAVINGS'
        ? await this.ensureWalletAccount(tx, await this.runUser(tx, runId), 'SAVINGS')
        : await this.ensureLedgerAccount(tx, await this.runUser(tx, runId), null, 'BENEFICIARY_PAYOUT_PAYABLE', 'CREDIT');
      await tx.$executeRaw`INSERT INTO "LedgerEntry" ("transactionId", "accountId", "debitKobo") VALUES (${ledgerId}::uuid, ${available}::uuid, ${amountKobo})`;
      await tx.$executeRaw`INSERT INTO "LedgerEntry" ("transactionId", "accountId", "creditKobo") VALUES (${ledgerId}::uuid, ${destination}::uuid, ${amountKobo})`;
    });
  }

  public async createTransfer(allocationId: string, beneficiaryId: string, amountKobo: number, reference: string): Promise<TransferRecord> {
    const rows = await this.prisma.$queryRaw<TransferDbRow[]>`
      INSERT INTO "Transfer" ("id", "allocationId", "beneficiaryId", "amountKobo", "reference")
      VALUES (${randomUUID()}::uuid, ${allocationId}::uuid, ${beneficiaryId}::uuid, ${amountKobo}, ${reference})
      RETURNING "id", "reference", "status", "beneficiaryId", "amountKobo", "providerTransferCode"
    `;
    const row = rows[0]; if (row === undefined) throw new Error('Transfer insert failed'); return transferRecord(row);
  }

  public async listPendingTransfersWithoutProviderCode(limit: number): Promise<PendingTransferRecord[]> {
    const rows = await this.prisma.$queryRaw<Array<Omit<PendingTransferRecord, 'amountKobo'> & { amountKobo: bigint }>>`
      SELECT "transfer"."id" AS "transferId", "transfer"."reference", "transfer"."amountKobo",
        "transfer"."beneficiaryId", "run"."userId", "beneficiary"."paystackRecipientCode" AS "recipientCode",
        "beneficiary"."name" AS "beneficiaryName", "beneficiary"."accountNumber", "beneficiary"."bankCode"
      FROM "Transfer" AS "transfer"
      JOIN "SplitAllocation" AS "allocation" ON "allocation"."id" = "transfer"."allocationId"
      JOIN "SplitRun" AS "run" ON "run"."id" = "allocation"."splitRunId"
      JOIN "Beneficiary" AS "beneficiary" ON "beneficiary"."id" = "transfer"."beneficiaryId"
      WHERE "transfer"."status" = 'PENDING' AND "transfer"."providerTransferCode" IS NULL
        AND "beneficiary"."userId" = "run"."userId"
      ORDER BY "transfer"."createdAt", "transfer"."id"
      LIMIT ${limit}
    `;
    return rows.map((item) => ({ ...item, amountKobo: safeKoboNumber(item.amountKobo) }));
  }

  public async setTransferProviderCode(transferId: string, providerTransferCode: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "Transfer" SET "providerTransferCode" = ${providerTransferCode}, "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = ${transferId}::uuid AND "status" = 'PENDING' AND "providerTransferCode" IS NULL
    `;
  }

  public async transitionTransfer(reference: string, event: 'transfer.success' | 'transfer.failed' | 'transfer.reversed', transferCode?: string, reason?: string): Promise<{ duplicate: boolean; transfer: TransferRecord | null; userId?: string | null }> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<TransferDbRow & { allocationId: string; priorStatus: string }>>`
        SELECT "transfer".*, "transfer"."status" AS "priorStatus", "transfer"."allocationId"
        FROM "Transfer" AS "transfer" WHERE "transfer"."reference" = ${reference} FOR UPDATE
      `;
      const rawTransfer = rows[0]; if (rawTransfer === undefined) return { duplicate: false, transfer: null, userId: null };
      const transfer = transferRecord(rawTransfer);
      const allocationId = rawTransfer.allocationId;
      const next = event === 'transfer.success' ? 'SUCCESS' : event === 'transfer.failed' ? 'FAILED' : 'REVERSED';
      const valid = transfer.status === 'PENDING' && (next === 'SUCCESS' || next === 'FAILED') || transfer.status === 'SUCCESS' && next === 'REVERSED';
      if (!valid) return { duplicate: true, transfer, userId: null };
      const runRows = await tx.$queryRaw<Array<{ userId: string }>>`
        SELECT "run"."userId" FROM "SplitAllocation" AS "allocation" JOIN "SplitRun" AS "run" ON "run"."id" = "allocation"."splitRunId"
        WHERE "allocation"."id" = ${allocationId}::uuid LIMIT 1
      `;
      const userId = runRows[0]?.userId; if (userId === undefined) throw new Error('Transfer allocation is missing');
      if (next === 'SUCCESS') {
        const ledgerId = randomUUID();
        const idempotencyKey = `transfer-settled:${reference}`;
        await tx.$executeRaw`INSERT INTO "LedgerTransaction" ("id", "idempotencyKey", "source", "sourceReference", "currency") VALUES (${ledgerId}::uuid, ${idempotencyKey}, 'TRANSFER_SETTLED', ${reference}, 'NGN')`;
        const payable = await this.ensureLedgerAccount(tx, userId, null, 'BENEFICIARY_PAYOUT_PAYABLE', 'CREDIT');
        const cash = await this.ensureLedgerAccount(tx, null, null, 'PROVIDER_SETTLEMENT_CASH', 'DEBIT');
        await tx.$executeRaw`INSERT INTO "LedgerEntry" ("transactionId", "accountId", "debitKobo") VALUES (${ledgerId}::uuid, ${payable}::uuid, ${transfer.amountKobo})`;
        await tx.$executeRaw`INSERT INTO "LedgerEntry" ("transactionId", "accountId", "creditKobo") VALUES (${ledgerId}::uuid, ${cash}::uuid, ${transfer.amountKobo})`;
      } else {
        if (next === 'REVERSED') await this.reverseSettlement(tx, transfer, reference, userId);
        await this.reverseAllocation(tx, allocationId, userId, reference);
      }
      const updated = await tx.$queryRaw<TransferDbRow[]>`
        UPDATE "Transfer" SET "status" = ${next}, "providerTransferCode" = COALESCE(${transferCode ?? null}, "providerTransferCode"),
          "failureReason" = ${reason ?? null}, "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = ${transfer.id}::uuid
        RETURNING "id", "reference", "status", "beneficiaryId", "amountKobo", "providerTransferCode"
      `;
      const updatedTransfer = updated[0];
      return { duplicate: false, transfer: updatedTransfer === undefined ? null : transferRecord(updatedTransfer), userId };
    });
  }

  public async markRunFinished(runId: string, status: string): Promise<void> {
    await this.prisma.$executeRaw`UPDATE "SplitRun" SET "status" = ${status}, "completedAt" = CURRENT_TIMESTAMP WHERE "id" = ${runId}::uuid`;
  }

  public async beginWebhook(provider: string, eventKey: string, eventType: string): Promise<boolean> {
    const inserted = await this.prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "WebhookEvent" ("id", "provider", "eventKey", "eventType")
      VALUES (${randomUUID()}::uuid, ${provider}, ${eventKey}, ${eventType})
      ON CONFLICT ("eventKey") DO NOTHING RETURNING "id"
    `;
    if (inserted.length > 0) return true;
    const rows = await this.prisma.$queryRaw<Array<{ processedAt: Date | null }>>`
      SELECT "processedAt" FROM "WebhookEvent" WHERE "eventKey" = ${eventKey} LIMIT 1
    `;
    return rows[0]?.processedAt === null;
  }

  public async completeWebhook(eventKey: string): Promise<void> {
    await this.prisma.$executeRaw`UPDATE "WebhookEvent" SET "processedAt" = CURRENT_TIMESTAMP WHERE "eventKey" = ${eventKey}`;
  }

  public async releaseWebhook(eventKey: string): Promise<void> {
    await this.prisma.$executeRaw`DELETE FROM "WebhookEvent" WHERE "eventKey" = ${eventKey} AND "processedAt" IS NULL`;
  }

  private async runUser(tx: Tx, runId: string): Promise<string> {
    const rows = await tx.$queryRaw<Array<{ userId: string }>>`SELECT "userId" FROM "SplitRun" WHERE "id" = ${runId}::uuid`;
    const userId = rows[0]?.userId; if (userId === undefined) throw new Error('Split run not found'); return userId;
  }

  private async ensureWalletAccount(tx: Tx, userId: string, type: 'AVAILABLE' | 'SAVINGS'): Promise<string> {
    const walletType = type;
    await tx.$executeRaw`INSERT INTO "Wallet" ("id", "userId", "type", "currency") VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${walletType}::"WalletType", 'NGN') ON CONFLICT ("userId", "type", "currency") DO NOTHING`;
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Wallet" WHERE "userId" = ${userId}::uuid AND "type" = ${walletType}::"WalletType" AND "currency" = 'NGN'`;
    const walletId = rows[0]?.id; if (walletId === undefined) throw new Error('Wallet not found');
    const accountType = type === 'AVAILABLE' ? 'USER_AVAILABLE_WALLET' : 'USER_SAVINGS_WALLET';
    return this.ensureLedgerAccount(tx, userId, walletId, accountType, 'CREDIT');
  }

  private async ensureLedgerAccount(tx: Tx, userId: string | null, walletId: string | null, type: string, normalSide: 'DEBIT' | 'CREDIT'): Promise<string> {
    await tx.$executeRaw`INSERT INTO "LedgerAccount" ("id", "userId", "walletId", "type", "normalSide", "currency") VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${walletId}::uuid, ${type}::"AccountType", ${normalSide}::"NormalSide", 'NGN') ON CONFLICT DO NOTHING`;
    const rows = userId === null
      ? await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "LedgerAccount" WHERE "userId" IS NULL AND "walletId" IS NOT DISTINCT FROM ${walletId}::uuid AND "type" = ${type}::"AccountType" AND "currency" = 'NGN'`
      : await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "LedgerAccount" WHERE "userId" = ${userId}::uuid AND "type" = ${type}::"AccountType" AND "currency" = 'NGN'`;
    const id = rows[0]?.id; if (id === undefined) throw new Error('Ledger account not found'); return id;
  }

  private async reverseAllocation(tx: Tx, allocationId: string, userId: string, reference: string): Promise<void> {
    const allocationKey = `split:${allocationId}`;
    const reversalKey = `transfer-reversal:${reference}`;
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "LedgerTransaction" WHERE "idempotencyKey" = ${allocationKey}`;
    if (rows[0] === undefined) return;
    const ledgerId = randomUUID();
    await tx.$executeRaw`INSERT INTO "LedgerTransaction" ("id", "idempotencyKey", "source", "sourceReference", "currency") VALUES (${ledgerId}::uuid, ${reversalKey}, 'TRANSFER_REVERSAL', ${reference}, 'NGN')`;
    const available = await this.ensureWalletAccount(tx, userId, 'AVAILABLE');
    const payable = await this.ensureLedgerAccount(tx, userId, null, 'BENEFICIARY_PAYOUT_PAYABLE', 'CREDIT');
    const amountRows = await tx.$queryRaw<Array<{ amountKobo: bigint }>>`SELECT "amountKobo" FROM "SplitAllocation" WHERE "id" = ${allocationId}::uuid`;
    const amount = amountRows[0]?.amountKobo; if (amount === undefined) throw new Error('Allocation not found');
    await tx.$executeRaw`INSERT INTO "LedgerEntry" ("transactionId", "accountId", "debitKobo") VALUES (${ledgerId}::uuid, ${payable}::uuid, ${amount})`;
    await tx.$executeRaw`INSERT INTO "LedgerEntry" ("transactionId", "accountId", "creditKobo") VALUES (${ledgerId}::uuid, ${available}::uuid, ${amount})`;
  }

  private async reverseSettlement(tx: Tx, transfer: TransferRecord, reference: string, userId: string): Promise<void> {
    const ledgerId = randomUUID();
    const idempotencyKey = `transfer-settlement-reversal:${reference}`;
    await tx.$executeRaw`INSERT INTO "LedgerTransaction" ("id", "idempotencyKey", "source", "sourceReference", "currency") VALUES (${ledgerId}::uuid, ${idempotencyKey}, 'TRANSFER_SETTLEMENT_REVERSAL', ${reference}, 'NGN')`;
    const payable = await this.ensureLedgerAccount(tx, userId, null, 'BENEFICIARY_PAYOUT_PAYABLE', 'CREDIT');
    const cash = await this.ensureLedgerAccount(tx, null, null, 'PROVIDER_SETTLEMENT_CASH', 'DEBIT');
    await tx.$executeRaw`INSERT INTO "LedgerEntry" ("transactionId", "accountId", "debitKobo") VALUES (${ledgerId}::uuid, ${cash}::uuid, ${transfer.amountKobo})`;
    await tx.$executeRaw`INSERT INTO "LedgerEntry" ("transactionId", "accountId", "creditKobo") VALUES (${ledgerId}::uuid, ${payable}::uuid, ${transfer.amountKobo})`;
  }
}
