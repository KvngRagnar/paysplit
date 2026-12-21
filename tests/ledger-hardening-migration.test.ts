import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migrationSql = readFileSync(
  new URL('../prisma/migrations/20261221000200_hardening/migration.sql', import.meta.url),
  'utf8',
);

describe('ledger hardening migration', () => {
  it('rejects statement-level truncation of ledger entries and transactions', () => {
    expect(migrationSql).toMatch(/CREATE TRIGGER "LedgerEntry_no_truncate"\s+BEFORE TRUNCATE ON "LedgerEntry"\s+FOR EACH STATEMENT/s);
    expect(migrationSql).toMatch(/CREATE TRIGGER "LedgerTransaction_no_truncate"\s+BEFORE TRUNCATE ON "LedgerTransaction"\s+FOR EACH STATEMENT/s);
    expect(migrationSql).toMatch(/RAISE EXCEPTION 'Ledger records are append-only; TRUNCATE is prohibited'/);
  });

  it('adds separate user-owned and global ledger-account unique indexes', () => {
    expect(migrationSql).toMatch(/CREATE UNIQUE INDEX "LedgerAccount_userId_type_currency_key"\s+ON "LedgerAccount" \("userId", "type", "currency"\)\s+WHERE "userId" IS NOT NULL/s);
    expect(migrationSql).toMatch(/CREATE UNIQUE INDEX "LedgerAccount_type_currency_global_key"\s+ON "LedgerAccount" \("type", "currency"\)\s+WHERE "userId" IS NULL/s);
  });

  it('constrains fixed amounts and percentage basis points by rule kind', () => {
    expect(migrationSql).toMatch(/ADD CONSTRAINT "SplitRule_amount_by_kind_check"\s+CHECK\s*\(\s*\("kind" = 'FIXED' AND "amount" > 0\)\s+OR \("kind" = 'PERCENTAGE' AND "amount" BETWEEN 1 AND 10000\)\s*\)/s);
  });

  it('adds a nullable self-reference and allows each transaction to be reversed once', () => {
    expect(migrationSql).toMatch(/ADD COLUMN "reversesTransactionId" UUID;/);
    expect(migrationSql).toMatch(/FOREIGN KEY \("reversesTransactionId"\) REFERENCES "LedgerTransaction"\("id"\)/);
    expect(migrationSql).toMatch(/CREATE UNIQUE INDEX "LedgerTransaction_reversesTransactionId_key"\s+ON "LedgerTransaction" \("reversesTransactionId"\)/);
  });
});
