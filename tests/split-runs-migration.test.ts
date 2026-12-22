import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('split runs migration', () => {
  it('creates the orchestration tables and uniqueness constraints', async () => {
    const sql = await readFile(new URL('../prisma/migrations/20261222000200_split_runs/migration.sql', import.meta.url), 'utf8');
    expect(sql).toContain('CREATE TABLE "SplitRun"');
    expect(sql).toContain('CREATE TABLE "SplitAllocation"');
    expect(sql).toContain('CREATE TABLE "Transfer"');
    expect(sql).toContain('CREATE TABLE "WebhookEvent"');
    expect(sql).toContain('"SplitRun_payInReference_key"');
    expect(sql).toContain('"Transfer_reference_key"');
    expect(sql).toContain('"Transfer_allocationId_key"');
    expect(sql).toContain('"WebhookEvent_eventKey_key"');
  });
});
