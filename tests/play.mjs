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
  const config = (await play(1)).rules;
  const configure = (options) =>
    sql(
      "select pact_trial_admin($1,'configure',null,$2) v",
      id,
      JSON.stringify(options),
    );
  await configure({ ...config, games: ['split'], watch: 7 });
  assert.equal((await play(1)).rules.watch, 7);
  await assert.rejects(() => configure({ ...config, wins: 10 }));
  await configure(config);
  await clock(6);
  await assert.rejects(() => configure(config));
  await assert.rejects(() =>
    sql("select pact_moderator_roster($1,'score',null,1,2,0) v", id),
  );
  await play(1, 'invite', { n: 4 });
  const invitation = (await play(4)).requests[0];
  assert.ok((await play(3, 'accept', { id: invitation.id })).error);
  await db.exec(
    "update pact_admin.requests set expires=now()-interval '1 second'",
  );
  assert.ok((await play(4, 'accept', { id: invitation.id })).error);
  assert.equal((await play(1)).requests[0].status, 'expired');
  await play(1, 'invite', { n: 3 });
  const no = (await play(3)).requests[0];
  await play(3, 'decline', { id: no.id });
  assert.equal((await play(3)).requests[0].status, 'rejected');
  await play(1, 'invite', { n: 2 });
  await play(2, 'accept', { id: (await play(2)).requests[0].id });
  assert.deepEqual((await play(3)).members, [3]);
  const advance = () =>
    db.exec(
      "update pact_admin.rounds set began=now(),deadline=deadline-interval '3 seconds' where state='playing' and began>now()",
    );
  const start = async (kind, demo) => {
    assert.ok((await open(kind, demo)).ok);
    let r = (await play(1)).round;
    for (let n of [1, 2]) assert.ok((await play(n, 'ready', { id: r.id })).ok);
    assert.ok((await play(1)).round.countdown);
    await advance();
    return (await play(1)).round;
  };
  for (let demo of [true, false]) {
    let r = await start('split', demo);
    assert.equal((await play(3)).round, null);
    let answer = [...r.cells, ...(await play(2)).round.cells]
      .sort((a, b) => a[0] - b[0])
      .map((x) => x[1])
      .join('');
    assert.equal(answer.length, 4);
    if (demo) assert.equal(answer, '7249');
    assert.ok((await play(2, 'answer', { id: r.id, answer })).error);
    await play(1, 'answer', { id: r.id, answer });
    assert.ok((await play(1, 'answer', { id: r.id, answer })).ok);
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
    await advance();
    assert.ok((await play(1)).round.watch);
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
  await play(1, 'invite', { n: 3 });
  const rejected = (await play(3)).requests.find(
    (q) => q.status === 'pending',
  ).id;
  await play(3, 'accept', { id: rejected });
  await play(1, 'approve', { id: rejected });
  await play(2, 'reject', { id: rejected });
  assert.deepEqual((await play(3)).members, [3]);
  const join = async (n) => {
    await play(1, 'invite', { n });
    const id = (await play(n)).requests.find((q) => q.status === 'pending').id;
    await play(n, 'accept', { id });
    for (let i = 1; i < n; i++) {
      assert.deepEqual((await play(n)).members, [n]);
      await play(i, 'approve', { id });
    }
    assert.equal((await play(n)).intel.length, 1);
    assert.equal((await play(n)).members.length, n);
  };
  for (let n of [3, 4]) {
    await join(n);
    assert.ok((await open('split')).ok);
    const id = (await play(1)).round.id;
    for (let i = 1; i <= n; i++) await play(i, 'ready', { id });
    await advance();
    const cells = [];
    for (let i = 1; i <= n; i++) {
      const own = (await play(i)).round.cells;
      assert.equal(own.length, n === 3 ? 2 : 1);
      cells.push(...own);
    }
    assert.equal(new Set(cells.map((x) => x[0])).size, n === 3 ? 6 : 4);
    if (n === 3) await play(1, 'quit', { id });
  }
  await play(2, 'leave');
  assert.equal((await play(1)).round.state, 'changed');
  await play(1, 'open', {
    ...payload,
    item: 2,
    nonce: crypto.randomUUID(),
    kind: 'cards',
  });
  await play(3, 'leave');
  await play(4, 'leave');
  await play(4, 'invite', { n: 3 });
  await play(3, 'accept', {
    id: (await play(3)).requests.find((x) => x.status === 'pending').id,
  });
  await play(4, 'open', { kind: 'split' });
  const last = (await play(4)).round;
  for (const n of [4, 3]) await play(n, 'ready', { id: last.id });
  assert.equal((await play(4)).round.state, 'playing');
  await clock(27.9);
  assert.equal(
    (
      await play(4, 'open', {
        kind: 'spot',
        item: 1,
        nonce: crypto.randomUUID(),
      })
    ).error,
    '剩余时间不足',
  );
  assert.equal((await play(4)).debits, null);
  await clock(29);
  await db.exec('select pact_admin.sweep()');
  assert.equal((await play(1)).round.state, 'expired');
  assert.equal((await play(4)).round.state, 'expired');
  assert.equal((await play(3)).intel.length, 1);
  assert.ok((await open('spot')).error);
  await sql("select pact_trial_admin($1,'rotate',3) v", id);
  assert.ok((await play(3)).error);
  assert.equal((await sql('select pact_trial_admin($1) v', id))[0].cost, 2);
  const monitor = await sql("select pact_trial_admin($1,'monitor') v", id);
  assert.equal(monitor.cost, 2);
  assert.equal(monitor.held, 0);
  assert.doesNotMatch(
    JSON.stringify(monitor),
    /solution|truth|credential|puzzle|clue|answers/,
  );
  await clock(10);
  const stationKey = await sql('select pact_start_station($1) v', id);
  const desk = (op, data = {}) =>
    sql(
      'select pact_station($1,$2,$3) v',
      stationKey,
      op,
      JSON.stringify(data),
    );
  await play(4, 'pair', { item: 1 });
  const code = (await play(4)).pair.code;
  const paired = await desk('pair', { code });
  assert.equal(paired.n, 4);
  assert.ok(
    (
      await play(4, 'open', {
        kind: 'spot',
        item: 1,
        nonce: crypto.randomUUID(),
      })
    ).error,
  );
  const started = await desk('start', { kind: 'spot', pair: paired.pair });
  assert.equal(started.round.state, 'playing');
  assert.ok((await desk('start', { kind: 'spot', pair: paired.pair })).error);
  await flip();
  const current = await desk('status');
  assert.ok(current.round.board);
  assert.equal((await play(4)).round.board, undefined);
  const answer = await sql(
    'select solution v from pact_admin.rounds where id=$1',
    started.round.id,
  );
  const won = await desk('answer', { answer, pair: current.pair });
  assert.equal(won.round.state, 'won');
  assert.doesNotMatch(
    JSON.stringify(won),
    /debits|solution|truth|credential|puzzle|clue|answers/,
  );
  assert.equal((await play(4)).debits.length, 1);
  assert.equal(typeof (await play(4)).debits[0][4], 'boolean');
  assert.ok((await desk('clear', { pair: won.pair })).idle);
  assert.ok((await desk('pair', { code })).error);
  await play(4, 'pair', { item: 2 });
  const stale = (await play(4)).pair.code;
  const replacement = await sql("select pact_trial_admin($1,'rotate',4) v", id);
  await sql('select pact_enter($1) v', replacement[3].code);
  assert.ok((await desk('pair', { code: stale })).error);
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
