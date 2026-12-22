CREATE TYPE "SplitDestinationType" AS ENUM ('BENEFICIARY', 'SAVINGS');

CREATE TABLE "Beneficiary" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "bankCode" TEXT NOT NULL,
  "accountLast4" VARCHAR(4) NOT NULL,
  "accountNumber" TEXT NOT NULL,
  "accountName" TEXT NOT NULL,
  "paystackRecipientCode" TEXT,
  "verifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "Beneficiary_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Beneficiary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "Beneficiary_userId_deletedAt_idx" ON "Beneficiary"("userId", "deletedAt");

CREATE TABLE "PayCycleSetting" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "dayOfMonth" INTEGER NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PayCycleSetting_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PayCycleSetting_dayOfMonth_check" CHECK ("dayOfMonth" BETWEEN 1 AND 28),
  CONSTRAINT "PayCycleSetting_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PayCycleSetting_userId_key" ON "PayCycleSetting"("userId");

CREATE TABLE "CollectionAccount" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "accountNumber" TEXT NOT NULL,
  "bankName" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CollectionAccount_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CollectionAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CollectionAccount_userId_key" ON "CollectionAccount"("userId");

ALTER TABLE "SplitRule"
ADD COLUMN "destinationType" "SplitDestinationType" NOT NULL DEFAULT 'SAVINGS',
ADD COLUMN "beneficiaryId" UUID;

ALTER TABLE "SplitRule" DROP COLUMN "destination";
ALTER TABLE "SplitRule" ALTER COLUMN "destinationType" DROP DEFAULT;
ALTER TABLE "SplitRule"
ADD CONSTRAINT "SplitRule_beneficiaryId_fkey"
FOREIGN KEY ("beneficiaryId") REFERENCES "Beneficiary"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "SplitRule_destination_check"
CHECK (
  ("destinationType" = 'BENEFICIARY' AND "beneficiaryId" IS NOT NULL)
  OR ("destinationType" = 'SAVINGS' AND "beneficiaryId" IS NULL)
);
CREATE INDEX "SplitRule_beneficiaryId_idx" ON "SplitRule"("beneficiaryId");
