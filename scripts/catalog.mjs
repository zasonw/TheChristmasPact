// Local operator utility. Never put the private source or generated file under version control.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
const data = { players: {}, initial: {}, clues: {}, pools: [] };
function check(ok) {
  if (!ok) throw Error('Private catalog validation failed');
}
for (const l of readFileSync(process.argv[2], 'utf8').split('\n')) {
  if (!l.startsWith('|')) continue;
  const [a, b, c, d] = l
    .split('|')
    .slice(1)
    .map((x) => x.trim());
  if (/^P\d\d$/.test(a) && /^S/.test(c)) data.players[+a.slice(1)] = [b, c, d];
  if (/^S\d\d$/.test(a)) data.initial[a] = [b, c];
  if (/^I-\d{3}$/.test(a)) {
    check(['真', '假'].includes(c));
    data.clues[+a.slice(2)] = [b, c === '真'];
  }
  if (/^[A-J]$/.test(a) && +c && b.includes('＋'))
    data.pools.push({ id: a, resources: b.split('＋'), points: +c });
}
const { players, initial, clues, pools } = data;
check(
  Object.keys(players).length === 24 &&
    Object.keys(initial).length === 8 &&
    Object.keys(clues).length === 48 &&
    pools.map((x) => x.id).join('') === 'ABCDEFGHIJ',
);
const resources = Object.values(initial).map(([r]) => r);
for (let n = 1; n <= 24; n++) {
  const [r, s, t] = players[n];
  check(initial[s][0] === r && resources.includes(t) && r !== t);
}
check(new Set(pools.map((p) => [...p.resources].sort().join())).size === 10);
for (const [i, total] of [164, 178, 188].entries()) {
  const enabled = pools.slice(0, i + 8);
  check(enabled.reduce((s, p) => s + p.points, 0) === total);
  for (let n = 1; n <= 40 + i * 4; n++) {
    const [raw, truth] = clues[n],
      s = raw.replace(/\s/g, '');
    const pool = (id) => enabled.find((p) => p.id === id);
    const p = pool(s[2]);
    check(p);
    let m, value;
    if ((m = s.match(/为(\d+)分。$/))) value = p.points === +m[1];
    else if ((m = s.match(/需要([两三])种不同资源/)))
      value = p.resources.length === (m[1] === '两' ? 2 : 3);
    else if ((m = s.match(/(高|低)于组合([A-J])/)))
      value =
        m[1] === '高'
          ? p.points > pool(m[2]).points
          : p.points < pool(m[2]).points;
    else if ((m = s.match(/(需要|不能包含|必须包含)(.+)。$/))) {
      check(resources.includes(m[2]));
      value = p.resources.includes(m[2]) !== (m[1] === '不能包含');
    }
    if (value !== truth) throw Error('Catalog mismatch at row ' + n);
  }
}
if (process.argv[3]) {
  const out = resolve(process.argv[3]);
  check(!out.startsWith(process.cwd() + sep));
  writeFileSync(out, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
}
console.log('Private catalog PASS');
