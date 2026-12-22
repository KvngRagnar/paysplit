import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  CoreRepositoryError,
  type BeneficiaryRecord,
  type BeneficiaryWrite,
  type CollectionAccountRecord,
  type CollectionAccountWrite,
  type CoreRepository,
  type PayCycleSettingRecord,
  type SplitRuleRecord,
  type SplitRuleWrite,
  type WalletBalanceRecord,
} from './core-repository.js';

export class PrismaCoreRepository implements CoreRepository {
  public constructor(private readonly prisma: PrismaClient) {}

  public async listBeneficiaries(userId: string): Promise<BeneficiaryRecord[]> {
    return this.prisma.$queryRaw<BeneficiaryRecord[]>`
      SELECT "id", "userId", "name", "bankCode", "accountLast4", "accountNumber", "accountName",
             "paystackRecipientCode", "verifiedAt", "createdAt", "deletedAt"
      FROM "Beneficiary"
      WHERE "userId" = ${userId}::uuid AND "deletedAt" IS NULL
      ORDER BY "createdAt" DESC
    `;
  }

  public async findBeneficiary(userId: string, id: string): Promise<BeneficiaryRecord | null> {
    const rows = await this.prisma.$queryRaw<BeneficiaryRecord[]>`
      SELECT "id", "userId", "name", "bankCode", "accountLast4", "accountNumber", "accountName",
             "paystackRecipientCode", "verifiedAt", "createdAt", "deletedAt"
      FROM "Beneficiary"
      WHERE "userId" = ${userId}::uuid AND "id" = ${id}::uuid AND "deletedAt" IS NULL
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  public async createBeneficiary(userId: string, input: BeneficiaryWrite): Promise<BeneficiaryRecord> {
    const rows = await this.prisma.$queryRaw<BeneficiaryRecord[]>`
      INSERT INTO "Beneficiary" (
        "id", "userId", "name", "bankCode", "accountLast4", "accountNumber", "accountName", "verifiedAt"
      ) VALUES (
        ${randomUUID()}::uuid, ${userId}::uuid, ${input.name}, ${input.bankCode}, ${input.accountLast4},
        ${input.accountNumber}, ${input.accountName}, ${input.verifiedAt}
      )
      RETURNING "id", "userId", "name", "bankCode", "accountLast4", "accountNumber", "accountName",
                "paystackRecipientCode", "verifiedAt", "createdAt", "deletedAt"
    `;
    const beneficiary = rows[0];
    if (beneficiary === undefined) throw new Error('Beneficiary insert returned no row');
    return beneficiary;
  }

  public async updateBeneficiary(userId: string, id: string, input: BeneficiaryWrite): Promise<BeneficiaryRecord | null> {
    const rows = await this.prisma.$queryRaw<BeneficiaryRecord[]>`
      UPDATE "Beneficiary"
      SET "name" = ${input.name}, "bankCode" = ${input.bankCode}, "accountLast4" = ${input.accountLast4},
          "accountNumber" = ${input.accountNumber}, "accountName" = ${input.accountName}, "verifiedAt" = ${input.verifiedAt}
      WHERE "userId" = ${userId}::uuid AND "id" = ${id}::uuid AND "deletedAt" IS NULL
      RETURNING "id", "userId", "name", "bankCode", "accountLast4", "accountNumber", "accountName",
                "paystackRecipientCode", "verifiedAt", "createdAt", "deletedAt"
    `;
    return rows[0] ?? null;
  }

  public async softDeleteBeneficiary(userId: string, id: string, deletedAt: Date): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "Beneficiary" SET "deletedAt" = ${deletedAt}
      WHERE "userId" = ${userId}::uuid AND "id" = ${id}::uuid AND "deletedAt" IS NULL
    `;
    return count === 1;
  }

  public async listSplitRules(userId: string): Promise<SplitRuleRecord[]> {
    return this.prisma.$queryRaw<SplitRuleRecord[]>`
      SELECT "id", "userId", "destinationType", "beneficiaryId", "kind", "amount", "priority", "active", "createdAt", "updatedAt"
      FROM "SplitRule" WHERE "userId" = ${userId}::uuid
      ORDER BY "priority", "id"
    `;
  }

  public async findSplitRule(userId: string, id: string): Promise<SplitRuleRecord | null> {
    const rows = await this.prisma.$queryRaw<SplitRuleRecord[]>`
      SELECT "id", "userId", "destinationType", "beneficiaryId", "kind", "amount", "priority", "active", "createdAt", "updatedAt"
      FROM "SplitRule" WHERE "userId" = ${userId}::uuid AND "id" = ${id}::uuid
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  public async saveSplitRule(userId: string, input: SplitRuleWrite, id?: string): Promise<SplitRuleRecord | null> {
    return this.prisma.$transaction(async (transaction: Prisma.TransactionClient) => {
      await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      if (id !== undefined) {
        const existing = await transaction.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "SplitRule" WHERE "userId" = ${userId}::uuid AND "id" = ${id}::uuid LIMIT 1
        `;
        if (existing.length === 0) return null;
      }
      if (input.destinationType === 'BENEFICIARY') {
        const beneficiaries = await transaction.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "Beneficiary"
          WHERE "userId" = ${userId}::uuid AND "id" = ${input.beneficiaryId}::uuid AND "deletedAt" IS NULL
          LIMIT 1
        `;
        if (beneficiaries.length === 0) throw new CoreRepositoryError('BENEFICIARY_NOT_FOUND');
      }

      if (input.active && input.kind === 'PERCENTAGE') {
        const totals = id === undefined
          ? await transaction.$queryRaw<Array<{ total: string }>>`
              SELECT COALESCE(SUM("amount"), 0)::text AS "total" FROM "SplitRule"
              WHERE "userId" = ${userId}::uuid AND "active" = TRUE AND "kind" = 'PERCENTAGE'
            `
          : await transaction.$queryRaw<Array<{ total: string }>>`
              SELECT COALESCE(SUM("amount"), 0)::text AS "total" FROM "SplitRule"
              WHERE "userId" = ${userId}::uuid AND "active" = TRUE AND "kind" = 'PERCENTAGE' AND "id" <> ${id}::uuid
            `;
        if (BigInt(totals[0]?.total ?? '0') + input.amount > 10_000n) {
          throw new CoreRepositoryError('PERCENTAGE_LIMIT');
        }
      }

      const rows = id === undefined
        ? await transaction.$queryRaw<SplitRuleRecord[]>`
            INSERT INTO "SplitRule" (
              "id", "userId", "destinationType", "beneficiaryId", "kind", "amount", "priority", "active", "createdAt", "updatedAt"
            ) VALUES (
              ${randomUUID()}::uuid, ${userId}::uuid, ${input.destinationType}::"SplitDestinationType",
              ${input.beneficiaryId}::uuid, ${input.kind}::"SplitRuleKind", ${input.amount}, ${input.priority}, ${input.active}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            )
            RETURNING "id", "userId", "destinationType", "beneficiaryId", "kind", "amount", "priority", "active", "createdAt", "updatedAt"
          `
        : await transaction.$queryRaw<SplitRuleRecord[]>`
            UPDATE "SplitRule"
            SET "destinationType" = ${input.destinationType}::"SplitDestinationType", "beneficiaryId" = ${input.beneficiaryId}::uuid,
                "kind" = ${input.kind}::"SplitRuleKind", "amount" = ${input.amount}, "priority" = ${input.priority},
                "active" = ${input.active}, "updatedAt" = CURRENT_TIMESTAMP
            WHERE "userId" = ${userId}::uuid AND "id" = ${id}::uuid
            RETURNING "id", "userId", "destinationType", "beneficiaryId", "kind", "amount", "priority", "active", "createdAt", "updatedAt"
          `;
      return rows[0] ?? null;
    });
  }

  public async deleteSplitRule(userId: string, id: string): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      DELETE FROM "SplitRule" WHERE "userId" = ${userId}::uuid AND "id" = ${id}::uuid
    `;
    return count === 1;
  }

  public async listWalletBalances(userId: string): Promise<WalletBalanceRecord[]> {
    return this.prisma.$queryRaw<WalletBalanceRecord[]>`
      SELECT "wallet"."id", "wallet"."type", "wallet"."currency",
             COALESCE(SUM(
               CASE WHEN "ledgerAccount"."normalSide" = 'DEBIT'
                 THEN "entry"."debitKobo" - "entry"."creditKobo"
                 ELSE "entry"."creditKobo" - "entry"."debitKobo"
               END
             ), 0)::text AS "balanceKobo"
      FROM "Wallet" AS "wallet"
      LEFT JOIN "LedgerAccount" AS "ledgerAccount"
        ON "ledgerAccount"."walletId" = "wallet"."id" AND "ledgerAccount"."userId" = ${userId}::uuid
      LEFT JOIN "LedgerEntry" AS "entry" ON "entry"."accountId" = "ledgerAccount"."id"
      WHERE "wallet"."userId" = ${userId}::uuid
      GROUP BY "wallet"."id", "wallet"."type", "wallet"."currency"
      ORDER BY "wallet"."type", "wallet"."currency"
    `;
  }

  public async getPayCycleSetting(userId: string): Promise<PayCycleSettingRecord | null> {
    const rows = await this.prisma.$queryRaw<PayCycleSettingRecord[]>`
      SELECT "id", "userId", "dayOfMonth", "enabled", "createdAt", "updatedAt"
      FROM "PayCycleSetting" WHERE "userId" = ${userId}::uuid LIMIT 1
    `;
    return rows[0] ?? null;
  }

  public async putPayCycleSetting(userId: string, dayOfMonth: number, enabled: boolean): Promise<PayCycleSettingRecord> {
    const rows = await this.prisma.$queryRaw<PayCycleSettingRecord[]>`
      INSERT INTO "PayCycleSetting" ("id", "userId", "dayOfMonth", "enabled", "createdAt", "updatedAt")
      VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${dayOfMonth}, ${enabled}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT ("userId") DO UPDATE SET "dayOfMonth" = EXCLUDED."dayOfMonth", "enabled" = EXCLUDED."enabled", "updatedAt" = CURRENT_TIMESTAMP
      RETURNING "id", "userId", "dayOfMonth", "enabled", "createdAt", "updatedAt"
    `;
    const setting = rows[0];
    if (setting === undefined) throw new Error('Pay cycle setting upsert returned no row');
    return setting;
  }

  public async getCollectionAccount(userId: string): Promise<CollectionAccountRecord | null> {
    const rows = await this.prisma.$queryRaw<CollectionAccountRecord[]>`
      SELECT "id", "userId", "provider", "accountNumber", "bankName", "label", "mode", "createdAt"
      FROM "CollectionAccount" WHERE "userId" = ${userId}::uuid LIMIT 1
    `;
    return rows[0] ?? null;
  }

  public async createCollectionAccountIfMissing(
    userId: string,
    input: CollectionAccountWrite,
  ): Promise<CollectionAccountRecord> {
    return this.prisma.$transaction(async (transaction: Prisma.TransactionClient) => {
      await transaction.$executeRaw`
        INSERT INTO "CollectionAccount" ("id", "userId", "provider", "accountNumber", "bankName", "label", "mode")
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${input.provider}, ${input.accountNumber}, ${input.bankName}, ${input.label}, ${input.mode})
        ON CONFLICT ("userId") DO NOTHING
      `;
      const rows = await transaction.$queryRaw<CollectionAccountRecord[]>`
        SELECT "id", "userId", "provider", "accountNumber", "bankName", "label", "mode", "createdAt"
        FROM "CollectionAccount" WHERE "userId" = ${userId}::uuid LIMIT 1
      `;
      const account = rows[0];
      if (account === undefined) throw new Error('Collection account insert returned no row');
      return account;
    });
  }
}
