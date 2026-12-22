import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(new URL('../prisma/migrations/20261222000400_notifications/migration.sql', import.meta.url), 'utf8');

describe('notification migration', () => {
  it('creates user-scoped notifications with read and created timestamps', () => {
    expect(sql).toMatch(/CREATE TABLE "Notification"/);
    for (const column of ['userId', 'type', 'title', 'body', 'readAt', 'createdAt']) {
      expect(sql).toContain(`"${column}"`);
    }
    expect(sql).toContain('"Notification_userId_fkey"');
    expect(sql).toContain('"Notification_userId_createdAt_idx"');
  });
});
