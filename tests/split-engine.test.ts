import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { calculateSplit, type SplitRule } from '../src/domain/split-engine.js';

const NAIRA = 100;

describe('calculateSplit', () => {
  it('allocates the requested example using kobo and leaves the exact remainder', () => {
    const result = calculateSplit(600_000 * NAIRA, [
      { id: 'pct-10', priority: 1, kind: 'percentage', amount: 1_000, destination: 'beneficiary-a' },
      { id: 'mother', priority: 1, kind: 'fixed', amount: 100_000 * NAIRA, destination: 'beneficiary-mother' },
      { id: 'brother', priority: 1, kind: 'fixed', amount: 50_000 * NAIRA, destination: 'beneficiary-brother' },
      { id: 'savings', priority: 1, kind: 'fixed', amount: 200_000 * NAIRA, destination: 'savings' },
    ]);

    expect(result.allocations.map(({ ruleId, allocatedKobo }) => [ruleId, allocatedKobo])).toEqual([
      ['brother', 5_000_000],
      ['mother', 10_000_000],
      ['savings', 20_000_000],
      ['pct-10', 6_000_000],
    ]);
    expect(result.remainderKobo).toBe(19_000_000);
    expect(result.allocations.reduce((sum, item) => sum + item.allocatedKobo, result.remainderKobo)).toBe(600_000 * NAIRA);
  });

  it('orders priority first, then fixed before percentage, then stable rule id', () => {
    const result = calculateSplit(100, [
      { id: 'z-fixed', priority: 2, kind: 'fixed', amount: 1, destination: 'z' },
      { id: 'b-pct', priority: 1, kind: 'percentage', amount: 100, destination: 'b' },
      { id: 'b-fixed', priority: 1, kind: 'fixed', amount: 1, destination: 'b' },
      { id: 'a-fixed', priority: 1, kind: 'fixed', amount: 1, destination: 'a' },
    ]);
    expect(result.allocations.map((item) => item.ruleId)).toEqual(['a-fixed', 'b-fixed', 'b-pct', 'z-fixed']);
  });

  it('rounds half up in integer kobo', () => {
    const result = calculateSplit(1, [
      { id: 'half', priority: 1, kind: 'percentage', amount: 5_000, destination: 'beneficiary' },
    ]);
    expect(result.allocations[0]?.allocatedKobo).toBe(1);
  });

  it('calculates percentages safely at the maximum supported integer income', () => {
    const incomeKobo = Number.MAX_SAFE_INTEGER;
    const result = calculateSplit(incomeKobo, [
      { id: 'full', priority: 1, kind: 'percentage', amount: 10_000, destination: 'beneficiary' },
    ]);
    expect(result.allocations[0]?.allocatedKobo).toBe(incomeKobo);
    expect(result.remainderKobo).toBe(0);
  });

  it('caps a request at remaining income and reports later rules as skipped', () => {
    const result = calculateSplit(100, [
      { id: 'fixed', priority: 1, kind: 'fixed', amount: 80, destination: 'a' },
      { id: 'pct', priority: 1, kind: 'percentage', amount: 5_000, destination: 'b' },
      { id: 'last', priority: 2, kind: 'fixed', amount: 1, destination: 'c' },
    ]);
    expect(result.allocations[1]).toMatchObject({ requestedKobo: 50, allocatedKobo: 20, capped: true });
    expect(result.skipped).toEqual([{ ruleId: 'last', reason: 'no_available_income' }]);
    expect(result.remainderKobo).toBe(0);
  });

  it('returns explicit reasons for malformed, invalid, and zero rules', () => {
    const result = calculateSplit(1_000, [
      { id: 'bad-fixed', priority: 1, kind: 'fixed', amount: -1, destination: 'a' },
      { id: 'bad-pct', priority: 1, kind: 'percentage', amount: 10_001, destination: 'b' },
      { id: 'zero', priority: 1, kind: 'fixed', amount: 0, destination: 'c' },
      { id: 'tiny-pct', priority: 1, kind: 'percentage', amount: 1, destination: 'd' },
    ]);
    expect(result.skipped).toEqual([
      { ruleId: 'bad-fixed', reason: 'invalid_amount' },
      { ruleId: 'zero', reason: 'zero_amount' },
      { ruleId: 'bad-pct', reason: 'invalid_percentage' },
      { ruleId: 'tiny-pct', reason: 'zero_amount' },
    ]);
  });

  it('rejects invalid income values', () => {
    expect(() => calculateSplit(-1, [])).toThrow(RangeError);
    expect(() => calculateSplit(1.5, [])).toThrow(RangeError);
    expect(() => calculateSplit(Number.MAX_SAFE_INTEGER + 1, [])).toThrow(RangeError);
  });

  it('always preserves the exact income invariant for generated valid rule sets', () => {
    const ruleArbitrary = fc.record({
      id: fc.string({ minLength: 1, maxLength: 10 }),
      priority: fc.integer({ min: -10, max: 10 }),
      kind: fc.constantFrom('fixed' as const, 'percentage' as const),
      amount: fc.integer({ min: 0, max: 20_000 }),
      destination: fc.string({ minLength: 1, maxLength: 10 }),
    });

    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2_000_000_000 }), fc.array(ruleArbitrary, { maxLength: 60 }), (income, rules) => {
        const result = calculateSplit(income, rules);
        const allocated = result.allocations.reduce((sum, allocation) => sum + allocation.allocatedKobo, 0);
        return allocated + result.remainderKobo === income && result.remainderKobo >= 0;
      }),
      { numRuns: 2_000 },
    );
  });

  it('does not mutate input rules and produces the same result regardless of input order', () => {
    const rules: SplitRule[] = [
      { id: 'b', priority: 2, kind: 'fixed', amount: 3, destination: 'b' },
      { id: 'a', priority: 1, kind: 'percentage', amount: 500, destination: 'a' },
    ];
    const original = structuredClone(rules);
    expect(calculateSplit(100, rules)).toEqual(calculateSplit(100, [...rules].reverse()));
    expect(rules).toEqual(original);
  });
});
