import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('KYC migration', () => {
  it('creates the user-scoped KycCase table with hashed NIN fields', async () => {
    const sql = await readFile(new URL('../prisma/migrations/20261222000300_kyc/migration.sql', import.meta.url), 'utf8');
    expect(sql).toContain('CREATE TABLE "KycCase"');
    expect(sql).toContain('"ninHash" TEXT');
    expect(sql).toContain('"ninLast4" VARCHAR(4)');
    expect(sql).toContain('"KycCase_userId_key"');
    expect(sql).toContain('"KycCase_userId_fkey"');
  });
});
