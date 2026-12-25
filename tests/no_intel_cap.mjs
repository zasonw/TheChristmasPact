import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite();
const sql = async (q, ...args) => (await db.query(q, args)).rows[0]?.v;
const ok = (x, label = '') => {
  assert.ok(x && !x.error, `${label}: ${JSON.stringify(x)}`);
  return x;
};

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    insert into auth.users values(gen_random_uuid());
    create function auth.uid() returns uuid language sql as 'select id from auth.users';
  `);
  for (const f of readdirSync('supabase/migrations').sort()) {
    if (!f.includes('trial_clock')) {
      await db.exec(readFileSync('supabase/migrations/' + f, 'utf8'));
    }
  }
  await db.exec('insert into pact_admin.moderators select id from auth.users');

  // === Case A: cap IS NULL (4-player trial session) ===
  {
    const id = await sql(
      "insert into pact_admin.sessions(title) values ('no-cap-trial') returning id v",
    );
    assert.equal(await sql("select trial_rules->'checks' v from pact_admin.sessions where id=$1", id), 5);
    await sql("select pact_moderator_roster($1,'resize',4) v", id);
    const users = await sql("select pact_trial_admin($1,'setup') v", id);
    const keys = await Promise.all(
      users.map((u) => sql('select pact_enter($1) v', u.code)),
    );
    const play = (i, op = 'status', data = {}) =>
      sql('select pact_play($1,$2,$3) v', keys[i - 1], op, JSON.stringify(data));

    await db.exec(
      `update pact_admin.sessions set started_at=now()-interval '6 minutes' where id='${id}'`,
    );

    const winAllianceRound = async (a, b, label) => {
      ok(await play(a, 'open', { kind: 'order' }), `${label} open`);
      const r = (await play(a)).round;
      ok(await play(a, 'ready', { id: r.id }), `${label} ready a`);
      const readyB = await play(b, 'ready', { id: r.id });
      assert.notEqual(readyB.error, '成员已达到挑战上限', `${label} hit removed cap`);
      ok(readyB, `${label} ready b`);
      await sql("update pact_admin.rounds set began=now() where id=$1", r.id);
      ok(await play(a, 'answer', { id: r.id, answer: [1, 2, 3, 4] }), `${label} answer a`);
      ok(await play(b, 'answer', { id: r.id, answer: [1, 2, 3, 4] }), `${label} answer b`);
      const st = await play(a);
      assert.equal(st.round.state, 'won', `${label} state`);
      return st;
    };

    const formPair = async (a, b, label) => {
      ok(await play(a, 'invite', { n: b }), `${label} invite`);
      const req = (await play(b)).requests.find((q) => q.status === 'pending' && q.to === b);
      assert.ok(req, `${label} invite request`);
      ok(await play(b, 'accept', { id: req.id }), `${label} accept`);
      assert.deepEqual((await play(a)).members, [a, b].sort((x, y) => x - y));
    };

    const st0 = await play(1);
    assert.equal(st0.allianceLimit, null, 'Case A must have cap IS NULL');
    const baseIntelCount = st0.intel.length;

    await formPair(1, 2, 'A-pair-12');
    for (let i = 1; i <= 3; i++) {
      const st = await winAllianceRound(1, 2, `A-12-win-${i}`);
      assert.equal(st.intel.length, baseIntelCount + i, `A P01 intel after win ${i}`);
    }

    ok(await play(1, 'leave'), 'A P01 leave');
    await formPair(1, 3, 'A-pair-13');
    for (let i = 4; i <= 5; i++) {
      const st = await winAllianceRound(1, 3, `A-13-win-${i}`);
      assert.equal(st.intel.length, baseIntelCount + i, `A P01 intel after win ${i}`);
    }

    const secretCount = await sql(
      `select count(*)::int v from pact_admin.intel where sid=$1 and tier='secret' and 1=any(owners)`,
      id,
    );
    assert.ok(secretCount >= 5, `Case A expected P01 to hold >=5 secret intels, got ${secretCount}`);
    const items = await sql(
      "select json_agg(num) v from pact_admin.intel where sid=$1 and tier='secret' and 1=any(owners)", id,
    );
    const verify = item => play(1, 'open', { kind: 'spot', item, nonce: crypto.randomUUID() });
    for (const item of items.slice(0, 5)) {
      ok(await verify(item), 'verification');
      await sql("update pact_admin.rounds set began=now()-interval '1 minute', deadline=now()-interval '1 second' where sid=$1 and state='playing'", id);
      assert.equal((await play(1)).round.state, 'expired');
    }
    assert.equal((await play(1)).debits.length, 5);
    assert.match((await verify(items[5] ?? items[0])).error, /验证次数已用完/);
    console.log(`Case A PASS: cap IS NULL, P01 won 5 alliance challenges and holds ${secretCount} secret intels (no cap error)`);
  }

  // === Case B: cap IS NOT NULL (V3.1 20-player formal session) ===
  {
    const id = await sql(
      `insert into pact_admin.sessions(
        title, content_version, player_count, roster_limit,
        started_at, briefing_ended_at, duration_minutes, pact29_roster, trial_rules
      ) values (
        'no-cap-v31-20p', '3.0', 20, 20,
        now()-interval '10 minutes', now()-interval '9 minutes', 40,
        array(select generate_series(1,20)),
        '{"starts":4,"wins":3,"checks":3,"games":["relay"],"split":30,"order":30,"relay":30,"common":15,"watch":10,"answer":10}'::jsonb
      ) returning id v`,
    );

    await sql(
      `insert into pact_admin.players(session_id, player_number)
       select $1, n from generate_series(1, 20) n`,
      id,
    );

    const keys = {};
    for (let n = 1; n <= 20; n++) {
      const res = ['gift', 'snowflake', 'candy', 'card'][(n - 1) % 4];
      keys[n] = await sql(
        `insert into pact_admin.identities(sid, n, resource, admitted, credential)
         values ($1, $2, $3, true, gen_random_uuid()) returning credential v`,
        id,
        n,
        res,
      );
    }

    // Seed 20 secret clues (10 true, 10 false) so G2_clue_in_3 and 4+ wins have plenty of stock.
    await sql(
      `insert into pact_admin.intel(sid, num, clue, truth, owners, tier)
       select $1, g, '秘密线索 #' || g, (g % 2 = 1), '{}'::int[], 'secret'
       from generate_series(1, 20) g`,
      id,
    );

    const play = (n, op = 'status', data = {}) =>
      sql('select pact_play($1,$2,$3) v', keys[n], op, JSON.stringify(data));

    const formPair = async (a, b, label) => {
      ok(await play(a, 'invite', { n: b }), `${label} invite`);
      const req = (await play(b)).requests.find((q) => q.status === 'pending' && q.to === b);
      assert.ok(req, `${label} invite request`);
      ok(await play(b, 'accept', { id: req.id }), `${label} accept`);
      assert.deepEqual((await play(a)).members, [a, b].sort((x, y) => x - y));
    };

    const winRelayRound = async (a, b, label) => {
      ok(await play(a, 'draw', { epoch: (await play(a)).epoch }), `${label} draw`);
      ok(await play(a, 'open', { kind: 'relay' }), `${label} open`);
      const r = (await play(a)).round;
      ok(await play(a, 'ready', { id: r.id }), `${label} ready a`);
      const readyB = await play(b, 'ready', { id: r.id });
      assert.notEqual(readyB.error, '成员已达到挑战上限', `${label} hit removed cap`);
      ok(readyB, `${label} ready b`);
      await sql("update pact_admin.rounds set began=now(), puzzle='[1,2]' where id=$1", r.id);
      ok(await play(a, 'answer', { id: r.id, answer: true }), `${label} answer a`);
      ok(await play(b, 'answer', { id: r.id, answer: true }), `${label} answer b`);
      const st = await play(a);
      assert.equal(st.round.state, 'won', `${label} state`);
      return st;
    };

    await formPair(1, 2, 'B-pair-12');
    const initial12 = await play(1);
    assert.equal(initial12.allianceLimit, 3, 'Case B 20p allianceLimit');
    assert.equal(initial12.allianceRemaining, 3, 'Case B [1,2] initial remaining');

    for (let i = 1; i <= 3; i++) {
      const st = await winRelayRound(1, 2, `B-12-win-${i}`);
      assert.equal(st.allianceRemaining, 3 - i, `B [1,2] remaining after win ${i}`);
      assert.equal(st.intel.length, i, `B P01 secret intel count after win ${i}`);
    }

    // Confirm [1,2] itself cannot earn a 4th clue
    ok(await play(1, 'draw', { epoch: (await play(1)).epoch }), 'B-12-blocked draw');
    ok(await play(1, 'open', { kind: 'relay' }), 'B-12-blocked open');
    const blocked = (await play(1)).round;
    ok(await play(1, 'ready', { id: blocked.id }), 'B-12-blocked ready 1');
    const blockedRes = await play(2, 'ready', { id: blocked.id });
    assert.equal(blockedRes.error, '当前成员组合没有剩余情报机会', 'B [1,2] should hit per-combo limit');

    // P01 leaves, pairs with P03 -> remaining resets to 3, wins 4th secret intel
    ok(await play(1, 'leave'), 'B P01 leave');
    await formPair(1, 3, 'B-pair-13');
    const paired13 = await play(1);
    assert.equal(paired13.allianceRemaining, 3, 'Case B [1,3] remaining must reset to 3');

    const after4 = await winRelayRound(1, 3, 'B-13-win-4');
    assert.equal(after4.allianceRemaining, 2, 'Case B [1,3] remaining after 1 win');
    assert.equal(after4.intel.length, 4, 'Case B P01 must hold 4 secret intels');

    const secretCount = await sql(
      `select count(*)::int v from pact_admin.intel where sid=$1 and tier='secret' and 1=any(owners)`,
      id,
    );
    assert.equal(secretCount, 4, `Case B expected P01 to hold 4 secret intels, got ${secretCount}`);
    // Everyone else has collected the remaining stock.
    await sql("update pact_admin.intel set owners=array[4,5] where sid=$1 and tier='secret' and cardinality(owners)=0", id);
    const recycled = await winRelayRound(1, 3, 'recycle');
    assert.equal(recycled.allianceRemaining, 1);
    assert.equal(recycled.intel.length, 5);
    assert.equal(await sql('select count(*)::int v from pact_admin.intel where sid=$1 and owners=array[1,3,4,5]', id), 1);
    await sql("update pact_admin.intel set owners=array[1,4,5] where sid=$1 and tier='secret' and not (owners @> array[1,3])", id);
    const shared = await winRelayRound(1, 3, 'partial overlap');
    assert.equal(shared.allianceRemaining, 0);
    assert.equal(shared.intel.length, 20);
    assert.equal((await play(3)).intel.length, 3);
    assert.equal(await sql('select count(*)::int v from pact_admin.intel where sid=$1 and owners=array[1,3,4,5]', id), 2);
    console.log(`Case B PASS: cap IS NOT NULL (20p V3.1), [1,2] exhausted to 0, [1,3] reset to 3, P01 holds ${secretCount} secret intels`);
  }

  console.log('no_intel_cap PASS');
} catch (e) {
  console.error(e.message, e.where, e.stack?.slice(0, 500));
  process.exitCode = 1;
} finally {
  await db.close();
}
