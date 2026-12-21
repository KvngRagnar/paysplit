CREATE FUNCTION "reject_ledger_truncate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Ledger records are append-only; TRUNCATE is prohibited';
END;
$$;

CREATE TRIGGER "LedgerEntry_no_truncate"
BEFORE TRUNCATE ON "LedgerEntry"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_ledger_truncate"();

CREATE TRIGGER "LedgerTransaction_no_truncate"
BEFORE TRUNCATE ON "LedgerTransaction"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_ledger_truncate"();

CREATE UNIQUE INDEX "LedgerAccount_userId_type_currency_key"
ON "LedgerAccount" ("userId", "type", "currency")
WHERE "userId" IS NOT NULL;

CREATE UNIQUE INDEX "LedgerAccount_type_currency_global_key"
ON "LedgerAccount" ("type", "currency")
WHERE "userId" IS NULL;

ALTER TABLE "SplitRule"
ADD CONSTRAINT "SplitRule_amount_by_kind_check"
CHECK (
  ("kind" = 'FIXED' AND "amount" > 0)
  OR ("kind" = 'PERCENTAGE' AND "amount" BETWEEN 1 AND 10000)
);

ALTER TABLE "LedgerTransaction"
ADD COLUMN "reversesTransactionId" UUID;

ALTER TABLE "LedgerTransaction"
ADD CONSTRAINT "LedgerTransaction_reversesTransactionId_fkey"
FOREIGN KEY ("reversesTransactionId") REFERENCES "LedgerTransaction"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "LedgerTransaction_reversesTransactionId_key"
ON "LedgerTransaction" ("reversesTransactionId");
