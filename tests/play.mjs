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
  const roster = await sql("select pact_moderator_roster($1,'resize',3) v", id);
  const users = await sql("select pact_trial_admin($1,'setup') v", id);
  const keys = await Promise.all(
    users.map((u) => sql('select pact_enter($1) v', u.code)),
  );
  const play = (i, op = 'status', data = {}) =>
    sql('select pact_play($1,$2,$3) v', keys[i - 1], op, JSON.stringify(data));
  const open = (kind, demo = false) =>
    play(1, 'open', { kind, demo, item: 1, nonce: crypto.randomUUID() });
  const clock = (min) =>
    db.exec(
      "update pact_admin.sessions set started_at=now()-interval '" +
        min +
        " minutes'",
    );
  const flip = () =>
    db.exec(
      "update pact_admin.rounds set began=now()-interval '11 seconds' where state='playing'",
    );
  assert.equal(
    (await sql('select pact_player_score($1) v', roster[0].token)).points,
    0,
  );
  assert.ok((await open('spot')).error);
  await clock(6);
  await play(1, 'invite', { n: 2 });
  await play(2, 'accept', { team: (await play(2)).invite });
  assert.deepEqual((await play(3)).members, [3]);
  const start = async (kind, demo) => {
    assert.ok((await open(kind, demo)).ok);
    let r = (await play(2)).round;
    for (let n of [1, 2]) assert.ok((await play(n, 'ready', { id: r.id })).ok);
    return (await play(1)).round;
  };
  for (let demo of [true, false]) {
    let r = await start('split', demo);
    assert.equal((await play(3)).round, null);
    let answer = r.fragment + (await play(2)).round.fragment;
    await play(1, 'answer', { id: r.id, answer });
    assert.ok((await play(1, 'answer', { id: r.id, answer })).error);
    let a = await play(1),
      b = await play(2);
    assert.equal(a.intel.length, demo ? 1 : 2);
    if (!demo) assert.deepEqual(a.intel[1], b.intel[1]);
    r = await start('order', demo);
    for (let i of [1, 2])
      await play(i, 'answer', { id: r.id, answer: [2, 3, 4, 1] });
    assert.equal((await play(1)).round.state, 'won');
  }
  for (let kind of ['spot', 'cards']) {
    await open(kind, true);
    let r = (await play(1)).round;
    assert.ok(r.watch);
    await flip();
    assert.equal((await play(1)).round.watch, false);
    await play(1, 'answer', {
      id: r.id,
      answer: kind === 'spot' ? [2, 6, 10] : [1, 2, 3, 4, 5],
    });
    assert.equal((await play(1)).round.state, 'won');
    assert.equal((await play(1)).debits, null);
  }
  // Either nine completes the same straight.
  for (const omit of [5, 6]) {
    await open('cards', true);
    const hand = (await play(1)).round;
    await db.exec(
      `update pact_admin.rounds set puzzle='["5♣","6♥","7♠","8♥","9♣","9♦"]',solution='[5,6]' where state='playing'`,
    );
    await flip();
    assert.equal((await play(1)).round.board, null);
    await play(1, 'answer', {
      id: hand.id,
      answer: [1, 2, 3, 4, 5, 6].filter((n) => n !== omit),
    });
    assert.equal((await play(1)).round.state, 'won');
  }
  assert.equal(
    await sql(
      "select pact_admin.rank5(array['5♣','6♥','7♠','8♥','9♣'])=pact_admin.rank5(array['5♣','6♥','7♠','8♥','9♦']) v",
    ),
    true,
  );
  assert.ok(
    (
      await play(1, 'open', {
        kind: 'spot',
        item: 999,
        nonce: crypto.randomUUID(),
      })
    ).error,
  );
  let payload = { kind: 'spot', nonce: crypto.randomUUID(), item: 1 };
  await play(1, 'open', payload);
  await play(1, 'open', payload);
  assert.equal((await play(1)).debits.length, 1);
  await flip();
  let r = (await play(1)).round;
  await play(1, 'answer', {
    id: r.id,
    answer: await sql(
      'select solution v from pact_admin.rounds where id=$1',
      r.id,
    ),
  });
  assert.equal(typeof (await play(1)).debits[0][4], 'boolean');
  assert.equal((await play(2)).debits, null);
  await start('split', false);
  await play(2, 'leave');
  assert.equal((await play(1)).round.state, 'cancelled');
  await play(1, 'open', {
    ...payload,
    item: 2,
    nonce: crypto.randomUUID(),
    kind: 'cards',
  });
  await play(2, 'invite', { n: 3 });
  await play(3, 'accept', { team: (await play(3)).invite });
  await play(2, 'open', { kind: 'split' });
  const last = (await play(2)).round;
  for (const n of [2, 3]) await play(n, 'ready', { id: last.id });
  assert.equal((await play(2)).round.state, 'playing');
  await clock(29);
  await db.exec('select pact_admin.sweep()');
  assert.equal((await play(1)).round.state, 'expired');
  assert.equal((await play(2)).round.state, 'expired');
  assert.equal((await play(3)).intel.length, 1);
  assert.ok((await open('spot')).error);
  await sql("select pact_trial_admin($1,'rotate',3) v", id);
  assert.ok((await play(3)).error);
  assert.equal((await sql('select pact_trial_admin($1) v', id))[0].cost, 2);
  console.log('PASS');
} catch (e) {
  console.error(
    e.message,
    e.where,
    e.internalQuery,
    e.position,
    e.stack.slice(0, 400),
  );
  process.exitCode = 1;
} finally {
  await db.close();
}
