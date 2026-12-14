import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
const sql = async (q, ...args) => (await db.query(q, args)).rows[0]?.v;
try {
  await db.exec(`create role anon; create role authenticated;create schema auth;create table auth.users(id uuid primary key);
insert into auth.users values(gen_random_uuid());create function auth.uid() returns uuid language sql as 'select id from auth.users';`);
  for (const file of readdirSync('supabase/migrations').sort())
    if (!file.includes('trial_clock'))
      await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
  const directory = (
    action = 'list',
    slot = null,
    person = null,
    name = null,
  ) =>
    sql(
      'select pact_directory($1,$2,$3,$4,$5) v',
      game,
      action,
      slot,
      person,
      name,
    );
  const setup = async () => {
    const id = await sql(
      "insert into pact_admin.sessions(title) values('trial') returning id v",
    );
    await sql("select pact_moderator_roster($1,'resize',2) v", id);
    await sql("select pact_trial_admin($1,'setup') v", id);
    return id;
  };
  let game = crypto.randomUUID();
  await assert.rejects(() => directory());
  await db.exec('insert into pact_admin.moderators select id from auth.users');
  game = await setup();
  const { people, slots } = await directory('assign', 1, null, 'Robin');
  const profile = people[0].id;
  assert.equal(slots[0].profile, profile);
  assert.ok(!slots[0].wish);
  const info = await directory('details', 1);
  assert.ok(info.wish);
  assert.deepEqual(info.clues, [[1, '测试档案 1 号的封蜡是红色。']]);
  assert.equal(JSON.stringify(info).includes('truth'), false);
  await sql(
    "select pact_directory($1,'assign',2,null,'Mira','星使','铃铛') v",
    game,
  );

  await assert.rejects(() => directory('assign', 1, null, 'Other'));
  await assert.rejects(() => directory('append', null, profile));
  await db.exec(
    "update pact_admin.sessions set started_at=now()-interval '8 minutes'",
  );
  const late = await directory('append', null, null, 'Taylor');
  assert.equal(late.slots.length, 3);
  assert.equal(late.people.length, 3);
  const rows = await sql('select pact_trial_admin($1) v', game);
  const token = await sql('select pact_enter($1) v', rows[2].code);
  const state = await sql('select pact_play($1) v', token);
  assert.equal(state.n, 3);
  assert.equal(state.initial, 7);
  assert.equal(state.intel.length, 1);
  assert.equal(state.intel[0][0], 7);
  assert.doesNotMatch(JSON.stringify(state), /Taylor|Robin/);
  await db.exec(
    "update pact_admin.sessions set started_at=now()-interval '29 minutes'",
  );
  await assert.rejects(() => directory('append', null, null, 'Locked'));
  game = await setup();
  const next = await directory('assign', 2, profile);
  assert.equal(next.slots[1].profile, profile);
  assert.equal(next.slots[1].entered, false);
  assert.equal(next.people.length, 3);
  assert.equal(next.slots[1].resource, slots[0].resource);
  const mira = next.people.find((p) => p.name === 'Mira');
  await directory('append', null, mira.id);
  const newRows = await sql('select pact_trial_admin($1) v', game);
  const fresh = await sql(
    'select pact_play(pact_enter($1)) v',
    newRows[2].code,
  );
  assert.equal(fresh.role, '星使');
  assert.equal(fresh.resource, '铃铛');
  assert.equal(fresh.debits, null);
  assert.equal(fresh.history, null);
  assert.deepEqual(fresh.members, [3]);
  assert.equal(fresh.intel.length, 1);
  console.log('Directory PASS');
} catch (e) {
  console.error(e.message, e.where, e.detail);
  process.exitCode = 1;
} finally {
  await db.close();
}
