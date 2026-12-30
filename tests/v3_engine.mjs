import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  computePools,
  recommendedTier2Count,
  computeRosterHash,
  generateV3Attempt,
} from '../v3/engine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_PATH = path.resolve(__dirname, '../v3/engine.js');

const RES_LIST = ['礼物', '雪花', '糖果', '贺卡'];
const DIRECT_FAMS = new Set([
  'alive_dead', 'exact_val', 'ranked', 'alive_thresh',
  'cmp_alive', 'pair_liveness', 'resource_stats', 'global_val',
]);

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
const testNs = [10, 12, 16, 18, 20, 25, 29, 30, 35, 39, 40];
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

// 4. Verify full V3.3 invariants across N = 10, 12, 16, 18, 20, 25, 29, 30, 35, 39, 40
function generateWithRetry(roster, variant, baseSeed) {
  for (let i = 0; i < 20; i++) {
    const res = generateV3Attempt({ roster, seed: `${baseSeed}-${i}`, variant });
    if (res.passed) assert.equal(res.snapshot.config_params.checks_limit, 5);
    if (res.passed) return res;
  }
  throw new Error(`Failed to generate passing V3 attempt for N=${roster.length} (${variant}) in 20 tries`);
}

for (const n of [20,30,40]) {
  const roster = makeRoster(n);
  const base = computePools(n);
  const slots = Array.from({length:12}, () => new Set());
  const sum = xs => xs.reduce((a,b) => a+b,0);
  for (let k=0; k<20; k++) {
    const {snapshot} = generateWithRetry(roster,'C15','reroll-'+n+'-'+k);
    const {pairValues, tripleValues} = snapshot.config_params;
    for (const [values, reference] of [[pairValues,base.pairValues],[tripleValues,base.tripleValues]]) {
      assert.ok(Math.abs(sum(values)-sum(reference)) <= sum(reference)*0.04);
      assert.equal(new Set(values).size,4);
      values.forEach((v,i) => assert.ok(Math.abs(v-reference[i]) <= Math.round(reference[i]*0.1)));
    }
    const inactive = snapshot.pools.filter(p => !p.alive).map(p => p.points);
    [...pairValues,...tripleValues,...inactive].forEach((v,i) => slots[i].add(v));
    for (const p of snapshot.pools.filter(p => p.alive))
      assert.ok((p.kind === 'pair' ? pairValues : tripleValues).includes(p.points));
  }
  assert.ok(slots.every(s => s.size > 1), 'All active and consolation slots must vary');
}
let sample20 = null;
const shareReport = {};

for (const n of testNs) {
  const variant = n === 25 ? 'A' : 'C15';
  const roster = makeRoster(n);
  const res = generateWithRetry(roster, variant, `test-n${n}`);
  const { audit, snapshot } = res;
  if (n === 20) sample20 = snapshot;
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
    if (variant === 'A') assert.equal(dp.points, 0);
    else assert.ok(dp.points > 0 && Math.abs(dp.points - poolCfg.consolationPair) <= Math.max(1, Math.round(poolCfg.consolationPair*0.2)));
  }
  for (const dt of deadTris) {
    assert.equal(dt.alive, false);
    assert.equal(dt.consolation, variant === 'C15');
    if (variant === 'A') assert.equal(dt.points, 0);
    else assert.ok(dt.points > 0 && Math.abs(dt.points - poolCfg.consolationTriple) <= Math.max(1, Math.round(poolCfg.consolationTriple*0.2)));
  }

  // (c) Tier-1 checks: K_t1 = min(8, n), zero dead-pool comparisons, MAP caps, zero prefix/wish/grammar bugs
  const kT1 = Math.min(8, n);
  assert.equal(snapshot.tier1_clues.length, n);
  const poolHints = snapshot.tier1_clues.filter((c) => c.category === 'pool_hint');
  const tableHints = snapshot.tier1_clues.filter((c) => c.category === 'table_info');
  assert.equal(poolHints.length, kT1);
  assert.equal(tableHints.length, n - kT1);

  for (const h of snapshot.tier1_clues) {
    assert.ok(!h.clue.includes('场上资讯'), `Forbidden prefix in Tier-1 @ N=${n}: ${h.clue}`);
    assert.ok(!h.clue.includes('愿望'), `Forbidden wish leak in Tier-1 @ N=${n}: ${h.clue}`);
    assert.ok(!/比.*相同/.test(h.clue), `Grammar bug in Tier-1 @ N=${n}: ${h.clue}`);
    assert.ok(!/单个联盟人数上限/.test(h.clue), `Redundant cap clue in Tier-1 @ N=${n}: ${h.clue}`);
    const spreadMatch = h.clue.match(/最多的资源有\s*(\d+)\s*人.*?最少的资源有\s*(\d+)\s*人/);
    if (spreadMatch) {
      assert.notEqual(spreadMatch[1], spreadMatch[2], `Trivial equal spread clue @ N=${n}: ${h.clue}`);
    }
    assert.ok(h.clue.endsWith('。'), `Tier-1 clue should end with 。 @ N=${n}: ${h.clue}`);
    assert.ok(!h.clue.includes('星星'), `Legacy 星星 leaked in Tier-1 @ N=${n}: ${h.clue}`);
  }
  for (const p of snapshot.pools) {
    assert.ok(!p.resources.includes('星星'), `Legacy 星星 leaked in pool @ N=${n}`);
  }
  for (const h of poolHints) {
    if (h.predicate.fam === 'cmp_alive_pair') {
      const [, a, b] = h.predicate.desc;
      assert.equal(snapshot.pools[a].alive, true, 'Dead-pool Tier-1 comparison (a)');
      assert.equal(snapshot.pools[b].alive, true, 'Dead-pool Tier-1 comparison (b)');
      assert.ok(snapshot.pools[a].points > snapshot.pools[b].points, 'False Tier-1 comparison');
    }
  }
  assert.ok(audit.best_triple_acc <= 0.35 && audit.best_triple_map <= 0.35);
  assert.ok(audit.alive_triple_acc <= 0.30 && audit.alive_triple_map <= 0.30);
  assert.ok(audit.alive_pair_acc <= 0.30 && audit.alive_pair_map <= 0.30);
  const tableTexts = new Set(tableHints.map((c) => c.clue));
  assert.equal(tableTexts.size, tableHints.length, 'Duplicate table_info clue');

  // (d) 2x2-Entangled: best_tri(W0) strictly unique among the 4 worlds
  const bestTriW0 = aliveTris.reduce((a, b) => (a.points > b.points ? a : b)).key;
  assert.equal(snapshot.decoy_worlds.length, 3);
  for (const dw of snapshot.decoy_worlds) {
    assert.notEqual(dw.best_triple, bestTriW0, `Decoy world shares best_tri ${bestTriW0}`);
  }

  // (e) Tier-2: exact count, exact 50/50 split on ALL 4 worlds, unique fact_key & clue text,
  //             polished wording, zero inverse alive/dead pairs, stratified direct share >= 55%
  const expectedT2 = recommendedTier2Count(n);
  assert.equal(snapshot.tier2_clues.length, expectedT2);
  const half = expectedT2 / 2;
  const fkSet = new Set();
  const txtSet = new Set();
  const worldSup = [0, 0, 0, 0];
  let directCount = 0;
  let directTrue = 0;
  for (const c of snapshot.tier2_clues) {
    assert.ok(!fkSet.has(c.fact_key), `Duplicate fact_key: ${c.fact_key}`);
    fkSet.add(c.fact_key);
    assert.ok(!txtSet.has(c.clue), `Duplicate clue text: ${c.clue}`);
    txtSet.add(c.clue);
    assert.ok(!c.clue.includes('拥有主奖池'), `Old clunky wording in Tier-2: ${c.clue}`);
    assert.ok(!c.clue.includes('均没有主奖池'), `Old clunky wording in Tier-2: ${c.clue}`);
    assert.ok(c.clue.endsWith('。'), `Tier-2 clue should end with 。: ${c.clue}`);
    assert.ok(!c.clue.includes('星星'), `Legacy 星星 leaked in Tier-2: ${c.clue}`);
    assert.equal(c.truth, Boolean(c.decoy_mask & 8));
    if (c.decoy_mask & 8) worldSup[0]++;
    if (c.decoy_mask & 4) worldSup[1]++;
    if (c.decoy_mask & 2) worldSup[2]++;
    if (c.decoy_mask & 1) worldSup[3]++;
    if (DIRECT_FAMS.has(c.predicate.fam)) {
      directCount++;
      if (c.truth) directTrue++;
    }
  }
  for (let i = 0; i < 10; i++) {
    assert.ok(!(fkSet.has(`alive:${i}:0:0`) && fkSet.has(`dead:${i}:0:0`)), `Inverse alive/dead pair for ${i}`);
  }
  assert.deepEqual(worldSup, [half, half, half, half], `Asymmetric 4-world support at N=${n}: ${worldSup}`);
  const directShare = directCount / expectedT2;
  shareReport[n] = { directCount, expectedT2, pct: +(directShare * 100).toFixed(1), directTrue, directFalse: directCount - directTrue };
  assert.ok(directShare >= 0.55, `Tier-2 direct share too low at N=${n}: ${(directShare * 100).toFixed(1)}%`);
}
console.log('[PASS] All V3.3 invariants verified across N = 10, 12, 16, 18, 20, 25, 29, 30, 35, 39, 40');
console.log('[STRATIFIED] Direct-clue share N=18:', `${shareReport[18].directCount}/${shareReport[18].expectedT2} (${shareReport[18].pct}%, T=${shareReport[18].directTrue}/F=${shareReport[18].directFalse})`);
console.log('[STRATIFIED] Direct-clue share N=20:', `${shareReport[20].directCount}/${shareReport[20].expectedT2} (${shareReport[20].pct}%, T=${shareReport[20].directTrue}/F=${shareReport[20].directFalse})`);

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

// 6. True cold-start (fresh Node subprocess + dynamic import) AND warm CPU benchmarks
const coldOut = execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '-e',
    `
      const t0 = performance.now();
      const { generateV3Attempt } = await import(${JSON.stringify('file://' + ENGINE_PATH)});
      const tImp = performance.now();
      const resList = ['礼物', '雪花', '糖果', '贺卡'];
      const roster = Array.from({ length: 20 }, (_, i) => ({ player_no: i + 1, resource: resList[i % 4], wish: resList[(i + 1) % 4] }));
      const r = generateV3Attempt({ roster, seed: 'fresh-cold-n20', variant: 'C15', checks: 3 });
      const tEnd = performance.now();
      console.log(JSON.stringify({ importMs: +(tImp - t0).toFixed(2), coldCallMs: +(tEnd - tImp).toFixed(2), cpuMs: r.audit.cpu_ms, passed: r.passed, directShare: r.audit.t2_direct_share ?? null }));
    `,
  ],
  { encoding: 'utf8' }
).trim();
const coldStats = JSON.parse(coldOut);
const coldDirectStr = coldStats.directShare === null ? 'n/a' : `${(coldStats.directShare * 100).toFixed(1)}%`;
console.log(`[BENCH-COLD] Fresh import + first call @ N=20: import=${coldStats.importMs}ms, firstCall=${coldStats.coldCallMs}ms, auditCpu=${coldStats.cpuMs}ms, passed=${coldStats.passed}, direct=${coldDirectStr}`);
  assert.equal(coldStats.passed, true, 'Cold-start benchmark seed should produce a passing snapshot');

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
  `[BENCH-WARM] 10 attempts @ N=30: pass=${passCount}/10, median=${median.toFixed(2)}ms, max=${maxMs.toFixed(2)}ms`
);
assert.ok(coldStats.coldCallMs < 35, `Cold-start call regressed: ${coldStats.coldCallMs}ms`);
assert.ok(median < 10, `Median warm attempt time too slow for Workers Free: ${median.toFixed(2)}ms`);
assert.ok(passCount >= 5, `Pass rate too low: ${passCount}/10`);

// 7. Print 20-player Tier-1 (all 20) and Tier-2 (first 20) for human readability review
console.log('\n=== SAMPLE N=20 TIER-1 (ALL 20) ===');
for (const c of sample20.tier1_clues) {
  console.log(`${c.clue_code} [P${String(c.player_no).padStart(2, '0')} ${c.category === 'pool_hint' ? 'POOL ' : 'TABLE'}] ${c.clue}`);
}
console.log('\n=== SAMPLE N=20 TIER-2 (FIRST 20) ===');
for (const c of sample20.tier2_clues.slice(0, 20)) {
  const tag = DIRECT_FAMS.has(c.predicate.fam) ? 'DIR' : 'DED';
  console.log(`T2-${String(c.num).padStart(2, '0')} [${tag} ${c.truth ? 'T' : 'F'} ${c.predicate.fam}] ${c.clue}`);
}

console.log('\n[ALL TESTS PASSED]');
