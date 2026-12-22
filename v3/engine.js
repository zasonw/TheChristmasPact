// Christmas Pact V3.1 — Pure ESM World, Pool & Intelligence Engine
// Zero external dependencies; factorized (P x T) bitmask engine for Cloudflare Workers Free (10ms CPU).

export const RESOURCES = ['G', 'S', 'C', 'K'];
export const RES_ZH = { G: '礼物', S: '星星', C: '糖果', K: '贺卡' };
export const ZH_TO_RES = { 礼物: 'G', 星星: 'S', 糖果: 'C', 贺卡: 'K' };

export const PAIRS = ['GS', 'GC', 'GK', 'SC', 'SK', 'CK'];
export const TRIS = ['GSC', 'GSK', 'GCK', 'SCK'];
export const SETS = [...PAIRS, ...TRIS]; // 0..5 pairs, 6..9 triples

const BASE_PAIR_VALS = [16, 12, 13, 11];
const BASE_TRI_VALS = [50, 48, 57, 55];

const PAIR_A = 1.12;
const PAIR_B = 0.030;
const TRIPLE_A = 0.64;
const TRIPLE_C = 0.00160;

const RES_PAIR_IDX = [
  [0, 1, 2], // G
  [0, 3, 4], // S
  [1, 3, 5], // C
  [2, 4, 5], // K
];
const RES_TRI_IDX = [
  [6, 7, 8], // G
  [6, 7, 9], // S
  [6, 8, 9], // C
  [7, 8, 9], // K
];

const PAIR_COMBOS_4 = [
  [0, 1, 2, 3], [0, 1, 2, 4], [0, 1, 2, 5], [0, 1, 3, 4], [0, 1, 3, 5],
  [0, 1, 4, 5], [0, 2, 3, 4], [0, 2, 3, 5], [0, 2, 4, 5], [0, 3, 4, 5],
  [1, 2, 3, 4], [1, 2, 3, 5], [1, 2, 4, 5], [1, 3, 4, 5], [2, 3, 4, 5],
];
const TRI_COMBOS_2 = [
  [0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3],
];

function permutations(arr, r = arr.length) {
  const out = [];
  const used = new Uint8Array(arr.length);
  const cur = new Array(r);
  function dfs(depth) {
    if (depth === r) { out.push(cur.slice()); return; }
    for (let i = 0; i < arr.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      cur[depth] = arr[i];
      dfs(depth + 1);
      used[i] = 0;
    }
  }
  dfs(0);
  return out;
}

const PAIR_PERMS = permutations(BASE_PAIR_VALS, 4); // 24
const TRI_PERMS = permutations(BASE_TRI_VALS, 2);   // 12

// ---------------------------------------------------------------------------
// 1. Public Pool & Sizing Helpers
// ---------------------------------------------------------------------------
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

const T2_ANCHORS = [
  [12, 60],
  [16, 80],
  [20, 100],
  [25, 120],
  [30, 150],
  [35, 170],
  [40, 190],
];

export function recommendedTier2Count(n) {
  const count = Math.trunc(Number(n) || 12);
  if (count <= 12) return 60;
  if (count >= 40) return 190;
  for (let i = 0; i < T2_ANCHORS.length - 1; i++) {
    const [n0, v0] = T2_ANCHORS[i];
    const [n1, v1] = T2_ANCHORS[i + 1];
    if (count === n0) return v0;
    if (count === n1) return v1;
    if (count > n0 && count < n1) {
      const raw = v0 + ((count - n0) / (n1 - n0)) * (v1 - v0);
      return Math.max(60, Math.min(190, Math.round(raw / 2) * 2));
    }
  }
  return 150;
}

// ---------------------------------------------------------------------------
// 2. Pure-JS Synchronous SHA-256 & Deterministic PRNG
// ---------------------------------------------------------------------------
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const TEXT_ENCODER = new TextEncoder();

export function sha256Hex(str) {
  const bytes = TEXT_ENCODER.encode(String(str));
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) & ~63);
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('');
}

function normalizeRoster(roster) {
  return roster
    .map((r) => ({
      player_no: Number(r.player_no ?? r.n),
      resource: String(r.resource ?? ''),
      wish: String(r.wish ?? r.wish_target ?? ''),
    }))
    .sort((a, b) => a.player_no - b.player_no);
}

export function computeRosterHash(roster) {
  const norm = normalizeRoster(roster);
  return sha256Hex(norm.map((r) => `${r.player_no}:${r.resource}:${r.wish}`).join('\n'));
}

function createRng(seed) {
  const hex = sha256Hex(`pact-v31:${seed}`);
  let a = parseInt(hex.slice(0, 8), 16) >>> 0;
  let b = parseInt(hex.slice(8, 16), 16) >>> 0;
  let c = parseInt(hex.slice(16, 24), 16) >>> 0;
  let d = parseInt(hex.slice(24, 32), 16) >>> 0;
  function nextU32() {
    const t = (a + b + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = ((c << 21) | (c >>> 11)) >>> 0;
    c = (c + t) >>> 0;
    return t;
  }
  return {
    nextU32,
    int(max) { return max <= 1 ? 0 : (nextU32() % max); },
    choice(arr) { return arr[nextU32() % arr.length]; },
    shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = nextU32() % (i + 1);
        const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
      }
      return arr;
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Factorized (P x T) World Space (360 P-states x 72 T-states -> 12,096 worlds)
//    Builds in < 0.5ms even on cold start!
// ---------------------------------------------------------------------------
const NP = 360;
const NT = 72;
const P_WORDS = 12; // 12 * 32 = 384 >= 360
const T_WORDS = 3;  // 3 * 32 = 96 >= 72

let CACHED_FACTOR = null;

function getFactorSpace() {
  if (CACHED_FACTOR) return CACHED_FACTOR;

  // 1. Valid (ap, at) pairs for (3,3,4,4) balance (42 of 90)
  const validApAt = new Uint8Array(15 * 6);
  const validPairs = [];
  for (let api = 0; api < 15; api++) {
    const ap = PAIR_COMBOS_4[api];
    const pDeg = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const pi = ap[k];
      for (let r = 0; r < 4; r++) {
        if (RES_PAIR_IDX[r][0] === pi || RES_PAIR_IDX[r][1] === pi || RES_PAIR_IDX[r][2] === pi) pDeg[r]++;
      }
    }
    for (let ati = 0; ati < 6; ati++) {
      const at = TRI_COMBOS_2[ati];
      const deg = [pDeg[0], pDeg[1], pDeg[2], pDeg[3]];
      for (let k = 0; k < 2; k++) {
        const ti = 6 + at[k];
        for (let r = 0; r < 4; r++) {
          if (RES_TRI_IDX[r][0] === ti || RES_TRI_IDX[r][1] === ti || RES_TRI_IDX[r][2] === ti) deg[r]++;
        }
      }
      let c3 = 0, c4 = 0;
      for (let r = 0; r < 4; r++) {
        if (deg[r] === 3) c3++;
        else if (deg[r] === 4) c4++;
      }
      if (c3 === 2 && c4 === 2) {
        validApAt[api * 6 + ati] = 1;
        validPairs.push([api, ati]);
      }
    }
  }

  // 2. Build 360 P-states
  const pW = new Uint8Array(NP * 6);
  const pAp = new Uint8Array(NP);
  const pBp = new Uint8Array(NP);
  const pMp = new Uint8Array(NP);
  const pRpsum = new Uint8Array(NP * 4);
  const pRap = new Uint8Array(NP * 4);
  for (let api = 0; api < 15; api++) {
    const ap = PAIR_COMBOS_4[api];
    for (let ppi = 0; ppi < 24; ppi++) {
      const ps = api * 24 + ppi;
      const pv = PAIR_PERMS[ppi];
      const o = ps * 6;
      pW[o + ap[0]] = pv[0];
      pW[o + ap[1]] = pv[1];
      pW[o + ap[2]] = pv[2];
      pW[o + ap[3]] = pv[3];
      pAp[ps] = api;
      let bp = ap[0], mp = ap[0], bpV = -1, mpV = 99;
      for (let k = 0; k < 4; k++) {
        if (pv[k] > bpV) { bpV = pv[k]; bp = ap[k]; }
        if (pv[k] < mpV) { mpV = pv[k]; mp = ap[k]; }
      }
      pBp[ps] = bp;
      pMp[ps] = mp;
      const ro = ps * 4;
      for (let r = 0; r < 4; r++) {
        const a = pW[o + RES_PAIR_IDX[r][0]];
        const b = pW[o + RES_PAIR_IDX[r][1]];
        const c = pW[o + RES_PAIR_IDX[r][2]];
        pRpsum[ro + r] = a + b + c;
        pRap[ro + r] = (a > 0 ? 1 : 0) + (b > 0 ? 1 : 0) + (c > 0 ? 1 : 0);
      }
    }
  }

  // 3. Build 72 T-states
  const tW = new Uint8Array(NT * 4);
  const tAt = new Uint8Array(NT);
  const tBt = new Uint8Array(NT); // 6..9
  const tSt = new Uint8Array(NT); // 6..9
  const tSum = new Uint8Array(NT);
  const tDiff = new Uint8Array(NT);
  const tRtsum = new Uint8Array(NT * 4);
  const tRat = new Uint8Array(NT * 4);
  for (let ati = 0; ati < 6; ati++) {
    const at = TRI_COMBOS_2[ati];
    for (let tpi = 0; tpi < 12; tpi++) {
      const ts = ati * 12 + tpi;
      const tv = TRI_PERMS[tpi];
      const o = ts * 4;
      tW[o + at[0]] = tv[0];
      tW[o + at[1]] = tv[1];
      tAt[ts] = ati;
      tBt[ts] = tv[0] > tv[1] ? 6 + at[0] : 6 + at[1];
      tSt[ts] = tv[0] > tv[1] ? 6 + at[1] : 6 + at[0];
      tSum[ts] = tv[0] + tv[1];
      tDiff[ts] = tv[0] > tv[1] ? tv[0] - tv[1] : tv[1] - tv[0];
      const ro = ts * 4;
      for (let r = 0; r < 4; r++) {
        const a = tW[o + RES_TRI_IDX[r][0] - 6];
        const b = tW[o + RES_TRI_IDX[r][1] - 6];
        const c = tW[o + RES_TRI_IDX[r][2] - 6];
        tRtsum[ro + r] = a + b + c;
        tRat[ro + r] = (a > 0 ? 1 : 0) + (b > 0 ? 1 : 0) + (c > 0 ? 1 : 0);
      }
    }
  }

  // 4. Build clean Tier-1 predicates (P-only on 360 states, T-only on 72 states)
  const t1List = [];
  const t1SeenP = new Set();
  const t1SeenT = new Set();

  function addT1P(fam, desc, fn) {
    const m = new Uint32Array(P_WORDS);
    let cnt = 0;
    for (let ps = 0; ps < NP; ps++) {
      if (fn(ps)) { m[ps >>> 5] |= 1 << (ps & 31); cnt++; }
    }
    if (cnt === 0 || cnt === NP) return;
    const key = Array.from(m).join(',');
    if (t1SeenP.has(key)) return;
    t1SeenP.add(key);
    t1List.push({ kind: 'P', fam, desc, mask: m });
  }

  function addT1T(fam, desc, fn) {
    const m = new Uint32Array(T_WORDS);
    let cnt = 0;
    for (let ts = 0; ts < NT; ts++) {
      if (fn(ts)) { m[ts >>> 5] |= 1 << (ts & 31); cnt++; }
    }
    if (cnt === 0 || cnt === NT) return;
    const key = `${m[0]},${m[1]},${m[2]}`;
    if (t1SeenT.has(key)) return;
    t1SeenT.add(key);
    t1List.push({ kind: 'T', fam, desc, mask: m });
  }

  for (let r = 0; r < 4; r++) {
    const ti = RES_TRI_IDX[r];
    const pi = RES_PAIR_IDX[r];
    addT1T('bt_has', ['bt_has', r], (ts) => tBt[ts] === ti[0] || tBt[ts] === ti[1] || tBt[ts] === ti[2]);
    addT1T('st_has', ['st_has', r], (ts) => tSt[ts] === ti[0] || tSt[ts] === ti[1] || tSt[ts] === ti[2]);
    addT1P('bp_has', ['bp_has', r], (ps) => pBp[ps] === pi[0] || pBp[ps] === pi[1] || pBp[ps] === pi[2]);
    addT1P('mp_has', ['mp_has', r], (ps) => pMp[ps] === pi[0] || pMp[ps] === pi[1] || pMp[ps] === pi[2]);
    addT1P('top2p_has', ['top2p_has', r], (ps) => {
      const o = ps * 6;
      const a = pW[o + pi[0]], b = pW[o + pi[1]], c = pW[o + pi[2]];
      return a === 13 || a === 16 || b === 13 || b === 16 || c === 13 || c === 16;
    });
    addT1P('bot2p_has', ['bot2p_has', r], (ps) => {
      const o = ps * 6;
      const a = pW[o + pi[0]], b = pW[o + pi[1]], c = pW[o + pi[2]];
      return a === 11 || a === 12 || b === 11 || b === 12 || c === 11 || c === 12;
    });
  }
  for (const t of [100, 104, 106, 110]) {
    addT1T('trsum_gt', ['trsum_gt', t], (ts) => tSum[ts] > t);
    addT1T('trsum_lt', ['trsum_lt', t], (ts) => tSum[ts] < t);
  }
  for (const d of [3, 6, 8]) {
    addT1T('trdiff_gt', ['trdiff_gt', d], (ts) => tDiff[ts] > d);
    addT1T('trdiff_lt', ['trdiff_lt', d], (ts) => tDiff[ts] < d);
  }
  addT1T('trmax', ['trmax_ge', 57], (ts) => {
    const o = ts * 4;
    return tW[o] === 57 || tW[o + 1] === 57 || tW[o + 2] === 57 || tW[o + 3] === 57;
  });
  addT1T('trmax', ['trmax_lt', 57], (ts) => {
    const o = ts * 4;
    return tW[o] !== 57 && tW[o + 1] !== 57 && tW[o + 2] !== 57 && tW[o + 3] !== 57;
  });
  addT1T('trmin', ['trmin_le', 48], (ts) => {
    const o = ts * 4;
    return tW[o] === 48 || tW[o + 1] === 48 || tW[o + 2] === 48 || tW[o + 3] === 48;
  });
  addT1T('trmin', ['trmin_gt', 48], (ts) => {
    const o = ts * 4;
    return tW[o] !== 48 && tW[o + 1] !== 48 && tW[o + 2] !== 48 && tW[o + 3] !== 48;
  });
  // Strictly alive pair-vs-pair comparison (ZERO dead-pool comparisons!)
  for (let a = 0; a < 6; a++) {
    for (let b = 0; b < 6; b++) {
      if (a === b) continue;
      addT1P('cmp_alive_pair', ['cmp_alive_pair', a, b], (ps) => {
        const o = ps * 6;
        const va = pW[o + a], vb = pW[o + b];
        return va > 0 && vb > 0 && va > vb;
      });
    }
  }
  for (let r1 = 0; r1 < 4; r1++) {
    for (let r2 = 0; r2 < 4; r2++) {
      if (r1 === r2) continue;
      addT1P('res_psum_gt', ['res_psum_gt', r1, r2], (ps) => pRpsum[ps * 4 + r1] > pRpsum[ps * 4 + r2]);
    }
  }

  // 5. 64 deterministic (ps, ts) probe worlds spanning all 42 valid (ap, at) patterns
  const probeP = new Uint16Array(64);
  const probeT = new Uint8Array(64);
  for (let k = 0; k < 64; k++) {
    const [api, ati] = validPairs[k % 42];
    probeP[k] = api * 24 + ((k * 7 + 3) % 24);
    probeT[k] = ati * 12 + ((k * 5 + 1) % 12);
  }

  CACHED_FACTOR = {
    validApAt, validPairs,
    pW, pAp, pBp, pMp, pRpsum, pRap,
    tW, tAt, tBt, tSt, tSum, tDiff, tRtsum, tRat,
    t1List, probeP, probeT,
  };
  return CACHED_FACTOR;
}

const SCR_P_AP = new Int32Array(15);
const SCR_T_AT = new Int32Array(6);
const SCR_T_ATBT = new Int32Array(24);
const SCR_CNT_AP = new Int32Array(15);
const SCR_CNT_AT = new Int32Array(6);
const SCR_CNT_BT = new Int32Array(4);

// Exact leakage computation over all 12,096 worlds in O(360 + 72 + 42) ops with zero allocations!
function leakExactFactor(fs, pMask, tMask, p0, t0) {
  SCR_P_AP.fill(0);
  for (let ps = 0; ps < NP; ps++) {
    if ((pMask[ps >>> 5] >>> (ps & 31)) & 1) SCR_P_AP[fs.pAp[ps]]++;
  }
  SCR_T_AT.fill(0);
  SCR_T_ATBT.fill(0);
  for (let ts = 0; ts < NT; ts++) {
    if ((tMask[ts >>> 5] >>> (ts & 31)) & 1) {
      const at = fs.tAt[ts];
      SCR_T_AT[at]++;
      SCR_T_ATBT[at * 4 + (fs.tBt[ts] - 6)]++;
    }
  }

  let tot = 0;
  SCR_CNT_AP.fill(0);
  SCR_CNT_AT.fill(0);
  SCR_CNT_BT.fill(0);

  const vp = fs.validPairs;
  for (let k = 0; k < vp.length; k++) {
    const api = vp[k][0];
    const ati = vp[k][1];
    const pc = SCR_P_AP[api];
    if (!pc) continue;
    const tc = SCR_T_AT[ati];
    if (!tc) continue;
    const prod = pc * tc;
    tot += prod;
    SCR_CNT_AP[api] += prod;
    SCR_CNT_AT[ati] += prod;
    const base = ati * 4;
    SCR_CNT_BT[0] += pc * SCR_T_ATBT[base];
    SCR_CNT_BT[1] += pc * SCR_T_ATBT[base + 1];
    SCR_CNT_BT[2] += pc * SCR_T_ATBT[base + 2];
    SCR_CNT_BT[3] += pc * SCR_T_ATBT[base + 3];
  }

  if (tot === 0) return { lt: [1, 1, 1], lm: [1, 1, 1], tot: 0 };

  const pb = SCR_CNT_BT[fs.tBt[t0] - 6] / tot;
  const pa = SCR_CNT_AT[fs.tAt[t0]] / tot;
  const pp = SCR_CNT_AP[fs.pAp[p0]] / tot;

  let maxBt = SCR_CNT_BT[0];
  if (SCR_CNT_BT[1] > maxBt) maxBt = SCR_CNT_BT[1];
  if (SCR_CNT_BT[2] > maxBt) maxBt = SCR_CNT_BT[2];
  if (SCR_CNT_BT[3] > maxBt) maxBt = SCR_CNT_BT[3];

  let maxAt = 0;
  for (let i = 0; i < 6; i++) if (SCR_CNT_AT[i] > maxAt) maxAt = SCR_CNT_AT[i];
  let maxAp = 0;
  for (let i = 0; i < 15; i++) if (SCR_CNT_AP[i] > maxAp) maxAp = SCR_CNT_AP[i];

  return {
    lt: [pb, pa, pp],
    lm: [maxBt / tot, maxAt / tot, maxAp / tot],
    tot,
  };
}

// ---------------------------------------------------------------------------
// 4. Tier-2 Predicate Universe (Evaluated directly on 4 (ps, ts) worlds)
// ---------------------------------------------------------------------------
let CACHED_T2_SPECS = null;

function buildT2Specs() {
  if (CACHED_T2_SPECS) return CACHED_T2_SPECS;
  const specs = [];
  const add = (fam, op, a, b, c) => specs.push({ fam, op, a, b, c });

  for (let i = 0; i < 10; i++) {
    add('alive_dead', 'alive', i, 0, 0);
    add('alive_dead', 'dead', i, 0, 0);
    const vals = i < 6 ? BASE_PAIR_VALS : BASE_TRI_VALS;
    for (const v of vals) add('exact_val', 'exact', i, v, 0);
  }
  for (let i = 6; i < 10; i++) {
    add('ranked', 'best_tri', i, 0, 0);
    add('ranked', 'second_tri', i, 0, 0);
  }
  for (let i = 0; i < 6; i++) {
    add('ranked', 'best_pair', i, 0, 0);
    add('ranked', 'min_pair', i, 0, 0);
    add('ranked', 'mid_pair', i, 0, 0);
  }
  for (let i = 0; i < 6; i++) {
    add('alive_thresh', 'alive_ge', i, 12, 0);
    add('alive_thresh', 'alive_ge', i, 13, 0);
    add('alive_thresh', 'alive_le', i, 13, 0);
    add('alive_thresh', 'alive_le', i, 12, 0);
  }
  for (let i = 6; i < 10; i++) {
    add('alive_thresh', 'alive_ge', i, 50, 0);
    add('alive_thresh', 'alive_ge', i, 55, 0);
    add('alive_thresh', 'alive_le', i, 55, 0);
    add('alive_thresh', 'alive_le', i, 50, 0);
  }
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) {
      if (i === j) continue;
      add('cmp_alive', 'cmp_alive', i, j, 0);
      add('cmp_margin', 'cmp_by', i, j, 2);
      add('cmp_margin', 'cmp_by', i, j, 3);
      add('cmp_margin', 'cmp_by', i, j, 4);
    }
  }
  for (let i = 6; i < 10; i++) {
    for (let j = 6; j < 10; j++) {
      if (i === j) continue;
      add('cmp_alive', 'cmp_alive', i, j, 0);
      add('cmp_margin', 'cmp_by', i, j, 5);
      add('cmp_margin', 'cmp_by', i, j, 7);
    }
  }
  for (let i = 0; i < 10; i++) {
    for (let j = i + 1; j < 10; j++) {
      add('pair_liveness', 'both_alive', i, j, 0);
      add('pair_liveness', 'both_dead', i, j, 0);
      add('pair_liveness', 'xor_alive', i, j, 0);
    }
  }
  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 6; j++) {
      for (const t of [25, 27, 28]) add('sum_diff_alive', 'sum_ge', i, j, t);
      for (const t of [24, 25, 27]) add('sum_diff_alive', 'sum_le', i, j, t);
      for (const d of [2, 3, 4]) add('sum_diff_alive', 'diff_ge', i, j, d);
      for (const d of [2, 3, 4]) add('sum_diff_alive', 'diff_le', i, j, d);
    }
  }
  for (let i = 6; i < 10; i++) {
    for (let j = i + 1; j < 10; j++) {
      for (const t of [103, 105, 107]) add('sum_diff_alive', 'sum_ge', i, j, t);
      for (const t of [103, 105, 107]) add('sum_diff_alive', 'sum_le', i, j, t);
      for (const d of [5, 7]) add('sum_diff_alive', 'diff_ge', i, j, d);
      for (const d of [5, 7]) add('sum_diff_alive', 'diff_le', i, j, d);
    }
  }
  for (let i = 0; i < 6; i++) {
    for (let j = 6; j < 10; j++) {
      for (const t of [64, 67, 69]) add('cross_sum', 'sum_ge', i, j, t);
      for (const t of [63, 66, 68]) add('cross_sum', 'sum_le', i, j, t);
    }
  }
  for (let r = 0; r < 4; r++) {
    for (const k of [1, 2, 3]) add('resource_stats', 'res_ap', r, k, 0);
    for (const k of [1, 2]) add('resource_stats', 'res_at', r, k, 0);
    for (const i of RES_PAIR_IDX[r]) add('resource_stats', 'res_best_pair', r, i, 0);
    for (const i of RES_TRI_IDX[r]) add('resource_stats', 'res_best_tri', r, i, 0);
    for (const t of [25, 28, 35]) add('resource_stats', 'res_psum_ge', r, t, 0);
    for (const t of [55, 100, 105]) add('resource_stats', 'res_tsum_ge', r, t, 0);
  }
  for (let r1 = 0; r1 < 4; r1++) {
    for (let r2 = 0; r2 < 4; r2++) {
      if (r1 === r2) continue;
      add('resource_cmp', 'res_psum_gt', r1, r2, 0);
      add('resource_cmp', 'res_tsum_gt', r1, r2, 0);
      add('resource_cmp', 'res_all_gt', r1, r2, 0);
    }
  }
  for (const v of BASE_TRI_VALS) add('global_val', 'tri_val_used', v, 0, 0);

  CACHED_T2_SPECS = specs;
  return specs;
}

function evalT2OnPT(fs, spec, ps, ts) {
  const po = ps * 6;
  const to = ts * 4;
  const pro = ps * 4;
  const tro = ts * 4;
  const op = spec.op;
  const a = spec.a;
  const b = spec.b;
  const c = spec.c;
  const pW = fs.pW;
  const tW = fs.tW;

  switch (op) {
    case 'alive': return (a < 6 ? pW[po + a] : tW[to + a - 6]) > 0;
    case 'dead': return (a < 6 ? pW[po + a] : tW[to + a - 6]) === 0;
    case 'exact': return (a < 6 ? pW[po + a] : tW[to + a - 6]) === b;
    case 'best_tri': return fs.tBt[ts] === a;
    case 'second_tri': return fs.tSt[ts] === a;
    case 'best_pair': return fs.pBp[ps] === a;
    case 'min_pair': return fs.pMp[ps] === a;
    case 'mid_pair': { const v = pW[po + a]; return v === 12 || v === 13; }
    case 'alive_ge': { const v = a < 6 ? pW[po + a] : tW[to + a - 6]; return v > 0 && v >= b; }
    case 'alive_le': { const v = a < 6 ? pW[po + a] : tW[to + a - 6]; return v > 0 && v <= b; }
    case 'cmp_alive': {
      const va = a < 6 ? pW[po + a] : tW[to + a - 6];
      const vb = b < 6 ? pW[po + b] : tW[to + b - 6];
      return va > 0 && vb > 0 && va > vb;
    }
    case 'cmp_by': {
      const va = a < 6 ? pW[po + a] : tW[to + a - 6];
      const vb = b < 6 ? pW[po + b] : tW[to + b - 6];
      return va > 0 && vb > 0 && va - vb >= c;
    }
    case 'both_alive':
      return (a < 6 ? pW[po + a] : tW[to + a - 6]) > 0 && (b < 6 ? pW[po + b] : tW[to + b - 6]) > 0;
    case 'both_dead':
      return (a < 6 ? pW[po + a] : tW[to + a - 6]) === 0 && (b < 6 ? pW[po + b] : tW[to + b - 6]) === 0;
    case 'xor_alive':
      return ((a < 6 ? pW[po + a] : tW[to + a - 6]) > 0) !== ((b < 6 ? pW[po + b] : tW[to + b - 6]) > 0);
    case 'sum_ge': {
      const va = a < 6 ? pW[po + a] : tW[to + a - 6];
      const vb = b < 6 ? pW[po + b] : tW[to + b - 6];
      return va > 0 && vb > 0 && va + vb >= c;
    }
    case 'sum_le': {
      const va = a < 6 ? pW[po + a] : tW[to + a - 6];
      const vb = b < 6 ? pW[po + b] : tW[to + b - 6];
      return va > 0 && vb > 0 && va + vb <= c;
    }
    case 'diff_ge': {
      const va = a < 6 ? pW[po + a] : tW[to + a - 6];
      const vb = b < 6 ? pW[po + b] : tW[to + b - 6];
      return va > 0 && vb > 0 && (va > vb ? va - vb : vb - va) >= c;
    }
    case 'diff_le': {
      const va = a < 6 ? pW[po + a] : tW[to + a - 6];
      const vb = b < 6 ? pW[po + b] : tW[to + b - 6];
      return va > 0 && vb > 0 && (va > vb ? va - vb : vb - va) <= c;
    }
    case 'res_ap': return fs.pRap[pro + a] === b;
    case 'res_at': return fs.tRat[tro + a] === b;
    case 'res_best_pair': {
      const pi = RES_PAIR_IDX[a];
      const va = pW[po + b];
      if (va === 0) return false;
      return (pi[0] === b || pW[po + pi[0]] < va) &&
        (pi[1] === b || pW[po + pi[1]] < va) &&
        (pi[2] === b || pW[po + pi[2]] < va);
    }
    case 'res_best_tri': {
      const ti = RES_TRI_IDX[a];
      const va = tW[to + b - 6];
      if (va === 0) return false;
      return (ti[0] === b || tW[to + ti[0] - 6] < va) &&
        (ti[1] === b || tW[to + ti[1] - 6] < va) &&
        (ti[2] === b || tW[to + ti[2] - 6] < va);
    }
    case 'res_psum_ge': return fs.pRpsum[pro + a] >= b;
    case 'res_tsum_ge': return fs.tRtsum[tro + a] >= b;
    case 'res_psum_gt': return fs.pRpsum[pro + a] > fs.pRpsum[pro + b];
    case 'res_tsum_gt': return fs.tRtsum[tro + a] > fs.tRtsum[tro + b];
    case 'res_all_gt': return (fs.pRpsum[pro + a] + fs.tRtsum[tro + a]) > (fs.pRpsum[pro + b] + fs.tRtsum[tro + b]);
    case 'tri_val_used':
      return tW[to] === a || tW[to + 1] === a || tW[to + 2] === a || tW[to + 3] === a;
    default:
      return false;
  }
}

function evalScaledT2(scaledW, spec, scaledParam) {
  const { op, a, b } = spec;
  const rSum = (r, isTri) => {
    const idxs = isTri ? RES_TRI_IDX[r] : RES_PAIR_IDX[r];
    return scaledW[idxs[0]] + scaledW[idxs[1]] + scaledW[idxs[2]];
  };
  switch (op) {
    case 'alive': return scaledW[a] > 0;
    case 'dead': return scaledW[a] === 0;
    case 'exact': return scaledW[a] === scaledParam;
    case 'best_tri': {
      let mx = 0, bi = 6;
      for (let i = 6; i < 10; i++) if (scaledW[i] > mx) { mx = scaledW[i]; bi = i; }
      return bi === a;
    }
    case 'second_tri': {
      let mn = 1e9, si = -1;
      for (let i = 6; i < 10; i++) if (scaledW[i] > 0 && scaledW[i] < mn) { mn = scaledW[i]; si = i; }
      return si === a;
    }
    case 'best_pair': {
      let mx = 0, bi = 0;
      for (let i = 0; i < 6; i++) if (scaledW[i] > mx) { mx = scaledW[i]; bi = i; }
      return bi === a;
    }
    case 'min_pair': {
      let mn = 1e9, mi = -1;
      for (let i = 0; i < 6; i++) if (scaledW[i] > 0 && scaledW[i] < mn) { mn = scaledW[i]; mi = i; }
      return mi === a;
    }
    case 'mid_pair': {
      const v = scaledW[a];
      return v > 0 && (v === scaledParam[0] || v === scaledParam[1]);
    }
    case 'alive_ge': return scaledW[a] > 0 && scaledW[a] >= scaledParam;
    case 'alive_le': return scaledW[a] > 0 && scaledW[a] <= scaledParam;
    case 'cmp_alive': return scaledW[a] > 0 && scaledW[b] > 0 && scaledW[a] > scaledW[b];
    case 'cmp_by': return scaledW[a] > 0 && scaledW[b] > 0 && scaledW[a] - scaledW[b] >= scaledParam;
    case 'both_alive': return scaledW[a] > 0 && scaledW[b] > 0;
    case 'both_dead': return scaledW[a] === 0 && scaledW[b] === 0;
    case 'xor_alive': return (scaledW[a] > 0) !== (scaledW[b] > 0);
    case 'sum_ge': return scaledW[a] > 0 && scaledW[b] > 0 && scaledW[a] + scaledW[b] >= scaledParam;
    case 'sum_le': return scaledW[a] > 0 && scaledW[b] > 0 && scaledW[a] + scaledW[b] <= scaledParam;
    case 'diff_ge': return scaledW[a] > 0 && scaledW[b] > 0 && Math.abs(scaledW[a] - scaledW[b]) >= scaledParam;
    case 'diff_le': return scaledW[a] > 0 && scaledW[b] > 0 && Math.abs(scaledW[a] - scaledW[b]) <= scaledParam;
    case 'res_ap': {
      const pi = RES_PAIR_IDX[a];
      return ((scaledW[pi[0]] > 0 ? 1 : 0) + (scaledW[pi[1]] > 0 ? 1 : 0) + (scaledW[pi[2]] > 0 ? 1 : 0)) === b;
    }
    case 'res_at': {
      const ti = RES_TRI_IDX[a];
      return ((scaledW[ti[0]] > 0 ? 1 : 0) + (scaledW[ti[1]] > 0 ? 1 : 0) + (scaledW[ti[2]] > 0 ? 1 : 0)) === b;
    }
    case 'res_best_pair': {
      const pi = RES_PAIR_IDX[a];
      const va = scaledW[b];
      return va > 0 && pi.every((k) => k === b || scaledW[k] < va);
    }
    case 'res_best_tri': {
      const ti = RES_TRI_IDX[a];
      const va = scaledW[b];
      return va > 0 && ti.every((k) => k === b || scaledW[k] < va);
    }
    case 'res_psum_ge': return rSum(a, false) >= scaledParam;
    case 'res_tsum_ge': return rSum(a, true) >= scaledParam;
    case 'res_psum_gt': return rSum(a, false) > rSum(b, false);
    case 'res_tsum_gt': return rSum(a, true) > rSum(b, true);
    case 'res_all_gt': return (rSum(a, false) + rSum(a, true)) > (rSum(b, false) + rSum(b, true));
    case 'tri_val_used':
      return scaledW[6] === scaledParam || scaledW[7] === scaledParam || scaledW[8] === scaledParam || scaledW[9] === scaledParam;
    default:
      return false;
  }
}

function scalePTValues(fs, ps, ts, poolCfg) {
  const po = ps * 6;
  const to = ts * 4;
  const out = new Int32Array(10);
  const pMap = { 16: poolCfg.pairValues[0], 12: poolCfg.pairValues[1], 13: poolCfg.pairValues[2], 11: poolCfg.pairValues[3] };
  const tMap = { 50: poolCfg.tripleValues[0], 48: poolCfg.tripleValues[1], 57: poolCfg.tripleValues[2], 55: poolCfg.tripleValues[3] };
  for (let i = 0; i < 6; i++) {
    const v = fs.pW[po + i];
    out[i] = v > 0 ? pMap[v] : 0;
  }
  for (let i = 0; i < 4; i++) {
    const v = fs.tW[to + i];
    out[6 + i] = v > 0 ? tMap[v] : 0;
  }
  return out;
}

function scaleBaseParam(spec, poolCfg) {
  const pMap = { 16: poolCfg.pairValues[0], 12: poolCfg.pairValues[1], 13: poolCfg.pairValues[2], 11: poolCfg.pairValues[3] };
  const tMap = { 50: poolCfg.tripleValues[0], 48: poolCfg.tripleValues[1], 57: poolCfg.tripleValues[2], 55: poolCfg.tripleValues[3] };
  const { op, a, b, c } = spec;
  if (op === 'exact' || op === 'alive_ge' || op === 'alive_le') return a < 6 ? pMap[b] : tMap[b];
  if (op === 'mid_pair') return [poolCfg.pairValues[1], poolCfg.pairValues[2]];
  if (op === 'tri_val_used') return tMap[a];
  if (op === 'cmp_by' || op === 'diff_ge' || op === 'diff_le') return Math.round(c * (a < 6 ? poolCfg.mp : poolCfg.mt));
  if (op === 'sum_ge' || op === 'sum_le') {
    if (a < 6 && b < 6) return Math.round(c * poolCfg.mp);
    if (a >= 6 && b >= 6) return Math.round(c * poolCfg.mt);
    return Math.round(13 * poolCfg.mp + (c - 13) * poolCfg.mt);
  }
  if (op === 'res_psum_ge') return Math.round(b * poolCfg.mp);
  if (op === 'res_tsum_ge') return Math.round(b * poolCfg.mt);
  return 0;
}

// ---------------------------------------------------------------------------
// 5. Chinese Clue Renderers (Tier-1, Tier-2, R1-R7 Table Info)
// ---------------------------------------------------------------------------
function comboZh(idx) { return [...SETS[idx]].map((ch) => RES_ZH[ch]).join('+'); }
function resZh(rIdx) { return RES_ZH[RESOURCES[rIdx]]; }

function renderT1Clue(desc, poolCfg) {
  const [op, a, b] = desc;
  const tv = poolCfg.tripleValues;
  switch (op) {
    case 'bt_has': return `本场分数最高的三资源主奖池包含「${resZh(a)}」`;
    case 'st_has': return `本场次高分的三资源主奖池包含「${resZh(a)}」`;
    case 'bp_has': return `本场分数最高的双资源主奖池包含「${resZh(a)}」`;
    case 'mp_has': return `本场分数最低的存活双资源主奖池包含「${resZh(a)}」`;
    case 'top2p_has': return `「${resZh(a)}」出现在本场前两高的双资源主奖池之一`;
    case 'bot2p_has': return `「${resZh(a)}」出现在本场后两低的存活双资源主奖池之一`;
    case 'trsum_gt': return `本场两个存活三资源主奖池的分数之和大于 ${Math.round(a * poolCfg.mt)} 分`;
    case 'trsum_lt': return `本场两个存活三资源主奖池的分数之和小于 ${Math.round(a * poolCfg.mt)} 分`;
    case 'trdiff_gt': return `本场两个存活三资源主奖池的分差大于 ${Math.round(a * poolCfg.mt)} 分`;
    case 'trdiff_lt': return `本场两个存活三资源主奖池的分差小于 ${Math.round(a * poolCfg.mt)} 分`;
    case 'trmax_ge': return `本场最高三资源主奖池达到 ${tv[2]} 分`;
    case 'trmax_lt': return `本场最高三资源主奖池低于 ${tv[2]} 分`;
    case 'trmin_le': return `本场较低的存活三资源主奖池为 ${tv[1]} 分`;
    case 'trmin_gt': return `本场较低的存活三资源主奖池高于 ${tv[1]} 分`;
    case 'cmp_alive_pair': return `双资源组合「${comboZh(a)}」与「${comboZh(b)}」均有主奖池，且前者分数高于后者`;
    case 'res_psum_gt': return `包含「${resZh(a)}」的存活双资源主奖池总分高于「${resZh(b)}」`;
    default: return '';
  }
}

function renderT2Clue(spec, scaledParam) {
  const { op, a, b } = spec;
  switch (op) {
    case 'alive': return `组合「${comboZh(a)}」本场拥有正式主奖池`;
    case 'dead': return `组合「${comboZh(a)}」本场没有正式主奖池`;
    case 'exact': return `组合「${comboZh(a)}」本场的正式主奖池恰好为 ${scaledParam} 分`;
    case 'best_tri': return `「${comboZh(a)}」是本场分数最高的三资源主奖池`;
    case 'second_tri': return `「${comboZh(a)}」是本场次高分的三资源主奖池`;
    case 'best_pair': return `「${comboZh(a)}」是本场分数最高的双资源主奖池`;
    case 'min_pair': return `「${comboZh(a)}」是本场分数最低的存活双资源主奖池`;
    case 'mid_pair': return `双资源组合「${comboZh(a)}」拥有主奖池，且分数处于中间两档（非最高也非最低）`;
    case 'alive_ge': return `组合「${comboZh(a)}」拥有主奖池且分数不少于 ${scaledParam} 分`;
    case 'alive_le': return `组合「${comboZh(a)}」拥有主奖池且分数不超过 ${scaledParam} 分`;
    case 'cmp_alive': return `组合「${comboZh(a)}」与「${comboZh(b)}」均有主奖池，且前者分数高于后者`;
    case 'cmp_by': return `组合「${comboZh(a)}」与「${comboZh(b)}」均有主奖池，且前者至少比后者高 ${scaledParam} 分`;
    case 'both_alive': return `组合「${comboZh(a)}」与「${comboZh(b)}」本场均拥有主奖池`;
    case 'both_dead': return `组合「${comboZh(a)}」与「${comboZh(b)}」本场均没有主奖池`;
    case 'xor_alive': return `组合「${comboZh(a)}」与「${comboZh(b)}」本场恰好只有一个拥有主奖池`;
    case 'sum_ge': return `组合「${comboZh(a)}」与「${comboZh(b)}」均有主奖池，且两者分数之和不少于 ${scaledParam} 分`;
    case 'sum_le': return `组合「${comboZh(a)}」与「${comboZh(b)}」均有主奖池，且两者分数之和不超过 ${scaledParam} 分`;
    case 'diff_ge': return `组合「${comboZh(a)}」与「${comboZh(b)}」均有主奖池，且两者分差不少于 ${scaledParam} 分`;
    case 'diff_le': return `组合「${comboZh(a)}」与「${comboZh(b)}」均有主奖池，且两者分差不超过 ${scaledParam} 分`;
    case 'res_ap': return `包含「${resZh(a)}」的双资源组合本场恰好有 ${b} 个拥有主奖池`;
    case 'res_at': return `包含「${resZh(a)}」的三资源组合本场恰好有 ${b} 个拥有主奖池`;
    case 'res_best_pair': return `在所有包含「${resZh(a)}」的双资源组合中，「${comboZh(b)}」主奖池分数最高`;
    case 'res_best_tri': return `在所有包含「${resZh(a)}」的三资源组合中，「${comboZh(b)}」主奖池分数最高`;
    case 'res_psum_ge': return `包含「${resZh(a)}」的存活双资源主奖池总分不少于 ${scaledParam} 分`;
    case 'res_tsum_ge': return `包含「${resZh(a)}」的存活三资源主奖池总分不少于 ${scaledParam} 分`;
    case 'res_psum_gt': return `包含「${resZh(a)}」的存活双资源主奖池总分高于「${resZh(b)}」`;
    case 'res_tsum_gt': return `包含「${resZh(a)}」的存活三资源主奖池总分高于「${resZh(b)}」`;
    case 'res_all_gt': return `包含「${resZh(a)}」的所有存活主奖池总分高于「${resZh(b)}」`;
    case 'tri_val_used': return `本场存活的三资源主奖池中包含 ${scaledParam} 分这一档位`;
    default: return '';
  }
}

function buildTableInfoClues(normRoster, rng) {
  const n = normRoster.length;
  const resNames = ['礼物', '星星', '糖果', '贺卡'];
  const cnt = { 礼物: 0, 星星: 0, 糖果: 0, 贺卡: 0 };
  const wcnt = { 礼物: 0, 星星: 0, 糖果: 0, 贺卡: 0 };
  const rw = {};
  for (const r of resNames) rw[r] = { 礼物: 0, 星星: 0, 糖果: 0, 贺卡: 0 };
  let evenNo = 0, oddNo = 0;

  for (const p of normRoster) {
    if (cnt[p.resource] !== undefined) cnt[p.resource]++;
    if (wcnt[p.wish] !== undefined) wcnt[p.wish]++;
    if (rw[p.resource] && rw[p.resource][p.wish] !== undefined) rw[p.resource][p.wish]++;
    if (p.player_no % 2 === 0) evenNo++;
    else oddNo++;
  }

  const pool = [];
  for (const r of resNames) {
    pool.push({
      rule: 'R1',
      clue: `场上资讯：本场共有 ${cnt[r]} 位玩家持有「${r}」资源`,
      predicate: { rule: 'R1', resource: r, count: cnt[r] },
    });
  }
  for (const r of resNames) {
    pool.push({
      rule: 'R2',
      clue: `场上资讯：本场共有 ${wcnt[r]} 位玩家的秘密愿望目标是「${r}」`,
      predicate: { rule: 'R2', wish: r, count: wcnt[r] },
    });
  }
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const r1 = resNames[i], r2 = resNames[j];
      pool.push({
        rule: 'R3',
        clue: `场上资讯：本场持有「${r1}」或「${r2}」的玩家合计 ${cnt[r1] + cnt[r2]} 人`,
        predicate: { rule: 'R3', resources: [r1, r2], count: cnt[r1] + cnt[r2] },
      });
      pool.push({
        rule: 'R4',
        clue: `场上资讯：本场秘密愿望为「${r1}」或「${r2}」的玩家合计 ${wcnt[r1] + wcnt[r2]} 人`,
        predicate: { rule: 'R4', wishes: [r1, r2], count: wcnt[r1] + wcnt[r2] },
      });
    }
  }
  for (const r of resNames) {
    const diff = cnt[r] - wcnt[r];
    const desc = diff > 0 ? `多 ${diff} 人` : diff < 0 ? `少 ${-diff} 人` : '人数相同';
    pool.push({
      rule: 'R5',
      clue: `场上资讯：本场持有「${r}」的玩家比愿望为「${r}」的玩家${desc}`,
      predicate: { rule: 'R5', resource: r, diff },
    });
  }
  for (const r1 of resNames) {
    for (const r2 of resNames) {
      if (r1 === r2) continue;
      pool.push({
        rule: 'R6',
        clue: `场上资讯：本场持有「${r1}」的玩家中，有 ${rw[r1][r2]} 人的秘密愿望是「${r2}」`,
        predicate: { rule: 'R6', resource: r1, wish: r2, count: rw[r1][r2] },
      });
    }
  }
  const cap = allianceCap(n);
  const resVals = Object.values(cnt);
  const wishVals = Object.values(wcnt);
  pool.push({
    rule: 'R7',
    clue: `场上资讯：本场共 ${n} 位玩家入场，单个联盟人数上限为 ${cap} 人`,
    predicate: { rule: 'R7', kind: 'cap', n, cap },
  });
  pool.push({
    rule: 'R7',
    clue: `场上资讯：本场最多的一类资源有 ${Math.max(...resVals)} 人持有，最少的一类有 ${Math.min(...resVals)} 人持有`,
    predicate: { rule: 'R7', kind: 'res_spread', max: Math.max(...resVals), min: Math.min(...resVals) },
  });
  pool.push({
    rule: 'R7',
    clue: `场上资讯：本场最热门的秘密愿望目标共有 ${Math.max(...wishVals)} 人选择`,
    predicate: { rule: 'R7', kind: 'wish_max', max: Math.max(...wishVals) },
  });
  pool.push({
    rule: 'R7',
    clue: `场上资讯：本场玩家编号中，奇数编号 ${oddNo} 人，偶数编号 ${evenNo} 人`,
    predicate: { rule: 'R7', kind: 'parity', odd: oddNo, even: evenNo },
  });

  rng.shuffle(pool);
  return pool;
}

// ---------------------------------------------------------------------------
// 6. Tier-1 Selection, 2x2-Entangled Decoy Search & Tier-2 Library Builder
// ---------------------------------------------------------------------------
function selectTier1Factor(fs, p0, t0, kTarget, rng, caps = [0.35, 0.30, 0.30], tries = 5, minM1 = 50) {
  const cands = [];
  for (let i = 0; i < fs.t1List.length; i++) {
    const item = fs.t1List[i];
    const ok = item.kind === 'P'
      ? ((item.mask[p0 >>> 5] >>> (p0 & 31)) & 1) !== 0
      : ((item.mask[t0 >>> 5] >>> (t0 & 31)) & 1) !== 0;
    if (ok) cands.push(i);
  }

  const tmpP = new Uint32Array(P_WORDS);
  const tmpT = new Uint32Array(T_WORDS);
  let best = null;

  for (let tr = 0; tr < tries; tr++) {
    rng.shuffle(cands);
    const curP = new Uint32Array(P_WORDS).fill(0xffffffff);
    const curT = new Uint32Array(T_WORDS).fill(0xffffffff);
    let curAudit = leakExactFactor(fs, curP, curT, p0, t0);
    const sel = [];
    const usedFams = Object.create(null);

    for (let ci = 0; ci < cands.length; ci++) {
      if (sel.length >= kTarget) break;
      const idx = cands[ci];
      const item = fs.t1List[idx];
      const fam = item.fam;
      if (
        (fam === 'trsum_gt' || fam === 'trsum_lt' || fam === 'trdiff_gt' ||
          fam === 'trdiff_lt' || fam === 'trmax' || fam === 'trmin' || fam === 'cmp_alive_pair') &&
        (usedFams[fam] || 0) >= 1
      ) {
        continue;
      }

      if (item.kind === 'P') {
        for (let w = 0; w < P_WORDS; w++) tmpP[w] = curP[w] & item.mask[w];
        for (let w = 0; w < T_WORDS; w++) tmpT[w] = curT[w];
      } else {
        for (let w = 0; w < P_WORDS; w++) tmpP[w] = curP[w];
        for (let w = 0; w < T_WORDS; w++) tmpT[w] = curT[w] & item.mask[w];
      }

      const nextAudit = leakExactFactor(fs, tmpP, tmpT, p0, t0);
      if (nextAudit.tot === curAudit.tot) continue; // logically redundant over valid (3,3,4,4) worlds!
      if (
        Math.max(nextAudit.lt[0], nextAudit.lm[0]) <= caps[0] + 1e-9 &&
        Math.max(nextAudit.lt[1], nextAudit.lm[1]) <= caps[1] + 1e-9 &&
        Math.max(nextAudit.lt[2], nextAudit.lm[2]) <= caps[2] + 1e-9
      ) {
        sel.push(idx);
        curP.set(tmpP);
        curT.set(tmpT);
        curAudit = nextAudit;
        usedFams[fam] = (usedFams[fam] || 0) + 1;
      }
    }

    const okMin = curAudit.tot >= minM1 ? 1 : 0;
    if (
      !best ||
      sel.length > best.sel.length ||
      (sel.length === best.sel.length && okMin > best.okMin) ||
      (sel.length === best.sel.length && okMin === best.okMin && curAudit.tot > best.audit.tot)
    ) {
      best = { sel, pMask: curP, tMask: curT, audit: curAudit, okMin };
    }
    if (sel.length === kTarget && okMin) break;
  }
  return best;
}

function selectEntangledDecoysFactor(fs, p0, t0, pMask, tMask, rng, tries = 18) {
  const ap0 = fs.pAp[p0];
  const bp0 = fs.pBp[p0];
  const at0 = fs.tAt[t0];
  const bt0 = fs.tBt[t0];

  const m1Ps = [];
  for (let ps = 0; ps < NP; ps++) {
    if ((pMask[ps >>> 5] >>> (ps & 31)) & 1) m1Ps.push(ps);
  }
  const m1Ts = [];
  for (let ts = 0; ts < NT; ts++) {
    if ((tMask[ts >>> 5] >>> (ts & 31)) & 1) m1Ts.push(ts);
  }
  if (m1Ps.length < 2 || m1Ts.length < 2) return null;

  // Candidate T0b (different best_tri from t0, prefer same at0)
  const candT0bSame = [];
  const candT0bAny = [];
  for (let i = 0; i < m1Ts.length; i++) {
    const ts = m1Ts[i];
    if (fs.tBt[ts] === bt0) continue;
    candT0bAny.push(ts);
    if (fs.tAt[ts] === at0) candT0bSame.push(ts);
  }
  const candT0b = candT0bSame.length ? candT0bSame : candT0bAny;

  // Candidate T1a (must pair validly with p0, different best_tri from t0)
  const candT1a = [];
  for (let i = 0; i < m1Ts.length; i++) {
    const ts = m1Ts[i];
    if (fs.tBt[ts] !== bt0 && fs.validApAt[ap0 * 6 + fs.tAt[ts]]) candT1a.push(ts);
  }
  if (!candT0b.length || !candT1a.length) return null;

  const specs = buildT2Specs();
  let best = null;

  for (let tr = 0; tr < tries; tr++) {
    const t0b = rng.choice(candT0b);
    const bt1 = fs.tBt[t0b];
    const at0b = fs.tAt[t0b];

    const prefT1a = candT1a.filter((ts) => fs.tBt[ts] !== bt1 && ts !== t0b);
    const t1a = rng.choice(prefT1a.length ? prefT1a : candT1a);
    const at1a = fs.tAt[t1a];
    const bt2 = fs.tBt[t1a];

    const candT1bSame = [];
    const candT1bAny = [];
    for (let i = 0; i < m1Ts.length; i++) {
      const ts = m1Ts[i];
      const btx = fs.tBt[ts];
      if (btx === bt0 || btx === bt2) continue;
      if (ts !== t0b) candT1bAny.push(ts);
      if (fs.tAt[ts] === at1a) candT1bSame.push(ts);
    }
    const candT1b = candT1bSame.length ? candT1bSame : candT1bAny;
    if (!candT1b.length) continue;
    const t1b = rng.choice(candT1b);
    const at1b = fs.tAt[t1b];

    const candP1Pref = [];
    const candP1Any = [];
    for (let i = 0; i < m1Ps.length; i++) {
      const ps = m1Ps[i];
      const ap = fs.pAp[ps];
      if (ap === ap0) continue;
      if (!fs.validApAt[ap * 6 + at0b] || !fs.validApAt[ap * 6 + at1b]) continue;
      if (fs.pBp[ps] !== bp0) candP1Pref.push(ps);
      candP1Any.push(ps);
    }
    const candP1 = candP1Pref.length ? candP1Pref : candP1Any;
    if (!candP1.length) continue;
    const p1 = rng.choice(candP1);

    // 4 worlds: W0=(p0,t0), W1=(p1,t0b), W2=(p0,t1a), W3=(p1,t1b)
    if (fs.tBt[t0b] === bt0 || fs.tBt[t1a] === bt0 || fs.tBt[t1b] === bt0) continue;

    let c1100 = 0, c0011 = 0, c1010 = 0, c0101 = 0, c1001 = 0, c0110 = 0;
    for (let s = 0; s < specs.length; s++) {
      const sp = specs[s];
      const sig =
        (evalT2OnPT(fs, sp, p0, t0) ? 8 : 0) |
        (evalT2OnPT(fs, sp, p1, t0b) ? 4 : 0) |
        (evalT2OnPT(fs, sp, p0, t1a) ? 2 : 0) |
        (evalT2OnPT(fs, sp, p1, t1b) ? 1 : 0);
      if (sig === 12) c1100++;
      else if (sig === 3) c0011++;
      else if (sig === 10) c1010++;
      else if (sig === 5) c0101++;
      else if (sig === 9) c1001++;
      else if (sig === 6) c0110++;
    }
    const a1 = 2 * Math.min(c1100, c0011);
    const a2 = 2 * Math.min(c1010, c0101);
    const a3 = 2 * Math.min(c1001, c0110);
    const cap = a1 + a2 + a3;
    const score = (a3 >= 8 ? 1000000 : 0) + Math.min(a1, a2) * 1000 + cap;
    if (!best || score > best.score) {
      best = { score, cap, worlds4: [[p0, t0], [p1, t0b], [p0, t1a], [p1, t1b]] };
    }
    if (a3 >= 16 && cap >= 240) break;
  }
  return best ? best.worlds4 : null;
}

function canonicalAxisKeyPT(fs, spec) {
  let lo = 0, hi = 0;
  const pp = fs.probeP;
  const pt = fs.probeT;
  for (let i = 0; i < 32; i++) {
    if (evalT2OnPT(fs, spec, pp[i], pt[i])) lo |= 1 << i;
  }
  for (let i = 0; i < 32; i++) {
    if (evalT2OnPT(fs, spec, pp[32 + i], pt[32 + i])) hi |= 1 << i;
  }
  const uLo = lo >>> 0, uHi = hi >>> 0;
  const invLo = (~lo) >>> 0, invHi = (~hi) >>> 0;
  if (uHi < invHi || (uHi === invHi && uLo < invLo)) {
    return `${uHi.toString(16)}:${uLo.toString(16)}`;
  }
  return `${invHi.toString(16)}:${invLo.toString(16)}`;
}

function pairBalancedNoNeg(tList, fList, rng) {
  const tByAx = new Map();
  const fByAx = new Map();
  rng.shuffle(tList);
  rng.shuffle(fList);
  for (const item of tList) if (!tByAx.has(item.axisKey)) tByAx.set(item.axisKey, item);
  for (const item of fList) if (!fByAx.has(item.axisKey)) fByAx.set(item.axisKey, item);

  const shared = [], onlyT = [], onlyF = [];
  for (const [ax, item] of tByAx) {
    if (fByAx.has(ax)) shared.push(ax);
    else onlyT.push(item);
  }
  for (const [ax, item] of fByAx) {
    if (!tByAx.has(ax)) onlyF.push(item);
  }
  rng.shuffle(shared);
  rng.shuffle(onlyT);
  rng.shuffle(onlyF);
  for (const ax of shared) {
    if (onlyT.length <= onlyF.length) onlyT.push(tByAx.get(ax));
    else onlyF.push(fByAx.get(ax));
  }
  const h = Math.min(onlyT.length, onlyF.length);
  return [onlyT.slice(0, h), onlyF.slice(0, h)];
}

function buildTier2Library(fs, worlds4, poolCfg, targetCount, rng) {
  const specs = buildT2Specs();
  const scaled4 = worlds4.map(([ps, ts]) => scalePTValues(fs, ps, ts, poolCfg));
  const buckets = { 12: [], 3: [], 10: [], 5: [], 9: [], 6: [] };

  for (let s = 0; s < specs.length; s++) {
    const sp = specs[s];
    const sig =
      (evalT2OnPT(fs, sp, worlds4[0][0], worlds4[0][1]) ? 8 : 0) |
      (evalT2OnPT(fs, sp, worlds4[1][0], worlds4[1][1]) ? 4 : 0) |
      (evalT2OnPT(fs, sp, worlds4[2][0], worlds4[2][1]) ? 2 : 0) |
      (evalT2OnPT(fs, sp, worlds4[3][0], worlds4[3][1]) ? 1 : 0);
    if (!buckets[sig]) continue;

    const scaledParam = scaleBaseParam(sp, poolCfg);
    const scaledSig =
      (evalScaledT2(scaled4[0], sp, scaledParam) ? 8 : 0) |
      (evalScaledT2(scaled4[1], sp, scaledParam) ? 4 : 0) |
      (evalScaledT2(scaled4[2], sp, scaledParam) ? 2 : 0) |
      (evalScaledT2(scaled4[3], sp, scaledParam) ? 1 : 0);
    if (scaledSig !== sig) continue;

    buckets[sig].push({
      spec: sp,
      sig,
      scaledParam,
      axisKey: canonicalAxisKeyPT(fs, sp),
      factKey: `${sp.op}:${sp.a}:${sp.b}:${sp.c}`,
    });
  }

  const [t1, f1] = pairBalancedNoNeg(buckets[12], buckets[3], rng);
  const [t2, f2] = pairBalancedNoNeg(buckets[10], buckets[5], rng);
  const [t3, f3] = pairBalancedNoNeg(buckets[9], buckets[6], rng);

  const usedAxes = new Set();
  const cleanPair = (ta, fa) => {
    const nt = [], nf = [];
    for (let i = 0; i < ta.length; i++) {
      if (!usedAxes.has(ta[i].axisKey) && !usedAxes.has(fa[i].axisKey) && ta[i].axisKey !== fa[i].axisKey) {
        usedAxes.add(ta[i].axisKey);
        usedAxes.add(fa[i].axisKey);
        nt.push(ta[i]);
        nf.push(fa[i]);
      }
    }
    return [nt, nf];
  };
  const [c1t, c1f] = cleanPair(t1, f1);
  const [c2t, c2f] = cleanPair(t2, f2);
  const [c3t, c3f] = cleanPair(t3, f3);

  const half = targetCount >> 1;
  let h3 = Math.min(c3t.length, Math.max(8, Math.floor(half / 5)));
  let h1 = Math.min(Math.floor((half - h3) / 2), c1t.length);
  let h2 = Math.min(half - h3 - h1, c2t.length);
  h1 = Math.min(half - h3 - h2, c1t.length);
  if (h1 + h2 + h3 < half) h3 = Math.min(c3t.length, half - h1 - h2);

  if (h1 + h2 + h3 < half || h3 < 4) return null;

  const chosen = [
    ...c1t.slice(0, h1), ...c1f.slice(0, h1),
    ...c2t.slice(0, h2), ...c2f.slice(0, h2),
    ...c3t.slice(0, h3), ...c3f.slice(0, h3),
  ];
  rng.shuffle(chosen);

  return chosen.map((item, idx) => ({
    num: idx + 1,
    clue: renderT2Clue(item.spec, item.scaledParam),
    truth: (item.sig & 8) !== 0,
    fact_key: item.factKey,
    predicate: {
      fam: item.spec.fam,
      op: item.spec.op,
      a: item.spec.a,
      b: item.spec.b,
      c: item.spec.c,
      scaled_param: item.scaledParam,
    },
    decoy_mask: item.sig,
  }));
}

// ---------------------------------------------------------------------------
// 7. Main Entrypoint: generateV3Attempt({ roster, seed, variant, checks })
// ---------------------------------------------------------------------------
export function generateV3Attempt({ roster, seed, variant = 'C15', checks = 3 }) {
  const t0 = performance.now();
  const normRoster = normalizeRoster(roster || []);
  const n = normRoster.length;
  const seedHex = typeof seed === 'string' && /^[a-f0-9]{16,64}$/i.test(seed)
    ? seed.toLowerCase()
    : sha256Hex(String(seed ?? `${Date.now()}:${Math.random()}`));
  const cleanVariant = variant === 'A' ? 'A' : 'C15';
  const cleanChecks = Math.max(1, Math.min(5, Math.trunc(Number(checks) || 3)));

  if (n < 10 || n > 40) {
    return {
      passed: false,
      retryable: false,
      seed: seedHex,
      audit: {
        passed: false,
        cpu_ms: +(performance.now() - t0).toFixed(2),
        reasons: [`人数 ${n} 超出允许范围 (10..40)`],
      },
      snapshot: null,
    };
  }

  const fs = getFactorSpace();
  const rng = createRng(seedHex);
  const poolCfg = computePools(n, cleanVariant);
  const targetT2 = recommendedTier2Count(n);
  const kT1 = Math.min(8, n);
  const rosterHash = computeRosterHash(normRoster);

  // 1. Sample true world uniformly from 12,096 (3,3,4,4) balanced worlds
  const [api0, ati0] = fs.validPairs[rng.int(fs.validPairs.length)];
  const p0 = api0 * 24 + rng.int(24);
  const t0State = ati0 * 12 + rng.int(12);

  // 2. Build Tier-1 pool hints with strict true-world & MAP caps (0.35 / 0.30 / 0.30)
  const t1Res = selectTier1Factor(fs, p0, t0State, kT1, rng, [0.35, 0.30, 0.30], 5, 50);
  const reasons = [];
  if (!t1Res || t1Res.sel.length < kT1) {
    reasons.push(`Tier-1 仅生成 ${t1Res ? t1Res.sel.length : 0}/${kT1} 条无冗余线索`);
  }
  const lt = t1Res ? t1Res.audit.lt : [1, 1, 1];
  const lm = t1Res ? t1Res.audit.lm : [1, 1, 1];
  if (Math.max(lt[0], lm[0]) > 0.35 + 1e-9) reasons.push(`best_tri 泄露率超标 (${Math.max(lt[0], lm[0]).toFixed(3)})`);
  if (Math.max(lt[1], lm[1]) > 0.30 + 1e-9) reasons.push(`alive_triples 泄露率超标 (${Math.max(lt[1], lm[1]).toFixed(3)})`);
  if (Math.max(lt[2], lm[2]) > 0.30 + 1e-9) reasons.push(`alive_pairs 泄露率超标 (${Math.max(lt[2], lm[2]).toFixed(3)})`);

  // 3. Select 2x2-Entangled decoy worlds inside M1 & build Tier-2 library
  let worlds4 = null;
  let tier2Clues = null;
  if (reasons.length === 0) {
    worlds4 = selectEntangledDecoysFactor(fs, p0, t0State, t1Res.pMask, t1Res.tMask, rng, 12);
    if (!worlds4) {
      reasons.push('未能在 M1 内找到满足 2x2-Entangled 约束的诱饵世界组');
    } else {
      tier2Clues = buildTier2Library(fs, worlds4, poolCfg, targetT2, rng);
      if (!tier2Clues || tier2Clues.length !== targetT2) {
        reasons.push(`Tier-2 严格对称去重题库不足目标 ${targetT2} 条`);
      }
    }
  }

  if (reasons.length > 0) {
    return {
      passed: false,
      retryable: true,
      seed: seedHex,
      audit: {
        passed: false,
        cpu_ms: +(performance.now() - t0).toFixed(2),
        m1_size: t1Res ? t1Res.audit.tot : 0,
        best_triple_acc: +lt[0].toFixed(4),
        alive_triple_acc: +lt[1].toFixed(4),
        alive_pair_acc: +lt[2].toFixed(4),
        best_triple_map: +lm[0].toFixed(4),
        alive_triple_map: +lm[1].toFixed(4),
        alive_pair_map: +lm[2].toFixed(4),
        reasons,
      },
      snapshot: null,
    };
  }

  // 4. Construct pools (all 10 combos) & active_combos
  const scaledW0 = scalePTValues(fs, p0, t0State, poolCfg);
  const pools = [];
  const activeCombos = [];
  let pIdx = 0, tIdx = 0;
  for (let i = 0; i < 10; i++) {
    const isPair = i < 6;
    const key = SETS[i];
    const resources = [...key].map((ch) => RES_ZH[ch]);
    const alive = scaledW0[i] > 0;
    const consolation = !alive && cleanVariant === 'C15';
    const points = alive
      ? scaledW0[i]
      : consolation
        ? (isPair ? poolCfg.consolationPair : poolCfg.consolationTriple)
        : 0;
    const id = isPair ? `P${++pIdx}` : `T${++tIdx}`;
    const entry = { id, key, resources, kind: isPair ? 'pair' : 'triple', points, alive, consolation };
    pools.push(entry);
    if (alive) activeCombos.push(entry);
  }

  const resDegrees = { 礼物: 0, 星星: 0, 糖果: 0, 贺卡: 0 };
  for (const c of activeCombos) for (const r of c.resources) resDegrees[r]++;

  // 5. Build Tier-1 clues (K_t1 pool_hint + (N - K_t1) table_info)
  const poolHintItems = t1Res.sel.map((t1Idx) => {
    const { fam, desc } = fs.t1List[t1Idx];
    return { category: 'pool_hint', clue: renderT1Clue(desc, poolCfg), predicate: { fam, desc } };
  });
  const tableInfoItems = buildTableInfoClues(normRoster, rng)
    .slice(0, Math.max(0, n - kT1))
    .map((item) => ({ category: 'table_info', clue: item.clue, predicate: item.predicate }));

  const combinedT1 = [...poolHintItems, ...tableInfoItems];
  rng.shuffle(combinedT1);
  const tier1Clues = normRoster.map((player, idx) => ({
    player_no: player.player_no,
    clue_code: `T1-${String(idx + 1).padStart(2, '0')}`,
    category: combinedT1[idx].category,
    clue: combinedT1[idx].clue,
    predicate: combinedT1[idx].predicate,
  }));

  // 6. Build decoy_worlds metadata (private audit only)
  const decoyWorlds = worlds4.slice(1).map(([dps, dts], k) => {
    const sw = scalePTValues(fs, dps, dts, poolCfg);
    const map = {};
    for (let i = 0; i < 10; i++) map[SETS[i]] = sw[i];
    return {
      decoy_no: k + 1,
      p_state: dps,
      t_state: dts,
      best_triple: SETS[fs.tBt[dts]],
      pools: map,
    };
  });

  const t2True = tier2Clues.reduce((acc, c) => acc + (c.truth ? 1 : 0), 0);
  const t2False = tier2Clues.length - t2True;
  const cpuMs = +(performance.now() - t0).toFixed(2);

  const audit = {
    passed: true,
    cpu_ms: cpuMs,
    m1_size: t1Res.audit.tot,
    best_triple_acc: +lt[0].toFixed(4),
    alive_triple_acc: +lt[1].toFixed(4),
    alive_pair_acc: +lt[2].toFixed(4),
    best_triple_map: +lm[0].toFixed(4),
    alive_triple_map: +lm[1].toFixed(4),
    alive_pair_map: +lm[2].toFixed(4),
    resource_degrees: resDegrees,
    t1_pool_count: poolHintItems.length,
    t1_table_count: tableInfoItems.length,
    t2_total: tier2Clues.length,
    t2_true: t2True,
    t2_false: t2False,
    decoy_arch: '2x2-Entangled',
    decoy_count: 3,
    reasons: [],
  };

  const snapshot = {
    rules_version: '3.0',
    roster_n: n,
    roster_hash: rosterHash,
    generator_seed: seedHex,
    config_params: {
      variant: cleanVariant,
      consolation_rate: poolCfg.consolationRate,
      consolation_pair: poolCfg.consolationPair,
      consolation_triple: poolCfg.consolationTriple,
      decoy_arch: '2x2-Entangled',
      decoy_count: 3,
      max_pool_t1: kT1,
      t2_target: targetT2,
      checks_limit: cleanChecks,
    },
    active_combos: activeCombos,
    pools,
    decoy_worlds: decoyWorlds,
    tier1_clues: tier1Clues,
    tier2_clues: tier2Clues,
    leakage_audit: audit,
  };

  return { passed: true, retryable: false, seed: seedHex, audit, snapshot };
}
