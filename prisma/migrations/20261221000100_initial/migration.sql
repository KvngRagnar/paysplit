CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TYPE "WalletType" AS ENUM ('AVAILABLE', 'SAVINGS');
CREATE TYPE "AccountType" AS ENUM ('PROVIDER_COLLECTION_CLEARING', 'PROVIDER_SETTLEMENT_CASH', 'USER_AVAILABLE_WALLET', 'USER_SAVINGS_WALLET', 'BENEFICIARY_PAYOUT_PAYABLE', 'PROVIDER_PAYOUT_CLEARING', 'SUSPENSE');
CREATE TYPE "NormalSide" AS ENUM ('DEBIT', 'CREDIT');
CREATE TYPE "SplitRuleKind" AS ENUM ('FIXED', 'PERCENTAGE');

CREATE TABLE "User" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "email" TEXT NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

CREATE TABLE "Wallet" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "type" "WalletType" NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'NGN',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Wallet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Wallet_userId_type_currency_key" ON "Wallet"("userId", "type", "currency");

CREATE TABLE "LedgerAccount" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID,
  "walletId" UUID,
  "type" "AccountType" NOT NULL,
  "normalSide" "NormalSide" NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'NGN',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LedgerAccount_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LedgerAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LedgerAccount_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "LedgerAccount_userId_type_idx" ON "LedgerAccount"("userId", "type");

CREATE TABLE "LedgerTransaction" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "idempotencyKey" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "sourceReference" TEXT,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'NGN',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LedgerTransaction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LedgerTransaction_idempotencyKey_key" ON "LedgerTransaction"("idempotencyKey");

CREATE TABLE "LedgerEntry" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "transactionId" UUID NOT NULL,
  "accountId" UUID NOT NULL,
  "debitKobo" BIGINT NOT NULL DEFAULT 0,
  "creditKobo" BIGINT NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LedgerEntry_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "LedgerTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LedgerEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LedgerAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LedgerEntry_nonnegative_check" CHECK ("debitKobo" >= 0 AND "creditKobo" >= 0),
  CONSTRAINT "LedgerEntry_one_side_check" CHECK (("debitKobo" > 0 AND "creditKobo" = 0) OR ("creditKobo" > 0 AND "debitKobo" = 0))
);
CREATE INDEX "LedgerEntry_accountId_createdAt_idx" ON "LedgerEntry"("accountId", "createdAt");

CREATE TABLE "SplitRule" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "destination" TEXT NOT NULL,
  "kind" "SplitRuleKind" NOT NULL,
  "amount" BIGINT NOT NULL,
  "priority" INTEGER NOT NULL DEFAULT 0,
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SplitRule_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SplitRule_amount_nonnegative_check" CHECK ("amount" >= 0),
  CONSTRAINT "SplitRule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "SplitRule_userId_active_priority_idx" ON "SplitRule"("userId", "active", "priority");

CREATE TABLE "PayCycle" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "cycleKey" VARCHAR(7) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PayCycle_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PayCycle_cycleKey_format_check" CHECK ("cycleKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT "PayCycle_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PayCycle_userId_cycleKey_key" ON "PayCycle"("userId", "cycleKey");

CREATE FUNCTION "assert_ledger_transaction_balanced"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_id UUID;
  entry_count BIGINT;
  mismatched_currency_count BIGINT;
  debit_total NUMERIC;
  credit_total NUMERIC;
BEGIN
  IF TG_TABLE_NAME = 'LedgerTransaction' THEN
    IF TG_OP = 'DELETE' THEN target_id := OLD."id"; ELSE target_id := NEW."id"; END IF;
  ELSE
    IF TG_OP = 'DELETE' THEN target_id := OLD."transactionId"; ELSE target_id := NEW."transactionId"; END IF;
  END IF;
  SELECT COUNT(entry."id"), COUNT(*) FILTER (WHERE account."currency" <> ledger_tx."currency"),
         COALESCE(SUM(entry."debitKobo"), 0), COALESCE(SUM(entry."creditKobo"), 0)
    INTO entry_count, mismatched_currency_count, debit_total, credit_total
    FROM "LedgerTransaction" AS ledger_tx
    LEFT JOIN "LedgerEntry" AS entry ON entry."transactionId" = ledger_tx."id"
    LEFT JOIN "LedgerAccount" AS account ON account."id" = entry."accountId"
    WHERE ledger_tx."id" = target_id
    GROUP BY ledger_tx."id", ledger_tx."currency";
  IF entry_count < 2 OR debit_total <> credit_total OR mismatched_currency_count > 0 THEN
    RAISE EXCEPTION 'Ledger transaction % must have at least two balanced entries in its currency (entries %, debits %, credits %, currency mismatches %)', target_id, entry_count, debit_total, credit_total, mismatched_currency_count;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "LedgerTransaction_balance_check"
AFTER INSERT OR UPDATE ON "LedgerTransaction" DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "assert_ledger_transaction_balanced"();
CREATE CONSTRAINT TRIGGER "LedgerEntry_balance_check"
AFTER INSERT OR UPDATE OR DELETE ON "LedgerEntry" DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "assert_ledger_transaction_balanced"();

CREATE FUNCTION "reject_ledger_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Ledger records are append-only';
END;
$$;
CREATE TRIGGER "LedgerEntry_immutable" BEFORE UPDATE OR DELETE ON "LedgerEntry"
FOR EACH ROW EXECUTE FUNCTION "reject_ledger_mutation"();
CREATE TRIGGER "LedgerTransaction_immutable" BEFORE UPDATE OR DELETE ON "LedgerTransaction"
FOR EACH ROW EXECUTE FUNCTION "reject_ledger_mutation"();
