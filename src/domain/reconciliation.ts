export type ReconciliationResult = {
  balanced: boolean;
  debitKobo: bigint;
  creditKobo: bigint;
  differenceKobo: bigint;
};

export const reconcileEntries = (entries: readonly { debitKobo: bigint; creditKobo: bigint }[]): ReconciliationResult => {
  const debitKobo = entries.reduce((sum, entry) => sum + entry.debitKobo, 0n);
  const creditKobo = entries.reduce((sum, entry) => sum + entry.creditKobo, 0n);
  return { balanced: entries.length >= 2 && debitKobo === creditKobo, debitKobo, creditKobo, differenceKobo: debitKobo - creditKobo };
};
