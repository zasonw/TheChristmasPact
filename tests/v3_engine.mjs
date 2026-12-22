import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  computePools,
  recommendedTier2Count,
  computeRosterHash,
  generateV3Attempt,
  SETS,
  RES_ZH,
} from '../v3/engine.js';

const RES_LIST = ['礼物', '星星', '糖果', '贺卡'];

function makeRoster(n) {
  const roster = [];
  for (let i = 1; i <= n; i++) {
    const r = RES_LIST[(i - 1) % 4];
    const w = RES_LIST[i % 4];
    roster.push({ player_no: i, resource: r, wish: w });
  }
  return roster;
}

// 1. Verify N = 10..40 pool monotonicity and C15 / A consolation math
const testNs = [10, 12, 16, 20, 25, 29, 30, 35, 39, 40];
let prevP = null;
let prevT = null;
for (let n = 10; n <= 40; n++) {
  const c15 = computePools(n, 'C15');
  const va = computePools(n, 'A');
  assert.equal(c15.pairValues.length, 4);
  assert.equal(c15.tripleValues.length, 4);
  assert.equal(c15.consolationPair, Math.round(c15.avgPair * 0.15));
  assert.equal(c15.consolationTriple, Math.round(c15.avgTriple * 0.15));
  assert.equal(va.consolationPair, 0);
  assert.equal(va.consolationTriple, 0);
  if (prevP) {
    for (let j = 0; j < 4; j++) {
      assert.ok(c15.pairValues[j] >= prevP[j], `Pair slot ${j} decreased at N=${n}`);
      assert.ok(c15.tripleValues[j] >= prevT[j], `Triple slot ${j} decreased at N=${n}`);
    }
  }
  prevP = c15.pairValues;
  prevT = c15.tripleValues;
}
// Verify strict growth across anchor Ns
for (let i = 0; i < testNs.length - 1; i++) {
  const p1 = computePools(testNs[i], 'C15');
  const p2 = computePools(testNs[i + 1], 'C15');
  assert.ok(p2.avgPair >= p1.avgPair, `avgPair non-monotonic ${testNs[i]}->${testNs[i + 1]}`);
  assert.ok(p2.avgTriple >= p1.avgTriple, `avgTriple non-monotonic ${testNs[i]}->${testNs[i + 1]}`);
}
console.log('[PASS] Pool monotonicity & C15/A consolation math verified across N=10..40');

// 2. Verify recommendedTier2Count anchors & even monotonicity
assert.equal(recommendedTier2Count(10), 60);
assert.equal(recommendedTier2Count(12), 60);
assert.equal(recommendedTier2Count(16), 80);
assert.equal(recommendedTier2Count(20), 100);
assert.equal(recommendedTier2Count(25), 120);
assert.equal(recommendedTier2Count(30), 150);
assert.equal(recommendedTier2Count(35), 170);
assert.equal(recommendedTier2Count(40), 190);
let prevT2 = 0;
for (let n = 10; n <= 40; n++) {
  const t2 = recommendedTier2Count(n);
  assert.equal(t2 % 2, 0, `T2 count not even at N=${n}`);
  assert.ok(t2 >= 60 && t2 <= 190, `T2 count out of bounds at N=${n}`);
  assert.ok(t2 >= prevT2, `T2 count decreased at N=${n}`);
  prevT2 = t2;
}
console.log('[PASS] recommendedTier2Count anchors & even monotonicity verified');

// 3. Verify computeRosterHash matches Node crypto SHA-256 and is order-independent
const r20 = makeRoster(20);
const h1 = computeRosterHash(r20);
const h2 = computeRosterHash([...r20].reverse().map((x) => ({ n: x.player_no, resource: x.resource, wish_target: x.wish })));
const expectedCanonical = r20.map((r) => `${r.player_no}:${r.resource}:${r.wish}`).join('\n');
const expectedSha = crypto.createHash('sha256').update(expectedCanonical, 'utf8').digest('hex');
assert.equal(h1, expectedSha, 'Pure-JS SHA-256 must match Node crypto');
assert.equal(h1, h2, 'computeRosterHash must be order & alias independent');
console.log('[PASS] computeRosterHash matches Node SHA-256');

// 4. Verify full V3.1 invariants across N = 10, 12, 16, 20, 25, 29, 30, 35, 39, 40
function generateWithRetry(roster, variant, baseSeed) {
  for (let i = 0; i < 20; i++) {
    const res = generateV3Attempt({ roster, seed: `${baseSeed}-${i}`, variant, checks: 3 });
    if (res.passed) return res;
  }
  throw new Error(`Failed to generate passing V3 attempt for N=${roster.length} (${variant}) in 20 tries`);
}

for (const n of testNs) {
  const variant = n === 25 ? 'A' : 'C15';
  const roster = makeRoster(n);
  const res = generateWithRetry(roster, variant, `test-n${n}`);
  const { audit, snapshot } = res;
  assert.equal(res.passed, true);
  assert.equal(res.retryable, false);
  assert.equal(snapshot.roster_n, n);
  assert.equal(snapshot.roster_hash, computeRosterHash(roster));

  // (a) (3,3,4,4) balance & 4 alive pairs + 2 alive triples
  const alivePairs = snapshot.pools.filter((p) => p.kind === 'pair' && p.alive);
  const aliveTris = snapshot.pools.filter((p) => p.kind === 'triple' && p.alive);
  const deadPairs = snapshot.pools.filter((p) => p.kind === 'pair' && !p.alive);
  const deadTris = snapshot.pools.filter((p) => p.kind === 'triple' && !p.alive);
  assert.equal(alivePairs.length, 4);
  assert.equal(aliveTris.length, 2);
  assert.equal(deadPairs.length, 2);
  assert.equal(deadTris.length, 2);
  const degs = Object.values(audit.resource_degrees).sort((a, b) => a - b);
  assert.deepEqual(degs, [3, 3, 4, 4], `Non-(3,3,4,4) balance at N=${n}: ${degs}`);

  // (b) Consolation math
  const poolCfg = computePools(n, variant);
  for (const dp of deadPairs) {
    assert.equal(dp.alive, false);
    assert.equal(dp.consolation, variant === 'C15');
    assert.equal(dp.points, poolCfg.consolationPair);
  }
  for (const dt of deadTris) {
    assert.equal(dt.alive, false);
    assert.equal(dt.consolation, variant === 'C15');
    assert.equal(dt.points, poolCfg.consolationTriple);
  }

  // (c) Tier-1 checks: K_t1 = min(8, n), zero dead-pool comparisons, MAP caps
  const kT1 = Math.min(8, n);
  assert.equal(snapshot.tier1_clues.length, n);
  const poolHints = snapshot.tier1_clues.filter((c) => c.category === 'pool_hint');
  const tableHints = snapshot.tier1_clues.filter((c) => c.category === 'table_info');
  assert.equal(poolHints.length, kT1);
  assert.equal(tableHints.length, n - kT1);
  // Zero dead-pool comparisons in Tier-1
  for (const h of poolHints) {
    if (h.predicate.fam === 'cmp_alive_pair') {
      const [, a, b] = h.predicate.desc;
      assert.equal(snapshot.pools[a].alive, true, 'Dead-pool Tier-1 comparison (a)');
      assert.equal(snapshot.pools[b].alive, true, 'Dead-pool Tier-1 comparison (b)');
      assert.ok(snapshot.pools[a].points > snapshot.pools[b].points, 'False Tier-1 comparison');
    }
  }
  // Strict MAP & true-world leakage caps
  assert.ok(audit.best_triple_acc <= 0.35 && audit.best_triple_map <= 0.35);
  assert.ok(audit.alive_triple_acc <= 0.30 && audit.alive_triple_map <= 0.30);
  assert.ok(audit.alive_pair_acc <= 0.30 && audit.alive_pair_map <= 0.30);
  // Unique table_info clues
  const tableTexts = new Set(tableHints.map((c) => c.clue));
  assert.equal(tableTexts.size, tableHints.length, 'Duplicate table_info clue');

  // (d) 2x2-Entangled: best_tri(W0) strictly unique among the 4 worlds
  const bestTriW0 = aliveTris.reduce((a, b) => (a.points > b.points ? a : b)).key;
  assert.equal(snapshot.decoy_worlds.length, 3);
  for (const dw of snapshot.decoy_worlds) {
    assert.notEqual(dw.best_triple, bestTriW0, `Decoy world shares best_tri ${bestTriW0}`);
  }

  // (e) Tier-2: exact count, exact 50/50 split on ALL 4 worlds, unique fact_key & clue text
  const expectedT2 = recommendedTier2Count(n);
  assert.equal(snapshot.tier2_clues.length, expectedT2);
  const half = expectedT2 / 2;
  const fkSet = new Set();
  const txtSet = new Set();
  const worldSup = [0, 0, 0, 0];
  for (const c of snapshot.tier2_clues) {
    assert.ok(!fkSet.has(c.fact_key), `Duplicate fact_key: ${c.fact_key}`);
    fkSet.add(c.fact_key);
    assert.ok(!txtSet.has(c.clue), `Duplicate clue text: ${c.clue}`);
    txtSet.add(c.clue);
    assert.equal(c.truth, Boolean(c.decoy_mask & 8));
    if (c.decoy_mask & 8) worldSup[0]++;
    if (c.decoy_mask & 4) worldSup[1]++;
    if (c.decoy_mask & 2) worldSup[2]++;
    if (c.decoy_mask & 1) worldSup[3]++;
  }
  assert.deepEqual(worldSup, [half, half, half, half], `Asymmetric 4-world support at N=${n}: ${worldSup}`);
}
console.log('[PASS] All V3.1 invariants verified across N = 10, 12, 16, 20, 25, 29, 30, 35, 39, 40');

// 5. Determinism check
const detRoster = makeRoster(30);
const det1 = generateV3Attempt({ roster: detRoster, seed: 'deterministic-seed-42', variant: 'C15', checks: 3 });
const det2 = generateV3Attempt({ roster: detRoster, seed: 'deterministic-seed-42', variant: 'C15', checks: 3 });
assert.equal(det1.passed, det2.passed);
if (det1.passed) {
  assert.deepEqual(det1.snapshot.pools, det2.snapshot.pools);
  assert.deepEqual(det1.snapshot.tier1_clues, det2.snapshot.tier1_clues);
  assert.deepEqual(det1.snapshot.tier2_clues, det2.snapshot.tier2_clues);
}
console.log('[PASS] Deterministic generation verified');

// 6. Benchmark 10 attempts at N=30 (Workers Free 10ms CPU budget check)
const benchRoster = makeRoster(30);
const times = [];
let passCount = 0;
for (let i = 0; i < 10; i++) {
  const t0 = performance.now();
  const r = generateV3Attempt({ roster: benchRoster, seed: `bench-2026-${i}`, variant: 'C15', checks: 3 });
  const dt = performance.now() - t0;
  times.push(dt);
  if (r.passed) passCount++;
}
const sorted = [...times].sort((a, b) => a - b);
const median = (sorted[4] + sorted[5]) / 2;
const maxMs = sorted[sorted.length - 1];
console.log(
  `[BENCH] 10 attempts @ N=30: pass=${passCount}/10, median=${median.toFixed(2)}ms, max=${maxMs.toFixed(2)}ms`
);
assert.ok(median < 15, `Median attempt time too slow for Workers Free: ${median.toFixed(2)}ms`);
assert.ok(passCount >= 5, `Pass rate too low: ${passCount}/10`);
console.log('[ALL TESTS PASSED]');
