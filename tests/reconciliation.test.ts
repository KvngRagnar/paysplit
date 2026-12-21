import { describe, expect, it } from 'vitest';
import { reconcileEntries } from '../src/domain/reconciliation.js';

describe('reconcileEntries', () => {
  it('accepts two or more exactly balanced entries', () => {
    expect(reconcileEntries([
      { debitKobo: 90_000n, creditKobo: 0n },
      { debitKobo: 0n, creditKobo: 40_000n },
      { debitKobo: 0n, creditKobo: 50_000n },
    ])).toEqual({ balanced: true, debitKobo: 90_000n, creditKobo: 90_000n, differenceKobo: 0n });
  });

  it('rejects empty, single-entry, and out-of-balance transactions', () => {
    expect(reconcileEntries([]).balanced).toBe(false);
    expect(reconcileEntries([{ debitKobo: 10n, creditKobo: 0n }]).balanced).toBe(false);
    expect(reconcileEntries([
      { debitKobo: 11n, creditKobo: 0n },
      { debitKobo: 0n, creditKobo: 10n },
    ])).toMatchObject({ balanced: false, differenceKobo: 1n });
  });

  it('rejects entries with negative amounts or both sides populated', () => {
    expect(reconcileEntries([
      { debitKobo: -1n, creditKobo: 0n },
      { debitKobo: 0n, creditKobo: -1n },
    ]).balanced).toBe(false);
    expect(reconcileEntries([
      { debitKobo: 5n, creditKobo: 5n },
      { debitKobo: 0n, creditKobo: 0n },
    ]).balanced).toBe(false);
  });
});
