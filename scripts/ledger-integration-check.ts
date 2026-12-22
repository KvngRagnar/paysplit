import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { loadDirectDatabaseUrl } from '../src/config.js';

class RollbackCheck extends Error {}

type RejectionCheck = {
  label: string;
  expectedMessage: string;
  run: (transaction: Prisma.TransactionClient) => Promise<void>;
};

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : '';

const createLedgerAccounts = async (transaction: Prisma.TransactionClient): Promise<[string, string]> => {
  const debitAccountId = randomUUID();
  const creditAccountId = randomUUID();
  await transaction.$executeRaw`
    INSERT INTO "LedgerAccount" ("id", "type", "normalSide", "currency")
    VALUES (${debitAccountId}::uuid, 'PROVIDER_COLLECTION_CLEARING'::"AccountType", 'DEBIT'::"NormalSide", 'NGN')
  `;
  await transaction.$executeRaw`
    INSERT INTO "LedgerAccount" ("id", "type", "normalSide", "currency")
    VALUES (${creditAccountId}::uuid, 'SUSPENSE'::"AccountType", 'DEBIT'::"NormalSide", 'NGN')
  `;
  return [debitAccountId, creditAccountId];
};

const createLedgerTransaction = async (
  transaction: Prisma.TransactionClient,
): Promise<{ id: string; debitAccountId: string; creditAccountId: string }> => {
  const [debitAccountId, creditAccountId] = await createLedgerAccounts(transaction);
  const ledgerTransactionId = randomUUID();
  const idempotencyKey = `ledger-check-${randomUUID()}`;
  await transaction.$executeRaw`
    INSERT INTO "LedgerTransaction" ("id", "idempotencyKey", "source", "currency")
    VALUES (${ledgerTransactionId}::uuid, ${idempotencyKey}, 'ledger-integration-check', 'NGN')
  `;
  return { id: ledgerTransactionId, debitAccountId, creditAccountId };
};

const insertLedgerEntry = async (
  transaction: Prisma.TransactionClient,
  transactionId: string,
  accountId: string,
  debitKobo: bigint,
  creditKobo: bigint,
): Promise<string> => {
  const entryId = randomUUID();
  await transaction.$executeRaw`
    INSERT INTO "LedgerEntry" ("id", "transactionId", "accountId", "debitKobo", "creditKobo")
    VALUES (${entryId}::uuid, ${transactionId}::uuid, ${accountId}::uuid, ${debitKobo}, ${creditKobo})
  `;
  return entryId;
};

const runRejectionCheck = async (client: PrismaClient, check: RejectionCheck): Promise<boolean> => {
  try {
    await client.$transaction(async (transaction) => {
      await check.run(transaction);
      throw new RollbackCheck('Forced rollback after database allowed the operation');
    });
    return false;
  } catch (error) {
    if (error instanceof RollbackCheck) return false;
    if (errorMessage(error).includes(check.expectedMessage)) return true;
    return false;
  }
};

const checks: RejectionCheck[] = [
  {
    label: 'unbalanced ledger transaction',
    expectedMessage: 'must have at least two balanced entries',
    run: async (transaction): Promise<void> => {
      const fixture = await createLedgerTransaction(transaction);
      await insertLedgerEntry(transaction, fixture.id, fixture.debitAccountId, 100n, 0n);
      await insertLedgerEntry(transaction, fixture.id, fixture.creditAccountId, 0n, 99n);
      await transaction.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
    },
  },
  {
    label: 'single-entry ledger transaction',
    expectedMessage: 'must have at least two balanced entries',
    run: async (transaction): Promise<void> => {
      const fixture = await createLedgerTransaction(transaction);
      await insertLedgerEntry(transaction, fixture.id, fixture.debitAccountId, 100n, 0n);
      await transaction.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
    },
  },
  {
    label: 'update ledger entry',
    expectedMessage: 'Ledger records are append-only',
    run: async (transaction): Promise<void> => {
      const fixture = await createLedgerTransaction(transaction);
      const debitEntryId = await insertLedgerEntry(transaction, fixture.id, fixture.debitAccountId, 100n, 0n);
      await insertLedgerEntry(transaction, fixture.id, fixture.creditAccountId, 0n, 100n);
      await transaction.$executeRaw`
        UPDATE "LedgerEntry" SET "debitKobo" = 99 WHERE "id" = ${debitEntryId}::uuid
      `;
    },
  },
  {
    label: 'truncate LedgerEntry',
    expectedMessage: 'Ledger records are append-only; TRUNCATE is prohibited',
    run: async (transaction): Promise<void> => {
      await transaction.$executeRaw`TRUNCATE TABLE "LedgerEntry"`;
    },
  },
];

const main = async (): Promise<void> => {
  const client = new PrismaClient({ datasources: { db: { url: loadDirectDatabaseUrl() } } });
  let checksPassed = true;
  try {
    for (const check of checks) {
      let rejected = false;
      try {
        rejected = await runRejectionCheck(client, check);
      } catch {
        rejected = false;
      }
      console.log(`${check.label}: ${rejected ? 'REJECTED (good)' : 'ALLOWED (bad)'}`);
      if (!rejected) checksPassed = false;
    }
  } finally {
    try {
      const userCount = await client.user.count();
      const ledgerEntryCount = await client.ledgerEntry.count();
      console.log(`User rows: ${userCount}`);
      console.log(`LedgerEntry rows: ${ledgerEntryCount}`);
      if (userCount !== 0 || ledgerEntryCount !== 0) checksPassed = false;
    } catch {
      console.error('Ledger integration row counts are unavailable');
      checksPassed = false;
    }
    await client.$disconnect();
  }

  if (!checksPassed) process.exitCode = 1;
};

await main();
