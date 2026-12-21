export type ReconciliationResult = {
  balanced: boolean;
  debitKobo: bigint;
  creditKobo: bigint;
  differenceKobo: bigint;
};

export const reconcileEntries = (entries: readonly { debitKobo: bigint; creditKobo: bigint }[]): ReconciliationResult => {
  const debitKobo = entries.reduce((sum, entry) => sum + entry.debitKobo, 0n);
  const creditKobo = entries.reduce((sum, entry) => sum + entry.creditKobo, 0n);
  const validEntries = entries.every((entry) =>
    (entry.debitKobo > 0n && entry.creditKobo === 0n) || (entry.creditKobo > 0n && entry.debitKobo === 0n));
  return {
    balanced: entries.length >= 2 && validEntries && debitKobo === creditKobo,
    debitKobo,
    creditKobo,
    differenceKobo: debitKobo - creditKobo,
  };
};
