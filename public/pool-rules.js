export const BASE_PAIR_VALS = [16, 12, 13, 11];
export const BASE_TRI_VALS = [50, 48, 57, 55];

const PAIR_A = 1.12;
const PAIR_B = 0.030;
const TRIPLE_A = 0.64;
const TRIPLE_C = 0.00160;

export function allianceCap(n) {
  if (n < 30) return 3;
  if (n < 40) return 4;
  return 5;
}

export function computePools(n, variant = 'C15') {
  const count = Math.max(10, Math.min(40, Math.trunc(Number(n) || 10)));
  const v = variant === 'A' ? 'A' : 'C15';
  const mp = PAIR_A + PAIR_B * count;
  const mt = TRIPLE_A + TRIPLE_C * count * count;
  const pairValues = BASE_PAIR_VALS.map((b) => Math.round(b * mp));
  const tripleValues = BASE_TRI_VALS.map((b) => Math.round(b * mt));
  const avgPair = (pairValues[0] + pairValues[1] + pairValues[2] + pairValues[3]) / 4;
  const avgTriple = (tripleValues[0] + tripleValues[1] + tripleValues[2] + tripleValues[3]) / 4;
  const consolationRate = v === 'C15' ? 0.15 : 0;
  const consolationPair = v === 'C15' ? Math.round(avgPair * 0.15) : 0;
  const consolationTriple = v === 'C15' ? Math.round(avgTriple * 0.15) : 0;
  return {
    n: count,
    variant: v,
    mp,
    mt,
    pairValues,
    tripleValues,
    avgPair,
    avgTriple,
    consolationRate,
    consolationPair,
    consolationTriple,
  };
}

// Public reference ranges only. The Worker makes the actual draw.
export const radius = value => Math.max(1, Math.round(value * 0.10));
export const consolationRadius = value => Math.max(1, Math.round(value * 0.20));
