import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const sourceFiles = [
  '../src/auth/prisma-auth-repository.ts',
  '../src/core/prisma-core-repository.ts',
  '../src/split/prisma-split-repository.ts',
  '../scripts/ledger-integration-check.ts',
];

const extractRawSql = (source: string): string[] => {
  const pattern = /\$(?:queryRaw|executeRaw)(?:<[\s\S]*?>)?\s*`([\s\S]*?)`/g;
  return [...source.matchAll(pattern)].map((match) => (match[1] ?? '').replace(/\$\{[^}]*\}/g, '$1'));
};

describe('Prisma raw SQL repositories', () => {
  it('executes advisory lock functions through executeRaw, not queryRaw', async () => {
    for (const path of sourceFiles) {
      const source = await readFile(new URL(path, import.meta.url), 'utf8');
      expect(source, `${path}: void-returning advisory locks must not use queryRaw`).not.toMatch(
        /\$queryRaw(?:<[^>]+>)?\s*`[^`]*\bpg_advisory_(?:xact_)?lock\b/s,
      );
    }
    const core = await readFile(new URL('../src/core/prisma-core-repository.ts', import.meta.url), 'utf8');
    expect(core).toMatch(/\$executeRaw`SELECT pg_advisory_xact_lock\b/);
  });

  it('quotes all table names, columns, and qualified column references', async () => {
    const schema = await readFile(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');
    const schemaIdentifiers = new Set<string>();
    for (const [, model, body] of schema.matchAll(/model\s+(\w+)\s*\{([\s\S]*?)\n\}/g)) {
      if (model !== undefined) schemaIdentifiers.add(model);
      for (const line of (body ?? '').split('\n')) {
        const field = /^\s{2}(\w+)\s+/.exec(line)?.[1];
        if (field !== undefined) schemaIdentifiers.add(field);
      }
    }
    for (const path of sourceFiles) {
      const source = await readFile(new URL(path, import.meta.url), 'utf8');
      const rawCalls = source.match(/\$(?:queryRaw|executeRaw)\b/g) ?? [];
      const sqlBlocks = extractRawSql(source);
      expect(sqlBlocks, `${path}: every raw call must use a tagged SQL template`).toHaveLength(rawCalls.length);
      expect(source, `${path}: unsafe raw SQL is forbidden`).not.toMatch(/\$(?:queryRaw|executeRaw)Unsafe\b/);

      for (const sql of sqlBlocks) {
        const withoutStringLiterals = sql.replace(/'(?:''|[^'])*'/g, "''");
        expect(sql, `${path}: table names must be quoted`).not.toMatch(/\b(?:FROM|JOIN|INTO)\s+(?!["(])\w+/i);
        expect(sql, `${path}: updated table names must be quoted`).not.toMatch(/\bUPDATE\s+(?!SET\b)(?!["(])\w+\s+SET/i);
        expect(sql, `${path}: qualified columns must be quoted`).not.toMatch(/\b[A-Za-z_][A-Za-z0-9_]*\.(?!["*])[A-Za-z_][A-Za-z0-9_]*/);
        expect(sql, `${path}: SET column names must be quoted`).not.toMatch(/\bSET\s+[A-Za-z_][A-Za-z0-9_]*\s*=/i);
        expect(sql, `${path}: returned column names must be quoted`).not.toMatch(/\bRETURNING\s+[A-Za-z_][A-Za-z0-9_]*/i);
        const insertColumns = /\bINTO\s+"[^"]+"\s*\(([^)]*)\)/gi;
        for (const match of sql.matchAll(insertColumns)) {
          for (const column of (match[1] ?? '').split(',')) expect(column.trim()).toMatch(/^"[^"]+"$/);
        }
        for (const identifier of schemaIdentifiers) {
          const unquotedIdentifier = new RegExp(`(?<!")\\b${identifier}\\b(?!")`);
          expect(withoutStringLiterals, `${path}: Prisma identifier ${identifier} must be quoted`).not.toMatch(unquotedIdentifier);
        }
      }
    }
  });
});
