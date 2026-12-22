CREATE TABLE "SplitRun" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "cycleKey" VARCHAR(7) NOT NULL,
  "payInReference" TEXT NOT NULL,
  "amountKobo" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "rulesSnapshot" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "SplitRun_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SplitRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SplitRun_cycleKey_format_check" CHECK ("cycleKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT "SplitRun_amountKobo_check" CHECK ("amountKobo" > 0)
);
CREATE UNIQUE INDEX "SplitRun_payInReference_key" ON "SplitRun"("payInReference");
CREATE INDEX "SplitRun_userId_cycleKey_idx" ON "SplitRun"("userId", "cycleKey");

CREATE TABLE "SplitAllocation" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "splitRunId" UUID NOT NULL,
  "destinationType" "SplitDestinationType" NOT NULL,
  "beneficiaryId" UUID,
  "amountKobo" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "skipReason" TEXT,
  CONSTRAINT "SplitAllocation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SplitAllocation_splitRunId_fkey" FOREIGN KEY ("splitRunId") REFERENCES "SplitRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SplitAllocation_beneficiaryId_fkey" FOREIGN KEY ("beneficiaryId") REFERENCES "Beneficiary"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SplitAllocation_destination_check" CHECK (("destinationType" = 'BENEFICIARY' AND "beneficiaryId" IS NOT NULL) OR ("destinationType" = 'SAVINGS' AND "beneficiaryId" IS NULL)),
  CONSTRAINT "SplitAllocation_amount_check" CHECK ("amountKobo" >= 0)
);
CREATE INDEX "SplitAllocation_splitRunId_idx" ON "SplitAllocation"("splitRunId");

CREATE TABLE "Transfer" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "allocationId" UUID NOT NULL,
  "beneficiaryId" UUID NOT NULL,
  "amountKobo" BIGINT NOT NULL,
  "reference" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "providerTransferCode" TEXT,
  "failureReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Transfer_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "SplitAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Transfer_beneficiaryId_fkey" FOREIGN KEY ("beneficiaryId") REFERENCES "Beneficiary"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Transfer_status_check" CHECK ("status" IN ('PENDING', 'SUCCESS', 'FAILED', 'REVERSED')),
  CONSTRAINT "Transfer_amount_check" CHECK ("amountKobo" > 0)
);
CREATE UNIQUE INDEX "Transfer_allocationId_key" ON "Transfer"("allocationId");
CREATE UNIQUE INDEX "Transfer_reference_key" ON "Transfer"("reference");

CREATE TABLE "WebhookEvent" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider" TEXT NOT NULL,
  "eventKey" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WebhookEvent_eventKey_key" ON "WebhookEvent"("eventKey");
