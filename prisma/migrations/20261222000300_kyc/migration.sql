CREATE TABLE "KycCase" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "ninHash" TEXT,
  "ninLast4" VARCHAR(4),
  "ninStatus" TEXT NOT NULL DEFAULT 'NOT_STARTED',
  "faceStatus" TEXT NOT NULL DEFAULT 'NOT_STARTED',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "KycCase_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "KycCase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "KycCase_ninLast4_check" CHECK ("ninLast4" IS NULL OR "ninLast4" ~ '^[0-9]{4}$')
);
CREATE UNIQUE INDEX "KycCase_userId_key" ON "KycCase"("userId");
