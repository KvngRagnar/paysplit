export const DISBURSEMENT_TIERS = {
  0: { blocked: true, perRunCapKobo: 0 },
  1: { blocked: false, perRunCapKobo: 100_000_000 },
  2: { blocked: false, perRunCapKobo: 500_000_000 },
} as const;

export const disbursementCapForTier = (tier: number): number => {
  if (tier <= 0) return DISBURSEMENT_TIERS[0].perRunCapKobo;
  if (tier === 1) return DISBURSEMENT_TIERS[1].perRunCapKobo;
  return DISBURSEMENT_TIERS[2].perRunCapKobo;
};
