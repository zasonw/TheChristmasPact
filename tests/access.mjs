import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
const sql = async (q, ...args) => (await db.query(q, args)).rows[0]?.v;
try {
  await db.exec(`create role anon; create role authenticated;create schema auth;create table auth.users(id uuid primary key);
insert into auth.users values(gen_random_uuid());create function auth.uid() returns uuid language sql as 'select id from auth.users';`);
  for (const f of readdirSync('supabase/migrations').sort())
    if (!f.includes('trial_clock'))
      await db.exec(readFileSync('supabase/migrations/' + f, 'utf8'));
  await db.exec('insert into pact_admin.moderators select id from auth.users');
  const id = await sql(
    "insert into pact_admin.sessions(title) values ('trial') returning id v",
  );
  const roster = await sql("select pact_moderator_roster($1,'resize',4) v", id);
  await db.exec(`delete from pact_admin.moderators;
insert into pact_admin.worker_credentials values(sha256(convert_to(repeat('a',64),'UTF8')));
insert into pact_admin.access_links(role,token_hash,expires_at) values('admin',sha256(convert_to(repeat('b',64),'UTF8')),now()+interval '1 day');`);
  const call = (role, dev, op, payload = {}, issued = 'c') =>
    sql(
      "select pact_worker(repeat('a',64),$1, $2,$3,$4,$5,'local') v",
      role,
      op,
      dev.repeat(64),
      JSON.stringify(payload),
      issued.repeat(64),
    );
  const host = (...args) => call('admin', 'c', ...args);
  assert.equal((await host('exchange', { key: 'b'.repeat(64) })).reuse, false);
  assert.equal((await host('session')).id, id);
  const sample = {
    players: {
      1: ['X', 'S01', 'Y'],
      2: ['Y', 'S02', 'X'],
      3: ['X', 'S01', 'Y'],
      4: ['Y', 'S02', 'X'],
    },
    initial: { S01: ['X', 'one'], S02: ['Y', 'two'] },
    clues: { 5: ['sample', false] },
    pools: [{ id: 'test', resources: ['X', 'Y'], points: 40 }],
  };
  await sql(
    "insert into pact_admin.event_content values('2.3',$1)",
    JSON.stringify(sample),
  );
  const users = await host('trial', { game: id, op: 'setup' });
  assert.ok(users.length, JSON.stringify(users));
  const keys = await Promise.all(
    users.map((u) => sql('select pact_enter($1) v', u.code)),
  );
  const play = (i, op = 'status', data = {}) =>
    sql('select pact_play($1,$2,$3) v', keys[i], op, JSON.stringify(data));
  const station = (i, ...args) => call('station', i ? 'e' : 'd', ...args);
  for (const i of [0, 1]) {
    const lane = i ? 'B' : 'A',
      k = i ? '2' : '1';
    const issue = await host('station-issue', { lane, sessionId: id }, k);
    assert.equal(issue.state, 'WAITING', JSON.stringify(issue));
    assert.equal(
      (await station(i, 'exchange', { key: k.repeat(64) }, i ? 'e' : 'd'))
        .reuse,
      false,
    );
  }
  await db.exec(`update pact_admin.sessions set started_at=now()-interval '6 minutes';
update pact_admin.intel set owners=array[1,2] where num=5;
insert into pact_admin.rounds(sid,team,members,leader,kind,demo,state,item) select id,gen_random_uuid(),array[1,2],1,'split',false,'won',5 from pact_admin.sessions;`);
  assert.deepEqual(await play(2, 'lookup', { item: 5 }), { ok: true });
  for (const item of [103, 6, '5%']) {
    assert.equal(
      (await play(2, 'lookup', { item })).error,
      '这个编号目前无法验证',
    );
    assert.ok((await play(2, 'pair', { item })).error);
  }
  assert.equal((await play(2)).debits, null);
  assert.equal((await play(2)).intel.length, 1);
  for (const i of [0, 1]) {
    assert.ok((await play(i, 'pair', { item: 5 })).ok);
    const { pair } = await station(i, 'pair', {
      code: (await play(i)).pair.code,
    });
    assert.ok(pair);
    const { gift } = await station(i, 'pick', { pair });
    assert.ok(gift);
    assert.equal((await station(i, 'pick', { pair })).gift, gift);
    const start = await station(i, 'start', { pair, kind: gift });
    assert.equal(start.round?.state, 'playing', JSON.stringify(start));
    assert.ok((await station(i, 'start', { pair, kind: gift })).error);
    assert.equal((await play(i)).debits.length, 1);
    assert.equal(
      await sql(
        'select claimed_item v from pact_admin.debits where n=$1',
        i + 1,
      ),
      5,
    );
  }
  // Even a second, distinct attempt ID cannot take the same player's claim.
  await assert.rejects(
    db.exec(`with duplicate as (
    insert into pact_admin.rounds(sid,members,leader,kind,demo,item)
    select sid,members,leader,kind,false,item from pact_admin.rounds
    where team is null and leader=1 returning id,sid,leader
  ) insert into pact_admin.debits(attempt,sid,n,nonce)
    select id,sid,leader,gen_random_uuid() from duplicate`),
    (e) => e.constraint === 'verification_claim',
  );
  await host('station-close', { lane: 'A', sessionId: id });
  assert.ok((await station(0, 'status')).error);
  assert.equal((await station(1, 'status')).n, 2);
  assert.ok(
    (await host('trial', { game: id, op: 'note', slot: 1, note: 'private' }))
      .ok,
  );
  assert.ok(!JSON.stringify(await play(0)).includes('private'));
  await db.exec(`update pact_admin.rounds set state=case when leader=1 then 'won' else 'expired' end where team is null;
  update pact_admin.stations set valid_until=now()-interval '1 minute';`);
  for (const i of [0, 1]) assert.ok((await play(i, 'pair', { item: 5 })).error);
  assert.ok((await play(2, 'pair', { item: 5 })).ok);
  const third = await station(1, 'pair', { code: (await play(2)).pair.code });
  assert.equal(third.n, 3);
  const { gift } = await station(1, 'pick', { pair: third.pair });
  assert.equal(
    (await station(1, 'start', { pair: third.pair, kind: gift })).round.state,
    'playing',
  );
  assert.equal((await play(2)).intel.length, 1);
  assert.equal((await play(2)).debits[0][4], null);
  assert.deepEqual(
    await sql('select owners v from pact_admin.intel where num=5'),
    [1, 2],
  );
  await db.exec(`
update pact_admin.identities set team=(select team from pact_admin.identities where n=1) where n=2;
update pact_admin.identities set team=(select team from pact_admin.identities where n=3) where n=4;
`);
  const finish = () => host('session', { action: 'finish', session_id: id });
  const ended = await finish();
  assert.equal(ended.phase, 'LOCKED', JSON.stringify(ended));
  assert.equal((await finish()).lock_at, ended.lock_at);
  assert.equal((await station(1, 'status')).ended, true);
  assert.equal((await play(2)).active, false);
  assert.ok((await play(0, 'pair', { item: 5 })).error);
  const results = await host('trial', { op: 'results', game: id });
  assert.deepEqual(
    results.map((r) => r.total),
    [13, 12, 11, 11],
  );
  assert.deepEqual(
    results.map((r) => r.rank_no),
    [1, 2, 3, 3],
  );
  assert.deepEqual(await host('trial', { op: 'results', game: id }), results);
  assert.equal((await play(0)).final.total, 13);
  assert.equal((await play(0)).final.rank_no, undefined);
  const fresh = await host('session', {
    action: 'create',
    session_title: 'New game',
  });
  assert.equal(fresh.phase, 'LOBBY');
  const briefing = await host('session', {
    action: 'start',
    session_id: fresh.id,
  });
  assert.equal(
    Date.parse(briefing.lock_at) - Date.parse(briefing.started_at),
    35 * 60000,
  );
  assert.equal(
    (await host('session', { action: 'finish', session_id: fresh.id })).phase,
    'LOCKED',
  );
  console.log('PASS');
} finally {
  await db.close();
}
