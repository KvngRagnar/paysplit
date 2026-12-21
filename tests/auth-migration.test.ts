import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migrationSql = readFileSync(
  new URL('../prisma/migrations/20261221000400_auth/migration.sql', import.meta.url),
  'utf8',
);

describe('auth migration', () => {
  it('adds refresh and password reset token tables with unique hashes', () => {
    expect(migrationSql).toMatch(/CREATE TABLE "RefreshToken"\s*\([\s\S]*?"userId" UUID NOT NULL[\s\S]*?"familyId" UUID NOT NULL[\s\S]*?"tokenHash" TEXT NOT NULL[\s\S]*?"expiresAt" TIMESTAMP\(3\) NOT NULL[\s\S]*?"revokedAt" TIMESTAMP\(3\)[\s\S]*?"replacedByHash" TEXT[\s\S]*?"createdAt" TIMESTAMP\(3\) NOT NULL/s);
    expect(migrationSql).toMatch(/CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON "RefreshToken"\("tokenHash"\)/);
    expect(migrationSql).toMatch(/CREATE TABLE "PasswordResetToken"\s*\([\s\S]*?"tokenHash" TEXT NOT NULL[\s\S]*?"expiresAt" TIMESTAMP\(3\) NOT NULL[\s\S]*?"usedAt" TIMESTAMP\(3\)[\s\S]*?"createdAt" TIMESTAMP\(3\) NOT NULL/s);
    expect(migrationSql).toMatch(/CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key" ON "PasswordResetToken"\("tokenHash"\)/);
  });

  it('adds the requested user verification and status fields', () => {
    expect(migrationSql).toMatch(/ALTER TABLE "User"\s+ADD COLUMN "emailVerifiedAt" TIMESTAMP\(3\),\s+ADD COLUMN "status" TEXT NOT NULL DEFAULT 'ACTIVE',\s+ADD COLUMN "kycTier" INTEGER NOT NULL DEFAULT 0/s);
  });

  it('creates a JSONB audit log and blocks update, delete, and truncate', () => {
    expect(migrationSql).toMatch(/CREATE TABLE "AuditLog"\s*\([\s\S]*?"actorUserId" UUID[\s\S]*?"action" TEXT NOT NULL[\s\S]*?"targetType" TEXT NOT NULL[\s\S]*?"targetId" TEXT NOT NULL[\s\S]*?"requestId" TEXT NOT NULL[\s\S]*?"ip" VARCHAR\(45\) NOT NULL[\s\S]*?"metadata" JSONB NOT NULL[\s\S]*?"createdAt" TIMESTAMP\(3\) NOT NULL/s);
    expect(migrationSql).toMatch(/CREATE TRIGGER "AuditLog_immutable" BEFORE UPDATE OR DELETE ON "AuditLog"\s+FOR EACH ROW/);
    expect(migrationSql).toMatch(/CREATE TRIGGER "AuditLog_no_truncate" BEFORE TRUNCATE ON "AuditLog"\s+FOR EACH STATEMENT/);
    expect(migrationSql).toMatch(/RAISE EXCEPTION 'AuditLog is append-only'/);
  });
});
