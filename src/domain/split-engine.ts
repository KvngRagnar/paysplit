export type SplitRule = {
  id: string;
  priority: number;
  kind: 'fixed' | 'percentage';
  amount: number;
  destination: string;
};

export type SkipReason = 'invalid_amount' | 'invalid_percentage' | 'zero_amount' | 'no_available_income';

export type SplitAllocation = {
  ruleId: string;
  destination: string;
  kind: SplitRule['kind'];
  requestedKobo: number;
  allocatedKobo: number;
  capped: boolean;
};

export type SkippedRule = { ruleId: string; reason: SkipReason };

export type SplitResult = {
  incomeKobo: number;
  allocations: SplitAllocation[];
  skipped: SkippedRule[];
  remainderKobo: number;
};

const compareIds = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const roundedPercentageAmount = (incomeKobo: number, basisPoints: number): number =>
  Number((BigInt(incomeKobo) * BigInt(basisPoints) + 5_000n) / 10_000n);

/** Allocate integer kobo in a deterministic order. Percentages are based on original income. */
export const calculateSplit = (incomeKobo: number, rules: readonly SplitRule[]): SplitResult => {
  if (!Number.isSafeInteger(incomeKobo) || incomeKobo < 0) {
    throw new RangeError('incomeKobo must be a non-negative safe integer');
  }

  const ordered = [...rules].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.kind !== b.kind) return a.kind === 'fixed' ? -1 : 1;
    return compareIds(a.id, b.id);
  });

  const allocations: SplitAllocation[] = [];
  const skipped: SkippedRule[] = [];
  let remainingKobo = incomeKobo;

  for (const rule of ordered) {
    if (!Number.isSafeInteger(rule.amount) || rule.amount < 0) {
      skipped.push({ ruleId: rule.id, reason: 'invalid_amount' });
      continue;
    }
    if (rule.kind === 'percentage' && rule.amount > 10_000) {
      skipped.push({ ruleId: rule.id, reason: 'invalid_percentage' });
      continue;
    }

    const requestedKobo = rule.kind === 'fixed' ? rule.amount : roundedPercentageAmount(incomeKobo, rule.amount);
    if (requestedKobo === 0) {
      skipped.push({ ruleId: rule.id, reason: 'zero_amount' });
      continue;
    }
    if (remainingKobo === 0) {
      skipped.push({ ruleId: rule.id, reason: 'no_available_income' });
      continue;
    }

    const allocatedKobo = Math.min(requestedKobo, remainingKobo);
    allocations.push({
      ruleId: rule.id,
      destination: rule.destination,
      kind: rule.kind,
      requestedKobo,
      allocatedKobo,
      capped: allocatedKobo < requestedKobo,
    });
    remainingKobo -= allocatedKobo;
  }

  return { incomeKobo, allocations, skipped, remainderKobo: remainingKobo };
};
