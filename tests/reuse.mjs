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
  sample.players[5] = sample.players[1];
  await sql(
    "insert into pact_admin.event_content values('2.3',$1)",
    JSON.stringify(sample),
  );
  const users = await host('trial', { game: id, op: 'setup' });
  assert.ok(users.length, JSON.stringify(users));
  const control = (op, fields = {}) =>
    host('control', { sessionId: id, op, ...fields });
  for (const [lane, k] of [
    ['A', '1'],
    ['B', '2'],
  ]) {
    assert.equal(
      (await host('station-issue', { lane, sessionId: id }, k)).state,
      'WAITING',
    );
    assert.equal(
      (await call('station', k, 'exchange', { key: k.repeat(64) }, k)).reuse,
      false,
    );
  }
  const cards = Array.from({ length: 5 }, (_, i) => ({
    qr: String(i + 1).repeat(64),
    pin: String(i).padStart(6, '0'),
  }));
  const redeem = (key, proof) => call('player', '', 'redeem', { key, proof });
  const play = (key) => sql('select pact_play($1) v', key);
  assert.ok((await redeem(cards[0].pin)).error);
  assert.ok((await control('init', { cards })).ok);
  assert.equal((await control('status')).people.length, 5);
  const initial = await control('status');
  assert.equal(initial.monitor.rules.checks, 5);
  // Legacy configure accepts at most three checks. Exercise it separately
  // from the current host's rules action, which supports five.
  assert.ok((await control('configure', {
    duration: 28,
    settings: { ...initial.monitor.rules, checks: 3 },
  })).ok);
  const configured = await control('status');
  assert.equal(configured.duration, 28);
  assert.equal(configured.monitor.rules.checks, 3);
  assert.ok((await control('rules', {
    version: configured.version,
    duration: 28,
    games: initial.monitor.rules.games,
    extended: false,
    checks: 5,
  })).ok);
  assert.ok((await control('open')).ok);
  const resize = (n, expected) => control('setRoster', { n, expected });
  assert.ok((await resize(1, 5)).error);
  assert.ok((await resize(6, 5)).error);
  assert.ok((await resize(2, 5)).ok);
  assert.ok((await resize(4, 5)).error);
  assert.equal((await control('status')).people.length, 2);
  assert.ok((await redeem(cards[3].qr)).error);
  assert.ok((await redeem(cards[3].pin)).error);
  assert.ok((await resize(5, 2)).ok);
  assert.ok((await redeem(cards[3].pin)).token);
  assert.ok((await resize(3, 5)).error);
  assert.ok((await resize(4, 5)).ok);
  const first = await redeem(cards[0].qr);
  assert.equal((await play(first.token)).n, 1);
  assert.ok((await control('status')).people[0].wish);
  assert.equal('wish' in (await play(first.token)), false);
  const next = await redeem(cards[0].pin);
  assert.equal(next.confirm, 1);
  const second = await redeem(cards[0].pin, next.proof);
  assert.ok((await play(first.token)).error);
  assert.equal((await play(second.token)).n, 1);
  await control('note', { n: 1, note: 'only host' });
  assert.equal((await control('status')).people[0].note, 'only host');
  assert.ok(!JSON.stringify(await play(second.token)).includes('only host'));
  assert.ok((await control('endBriefing')).error);
  assert.ok((await control('start')).ok);
  const briefing = await play(second.token);
  assert.equal(briefing.active, false);
  assert.equal((await control('status')).briefingEndedAt, null);
  assert.ok((await call('station', '1', 'status')).waiting);
  assert.ok((await control('endBriefing')).ok);
  const early = (await control('status')).briefingEndedAt;
  assert.ok(early);
  assert.ok((await control('endBriefing')).ok);
  assert.equal((await control('status')).briefingEndedAt, early);
  const active = await play(second.token);
  assert.equal(active.active, true);
  assert.equal(active.stop, briefing.stop);
  for (const lane of ['1','2']) {
    const desk = await call('station', lane, 'status');
    assert.ok(!desk.waiting && !desk.error);
  }
  assert.ok((await resize(5, 4)).error);
  assert.ok((await control('finish')).ok);
  assert.ok((await control('status')).finished);
  assert.ok((await control('endBriefing')).error);
  const ended = await play(second.token);
  assert.equal('wish' in ended, false);
  assert.equal('wish_points' in ended.final, false);
  assert.equal(typeof ended.final.total, 'number');
  const reset = await control('reset');
  assert.ok(reset.id && reset.id !== id);
  assert.deepEqual(await control('reset'), reset);
  assert.ok((await control('open')).error);
  assert.ok((await play(second.token)).error);
  assert.ok((await redeem(cards[0].pin)).error);
  const state = await control('status');
  assert.equal(state.people[0].note, '');
  assert.equal(state.admission, false);
  assert.equal(state.briefingEndedAt, null);
  assert.equal(state.rosterLimit, 4);
  assert.equal(state.count, 5);
  assert.equal(state.people.length, 4);
  assert.equal(state.duration, 28);
  assert.equal(state.monitor.rules.checks, 5);
  for (const k of ['1', '2']) {
    assert.equal((await call('station', k, 'status', {})).sessionId, reset.id);
    assert.ok(
      (await call('station', k, 'pair', { sessionId: id, code: '12345678' }))
        .error,
    );
  }
  await control('open', { sessionId: reset.id });
  assert.equal((await play((await redeem(cards[0].pin)).token)).n, 1);
  await control('toggle', { sessionId: reset.id, n: 1, enabled: false });
  assert.ok((await redeem(cards[0].qr)).error);
  console.log('Reusable cards and station reset PASS');
} finally {
  await db.close();
}
