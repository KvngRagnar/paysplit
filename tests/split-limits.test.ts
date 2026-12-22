import { describe, expect, it } from 'vitest';
import { disbursementCapForTier } from '../src/split/limits.js';

describe('demo disbursement tier caps', () => {
  it('blocks tier zero and applies tier one and tier two caps in kobo', () => {
    expect(disbursementCapForTier(0)).toBe(0);
    expect(disbursementCapForTier(1)).toBe(100_000_000);
    expect(disbursementCapForTier(2)).toBe(500_000_000);
  });
});
