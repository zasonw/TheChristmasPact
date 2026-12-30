// Christmas Pact V3.1 — Pure ESM World, Pool & Intelligence Engine
// Zero external dependencies; factorized (P x T) bitmask engine for Cloudflare Workers Free (10ms CPU).

export const RESOURCES = ['G', 'S', 'C', 'K'];
export const RES_ZH = { G: '礼物', S: '雪花', C: '糖果', K: '贺卡' };
export const ZH_TO_RES = { 礼物: 'G', 雪花: 'S', 星星: 'S', 糖果: 'C', 贺卡: 'K' };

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
  const mapRes = (v) => (v === '星星' ? '雪花' : v);
  return roster
    .map((r) => ({
      player_no: Number(r.player_no ?? r.n),
      resource: mapRes(String(r.resource ?? '')),
      wish: mapRes(String(r.wish ?? r.wish_target ?? '')),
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
// ---------------------------------------------------------------------------
const NP = 360;
const NT = 72;
const P_WORDS = 12; // 12 * 32 = 384 >= 360
const T_WORDS = 3;  // 3 * 32 = 96 >= 72

let CACHED_FACTOR = null;

function maskDupP(list, cnts, m, cnt) {
  for (let i = 0; i < list.length; i++) {
    if (cnts[i] !== cnt) continue;
    const e = list[i];
    if (
      e[0] === m[0] && e[1] === m[1] && e[2] === m[2] && e[3] === m[3] &&
      e[4] === m[4] && e[5] === m[5] && e[6] === m[6] && e[7] === m[7] &&
      e[8] === m[8] && e[9] === m[9] && e[10] === m[10] && e[11] === m[11]
    ) return true;
  }
  return false;
}

function maskDupT(list, cnts, m, cnt) {
  for (let i = 0; i < list.length; i++) {
    if (cnts[i] !== cnt) continue;
    const e = list[i];
    if (e[0] === m[0] && e[1] === m[1] && e[2] === m[2]) return true;
  }
  return false;
}

function getFactorSpace() {
  if (CACHED_FACTOR) return CACHED_FACTOR;

  // 1. Valid (ap, at) pairs for (3,3,4,4) balance (42 of 90)
  const validApAt = new Uint8Array(15 * 6);
  const validPairs = [];
  const pDeg = new Uint8Array(4);
  const deg = new Uint8Array(4);
  for (let api = 0; api < 15; api++) {
    const ap = PAIR_COMBOS_4[api];
    pDeg[0] = 0; pDeg[1] = 0; pDeg[2] = 0; pDeg[3] = 0;
    for (let k = 0; k < 4; k++) {
      const pi = ap[k];
      for (let r = 0; r < 4; r++) {
        const rp = RES_PAIR_IDX[r];
        if (rp[0] === pi || rp[1] === pi || rp[2] === pi) pDeg[r]++;
      }
    }
    for (let ati = 0; ati < 6; ati++) {
      const at = TRI_COMBOS_2[ati];
      deg[0] = pDeg[0]; deg[1] = pDeg[1]; deg[2] = pDeg[2]; deg[3] = pDeg[3];
      for (let k = 0; k < 2; k++) {
        const ti = 6 + at[k];
        for (let r = 0; r < 4; r++) {
          const rt = RES_TRI_IDX[r];
          if (rt[0] === ti || rt[1] === ti || rt[2] === ti) deg[r]++;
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
        const rp = RES_PAIR_IDX[r];
        const a = pW[o + rp[0]];
        const b = pW[o + rp[1]];
        const c = pW[o + rp[2]];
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
        const rt = RES_TRI_IDX[r];
        const a = tW[o + rt[0] - 6];
        const b = tW[o + rt[1] - 6];
        const c = tW[o + rt[2] - 6];
        tRtsum[ro + r] = a + b + c;
        tRat[ro + r] = (a > 0 ? 1 : 0) + (b > 0 ? 1 : 0) + (c > 0 ? 1 : 0);
      }
    }
  }

  // 4. Build clean Tier-1 predicates (P-only on 360 states, T-only on 72 states)
  const t1List = [];
  const seenPMasks = [];
  const seenPCnts = [];
  const seenTMasks = [];
  const seenTCnts = [];

  function pushT1P(fam, desc, m, cnt) {
    if (cnt === 0 || cnt === NP || maskDupP(seenPMasks, seenPCnts, m, cnt)) return;
    seenPMasks.push(m);
    seenPCnts.push(cnt);
    t1List.push({ kind: 0, fam, desc, mask: m });
  }
  function pushT1T(fam, desc, m, cnt) {
    if (cnt === 0 || cnt === NT || maskDupT(seenTMasks, seenTCnts, m, cnt)) return;
    seenTMasks.push(m);
    seenTCnts.push(cnt);
    t1List.push({ kind: 1, fam, desc, mask: m });
  }

  for (let r = 0; r < 4; r++) {
    const ti = RES_TRI_IDX[r];
    const pi = RES_PAIR_IDX[r];
    const mBt = new Uint32Array(T_WORDS), mSt = new Uint32Array(T_WORDS);
    let cBt = 0, cSt = 0;
    for (let ts = 0; ts < NT; ts++) {
      const bit = 1 << (ts & 31);
      const w = ts >>> 5;
      const bt = tBt[ts], st = tSt[ts];
      if (bt === ti[0] || bt === ti[1] || bt === ti[2]) { mBt[w] |= bit; cBt++; }
      if (st === ti[0] || st === ti[1] || st === ti[2]) { mSt[w] |= bit; cSt++; }
    }
    pushT1T('bt_has', ['bt_has', r], mBt, cBt);
    pushT1T('st_has', ['st_has', r], mSt, cSt);

    const mBp = new Uint32Array(P_WORDS), mMp = new Uint32Array(P_WORDS);
    const mT2 = new Uint32Array(P_WORDS), mB2 = new Uint32Array(P_WORDS);
    let cBp = 0, cMp = 0, cT2 = 0, cB2 = 0;
    for (let ps = 0; ps < NP; ps++) {
      const bit = 1 << (ps & 31);
      const w = ps >>> 5;
      const bp = pBp[ps], mp = pMp[ps];
      if (bp === pi[0] || bp === pi[1] || bp === pi[2]) { mBp[w] |= bit; cBp++; }
      if (mp === pi[0] || mp === pi[1] || mp === pi[2]) { mMp[w] |= bit; cMp++; }
      const o = ps * 6;
      const a = pW[o + pi[0]], b = pW[o + pi[1]], c = pW[o + pi[2]];
      if (a === 13 || a === 16 || b === 13 || b === 16 || c === 13 || c === 16) { mT2[w] |= bit; cT2++; }
      if (a === 11 || a === 12 || b === 11 || b === 12 || c === 11 || c === 12) { mB2[w] |= bit; cB2++; }
    }
    pushT1P('bp_has', ['bp_has', r], mBp, cBp);
    pushT1P('mp_has', ['mp_has', r], mMp, cMp);
    pushT1P('top2p_has', ['top2p_has', r], mT2, cT2);
    pushT1P('bot2p_has', ['bot2p_has', r], mB2, cB2);
  }
  for (const t of [100, 104, 106, 110]) {
    const mG = new Uint32Array(T_WORDS), mL = new Uint32Array(T_WORDS);
    let cG = 0, cL = 0;
    for (let ts = 0; ts < NT; ts++) {
      const s = tSum[ts];
      if (s > t) { mG[ts >>> 5] |= 1 << (ts & 31); cG++; }
      if (s < t) { mL[ts >>> 5] |= 1 << (ts & 31); cL++; }
    }
    pushT1T('trsum_gt', ['trsum_gt', t], mG, cG);
    pushT1T('trsum_lt', ['trsum_lt', t], mL, cL);
  }
  for (const d of [3, 6, 8]) {
    const mG = new Uint32Array(T_WORDS), mL = new Uint32Array(T_WORDS);
    let cG = 0, cL = 0;
    for (let ts = 0; ts < NT; ts++) {
      const df = tDiff[ts];
      if (df > d) { mG[ts >>> 5] |= 1 << (ts & 31); cG++; }
      if (df < d) { mL[ts >>> 5] |= 1 << (ts & 31); cL++; }
    }
    pushT1T('trdiff_gt', ['trdiff_gt', d], mG, cG);
    pushT1T('trdiff_lt', ['trdiff_lt', d], mL, cL);
  }
  {
    const mMaxGe = new Uint32Array(T_WORDS), mMaxLt = new Uint32Array(T_WORDS);
    const mMinLe = new Uint32Array(T_WORDS), mMinGt = new Uint32Array(T_WORDS);
    let c1 = 0, c2 = 0, c3 = 0, c4 = 0;
    for (let ts = 0; ts < NT; ts++) {
      const o = ts * 4;
      const bit = 1 << (ts & 31);
      const w = ts >>> 5;
      const has57 = tW[o] === 57 || tW[o + 1] === 57 || tW[o + 2] === 57 || tW[o + 3] === 57;
      const has48 = tW[o] === 48 || tW[o + 1] === 48 || tW[o + 2] === 48 || tW[o + 3] === 48;
      if (has57) { mMaxGe[w] |= bit; c1++; } else { mMaxLt[w] |= bit; c2++; }
      if (has48) { mMinLe[w] |= bit; c3++; } else { mMinGt[w] |= bit; c4++; }
    }
    pushT1T('trmax', ['trmax_ge', 57], mMaxGe, c1);
    pushT1T('trmax', ['trmax_lt', 57], mMaxLt, c2);
    pushT1T('trmin', ['trmin_le', 48], mMinLe, c3);
    pushT1T('trmin', ['trmin_gt', 48], mMinGt, c4);
  }
  // Strictly alive pair-vs-pair comparison (ZERO dead-pool comparisons!)
  for (let a = 0; a < 6; a++) {
    for (let b = 0; b < 6; b++) {
      if (a === b) continue;
      const m = new Uint32Array(P_WORDS);
      let cnt = 0;
      for (let ps = 0; ps < NP; ps++) {
        const o = ps * 6;
        const va = pW[o + a], vb = pW[o + b];
        if (va > 0 && vb > 0 && va > vb) { m[ps >>> 5] |= 1 << (ps & 31); cnt++; }
      }
      pushT1P('cmp_alive_pair', ['cmp_alive_pair', a, b], m, cnt);
    }
  }
  for (let r1 = 0; r1 < 4; r1++) {
    for (let r2 = 0; r2 < 4; r2++) {
      if (r1 === r2) continue;
      const m = new Uint32Array(P_WORDS);
      let cnt = 0;
      for (let ps = 0; ps < NP; ps++) {
        const ro = ps * 4;
        if (pRpsum[ro + r1] > pRpsum[ro + r2]) { m[ps >>> 5] |= 1 << (ps & 31); cnt++; }
      }
      pushT1P('res_psum_gt', ['res_psum_gt', r1, r2], m, cnt);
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

  const vpLen = validPairs.length;
  const vpApi = new Uint8Array(vpLen);
  const vpAti = new Uint8Array(vpLen);
  for (let k = 0; k < vpLen; k++) {
    vpApi[k] = validPairs[k][0];
    vpAti[k] = validPairs[k][1];
  }

  CACHED_FACTOR = {
    validApAt, validPairs, vpApi, vpAti, vpLen,
    pW, pAp, pBp, pMp, pRpsum, pRap,
    tW, tAt, tBt, tSt, tSum, tDiff, tRtsum, tRat,
    t1List, probeP, probeT,
  };
  return CACHED_FACTOR;
}

const SCR_CUR_PAP = new Int32Array(15);
const SCR_TMP_PAP = new Int32Array(15);
const SCR_CUR_TAT = new Int32Array(6);
const SCR_TMP_TAT = new Int32Array(6);
const SCR_CUR_TATBT = new Int32Array(24);
const SCR_TMP_TATBT = new Int32Array(24);
const SCR_CNT_AP = new Int32Array(15);
const SCR_CNT_AT = new Int32Array(6);
const SCR_CNT_BT = new Int32Array(4);

function fillPApCounts(fs, pMask, outPAp) {
  outPAp.fill(0);
  const pAp = fs.pAp;
  for (let ps = 0; ps < NP; ps++) {
    if ((pMask[ps >>> 5] >>> (ps & 31)) & 1) outPAp[pAp[ps]]++;
  }
}

function fillTAtCounts(fs, tMask, outTAt, outTAtBt) {
  outTAt.fill(0);
  outTAtBt.fill(0);
  const tAt = fs.tAt;
  const tBt = fs.tBt;
  for (let ts = 0; ts < NT; ts++) {
    if ((tMask[ts >>> 5] >>> (ts & 31)) & 1) {
      const at = tAt[ts];
      outTAt[at]++;
      outTAtBt[at * 4 + (tBt[ts] - 6)]++;
    }
  }
}

// Exact leakage computation over all 12,096 worlds from pre-aggregated P/T counts
function leakCountsInto(fs, pApCnt, tAtCnt, tAtBtCnt, p0, t0, out) {
  let tot = 0;
  SCR_CNT_AP.fill(0);
  SCR_CNT_AT.fill(0);
  SCR_CNT_BT.fill(0);

  const vpApi = fs.vpApi;
  const vpAti = fs.vpAti;
  const vpLen = fs.vpLen;
  for (let k = 0; k < vpLen; k++) {
    const api = vpApi[k];
    const pc = pApCnt[api];
    if (!pc) continue;
    const ati = vpAti[k];
    const tc = tAtCnt[ati];
    if (!tc) continue;
    const prod = pc * tc;
    tot += prod;
    SCR_CNT_AP[api] += prod;
    SCR_CNT_AT[ati] += prod;
    const base = ati * 4;
    SCR_CNT_BT[0] += pc * tAtBtCnt[base];
    SCR_CNT_BT[1] += pc * tAtBtCnt[base + 1];
    SCR_CNT_BT[2] += pc * tAtBtCnt[base + 2];
    SCR_CNT_BT[3] += pc * tAtBtCnt[base + 3];
  }

  if (tot === 0) {
    out[0] = 1; out[1] = 1; out[2] = 1; out[3] = 1; out[4] = 1; out[5] = 1; out[6] = 0;
    return;
  }

  const invTot = 1 / tot;
  out[0] = SCR_CNT_BT[fs.tBt[t0] - 6] * invTot;
  out[1] = SCR_CNT_AT[fs.tAt[t0]] * invTot;
  out[2] = SCR_CNT_AP[fs.pAp[p0]] * invTot;

  let maxBt = SCR_CNT_BT[0];
  if (SCR_CNT_BT[1] > maxBt) maxBt = SCR_CNT_BT[1];
  if (SCR_CNT_BT[2] > maxBt) maxBt = SCR_CNT_BT[2];
  if (SCR_CNT_BT[3] > maxBt) maxBt = SCR_CNT_BT[3];

  let maxAt = 0;
  for (let i = 0; i < 6; i++) if (SCR_CNT_AT[i] > maxAt) maxAt = SCR_CNT_AT[i];
  let maxAp = 0;
  for (let i = 0; i < 15; i++) if (SCR_CNT_AP[i] > maxAp) maxAp = SCR_CNT_AP[i];

  out[3] = maxBt * invTot;
  out[4] = maxAt * invTot;
  out[5] = maxAp * invTot;
  out[6] = tot;
}

// ---------------------------------------------------------------------------
// 4. Tier-2 Predicate Universe (Flat TypedArrays + Integer Opcodes)
// ---------------------------------------------------------------------------
const FAM_ALIVE_DEAD = 0;
const FAM_EXACT_VAL = 1;
const FAM_RANKED = 2;
const FAM_ALIVE_THRESH = 3;
const FAM_CMP_ALIVE = 4;
const FAM_PAIR_LIVENESS = 5;
const FAM_RESOURCE_STATS = 6;
const FAM_GLOBAL_VAL = 7;
const FAM_CMP_MARGIN = 8;
const FAM_RESOURCE_CMP = 9;
const FAM_SUM_DIFF_ALIVE = 10;
const FAM_CROSS_SUM = 11;

const FAM_NAMES = [
  'alive_dead', 'exact_val', 'ranked', 'alive_thresh',
  'cmp_alive', 'pair_liveness', 'resource_stats', 'global_val',
  'cmp_margin', 'resource_cmp', 'sum_diff_alive', 'cross_sum',
];
// Direct, high-drama, 1-sentence families = 1; smart deduction families = 0
const IS_DIRECT_FAM = new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]);

const OP_ALIVE = 0;
const OP_DEAD = 1;
const OP_EXACT = 2;
const OP_BEST_TRI = 3;
const OP_SECOND_TRI = 4;
const OP_BEST_PAIR = 5;
const OP_MIN_PAIR = 6;
const OP_MID_PAIR = 7;
const OP_ALIVE_GE = 8;
const OP_ALIVE_LE = 9;
const OP_CMP_ALIVE = 10;
const OP_CMP_BY = 11;
const OP_BOTH_ALIVE = 12;
const OP_BOTH_DEAD = 13;
const OP_XOR_ALIVE = 14;
const OP_SUM_GE = 15;
const OP_SUM_LE = 16;
const OP_DIFF_GE = 17;
const OP_DIFF_LE = 18;
const OP_RES_AP = 19;
const OP_RES_AT = 20;
const OP_RES_BEST_PAIR = 21;
const OP_RES_BEST_TRI = 22;
const OP_RES_PSUM_GE = 23;
const OP_RES_TSUM_GE = 24;
const OP_RES_PSUM_GT = 25;
const OP_RES_TSUM_GT = 26;
const OP_RES_ALL_GT = 27;
const OP_TRI_VAL_USED = 28;
const NUM_OPS = 29;

const OP_NAMES = [
  'alive', 'dead', 'exact', 'best_tri', 'second_tri', 'best_pair', 'min_pair', 'mid_pair',
  'alive_ge', 'alive_le', 'cmp_alive', 'cmp_by', 'both_alive', 'both_dead', 'xor_alive',
  'sum_ge', 'sum_le', 'diff_ge', 'diff_le', 'res_ap', 'res_at', 'res_best_pair', 'res_best_tri',
  'res_psum_ge', 'res_tsum_ge', 'res_psum_gt', 'res_tsum_gt', 'res_all_gt', 'tri_val_used',
];

let CACHED_T2_SPECS = null;

function buildT2Specs() {
  if (CACHED_T2_SPECS) return CACHED_T2_SPECS;
  const maxS = 1024;
  const famArr = new Uint8Array(maxS);
  const opArr = new Uint8Array(maxS);
  const aArr = new Uint8Array(maxS);
  const bArr = new Uint8Array(maxS);
  const cArr = new Uint8Array(maxS);
  const dirArr = new Uint8Array(maxS);
  const byOp = Array.from({ length: NUM_OPS }, () => []);
  const push = (fam, op, a, b, c) => byOp[op].push([fam, a, b, c]);

  for (let i = 0; i < 10; i++) {
    push(FAM_ALIVE_DEAD, OP_ALIVE, i, 0, 0);
    push(FAM_ALIVE_DEAD, OP_DEAD, i, 0, 0);
    const vals = i < 6 ? BASE_PAIR_VALS : BASE_TRI_VALS;
    for (let k = 0; k < vals.length; k++) push(FAM_EXACT_VAL, OP_EXACT, i, vals[k], 0);
  }
  for (let i = 6; i < 10; i++) {
    push(FAM_RANKED, OP_BEST_TRI, i, 0, 0);
    push(FAM_RANKED, OP_SECOND_TRI, i, 0, 0);
  }
  for (let i = 0; i < 6; i++) {
    push(FAM_RANKED, OP_BEST_PAIR, i, 0, 0);
    push(FAM_RANKED, OP_MIN_PAIR, i, 0, 0);
    push(FAM_RANKED, OP_MID_PAIR, i, 0, 0);
  }
  for (let i = 0; i < 6; i++) {
    push(FAM_ALIVE_THRESH, OP_ALIVE_GE, i, 12, 0);
    push(FAM_ALIVE_THRESH, OP_ALIVE_GE, i, 13, 0);
    push(FAM_ALIVE_THRESH, OP_ALIVE_LE, i, 13, 0);
    push(FAM_ALIVE_THRESH, OP_ALIVE_LE, i, 12, 0);
  }
  for (let i = 6; i < 10; i++) {
    push(FAM_ALIVE_THRESH, OP_ALIVE_GE, i, 50, 0);
    push(FAM_ALIVE_THRESH, OP_ALIVE_GE, i, 55, 0);
    push(FAM_ALIVE_THRESH, OP_ALIVE_LE, i, 55, 0);
    push(FAM_ALIVE_THRESH, OP_ALIVE_LE, i, 50, 0);
  }
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) {
      if (i === j) continue;
      push(FAM_CMP_ALIVE, OP_CMP_ALIVE, i, j, 0);
      push(FAM_CMP_MARGIN, OP_CMP_BY, i, j, 2);
      push(FAM_CMP_MARGIN, OP_CMP_BY, i, j, 3);
      push(FAM_CMP_MARGIN, OP_CMP_BY, i, j, 4);
    }
  }
  for (let i = 6; i < 10; i++) {
    for (let j = 6; j < 10; j++) {
      if (i === j) continue;
      push(FAM_CMP_ALIVE, OP_CMP_ALIVE, i, j, 0);
      push(FAM_CMP_MARGIN, OP_CMP_BY, i, j, 5);
      push(FAM_CMP_MARGIN, OP_CMP_BY, i, j, 7);
    }
  }
  for (let i = 0; i < 10; i++) {
    for (let j = i + 1; j < 10; j++) {
      push(FAM_PAIR_LIVENESS, OP_BOTH_ALIVE, i, j, 0);
      push(FAM_PAIR_LIVENESS, OP_BOTH_DEAD, i, j, 0);
      push(FAM_PAIR_LIVENESS, OP_XOR_ALIVE, i, j, 0);
    }
  }
  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 6; j++) {
      for (const t of [25, 27, 28]) push(FAM_SUM_DIFF_ALIVE, OP_SUM_GE, i, j, t);
      for (const t of [24, 25, 27]) push(FAM_SUM_DIFF_ALIVE, OP_SUM_LE, i, j, t);
      for (const d of [2, 3, 4]) push(FAM_SUM_DIFF_ALIVE, OP_DIFF_GE, i, j, d);
      for (const d of [2, 3, 4]) push(FAM_SUM_DIFF_ALIVE, OP_DIFF_LE, i, j, d);
    }
  }
  for (let i = 6; i < 10; i++) {
    for (let j = i + 1; j < 10; j++) {
      for (const t of [103, 105, 107]) push(FAM_SUM_DIFF_ALIVE, OP_SUM_GE, i, j, t);
      for (const t of [103, 105, 107]) push(FAM_SUM_DIFF_ALIVE, OP_SUM_LE, i, j, t);
      for (const d of [5, 7]) push(FAM_SUM_DIFF_ALIVE, OP_DIFF_GE, i, j, d);
      for (const d of [5, 7]) push(FAM_SUM_DIFF_ALIVE, OP_DIFF_LE, i, j, d);
    }
  }
  for (let i = 0; i < 6; i++) {
    for (let j = 6; j < 10; j++) {
      for (const t of [64, 67, 69]) push(FAM_CROSS_SUM, OP_SUM_GE, i, j, t);
      for (const t of [63, 66, 68]) push(FAM_CROSS_SUM, OP_SUM_LE, i, j, t);
    }
  }
  for (let r = 0; r < 4; r++) {
    for (const k of [1, 2, 3]) push(FAM_RESOURCE_STATS, OP_RES_AP, r, k, 0);
    for (const k of [1, 2]) push(FAM_RESOURCE_STATS, OP_RES_AT, r, k, 0);
    for (const i of RES_PAIR_IDX[r]) push(FAM_RESOURCE_STATS, OP_RES_BEST_PAIR, r, i, 0);
    for (const i of RES_TRI_IDX[r]) push(FAM_RESOURCE_STATS, OP_RES_BEST_TRI, r, i, 0);
    for (const t of [25, 28, 35]) push(FAM_RESOURCE_STATS, OP_RES_PSUM_GE, r, t, 0);
    for (const t of [55, 100, 105]) push(FAM_RESOURCE_STATS, OP_RES_TSUM_GE, r, t, 0);
  }
  for (let r1 = 0; r1 < 4; r1++) {
    for (let r2 = 0; r2 < 4; r2++) {
      if (r1 === r2) continue;
      push(FAM_RESOURCE_CMP, OP_RES_PSUM_GT, r1, r2, 0);
      push(FAM_RESOURCE_CMP, OP_RES_TSUM_GT, r1, r2, 0);
      push(FAM_RESOURCE_CMP, OP_RES_ALL_GT, r1, r2, 0);
    }
  }
  for (const v of BASE_TRI_VALS) push(FAM_GLOBAL_VAL, OP_TRI_VAL_USED, v, 0, 0);

  // Pack contiguously by opcode so world evaluation runs tight branchless spans!
  const opStart = new Uint16Array(NUM_OPS);
  const opEnd = new Uint16Array(NUM_OPS);
  let idx = 0;
  for (let op = 0; op < NUM_OPS; op++) {
    opStart[op] = idx;
    const list = byOp[op];
    for (let k = 0; k < list.length; k++) {
      const [fam, a, b, c] = list[k];
      famArr[idx] = fam;
      opArr[idx] = op;
      aArr[idx] = a;
      bArr[idx] = b;
      cArr[idx] = c;
      dirArr[idx] = IS_DIRECT_FAM[fam];
      idx++;
    }
    opEnd[op] = idx;
  }

  CACHED_T2_SPECS = {
    count: idx,
    fam: famArr.subarray(0, idx),
    op: opArr.subarray(0, idx),
    a: aArr.subarray(0, idx),
    b: bArr.subarray(0, idx),
    c: cArr.subarray(0, idx),
    dir: dirArr.subarray(0, idx),
    opStart,
    opEnd,
  };
  return CACHED_T2_SPECS;
}

const SCR_W10 = new Uint8Array(10);

// Evaluates ALL specs for one world (ps, ts) into out[0..count-1] (0 or 1) using op-span loops
function evalWorldInto(fs, specs, ps, ts, out) {
  const po = ps * 6;
  const to = ts * 4;
  const pro = ps * 4;
  const tro = ts * 4;
  const pW = fs.pW, tW = fs.tW;
  const w = SCR_W10;
  w[0] = pW[po]; w[1] = pW[po + 1]; w[2] = pW[po + 2]; w[3] = pW[po + 3]; w[4] = pW[po + 4]; w[5] = pW[po + 5];
  w[6] = tW[to]; w[7] = tW[to + 1]; w[8] = tW[to + 2]; w[9] = tW[to + 3];

  const bt = fs.tBt[ts], st = fs.tSt[ts], bp = fs.pBp[ps], mp = fs.pMp[ps];
  const pRpsum = fs.pRpsum, tRtsum = fs.tRtsum, pRap = fs.pRap, tRat = fs.tRat;
  const sA = specs.a, sB = specs.b, sC = specs.c;
  const stA = specs.opStart, enA = specs.opEnd;
  let i, e, va, vb;

  for (i = stA[OP_ALIVE], e = enA[OP_ALIVE]; i < e; i++) out[i] = w[sA[i]] > 0 ? 1 : 0;
  for (i = stA[OP_DEAD], e = enA[OP_DEAD]; i < e; i++) out[i] = w[sA[i]] === 0 ? 1 : 0;
  for (i = stA[OP_EXACT], e = enA[OP_EXACT]; i < e; i++) out[i] = w[sA[i]] === sB[i] ? 1 : 0;
  for (i = stA[OP_BEST_TRI], e = enA[OP_BEST_TRI]; i < e; i++) out[i] = bt === sA[i] ? 1 : 0;
  for (i = stA[OP_SECOND_TRI], e = enA[OP_SECOND_TRI]; i < e; i++) out[i] = st === sA[i] ? 1 : 0;
  for (i = stA[OP_BEST_PAIR], e = enA[OP_BEST_PAIR]; i < e; i++) out[i] = bp === sA[i] ? 1 : 0;
  for (i = stA[OP_MIN_PAIR], e = enA[OP_MIN_PAIR]; i < e; i++) out[i] = mp === sA[i] ? 1 : 0;
  for (i = stA[OP_MID_PAIR], e = enA[OP_MID_PAIR]; i < e; i++) { va = w[sA[i]]; out[i] = (va === 12 || va === 13) ? 1 : 0; }
  for (i = stA[OP_ALIVE_GE], e = enA[OP_ALIVE_GE]; i < e; i++) { va = w[sA[i]]; out[i] = (va > 0 && va >= sB[i]) ? 1 : 0; }
  for (i = stA[OP_ALIVE_LE], e = enA[OP_ALIVE_LE]; i < e; i++) { va = w[sA[i]]; out[i] = (va > 0 && va <= sB[i]) ? 1 : 0; }
  for (i = stA[OP_CMP_ALIVE], e = enA[OP_CMP_ALIVE]; i < e; i++) { va = w[sA[i]]; vb = w[sB[i]]; out[i] = (va > 0 && vb > 0 && va > vb) ? 1 : 0; }
  for (i = stA[OP_CMP_BY], e = enA[OP_CMP_BY]; i < e; i++) { va = w[sA[i]]; vb = w[sB[i]]; out[i] = (va > 0 && vb > 0 && va - vb >= sC[i]) ? 1 : 0; }
  for (i = stA[OP_BOTH_ALIVE], e = enA[OP_BOTH_ALIVE]; i < e; i++) out[i] = (w[sA[i]] > 0 && w[sB[i]] > 0) ? 1 : 0;
  for (i = stA[OP_BOTH_DEAD], e = enA[OP_BOTH_DEAD]; i < e; i++) out[i] = (w[sA[i]] === 0 && w[sB[i]] === 0) ? 1 : 0;
  for (i = stA[OP_XOR_ALIVE], e = enA[OP_XOR_ALIVE]; i < e; i++) out[i] = ((w[sA[i]] > 0) !== (w[sB[i]] > 0)) ? 1 : 0;
  for (i = stA[OP_SUM_GE], e = enA[OP_SUM_GE]; i < e; i++) { va = w[sA[i]]; vb = w[sB[i]]; out[i] = (va > 0 && vb > 0 && va + vb >= sC[i]) ? 1 : 0; }
  for (i = stA[OP_SUM_LE], e = enA[OP_SUM_LE]; i < e; i++) { va = w[sA[i]]; vb = w[sB[i]]; out[i] = (va > 0 && vb > 0 && va + vb <= sC[i]) ? 1 : 0; }
  for (i = stA[OP_DIFF_GE], e = enA[OP_DIFF_GE]; i < e; i++) { va = w[sA[i]]; vb = w[sB[i]]; out[i] = (va > 0 && vb > 0 && (va > vb ? va - vb : vb - va) >= sC[i]) ? 1 : 0; }
  for (i = stA[OP_DIFF_LE], e = enA[OP_DIFF_LE]; i < e; i++) { va = w[sA[i]]; vb = w[sB[i]]; out[i] = (va > 0 && vb > 0 && (va > vb ? va - vb : vb - va) <= sC[i]) ? 1 : 0; }
  for (i = stA[OP_RES_AP], e = enA[OP_RES_AP]; i < e; i++) out[i] = pRap[pro + sA[i]] === sB[i] ? 1 : 0;
  for (i = stA[OP_RES_AT], e = enA[OP_RES_AT]; i < e; i++) out[i] = tRat[tro + sA[i]] === sB[i] ? 1 : 0;
  for (i = stA[OP_RES_BEST_PAIR], e = enA[OP_RES_BEST_PAIR]; i < e; i++) {
    const pi = RES_PAIR_IDX[sA[i]];
    const bIdx = sB[i];
    va = w[bIdx];
    out[i] = (va > 0 && (pi[0] === bIdx || w[pi[0]] < va) && (pi[1] === bIdx || w[pi[1]] < va) && (pi[2] === bIdx || w[pi[2]] < va)) ? 1 : 0;
  }
  for (i = stA[OP_RES_BEST_TRI], e = enA[OP_RES_BEST_TRI]; i < e; i++) {
    const ti = RES_TRI_IDX[sA[i]];
    const bIdx = sB[i];
    va = w[bIdx];
    out[i] = (va > 0 && (ti[0] === bIdx || w[ti[0]] < va) && (ti[1] === bIdx || w[ti[1]] < va) && (ti[2] === bIdx || w[ti[2]] < va)) ? 1 : 0;
  }
  for (i = stA[OP_RES_PSUM_GE], e = enA[OP_RES_PSUM_GE]; i < e; i++) out[i] = pRpsum[pro + sA[i]] >= sB[i] ? 1 : 0;
  for (i = stA[OP_RES_TSUM_GE], e = enA[OP_RES_TSUM_GE]; i < e; i++) out[i] = tRtsum[tro + sA[i]] >= sB[i] ? 1 : 0;
  for (i = stA[OP_RES_PSUM_GT], e = enA[OP_RES_PSUM_GT]; i < e; i++) out[i] = pRpsum[pro + sA[i]] > pRpsum[pro + sB[i]] ? 1 : 0;
  for (i = stA[OP_RES_TSUM_GT], e = enA[OP_RES_TSUM_GT]; i < e; i++) out[i] = tRtsum[tro + sA[i]] > tRtsum[tro + sB[i]] ? 1 : 0;
  for (i = stA[OP_RES_ALL_GT], e = enA[OP_RES_ALL_GT]; i < e; i++) {
    const r1 = sA[i], r2 = sB[i];
    out[i] = (pRpsum[pro + r1] + tRtsum[tro + r1]) > (pRpsum[pro + r2] + tRtsum[tro + r2]) ? 1 : 0;
  }
  const t6 = w[6], t7 = w[7], t8 = w[8], t9 = w[9];
  for (i = stA[OP_TRI_VAL_USED], e = enA[OP_TRI_VAL_USED]; i < e; i++) {
    va = sA[i];
    out[i] = (t6 === va || t7 === va || t8 === va || t9 === va) ? 1 : 0;
  }
}

// Compute 64-probe canonical axis key with opcode dispatch OUTSIDE the 64-probe loop!
function canonicalAxisKeyInt(fs, op, a, b, c) {
  const pW = fs.pW, tW = fs.tW;
  const pp = fs.probeP, pt = fs.probeT;
  const pBp = fs.pBp, pMp = fs.pMp, tBt = fs.tBt, tSt = fs.tSt;
  const pRpsum = fs.pRpsum, tRtsum = fs.tRtsum, pRap = fs.pRap, tRat = fs.tRat;
  const aTri = a >= 6, bTri = b >= 6;
  const aOff = aTri ? a - 6 : a, bOff = bTri ? b - 6 : b;
  const pIdxs = (op === OP_RES_BEST_PAIR) ? RES_PAIR_IDX[a] : null;
  const tIdxs = (op === OP_RES_BEST_TRI) ? RES_TRI_IDX[a] : null;

  let lo = 0, hi = 0;
  for (let half = 0; half < 2; half++) {
    const base = half * 32;
    let bits = 0;
    switch (op) {
      case OP_ALIVE:
        if (aTri) { for (let i = 0; i < 32; i++) if (tW[pt[base + i] * 4 + aOff] > 0) bits |= 1 << i; }
        else { for (let i = 0; i < 32; i++) if (pW[pp[base + i] * 6 + a] > 0) bits |= 1 << i; }
        break;
      case OP_DEAD:
        if (aTri) { for (let i = 0; i < 32; i++) if (tW[pt[base + i] * 4 + aOff] === 0) bits |= 1 << i; }
        else { for (let i = 0; i < 32; i++) if (pW[pp[base + i] * 6 + a] === 0) bits |= 1 << i; }
        break;
      case OP_EXACT:
        if (aTri) { for (let i = 0; i < 32; i++) if (tW[pt[base + i] * 4 + aOff] === b) bits |= 1 << i; }
        else { for (let i = 0; i < 32; i++) if (pW[pp[base + i] * 6 + a] === b) bits |= 1 << i; }
        break;
      case OP_BEST_TRI:
        for (let i = 0; i < 32; i++) if (tBt[pt[base + i]] === a) bits |= 1 << i;
        break;
      case OP_SECOND_TRI:
        for (let i = 0; i < 32; i++) if (tSt[pt[base + i]] === a) bits |= 1 << i;
        break;
      case OP_BEST_PAIR:
        for (let i = 0; i < 32; i++) if (pBp[pp[base + i]] === a) bits |= 1 << i;
        break;
      case OP_MIN_PAIR:
        for (let i = 0; i < 32; i++) if (pMp[pp[base + i]] === a) bits |= 1 << i;
        break;
      case OP_MID_PAIR:
        for (let i = 0; i < 32; i++) { const v = pW[pp[base + i] * 6 + a]; if (v === 12 || v === 13) bits |= 1 << i; }
        break;
      case OP_ALIVE_GE:
        if (aTri) { for (let i = 0; i < 32; i++) { const v = tW[pt[base + i] * 4 + aOff]; if (v > 0 && v >= b) bits |= 1 << i; } }
        else { for (let i = 0; i < 32; i++) { const v = pW[pp[base + i] * 6 + a]; if (v > 0 && v >= b) bits |= 1 << i; } }
        break;
      case OP_ALIVE_LE:
        if (aTri) { for (let i = 0; i < 32; i++) { const v = tW[pt[base + i] * 4 + aOff]; if (v > 0 && v <= b) bits |= 1 << i; } }
        else { for (let i = 0; i < 32; i++) { const v = pW[pp[base + i] * 6 + a]; if (v > 0 && v <= b) bits |= 1 << i; } }
        break;
      case OP_CMP_ALIVE:
        if (aTri) {
          for (let i = 0; i < 32; i++) { const o = pt[base + i] * 4; const va = tW[o + aOff], vb = tW[o + bOff]; if (va > 0 && vb > 0 && va > vb) bits |= 1 << i; }
        } else {
          for (let i = 0; i < 32; i++) { const o = pp[base + i] * 6; const va = pW[o + a], vb = pW[o + b]; if (va > 0 && vb > 0 && va > vb) bits |= 1 << i; }
        }
        break;
      case OP_CMP_BY:
        if (aTri) {
          for (let i = 0; i < 32; i++) { const o = pt[base + i] * 4; const va = tW[o + aOff], vb = tW[o + bOff]; if (va > 0 && vb > 0 && va - vb >= c) bits |= 1 << i; }
        } else {
          for (let i = 0; i < 32; i++) { const o = pp[base + i] * 6; const va = pW[o + a], vb = pW[o + b]; if (va > 0 && vb > 0 && va - vb >= c) bits |= 1 << i; }
        }
        break;
      case OP_BOTH_ALIVE:
        for (let i = 0; i < 32; i++) {
          const va = aTri ? tW[pt[base + i] * 4 + aOff] : pW[pp[base + i] * 6 + a];
          const vb = bTri ? tW[pt[base + i] * 4 + bOff] : pW[pp[base + i] * 6 + b];
          if (va > 0 && vb > 0) bits |= 1 << i;
        }
        break;
      case OP_BOTH_DEAD:
        for (let i = 0; i < 32; i++) {
          const va = aTri ? tW[pt[base + i] * 4 + aOff] : pW[pp[base + i] * 6 + a];
          const vb = bTri ? tW[pt[base + i] * 4 + bOff] : pW[pp[base + i] * 6 + b];
          if (va === 0 && vb === 0) bits |= 1 << i;
        }
        break;
      case OP_XOR_ALIVE:
        for (let i = 0; i < 32; i++) {
          const va = aTri ? tW[pt[base + i] * 4 + aOff] : pW[pp[base + i] * 6 + a];
          const vb = bTri ? tW[pt[base + i] * 4 + bOff] : pW[pp[base + i] * 6 + b];
          if ((va > 0) !== (vb > 0)) bits |= 1 << i;
        }
        break;
      case OP_SUM_GE:
        if (!aTri && !bTri) {
          for (let i = 0; i < 32; i++) { const o = pp[base + i] * 6; const va = pW[o + a], vb = pW[o + b]; if (va > 0 && vb > 0 && va + vb >= c) bits |= 1 << i; }
        } else if (aTri && bTri) {
          for (let i = 0; i < 32; i++) { const o = pt[base + i] * 4; const va = tW[o + aOff], vb = tW[o + bOff]; if (va > 0 && vb > 0 && va + vb >= c) bits |= 1 << i; }
        } else {
          for (let i = 0; i < 32; i++) { const va = pW[pp[base + i] * 6 + a], vb = tW[pt[base + i] * 4 + bOff]; if (va > 0 && vb > 0 && va + vb >= c) bits |= 1 << i; }
        }
        break;
      case OP_SUM_LE:
        if (!aTri && !bTri) {
          for (let i = 0; i < 32; i++) { const o = pp[base + i] * 6; const va = pW[o + a], vb = pW[o + b]; if (va > 0 && vb > 0 && va + vb <= c) bits |= 1 << i; }
        } else if (aTri && bTri) {
          for (let i = 0; i < 32; i++) { const o = pt[base + i] * 4; const va = tW[o + aOff], vb = tW[o + bOff]; if (va > 0 && vb > 0 && va + vb <= c) bits |= 1 << i; }
        } else {
          for (let i = 0; i < 32; i++) { const va = pW[pp[base + i] * 6 + a], vb = tW[pt[base + i] * 4 + bOff]; if (va > 0 && vb > 0 && va + vb <= c) bits |= 1 << i; }
        }
        break;
      case OP_DIFF_GE:
        if (aTri) {
          for (let i = 0; i < 32; i++) { const o = pt[base + i] * 4; const va = tW[o + aOff], vb = tW[o + bOff]; if (va > 0 && vb > 0 && (va > vb ? va - vb : vb - va) >= c) bits |= 1 << i; }
        } else {
          for (let i = 0; i < 32; i++) { const o = pp[base + i] * 6; const va = pW[o + a], vb = pW[o + b]; if (va > 0 && vb > 0 && (va > vb ? va - vb : vb - va) >= c) bits |= 1 << i; }
        }
        break;
      case OP_DIFF_LE:
        if (aTri) {
          for (let i = 0; i < 32; i++) { const o = pt[base + i] * 4; const va = tW[o + aOff], vb = tW[o + bOff]; if (va > 0 && vb > 0 && (va > vb ? va - vb : vb - va) <= c) bits |= 1 << i; }
        } else {
          for (let i = 0; i < 32; i++) { const o = pp[base + i] * 6; const va = pW[o + a], vb = pW[o + b]; if (va > 0 && vb > 0 && (va > vb ? va - vb : vb - va) <= c) bits |= 1 << i; }
        }
        break;
      case OP_RES_AP:
        for (let i = 0; i < 32; i++) if (pRap[pp[base + i] * 4 + a] === b) bits |= 1 << i;
        break;
      case OP_RES_AT:
        for (let i = 0; i < 32; i++) if (tRat[pt[base + i] * 4 + a] === b) bits |= 1 << i;
        break;
      case OP_RES_BEST_PAIR:
        for (let i = 0; i < 32; i++) {
          const o = pp[base + i] * 6;
          const va = pW[o + b];
          if (va > 0 && (pIdxs[0] === b || pW[o + pIdxs[0]] < va) && (pIdxs[1] === b || pW[o + pIdxs[1]] < va) && (pIdxs[2] === b || pW[o + pIdxs[2]] < va)) bits |= 1 << i;
        }
        break;
      case OP_RES_BEST_TRI:
        for (let i = 0; i < 32; i++) {
          const o = pt[base + i] * 4;
          const va = tW[o + b - 6];
          if (va > 0 && (tIdxs[0] === b || tW[o + tIdxs[0] - 6] < va) && (tIdxs[1] === b || tW[o + tIdxs[1] - 6] < va) && (tIdxs[2] === b || tW[o + tIdxs[2] - 6] < va)) bits |= 1 << i;
        }
        break;
      case OP_RES_PSUM_GE:
        for (let i = 0; i < 32; i++) if (pRpsum[pp[base + i] * 4 + a] >= b) bits |= 1 << i;
        break;
      case OP_RES_TSUM_GE:
        for (let i = 0; i < 32; i++) if (tRtsum[pt[base + i] * 4 + a] >= b) bits |= 1 << i;
        break;
      case OP_RES_PSUM_GT:
        for (let i = 0; i < 32; i++) { const o = pp[base + i] * 4; if (pRpsum[o + a] > pRpsum[o + b]) bits |= 1 << i; }
        break;
      case OP_RES_TSUM_GT:
        for (let i = 0; i < 32; i++) { const o = pt[base + i] * 4; if (tRtsum[o + a] > tRtsum[o + b]) bits |= 1 << i; }
        break;
      case OP_RES_ALL_GT:
        for (let i = 0; i < 32; i++) {
          const po = pp[base + i] * 4, to = pt[base + i] * 4;
          if ((pRpsum[po + a] + tRtsum[to + a]) > (pRpsum[po + b] + tRtsum[to + b])) bits |= 1 << i;
        }
        break;
      case OP_TRI_VAL_USED:
        for (let i = 0; i < 32; i++) {
          const o = pt[base + i] * 4;
          if (tW[o] === a || tW[o + 1] === a || tW[o + 2] === a || tW[o + 3] === a) bits |= 1 << i;
        }
        break;
    }
    if (half === 0) lo = bits; else hi = bits;
  }

  const uLo = lo >>> 0, uHi = hi >>> 0;
  const invLo = (~lo) >>> 0, invHi = (~hi) >>> 0;
  if (uHi < invHi || (uHi === invHi && uLo < invLo)) {
    return `${uHi.toString(16)}:${uLo.toString(16)}`;
  }
  return `${invHi.toString(16)}:${invLo.toString(16)}`;
}

function evalScaledT2Int(sw, op, a, b, scaledParam) {
  switch (op) {
    case OP_ALIVE: return sw[a] > 0;
    case OP_DEAD: return sw[a] === 0;
    case OP_EXACT: return sw[a] === scaledParam;
    case OP_BEST_TRI: {
      let mx = 0, bi = 6;
      for (let i = 6; i < 10; i++) if (sw[i] > mx) { mx = sw[i]; bi = i; }
      return bi === a;
    }
    case OP_SECOND_TRI: {
      let mn = 1e9, si = -1;
      for (let i = 6; i < 10; i++) if (sw[i] > 0 && sw[i] < mn) { mn = sw[i]; si = i; }
      return si === a;
    }
    case OP_BEST_PAIR: {
      let mx = 0, bi = 0;
      for (let i = 0; i < 6; i++) if (sw[i] > mx) { mx = sw[i]; bi = i; }
      return bi === a;
    }
    case OP_MIN_PAIR: {
      let mn = 1e9, mi = -1;
      for (let i = 0; i < 6; i++) if (sw[i] > 0 && sw[i] < mn) { mn = sw[i]; mi = i; }
      return mi === a;
    }
    case OP_MID_PAIR: {
      const v = sw[a];
      return v > 0 && (v === scaledParam[0] || v === scaledParam[1]);
    }
    case OP_ALIVE_GE: return sw[a] > 0 && sw[a] >= scaledParam;
    case OP_ALIVE_LE: return sw[a] > 0 && sw[a] <= scaledParam;
    case OP_CMP_ALIVE: return sw[a] > 0 && sw[b] > 0 && sw[a] > sw[b];
    case OP_CMP_BY: return sw[a] > 0 && sw[b] > 0 && sw[a] - sw[b] >= scaledParam;
    case OP_BOTH_ALIVE: return sw[a] > 0 && sw[b] > 0;
    case OP_BOTH_DEAD: return sw[a] === 0 && sw[b] === 0;
    case OP_XOR_ALIVE: return (sw[a] > 0) !== (sw[b] > 0);
    case OP_SUM_GE: return sw[a] > 0 && sw[b] > 0 && sw[a] + sw[b] >= scaledParam;
    case OP_SUM_LE: return sw[a] > 0 && sw[b] > 0 && sw[a] + sw[b] <= scaledParam;
    case OP_DIFF_GE: return sw[a] > 0 && sw[b] > 0 && Math.abs(sw[a] - sw[b]) >= scaledParam;
    case OP_DIFF_LE: return sw[a] > 0 && sw[b] > 0 && Math.abs(sw[a] - sw[b]) <= scaledParam;
    case OP_RES_AP: {
      const pi = RES_PAIR_IDX[a];
      return ((sw[pi[0]] > 0 ? 1 : 0) + (sw[pi[1]] > 0 ? 1 : 0) + (sw[pi[2]] > 0 ? 1 : 0)) === b;
    }
    case OP_RES_AT: {
      const ti = RES_TRI_IDX[a];
      return ((sw[ti[0]] > 0 ? 1 : 0) + (sw[ti[1]] > 0 ? 1 : 0) + (sw[ti[2]] > 0 ? 1 : 0)) === b;
    }
    case OP_RES_BEST_PAIR: {
      const pi = RES_PAIR_IDX[a];
      const va = sw[b];
      return va > 0 && (pi[0] === b || sw[pi[0]] < va) && (pi[1] === b || sw[pi[1]] < va) && (pi[2] === b || sw[pi[2]] < va);
    }
    case OP_RES_BEST_TRI: {
      const ti = RES_TRI_IDX[a];
      const va = sw[b];
      return va > 0 && (ti[0] === b || sw[ti[0]] < va) && (ti[1] === b || sw[ti[1]] < va) && (ti[2] === b || sw[ti[2]] < va);
    }
    case OP_RES_PSUM_GE: {
      const pi = RES_PAIR_IDX[a];
      return sw[pi[0]] + sw[pi[1]] + sw[pi[2]] >= scaledParam;
    }
    case OP_RES_TSUM_GE: {
      const ti = RES_TRI_IDX[a];
      return sw[ti[0]] + sw[ti[1]] + sw[ti[2]] >= scaledParam;
    }
    case OP_RES_PSUM_GT: {
      const p1 = RES_PAIR_IDX[a], p2 = RES_PAIR_IDX[b];
      return (sw[p1[0]] + sw[p1[1]] + sw[p1[2]]) > (sw[p2[0]] + sw[p2[1]] + sw[p2[2]]);
    }
    case OP_RES_TSUM_GT: {
      const t1 = RES_TRI_IDX[a], t2 = RES_TRI_IDX[b];
      return (sw[t1[0]] + sw[t1[1]] + sw[t1[2]]) > (sw[t2[0]] + sw[t2[1]] + sw[t2[2]]);
    }
    case OP_RES_ALL_GT: {
      const p1 = RES_PAIR_IDX[a], t1 = RES_TRI_IDX[a], p2 = RES_PAIR_IDX[b], t2 = RES_TRI_IDX[b];
      return (sw[p1[0]] + sw[p1[1]] + sw[p1[2]] + sw[t1[0]] + sw[t1[1]] + sw[t1[2]]) >
        (sw[p2[0]] + sw[p2[1]] + sw[p2[2]] + sw[t2[0]] + sw[t2[1]] + sw[t2[2]]);
    }
    case OP_TRI_VAL_USED:
      return sw[6] === scaledParam || sw[7] === scaledParam || sw[8] === scaledParam || sw[9] === scaledParam;
    default:
      return false;
  }
}

function makeScaleMaps(poolCfg) {
  const pMap = new Int32Array(17);
  pMap[16] = poolCfg.pairValues[0];
  pMap[12] = poolCfg.pairValues[1];
  pMap[13] = poolCfg.pairValues[2];
  pMap[11] = poolCfg.pairValues[3];
  const tMap = new Int32Array(58);
  tMap[50] = poolCfg.tripleValues[0];
  tMap[48] = poolCfg.tripleValues[1];
  tMap[57] = poolCfg.tripleValues[2];
  tMap[55] = poolCfg.tripleValues[3];
  return { pMap, tMap };
}

function scalePTValues(fs, ps, ts, poolCfg, maps = null) {
  const po = ps * 6;
  const to = ts * 4;
  const out = new Int32Array(10);
  const { pMap, tMap } = maps || makeScaleMaps(poolCfg);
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

function scaleBaseParamInt(op, a, b, c, poolCfg, maps, midPairArr) {
  if (op === OP_EXACT || op === OP_ALIVE_GE || op === OP_ALIVE_LE) return a < 6 ? maps.pMap[b] : maps.tMap[b];
  if (op === OP_MID_PAIR) return midPairArr;
  if (op === OP_TRI_VAL_USED) return maps.tMap[a];
  if (op === OP_CMP_BY || op === OP_DIFF_GE || op === OP_DIFF_LE) return Math.round(c * (a < 6 ? poolCfg.mp : poolCfg.mt));
  if (op === OP_SUM_GE || op === OP_SUM_LE) {
    if (a < 6 && b < 6) return Math.round(c * poolCfg.mp);
    if (a >= 6 && b >= 6) return Math.round(c * poolCfg.mt);
    return Math.round(13 * poolCfg.mp + (c - 13) * poolCfg.mt);
  }
  if (op === OP_RES_PSUM_GE) return Math.round(b * poolCfg.mp);
  if (op === OP_RES_TSUM_GE) return Math.round(b * poolCfg.mt);
  return 0;
}

// ---------------------------------------------------------------------------
// 5. Chinese Clue Renderers (Tier-1, Tier-2, Zero-Wish Table Info)
// ---------------------------------------------------------------------------
function comboZh(idx) { return [...SETS[idx]].map((ch) => RES_ZH[ch]).join('+'); }
function resZh(rIdx) { return RES_ZH[RESOURCES[rIdx]]; }

function renderT1Clue(desc, poolCfg) {
  const [op, a, b] = desc;
  const tv = poolCfg.tripleValues;
  switch (op) {
    case 'bt_has': return `本场最高的存活三资源奖池包含「${resZh(a)}」。`;
    case 'st_has': return `本场第二高的存活三资源奖池包含「${resZh(a)}」。`;
    case 'bp_has': return `本场最高的存活双资源奖池包含「${resZh(a)}」。`;
    case 'mp_has': return `本场最低的存活双资源奖池包含「${resZh(a)}」。`;
    case 'top2p_has': return `「${resZh(a)}」出现在本场前两高的双资源奖池中。`;
    case 'bot2p_has': return `「${resZh(a)}」出现在本场后两低的存活双资源奖池中。`;
    case 'trsum_gt': return `本场两个存活三资源奖池加起来超过 ${Math.round(a * poolCfg.mt)} 分。`;
    case 'trsum_lt': return `本场两个存活三资源奖池加起来低于 ${Math.round(a * poolCfg.mt)} 分。`;
    case 'trdiff_gt': return `本场两个存活三资源奖池的分差超过 ${Math.round(a * poolCfg.mt)} 分。`;
    case 'trdiff_lt': return `本场两个存活三资源奖池的分差小于 ${Math.round(a * poolCfg.mt)} 分。`;
    case 'trmax_ge': return `本场最高的三资源奖池达到 ${tv[2]} 分。`;
    case 'trmax_lt': return `本场最高的三资源奖池低于 ${tv[2]} 分。`;
    case 'trmin_le': return `本场较低的存活三资源奖池是 ${tv[1]} 分。`;
    case 'trmin_gt': return `本场较低的存活三资源奖池高于 ${tv[1]} 分。`;
    case 'cmp_alive_pair': return `「${comboZh(a)}」和「${comboZh(b)}」都有正式奖池，且前者更高。`;
    case 'res_psum_gt': return `含「${resZh(a)}」的存活双资源奖池总分高于「${resZh(b)}」。`;
    default: return '';
  }
}

function renderT2Clue(op, a, b, scaledParam) {
  switch (op) {
    case OP_ALIVE: return `「${comboZh(a)}」本场有正式奖池。`;
    case OP_DEAD: return `「${comboZh(a)}」本场没有正式奖池。`;
    case OP_EXACT: return `「${comboZh(a)}」的正式奖池正好是 ${scaledParam} 分。`;
    case OP_BEST_TRI: return `「${comboZh(a)}」是本场最高的三资源奖池。`;
    case OP_SECOND_TRI: return `「${comboZh(a)}」是本场第二高的三资源奖池。`;
    case OP_BEST_PAIR: return `「${comboZh(a)}」是本场最高的双资源奖池。`;
    case OP_MIN_PAIR: return `「${comboZh(a)}」是本场最低的存活双资源奖池。`;
    case OP_MID_PAIR: return `「${comboZh(a)}」有正式奖池，且分数排在双资源中间两档。`;
    case OP_ALIVE_GE: return `「${comboZh(a)}」有正式奖池且不少于 ${scaledParam} 分。`;
    case OP_ALIVE_LE: return `「${comboZh(a)}」有正式奖池且不超过 ${scaledParam} 分。`;
    case OP_CMP_ALIVE: return `「${comboZh(a)}」和「${comboZh(b)}」都有正式奖池，且前者更高。`;
    case OP_CMP_BY: return `「${comboZh(a)}」和「${comboZh(b)}」都有正式奖池，且前者比后者高至少 ${scaledParam} 分。`;
    case OP_BOTH_ALIVE: return `「${comboZh(a)}」和「${comboZh(b)}」都有正式奖池。`;
    case OP_BOTH_DEAD: return `「${comboZh(a)}」和「${comboZh(b)}」都没有正式奖池。`;
    case OP_XOR_ALIVE: return `「${comboZh(a)}」和「${comboZh(b)}」恰好只有一个有正式奖池。`;
    case OP_SUM_GE: return `「${comboZh(a)}」和「${comboZh(b)}」都有正式奖池，且相加不少于 ${scaledParam} 分。`;
    case OP_SUM_LE: return `「${comboZh(a)}」和「${comboZh(b)}」都有正式奖池，且相加不超过 ${scaledParam} 分。`;
    case OP_DIFF_GE: return `「${comboZh(a)}」和「${comboZh(b)}」都有正式奖池，且分差不少于 ${scaledParam} 分。`;
    case OP_DIFF_LE: return `「${comboZh(a)}」和「${comboZh(b)}」都有正式奖池，且分差不超过 ${scaledParam} 分。`;
    case OP_RES_AP: return `含「${resZh(a)}」的双资源组合中，恰好有 ${b} 个有正式奖池。`;
    case OP_RES_AT: return `含「${resZh(a)}」的三资源组合中，恰好有 ${b} 个有正式奖池。`;
    case OP_RES_BEST_PAIR: return `含「${resZh(a)}」的双资源奖池里，「${comboZh(b)}」分数最高。`;
    case OP_RES_BEST_TRI: return `含「${resZh(a)}」的三资源奖池里，「${comboZh(b)}」分数最高。`;
    case OP_RES_PSUM_GE: return `含「${resZh(a)}」的存活双资源奖池总分不少于 ${scaledParam} 分。`;
    case OP_RES_TSUM_GE: return `含「${resZh(a)}」的存活三资源奖池总分不少于 ${scaledParam} 分。`;
    case OP_RES_PSUM_GT: return `含「${resZh(a)}」的存活双资源奖池总分高于「${resZh(b)}」。`;
    case OP_RES_TSUM_GT: return `含「${resZh(a)}」的存活三资源奖池总分高于「${resZh(b)}」。`;
    case OP_RES_ALL_GT: return `含「${resZh(a)}」的全部存活奖池总分高于「${resZh(b)}」。`;
    case OP_TRI_VAL_USED: return `本场存活的三资源奖池中，有一档正好是 ${scaledParam} 分。`;
    default: return '';
  }
}

// Zero-prefix, zero-wish, zero-junk roster/card-zone clues (36–37 unique clues for any N in 10..40)
function buildTableInfoClues(normRoster, rng) {
  const n = normRoster.length;
  const resNames = ['礼物', '雪花', '糖果', '贺卡'];
  const cnt = { 礼物: 0, 雪花: 0, 糖果: 0, 贺卡: 0 };
  const frontCnt = { 礼物: 0, 雪花: 0, 糖果: 0, 贺卡: 0 };
  const backCnt = { 礼物: 0, 雪花: 0, 糖果: 0, 贺卡: 0 };
  const oddCnt = { 礼物: 0, 雪花: 0, 糖果: 0, 贺卡: 0 };
  const evenCnt = { 礼物: 0, 雪花: 0, 糖果: 0, 贺卡: 0 };

  const mid = Math.floor(n / 2);
  const p1 = normRoster[0].player_no;
  const pMid = normRoster[mid - 1].player_no;
  const pMid1 = normRoster[mid].player_no;
  const pEnd = normRoster[n - 1].player_no;

  for (let i = 0; i < n; i++) {
    const p = normRoster[i];
    const r = p.resource;
    if (cnt[r] === undefined) continue;
    cnt[r]++;
    if (i < mid) frontCnt[r]++;
    else backCnt[r]++;
    if (p.player_no % 2 === 0) evenCnt[r]++;
    else oddCnt[r]++;
  }

  const pool = [];
  // 1. Per-resource total count (4)
  for (const r of resNames) {
    pool.push({
      clue: `本场持有「${r}」的玩家共有 ${cnt[r]} 人。`,
      predicate: { rule: 'T1_CNT', resource: r, count: cnt[r] },
    });
  }
  // 2. Pairwise union count (6)
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const r1 = resNames[i], r2 = resNames[j];
      const total = cnt[r1] + cnt[r2];
      pool.push({
        clue: `本场持有「${r1}」或「${r2}」的玩家合计 ${total} 人。`,
        predicate: { rule: 'T1_PAIR_SUM', resources: [r1, r2], count: total },
      });
    }
  }
  // 3. Pairwise difference / equality (6)
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const r1 = resNames[i], r2 = resNames[j];
      const diff = Math.abs(cnt[r1] - cnt[r2]);
      const clue = diff === 0
        ? `持有「${r1}」和「${r2}」的玩家人数相同。`
        : `持有「${r1}」和「${r2}」的玩家人数相差 ${diff} 人。`;
      pool.push({
        clue,
        predicate: { rule: 'T1_PAIR_DIFF', resources: [r1, r2], diff },
      });
    }
  }
  // 4. Non-owner partner pool count per resource (4)
  for (const r of resNames) {
    const others = n - cnt[r];
    pool.push({
      clue: `除了「${r}」以外，全场其他身份的玩家共有 ${others} 人，均可与「${r}」配对结盟。`,
      predicate: { rule: 'T1_OTHER_CNT', resource: r, count: others },
    });
  }
  // 5. Crowding warning per resource (4)
  for (const r of resNames) {
    if (cnt[r] > 0) {
      pool.push({
        clue: `若本场全部「${r}」玩家（${cnt[r]} 人）都挤进同一个奖池，每人最多只能分到该池的 1/${cnt[r]}。`,
        predicate: { rule: 'T1_CROWD_SHARE', resource: r, count: cnt[r] },
      });
    }
  }
  // 6. Per-resource combo structure reminders (4)
  for (const r of resNames) {
    pool.push({
      clue: `含「${r}」的双身份组合共有 3 种、三身份组合共有 3 种，需靠秘密情报与验证辨别哪些有正式奖池。`,
      predicate: { rule: 'T1_COMBO_SPACE', resource: r },
    });
  }
  // 7. Triple-resource union counts (4)
  for (let i = 0; i < 4; i++) {
    const excl = resNames[i];
    const trio = resNames.filter((_, idx) => idx !== i);
    const total = n - cnt[excl];
    pool.push({
      clue: `本场持有「${trio[0]}」「${trio[1]}」或「${trio[2]}」的玩家合计 ${total} 人。`,
      predicate: { rule: 'T1_TRIPLE_SUM', resources: trio, count: total },
    });
  }
  // 8. Resource spread — emitted ONLY when max !== min (0 or 1)
  const resVals = [cnt.礼物, cnt.雪花, cnt.糖果, cnt.贺卡];
  const maxR = Math.max(...resVals);
  const minR = Math.min(...resVals);
  if (maxR > minR) {
    pool.push({
      clue: `本场人数最多的身份有 ${maxR} 人持有，最少的身份有 ${minR} 人持有。`,
      predicate: { rule: 'T1_RES_SPREAD', max: maxR, min: minR },
    });
  }

  rng.shuffle(pool);
  return pool;
}

// ---------------------------------------------------------------------------
// 6. Tier-1 Selection, 2x2-Entangled Decoy Search & Stratified Tier-2 Builder
// ---------------------------------------------------------------------------
// Only arithmetic ops involving rounded thresholds/sums/diffs can change truth under scaling
// (pool value ordering pv[0]>pv[2]>pv[1]>pv[3]>0 and tv[2]>tv[3]>tv[0]>tv[1]>0 is strict for N=10..40).
const IS_SCALE_SENSITIVE_OP = new Uint8Array(NUM_OPS);
IS_SCALE_SENSITIVE_OP[OP_CMP_BY] = 1;
IS_SCALE_SENSITIVE_OP[OP_SUM_GE] = 1;
IS_SCALE_SENSITIVE_OP[OP_SUM_LE] = 1;
IS_SCALE_SENSITIVE_OP[OP_DIFF_GE] = 1;
IS_SCALE_SENSITIVE_OP[OP_DIFF_LE] = 1;
IS_SCALE_SENSITIVE_OP[OP_RES_PSUM_GE] = 1;
IS_SCALE_SENSITIVE_OP[OP_RES_TSUM_GE] = 1;
IS_SCALE_SENSITIVE_OP[OP_RES_PSUM_GT] = 1;
IS_SCALE_SENSITIVE_OP[OP_RES_TSUM_GT] = 1;
IS_SCALE_SENSITIVE_OP[OP_RES_ALL_GT] = 1;

const SCR_LEAK = new Float64Array(7);
const SCR_TMP_P = new Uint32Array(P_WORDS);
const SCR_TMP_T = new Uint32Array(T_WORDS);
const SCR_B0 = new Uint8Array(1024);
const SCR_B1 = new Uint8Array(1024);
const SCR_B2 = new Uint8Array(1024);
const SCR_B3 = new Uint8Array(1024);
const SCR_BEST_B1 = new Uint8Array(1024);
const SCR_BEST_B2 = new Uint8Array(1024);
const SCR_BEST_B3 = new Uint8Array(1024);
const SCR_SIG16 = new Int32Array(16);
let AXIS_KEY_CACHE = null;

function selectTier1Factor(fs, p0, t0, kTarget, rng, caps = [0.35, 0.30, 0.30], tries = 5, minM1 = 50) {
  const t1List = fs.t1List;
  const cands = [];
  for (let i = 0; i < t1List.length; i++) {
    const item = t1List[i];
    const ok = item.kind === 0
      ? ((item.mask[p0 >>> 5] >>> (p0 & 31)) & 1) !== 0
      : ((item.mask[t0 >>> 5] >>> (t0 & 31)) & 1) !== 0;
    if (ok) cands.push(i);
  }

  let best = null;
  for (let tr = 0; tr < tries; tr++) {
    rng.shuffle(cands);
    const curP = new Uint32Array(P_WORDS);
    curP.fill(0xffffffff);
    const curT = new Uint32Array(T_WORDS);
    curT.fill(0xffffffff);
    fillPApCounts(fs, curP, SCR_CUR_PAP);
    fillTAtCounts(fs, curT, SCR_CUR_TAT, SCR_CUR_TATBT);
    leakCountsInto(fs, SCR_CUR_PAP, SCR_CUR_TAT, SCR_CUR_TATBT, p0, t0, SCR_LEAK);
    let curTot = SCR_LEAK[6];
    let curLt0 = SCR_LEAK[0], curLt1 = SCR_LEAK[1], curLt2 = SCR_LEAK[2];
    let curLm0 = SCR_LEAK[3], curLm1 = SCR_LEAK[4], curLm2 = SCR_LEAK[5];
    const sel = [];
    const usedFams = Object.create(null);

    for (let ci = 0; ci < cands.length; ci++) {
      if (sel.length >= kTarget) break;
      const idx = cands[ci];
      const item = t1List[idx];
      const fam = item.fam;
      if (
        (fam === 'trsum_gt' || fam === 'trsum_lt' || fam === 'trdiff_gt' ||
          fam === 'trdiff_lt' || fam === 'trmax' || fam === 'trmin' || fam === 'cmp_alive_pair') &&
        usedFams[fam]
      ) {
        continue;
      }

      if (item.kind === 0) {
        const m = item.mask;
        for (let w = 0; w < P_WORDS; w++) SCR_TMP_P[w] = curP[w] & m[w];
        fillPApCounts(fs, SCR_TMP_P, SCR_TMP_PAP);
        leakCountsInto(fs, SCR_TMP_PAP, SCR_CUR_TAT, SCR_CUR_TATBT, p0, t0, SCR_LEAK);
      } else {
        const m = item.mask;
        for (let w = 0; w < T_WORDS; w++) SCR_TMP_T[w] = curT[w] & m[w];
        fillTAtCounts(fs, SCR_TMP_T, SCR_TMP_TAT, SCR_TMP_TATBT);
        leakCountsInto(fs, SCR_CUR_PAP, SCR_TMP_TAT, SCR_TMP_TATBT, p0, t0, SCR_LEAK);
      }

      const nextTot = SCR_LEAK[6];
      if (nextTot === curTot) continue; // logically redundant over valid (3,3,4,4) worlds
      if (
        Math.max(SCR_LEAK[0], SCR_LEAK[3]) <= caps[0] + 1e-9 &&
        Math.max(SCR_LEAK[1], SCR_LEAK[4]) <= caps[1] + 1e-9 &&
        Math.max(SCR_LEAK[2], SCR_LEAK[5]) <= caps[2] + 1e-9
      ) {
        sel.push(idx);
        if (item.kind === 0) {
          curP.set(SCR_TMP_P);
          SCR_CUR_PAP.set(SCR_TMP_PAP);
        } else {
          curT.set(SCR_TMP_T);
          SCR_CUR_TAT.set(SCR_TMP_TAT);
          SCR_CUR_TATBT.set(SCR_TMP_TATBT);
        }
        curTot = nextTot;
        curLt0 = SCR_LEAK[0]; curLt1 = SCR_LEAK[1]; curLt2 = SCR_LEAK[2];
        curLm0 = SCR_LEAK[3]; curLm1 = SCR_LEAK[4]; curLm2 = SCR_LEAK[5];
        usedFams[fam] = 1;
      }
    }

    const okMin = curTot >= minM1 ? 1 : 0;
    if (
      !best ||
      sel.length > best.sel.length ||
      (sel.length === best.sel.length && okMin > best.okMin) ||
      (sel.length === best.sel.length && okMin === best.okMin && curTot > best.tot)
    ) {
      best = {
        sel, pMask: curP, tMask: curT,
        lt0: curLt0, lt1: curLt1, lt2: curLt2,
        lm0: curLm0, lm1: curLm1, lm2: curLm2,
        tot: curTot, okMin,
      };
    }
    if (sel.length === kTarget && okMin) break;
  }
  return best;
}

function selectEntangledDecoysFactor(fs, specs, p0, t0, pMask, tMask, targetT2, rng, tries = 12) {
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

  const candT0bSame = [];
  const candT0bAny = [];
  for (let i = 0; i < m1Ts.length; i++) {
    const ts = m1Ts[i];
    if (fs.tBt[ts] === bt0) continue;
    candT0bAny.push(ts);
    if (fs.tAt[ts] === at0) candT0bSame.push(ts);
  }
  const candT0b = candT0bSame.length ? candT0bSame : candT0bAny;

  const candT1a = [];
  for (let i = 0; i < m1Ts.length; i++) {
    const ts = m1Ts[i];
    if (fs.tBt[ts] !== bt0 && fs.validApAt[ap0 * 6 + fs.tAt[ts]]) candT1a.push(ts);
  }
  if (!candT0b.length || !candT1a.length) return null;

  const nS = specs.count;
  const b0 = SCR_B0, b1 = SCR_B1, b2 = SCR_B2, b3 = SCR_B3;
  const sig16 = SCR_SIG16;
  // Evaluate W0 = (p0, t0) ONCE across all tries (and reuse directly in buildTier2Library!)
  evalWorldInto(fs, specs, p0, t0, b0);

  const needCap = Math.max(200, targetT2 + 90);
  const needSide = Math.ceil(targetT2 * 0.45);
  const prefT1a = [];
  const candT1bSame = [];
  const candT1bAny = [];
  const candP1Pref = [];
  const candP1Any = [];

  let best = null;
  for (let tr = 0; tr < tries; tr++) {
    const t0b = rng.choice(candT0b);
    const bt1 = fs.tBt[t0b];
    const at0b = fs.tAt[t0b];

    prefT1a.length = 0;
    for (let i = 0; i < candT1a.length; i++) {
      const ts = candT1a[i];
      if (fs.tBt[ts] !== bt1 && ts !== t0b) prefT1a.push(ts);
    }
    const t1a = rng.choice(prefT1a.length ? prefT1a : candT1a);
    const at1a = fs.tAt[t1a];
    const bt2 = fs.tBt[t1a];

    candT1bSame.length = 0;
    candT1bAny.length = 0;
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

    candP1Pref.length = 0;
    candP1Any.length = 0;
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

    if (fs.tBt[t0b] === bt0 || fs.tBt[t1a] === bt0 || fs.tBt[t1b] === bt0) continue;

    // 4 worlds: W0=(p0,t0), W1=(p1,t0b), W2=(p0,t1a), W3=(p1,t1b)
    evalWorldInto(fs, specs, p1, t0b, b1);
    evalWorldInto(fs, specs, p0, t1a, b2);
    evalWorldInto(fs, specs, p1, t1b, b3);

    sig16.fill(0);
    for (let s = 0; s < nS; s++) {
      sig16[(b0[s] << 3) | (b1[s] << 2) | (b2[s] << 1) | b3[s]]++;
    }
    const a1 = 2 * Math.min(sig16[12], sig16[3]);
    const a2 = 2 * Math.min(sig16[10], sig16[5]);
    const a3 = 2 * Math.min(sig16[9], sig16[6]);
    const cap = a1 + a2 + a3;
    const score = (a3 >= 8 ? 1000000 : 0) + Math.min(a1, a2) * 1000 + cap;
    if (!best || score > best.score) {
      best = { score, cap, worlds4: [[p0, t0], [p1, t0b], [p0, t1a], [p1, t1b]] };
      SCR_BEST_B1.set(b1);
      SCR_BEST_B2.set(b2);
      SCR_BEST_B3.set(b3);
    }
    if (a3 >= 8 && Math.min(a1, a2) >= needSide && cap >= needCap) break;
  }
  return best ? best.worlds4 : null;
}

// Lazy stratified pairing on raw integer spec indices: guarantees exact 50/50 split,
// zero inverse negation pairs, and direct-T/direct-F + deduct-T/deduct-F parity while
// only running scale validation & 64-probe axisKey on candidates actually drawn!
function buildTier2Library(fs, specs, worlds4, poolCfg, targetCount, rng) {
  const nS = specs.count;
  if (!AXIS_KEY_CACHE || AXIS_KEY_CACHE.length !== nS) {
    AXIS_KEY_CACHE = new Array(nS);
  }
  const axCache = AXIS_KEY_CACHE;
  const m0 = SCR_B0, m1 = SCR_BEST_B1, m2 = SCR_BEST_B2, m3 = SCR_BEST_B3;

  const maps = makeScaleMaps(poolCfg);
  const midPairArr = [poolCfg.pairValues[1], poolCfg.pairValues[2]];
  const s0 = scalePTValues(fs, worlds4[0][0], worlds4[0][1], poolCfg, maps);
  const s1 = scalePTValues(fs, worlds4[1][0], worlds4[1][1], poolCfg, maps);
  const s2 = scalePTValues(fs, worlds4[2][0], worlds4[2][1], poolCfg, maps);
  const s3 = scalePTValues(fs, worlds4[3][0], worlds4[3][1], poolCfg, maps);

  const sFam = specs.fam, sOp = specs.op, sA = specs.a, sB = specs.b, sC = specs.c, sDir = specs.dir;
  // Split each bucket directly into direct/deduct integer spec indices (zero object allocations!)
  const d12 = [], e12 = [], d3 = [], e3 = [];
  const d10 = [], e10 = [], d5 = [], e5 = [];
  const d9 = [], e9 = [], d6 = [], e6 = [];

  for (let s = 0; s < nS; s++) {
    const sig = (m0[s] << 3) | (m1[s] << 2) | (m2[s] << 1) | m3[s];
    if (sig !== 12 && sig !== 3 && sig !== 10 && sig !== 5 && sig !== 9 && sig !== 6) continue;
    const isDir = sDir[s] === 1;
    if (sig === 12) (isDir ? d12 : e12).push(s);
    else if (sig === 3) (isDir ? d3 : e3).push(s);
    else if (sig === 10) (isDir ? d10 : e10).push(s);
    else if (sig === 5) (isDir ? d5 : e5).push(s);
    else if (sig === 9) (isDir ? d9 : e9).push(s);
    else (isDir ? d6 : e6).push(s);
  }

  const usedAxes = new Set();
  const paramCache = new Map();

  function validateAndAxis(s, sig) {
    const op = sOp[s], a = sA[s], b = sB[s], c = sC[s];
    if (IS_SCALE_SENSITIVE_OP[op]) {
      const scaledParam = scaleBaseParamInt(op, a, b, c, poolCfg, maps, midPairArr);
      const scaledSig =
        (evalScaledT2Int(s0, op, a, b, scaledParam) ? 8 : 0) |
        (evalScaledT2Int(s1, op, a, b, scaledParam) ? 4 : 0) |
        (evalScaledT2Int(s2, op, a, b, scaledParam) ? 2 : 0) |
        (evalScaledT2Int(s3, op, a, b, scaledParam) ? 1 : 0);
      if (scaledSig !== sig) return null;
      paramCache.set(s, scaledParam);
    }
    let ax = axCache[s];
    if (ax === undefined) {
      ax = canonicalAxisKeyInt(fs, op, a, b, c);
      axCache[s] = ax;
    }
    return usedAxes.has(ax) ? null : ax;
  }

  function makeBucketState(tDir, tDed, fDir, fDed, sigT, sigF) {
    rng.shuffle(tDir); rng.shuffle(tDed); rng.shuffle(fDir); rng.shuffle(fDed);
    return {
      tDir, tDed, fDir, fDed, sigT, sigF,
      itD: 0, ifD: 0, itE: 0, ifE: 0,
      remTD: [], remFD: [], remTE: [], remFE: [],
      dirPairs: [], dedPairs: [], mixPairs: [],
    };
  }

  function drawFromLists(st, tArr, fArr, curKeyT, curKeyF, sigT, sigF, limit, outPairs, remT, remF) {
    let it = st[curKeyT];
    let iff = st[curKeyF];
    while (outPairs.length < limit) {
      let sT = -1, axT = null;
      while (it < tArr.length) {
        const cand = tArr[it++];
        const ax = validateAndAxis(cand, sigT);
        if (ax !== null) { sT = cand; axT = ax; break; }
      }
      if (sT < 0) break;
      let sF = -1, axF = null;
      while (iff < fArr.length) {
        const cand = fArr[iff++];
        const ax = validateAndAxis(cand, sigF);
        if (ax !== null && ax !== axT) { sF = cand; axF = ax; break; }
        if (ax === axT && remF) remF.push(cand);
      }
      if (sF < 0) {
        if (remT) remT.push(sT);
        break;
      }
      usedAxes.add(axT);
      usedAxes.add(axF);
      outPairs.push([sT, sigT, sF, sigF]);
    }
    st[curKeyT] = it;
    st[curKeyF] = iff;
  }

  function drawDir(st, limit) {
    drawFromLists(st, st.tDir, st.fDir, 'itD', 'ifD', st.sigT, st.sigF, limit, st.dirPairs, st.remTD, st.remFD);
  }
  function drawDed(st, limit) {
    drawFromLists(st, st.tDed, st.fDed, 'itE', 'ifE', st.sigT, st.sigF, limit, st.dedPairs, st.remTE, st.remFE);
  }
  function drawMix(st, limit) {
    const tPool = st.remTD.concat(st.tDir.slice(st.itD), st.remTE, st.tDed.slice(st.itE));
    const fPool = st.remFD.concat(st.fDir.slice(st.ifD), st.remFE, st.fDed.slice(st.ifE));
    const tmp = { itM: 0, ifM: 0 };
    drawFromLists(tmp, tPool, fPool, 'itM', 'ifM', st.sigT, st.sigF, limit, st.mixPairs, null, null);
  }

  const half = targetCount >> 1;
  const targetDir = Math.round(half * 0.65);

  const c3 = makeBucketState(d9, e9, d6, e6, 9, 6);
  const c1 = makeBucketState(d12, e12, d3, e3, 12, 3);
  const c2 = makeBucketState(d10, e10, d5, e5, 10, 5);

  // Step 1: Reserve cross-diagonal (9/6) first (~65% direct, then deduct, then spare direct/mix)
  const h3Cap = Math.max(8, Math.floor(half / 5));
  drawDir(c3, Math.round(h3Cap * 0.65));
  drawDed(c3, h3Cap - c3.dirPairs.length);
  if (c3.dirPairs.length + c3.dedPairs.length < h3Cap) {
    drawDir(c3, h3Cap - c3.dedPairs.length);
  }
  if (c3.dirPairs.length + c3.dedPairs.length < h3Cap) {
    drawMix(c3, h3Cap - c3.dirPairs.length - c3.dedPairs.length);
  }
  const h3 = c3.dirPairs.length + c3.dedPairs.length + c3.mixPairs.length;
  if (h3 < 4) return null;

  // Step 2: Balance c1 (12/3) and c2 (10/5) with ~65% direct / ~35% deduct
  const remAfterC3 = half - h3;
  const want1 = Math.floor(remAfterC3 / 2);
  const want2 = remAfterC3 - want1;

  drawDir(c1, Math.min(want1, Math.round(want1 * 0.65)));
  drawDir(c2, Math.min(want2, Math.round(want2 * 0.65)));

  // Top up direct share across c1, c2 ONLY if still below targetDir
  let curDir = c3.dirPairs.length + c1.dirPairs.length + c2.dirPairs.length;
  if (curDir < targetDir) {
    drawDir(c1, Math.min(want1, c1.dirPairs.length + (targetDir - curDir)));
    curDir = c3.dirPairs.length + c1.dirPairs.length + c2.dirPairs.length;
  }
  if (curDir < targetDir) {
    drawDir(c2, Math.min(want2, c2.dirPairs.length + (targetDir - curDir)));
    curDir = c3.dirPairs.length + c1.dirPairs.length + c2.dirPairs.length;
  }

  // Step 3: Fill deduct slots for c1 and c2
  if (c1.dirPairs.length < want1) drawDed(c1, want1 - c1.dirPairs.length);
  if (c2.dirPairs.length < want2) drawDed(c2, want2 - c2.dirPairs.length);

  // Step 4: Cross-fill spare slots (preferring whichever tier keeps direct share closest to 65%)
  const totalPicked = () =>
    c3.dirPairs.length + c3.dedPairs.length + c3.mixPairs.length +
    c1.dirPairs.length + c1.dedPairs.length + c1.mixPairs.length +
    c2.dirPairs.length + c2.dedPairs.length + c2.mixPairs.length;

  const fillOrder = (c3.dirPairs.length + c1.dirPairs.length + c2.dirPairs.length) < targetDir
    ? [drawDir, drawDed]
    : [drawDed, drawDir];
  for (const fn of fillOrder) {
    for (const st of [c1, c2, c3]) {
      const gap = half - totalPicked();
      if (gap <= 0) break;
      const cur = fn === drawDir ? st.dirPairs.length : st.dedPairs.length;
      fn(st, cur + gap);
    }
  }
  for (const st of [c1, c2, c3]) {
    const gap = half - totalPicked();
    if (gap <= 0) break;
    drawMix(st, st.mixPairs.length + gap);
  }

  if (totalPicked() !== half) return null;

  const chosen = [];
  for (const st of [c3, c1, c2]) {
    for (const [sT, sigT, sF, sigF] of st.dirPairs) {
      chosen.push([sT, sigT], [sF, sigF]);
    }
    for (const [sT, sigT, sF, sigF] of st.dedPairs) {
      chosen.push([sT, sigT], [sF, sigF]);
    }
    for (const [sT, sigT, sF, sigF] of st.mixPairs) {
      chosen.push([sT, sigT], [sF, sigF]);
    }
  }
  if (chosen.length !== targetCount) return null;
  rng.shuffle(chosen);

  return chosen.map(([s, sig], idx) => {
    const op = sOp[s], a = sA[s], b = sB[s], c = sC[s];
    const scaledParam = paramCache.has(s)
      ? paramCache.get(s)
      : scaleBaseParamInt(op, a, b, c, poolCfg, maps, midPairArr);
    const opName = OP_NAMES[op];
    return {
      num: idx + 1,
      clue: renderT2Clue(op, a, b, scaledParam),
      truth: (sig & 8) !== 0,
      fact_key: `${opName}:${a}:${b}:${c}`,
      predicate: {
        fam: FAM_NAMES[sFam[s]],
        op: opName,
        a,
        b,
        c,
        scaled_param: scaledParam,
      },
      decoy_mask: sig,
    };
  });
}

// ---------------------------------------------------------------------------
// 7. Main Entrypoint: generateV3Attempt({ roster, seed, variant, checks })
// ---------------------------------------------------------------------------
export function generateV3Attempt({ roster, seed, variant = 'C15', checks = 5 }) {
  const t0 = performance.now();
  const normRoster = normalizeRoster(roster || []);
  const n = normRoster.length;
  const seedHex = typeof seed === 'string' && /^[a-f0-9]{16,64}$/i.test(seed)
    ? seed.toLowerCase()
    : sha256Hex(String(seed ?? `${Date.now()}:${Math.random()}`));
  const cleanVariant = variant === 'A' ? 'A' : 'C15';
  const cleanChecks = Math.max(1, Math.min(5, Math.trunc(Number(checks) || 5)));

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
  const specs = buildT2Specs();
  const rng = createRng(seedHex);
  const poolCfg = computePools(n, cleanVariant);
  // Move points between the highest and lowest slots. Preserve the tier
  // budgets, order and C15 means. Keep world selection on its own RNG.
  const spread = createRng('spread:' + seedHex);
  for (const [slots, high, low, range] of [
    [poolCfg.pairValues, 0, 3, 3], [poolCfg.tripleValues, 2, 1, 4],
  ]) {
    const delta = 1 + spread.int(range);
    slots[high] += delta;
    slots[low] -= delta;
  }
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
  const lt0 = t1Res ? t1Res.lt0 : 1, lt1 = t1Res ? t1Res.lt1 : 1, lt2 = t1Res ? t1Res.lt2 : 1;
  const lm0 = t1Res ? t1Res.lm0 : 1, lm1 = t1Res ? t1Res.lm1 : 1, lm2 = t1Res ? t1Res.lm2 : 1;
  if (Math.max(lt0, lm0) > 0.35 + 1e-9) reasons.push(`best_tri 泄露率超标 (${Math.max(lt0, lm0).toFixed(3)})`);
  if (Math.max(lt1, lm1) > 0.30 + 1e-9) reasons.push(`alive_triples 泄露率超标 (${Math.max(lt1, lm1).toFixed(3)})`);
  if (Math.max(lt2, lm2) > 0.30 + 1e-9) reasons.push(`alive_pairs 泄露率超标 (${Math.max(lt2, lm2).toFixed(3)})`);

  // 3. Select 2x2-Entangled decoy worlds inside M1 & build stratified Tier-2 library
  let worlds4 = null;
  let tier2Clues = null;
  if (reasons.length === 0) {
    worlds4 = selectEntangledDecoysFactor(fs, specs, p0, t0State, t1Res.pMask, t1Res.tMask, targetT2, rng, 12);
    if (!worlds4) {
      reasons.push('未能在 M1 内找到满足 2x2-Entangled 约束的诱饵世界组');
    } else {
      tier2Clues = buildTier2Library(fs, specs, worlds4, poolCfg, targetT2, rng);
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
        m1_size: t1Res ? t1Res.tot : 0,
        best_triple_acc: +lt0.toFixed(4),
        alive_triple_acc: +lt1.toFixed(4),
        alive_pair_acc: +lt2.toFixed(4),
        best_triple_map: +lm0.toFixed(4),
        alive_triple_map: +lm1.toFixed(4),
        alive_pair_map: +lm2.toFixed(4),
        reasons,
      },
      snapshot: null,
    };
  }

  // 4. Construct pools (all 10 combos) & active_combos
  const maps = makeScaleMaps(poolCfg);
  const scaledW0 = scalePTValues(fs, p0, t0State, poolCfg, maps);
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

  const resDegrees = { 礼物: 0, 雪花: 0, 糖果: 0, 贺卡: 0 };
  for (const c of activeCombos) for (const r of c.resources) resDegrees[r]++;

  // 5. Build Tier-1 clues (K_t1 pool_hint + (N - K_t1) table_info — visually indistinguishable!)
  // Reject drafts where a changed spread or rounding would invalidate
  // any guaranteed-true numerical starting hint.
  const triples = Array.from(scaledW0.slice(6)).filter(Boolean).sort((a,b) => a-b);
  const pairSum = r => RES_PAIR_IDX[r].reduce((sum,i) => sum + scaledW0[i], 0);
  for (const index of t1Res.sel) {
    const [op,a,b] = fs.t1List[index].desc;
    const value = op.startsWith('trsum') ? triples[1]+triples[0] : triples[1]-triples[0];
    const limit = Math.round(a * poolCfg.mt);
    if ((op === 'res_psum_gt' && pairSum(a) <= pairSum(b)) ||
        (['trsum_gt','trdiff_gt'].includes(op) && value <= limit) ||
        (['trsum_lt','trdiff_lt'].includes(op) && value >= limit)) {
      return { passed:false, retryable:true, seed:seedHex, snapshot:null,
        audit:{ reasons:['动态档位与初始情报不符，请重抽'] } };
    }
  }
  const poolHintItems = t1Res.sel.map((t1Idx) => {
    const { fam, desc } = fs.t1List[t1Idx];
    return { category: 'pool_hint', clue: renderT1Clue(desc, poolCfg), predicate: { fam, desc } };
  });
  const tableInfoItems = buildTableInfoClues(normRoster, rng)
    .slice(0, Math.max(0, n - kT1))
    .map((item) => ({ category: 'table_info', clue: item.clue, predicate: item.predicate }));

  const combinedT1 = [...poolHintItems, ...tableInfoItems];
  rng.shuffle(combinedT1);
  const usedT1 = new Set();
  const assignedT1 = normRoster.map((player) => {
    const matchIdx = combinedT1.findIndex(
      (item, i) => !usedT1.has(i) && player.resource && item.clue.includes(player.resource),
    );
    if (matchIdx !== -1) {
      usedT1.add(matchIdx);
      return combinedT1[matchIdx];
    }
    const anyIdx = combinedT1.findIndex((_, i) => !usedT1.has(i));
    usedT1.add(anyIdx);
    return combinedT1[anyIdx];
  });
  const tier1Clues = normRoster.map((player, idx) => ({
    player_no: player.player_no,
    clue_code: `T1-${String(idx + 1).padStart(2, '0')}`,
    category: assignedT1[idx].category,
    clue: assignedT1[idx].clue,
    predicate: assignedT1[idx].predicate,
  }));

  // 6. Build decoy_worlds metadata (private audit only)
  const decoyWorlds = worlds4.slice(1).map(([dps, dts], k) => {
    const sw = scalePTValues(fs, dps, dts, poolCfg, maps);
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

  const DIRECT_FAM_SET = new Set([
    'alive_dead', 'exact_val', 'ranked', 'alive_thresh',
    'cmp_alive', 'pair_liveness', 'resource_stats', 'global_val',
  ]);
  let t2True = 0, t2Direct = 0;
  for (let i = 0; i < tier2Clues.length; i++) {
    const c = tier2Clues[i];
    if (c.truth) t2True++;
    if (DIRECT_FAM_SET.has(c.predicate.fam)) t2Direct++;
  }
  const t2False = tier2Clues.length - t2True;
  const t2Deduct = tier2Clues.length - t2Direct;
  const cpuMs = +(performance.now() - t0).toFixed(2);

  const audit = {
    passed: true,
    cpu_ms: cpuMs,
    m1_size: t1Res.tot,
    best_triple_acc: +lt0.toFixed(4),
    alive_triple_acc: +lt1.toFixed(4),
    alive_pair_acc: +lt2.toFixed(4),
    best_triple_map: +lm0.toFixed(4),
    alive_triple_map: +lm1.toFixed(4),
    alive_pair_map: +lm2.toFixed(4),
    resource_degrees: resDegrees,
    t1_pool_count: poolHintItems.length,
    t1_table_count: tableInfoItems.length,
    t2_total: tier2Clues.length,
    t2_true: t2True,
    t2_false: t2False,
    t2_direct_count: t2Direct,
    t2_deduct_count: t2Deduct,
    t2_direct_share: +(t2Direct / tier2Clues.length).toFixed(4),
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
      pairValues: poolCfg.pairValues, tripleValues: poolCfg.tripleValues,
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
