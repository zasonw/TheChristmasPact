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
  let id = await sql(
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
  assert.ok((await redeem(cards[0].pin)).error);
  assert.ok((await control('init', { cards })).ok);
  for (const resource of ['礼物','星星','糖果','贺卡'])
    sample.initial[resource] = [resource, '扩充测试'];
  sample.pools = [{ id: 'A', resources: ['X', 'Y'], points: 20 }];
  sample.clues = Object.fromEntries(
    Array.from({ length: 48 }, (_, j) => [j + 1, ['测试情报' + (j + 1), true]]),
  );
  await sql(
    "insert into pact_admin.event_content values('2.7',$1)",
    JSON.stringify(sample),
  );
  const ok = (x) => {
    assert.ok(x && !x.error, JSON.stringify(x?.error));
    return x;
  };
  id = ok(await control('cancelSession')).id;
  const status = () => control('status');
  for (const [mode, count] of [
    ['J', 48],
    ['I', 44],
    ['H', 40],
  ]) {
    ok(
      await control('rules', {
        version: (await status()).version,
        mode,
        extended: false,
        starts: 4,
        wins: 3,
        checks: 3,
        duration: 35,
        games: ['split', 'cards'],
      }),
    );
    assert.equal((await status()).intel.length, count);
  }
  let { version, timers } = await status();
  Object.assign(timers, {
    split: 15,
    cardsWatch: 10,
    cardsAnswer: 10,
    spotWatch: 15,
  });
  ok(await control('timers', { version, timers }));
  assert.ok((await control('timers', { version, timers })).error);
  await sql(`update pact_admin.event_content set data=data||jsonb_build_object('starting29',
    jsonb_build_object('basis',(data->'pools')::text,'clues',
      (select jsonb_agg('测试专属线索 '||n order by n) from generate_series(1,40) n)))
    where version='2.7'`);
  await sql('select pact_admin.deal(sid,n) from pact_admin.identities where sid=$1', id);
  ok(await control('open'));
  const keys = [null];
  for (const card of cards) keys.push(ok(await redeem(card.pin)).token);
  const play = (n, op = 'status', data = {}) =>
    sql('select pact_play($1,$2,$3) v', keys[n], op, JSON.stringify(data));
  for (const n of [1, 2, 3]) {
    const player = await play(n);
    assert.deepEqual(player.intel, [[100 + n, `测试专属线索 ${n}`]]);
  }
  const desk = (i, op = 'status', data = {}) =>
    call('station', String(i), op, { sessionId: id, ...data });
  assert.ok((await control('start', { mode: 'formal' })).error);
  ok(await control('start'));
  ok(await control('pause'));
  assert.ok((await play(1, 'invite', { n: 2 })).error);
  ok(await control('resume'));
  ok(await control('endBriefing'));
  ok(await play(1, 'invite', { n: 2 }));
  ok(await play(2, 'accept', { id: (await play(2)).requests[0].id }));
  assert.deepEqual((await play(1)).rules.games, []);
  assert.deepEqual((await play(1)).overview, {
    players: cards.length, allied: 2, alliances: 1, free: cards.length - 2,
  });
  for (const x of await Promise.all(
    [1, 2].map((n) => play(n, 'draw', { epoch: 0 })),
  ))
    ok(x);
  assert.equal((await play(2)).gift, 'split');
  const begin = async (kind, demo = false) => {
    ok(await play(1, 'open', { kind, demo }));
    const r = (await play(1)).round;
    for (const n of (await play(1)).members)
      ok(await play(n, 'ready', { id: r.id }));
    await sql('update pact_admin.rounds set began=now() where id=$1', r.id);
    return r.id;
  };
  const answer = (n, id, answer) => play(n, 'answer', { id, answer });
  const splitDemo = await begin('split', true);
  for (const n of [1, 2]) ok(await answer(n, splitDemo, '7249'));
  assert.equal((await play(1)).round.state, 'won');
  assert.equal((await play(1)).epoch, 0);
  for (const code of ['1111', '0042']) {
    ok(await play(1, 'draw', { epoch: (await play(1)).epoch }));
    const r = await begin('split');
    await sql(
      "update pact_admin.rounds set solution=to_jsonb('0042'::text) where id=$1",
      r,
    );
    ok(await answer(1, r, code));
    assert.equal((await play(2)).round.state, 'playing');
    ok(await answer(2, r, code));
    ok(await answer(2, r, code));
    assert.equal((await play(1)).round.state, code === '0042' ? 'won' : 'lost');
  }
  const item = (await play(1)).round.item;
  assert.equal((await play(3)).intel.length, 1);
  const start = async (i, n) => {
    ok(await play(n, 'pair', { item }));
    const { pair } = ok(
      await desk(i, 'pair', { code: (await play(n)).pair.code }),
    );
    const { gift, version } = ok(await desk(i, 'pick', { pair }));
    assert.equal(gift, 'cards');
    assert.ok(
      (await desk(i, 'start', { kind: gift, pair, version: version - 1 }))
        .error,
    );
    return ok(await desk(i, 'start', { kind: gift, pair, version })).round.id;
  };
  // Use an isolated ledger so both station paths see the same caps.
  await db.exec('begin');
  await sql(`update pact_admin.sessions set trial_rules=trial_rules || '{"checks":5}' where id=$1`,id);
  await sql(`insert into pact_admin.intel(sid,num,clue,truth,owners,tier)
    select $1,j,'test',true,array[1,2],'secret' from generate_series(201,209) j`, id);
  await sql(`insert into pact_admin.rounds(sid,team,members,leader,item,kind,demo,state,began,ended)
    select $1,gen_random_uuid(),array[1,2],1,j,'split',false,'won',now(),now() from generate_series(201,209) j`,id);
  let number = 200;
  const record = async (n,result) => sql(`with r as (
    insert into pact_admin.rounds(sid,members,leader,item,kind,demo,state,began,ended)
    values($1,array[$2::int],$2,$4,'cards',false,$3,now(),now()) returning id)
    insert into pact_admin.debits(attempt,sid,n,nonce) select id,$1,$2,gen_random_uuid() from r`,id,n,result,++number);
  for(let i=0;i<3;i++) await record(1,'won');
  assert.match((await play(1,'pair',{item})).error,/成功验证 3/);
  for(let i=0;i<5;i++) await record(2,'lost');
  assert.match((await play(2,'pair',{item})).error,/次数已用完/);
  await sql('update pact_admin.debits set reversed=true where attempt=(select attempt from pact_admin.debits where sid=$1 and n=1 limit 1)',id);
  ok(await play(1,'pair',{item}));
  const pairing = ok(await desk(2,'pair',{code:(await play(1)).pair.code}));
  const picked = ok(await desk(2,'pick',{pair:pairing.pair}));
  assert.equal(picked.successes,2);
  await record(1,'won');
  assert.match((await desk(2,'start',{kind:picked.gift,pair:pairing.pair,version:picked.version})).error,/成功验证 3/);
  await db.exec('rollback');
  const a = await start(1, 1),
    b = await start(2, 2);
  ok(
    await control('timers', {
      version: (await status()).version,
      timers: { ...timers, cardsWatch: 12 },
    }),
  );
  ok(await control('pause'));
  const frozen = (await desk(1)).now;
  assert.equal((await desk(1)).now, frozen);
  ok(await control('resume'));
  for (const i of [1, 2]) assert.equal((await desk(i)).rules.watch, 10);
  const clear = async (lane, round) =>
    ok(
      await control('clear', {
        lane,
        round,
        reason: '测试',
        fault: true,
        pair: await sql(
          'select valid_until::text v from pact_admin.stations where sid=$1 and lane=$2',
          id,
          lane,
        ),
      }),
    );
  await clear('A', a);
  assert.equal((await desk(2)).round.id, b);
  assert.ok(
    (await control('refund', { round: a, n: 1, reason: '测试' })).error,
  );
  const c = await start(1, 3);
  assert.equal((await desk(1)).rules.watch, 12);
  await sql('update pact_admin.rounds set began=now() where id=$1', c);
  assert.equal(new Set((await desk(1)).round.board).size, 8);
  await sql(
    "update pact_admin.rounds set began=now()-interval '13 seconds' where id=$1",
    c,
  );
  assert.ok(!(await desk(1)).round.board && (await desk(1)).round.target);
  // Exercise every hidden-card target and mistaken suit with controlled fixtures.
  const eight = ['A♠', 'A♥', 'A♦', 'A♣', '2♠', '2♣', 'Q♥', '10♦'];
  for (let pos = 1; pos <= 8; pos++) {
    await sql(
      "update pact_admin.rounds set puzzle=$1,solution=$2,answers='{}',state='playing',ended=null where id=$3",
      JSON.stringify(eight),
      JSON.stringify([pos]),
      c,
    );
    const view = await desk(1);
    assert.equal(view.round.target, eight[pos - 1]);
    assert.ok(!view.round.board);
    const result = await desk(1, 'answer', { pair: view.pair, answer: [pos] });
    assert.equal(result.round.state, 'won');
  }
  assert.equal((await status()).people[2].net, 1);
  assert.equal((await play(3)).debits[0][4], item !== 5);
  assert.ok(!(await play(2)).debits[0][4]);
  await sql(
    "update pact_admin.rounds set solution='[1]',answers='{}',state='playing',ended=null where id=$1",
    c,
  );
  assert.equal(
    (await desk(1, 'answer', { pair: (await desk(1)).pair, answer: [2] })).round
      .state,
    'lost',
  );
  assert.equal((await status()).people[2].net, -1);
  ok(await control('refund', { round: c, n: 3, reason: '测试' }));
  assert.equal((await status()).people[2].net, 0);
  assert.ok(
    (await control('refund', { round: c, n: 3, reason: '测试' })).error,
  );
  await clear('A', c);
  await clear('B', b);
  await sql(
    'update pact_admin.identities set team=(select team from pact_admin.identities where sid=$1 and n=3) where sid=$1 and n>=3',
    id,
  );
  for (const row of (await status()).results) assert.equal(row.alliance, 4);
  const score = {
    expected: (await status()).results.find((x) => x.player === 1).total,
    n: 1,
    delta: 2,
    reason: '测试',
    actionId: crypto.randomUUID(),
  };
  ok(await control('score', score));
  ok(await control('score', score));
  assert.equal(
    (await status()).results.find((x) => x.player === 1).adjustment,
    2,
  );
  if (process.env.SCREENSHOTS)
    await (await import('./screens.mjs')).capture(status, play, desk);
  const time = async (delta) =>
    control('time', { delta, expected: (await status()).stop, reason: '测试' });
  ok(await time(1));
  ok(await time(-1));
  assert.ok((await time(-60)).error);
  const setGames = async (kind) =>
    sql(
      "update pact_admin.sessions set trial_rules=jsonb_set(trial_rules,'{games}',$1) where id=$2",
      JSON.stringify([kind, 'spot']),
      id,
    );
  const draw = async () =>
    ok(await play(1, 'draw', { epoch: (await play(1)).epoch }));
  await setGames('order');
  await draw();
  for (const sequence of [
    [1, 2, 3, 4],
    [4, 3, 2, 1],
  ]) {
    const r = await begin('order', true);
    for (const n of [1, 2]) ok(await answer(n, r, sequence));
    assert.equal((await play(1)).round.state, 'won');
  }
  const order = await begin('order');
  ok(await answer(1, order, [1, 2, 3, 4]));
  ok(await answer(2, order, [2, 1, 3, 4]));
  assert.equal((await play(1)).round.state, 'lost');
  await setGames('relay');
  await draw();
  const demo = await begin('relay', true);
  assert.equal((await play(1)).round.number, 3);
  for (const n of [1, 2]) ok(await answer(n, demo, true));
  await sql(
    'update pact_admin.identities set team=(select team from pact_admin.identities where sid=$1 and n=1) where sid=$1 and n=3',
    id,
  );
  const relay = await begin('relay');
  await sql(
    "update pact_admin.rounds set puzzle='[42,7,19]' where id=$1",
    relay,
  );
  assert.ok((await answer(1, relay, true)).error);
  for (const n of [2, 3, 1]) ok(await answer(n, relay, true));
  assert.equal((await play(3)).round.state, 'won');
  ok(await control('refund', { round: relay, n: 1, reason: '测试' }));
  ok(await control('refund', { round: relay, n: 2, reason: '测试' }));
  await draw();
  const cancelled = await begin('relay');
  ok(
    await control('cancelRound', {
      round: cancelled,
      fault: true,
      reason: '测试',
    }),
  );
  assert.equal((await status()).monitor.held, 0);
  assert.ok((await status()).logs.some((l) => l.op === 'cancelRound' && l.ok));
  const spot = await sql(
    'select to_jsonb(pact_admin.prepare(r)) v from pact_admin.rounds r where id=$1',
    c,
  );
  assert.equal(spot.puzzle.length, 8);
  await sql("update pact_admin.rounds set kind='spot' where id=$1", c);
  for (let trial=0;trial<100;trial++) {
    const puzzle = await sql('select to_jsonb(pact_admin.prepare(r)) v from pact_admin.rounds r where id=$1',c);
    assert.equal(puzzle.puzzle[0].length,9);
    assert.equal(puzzle.puzzle[1].length,9);
    assert.equal(new Set(puzzle.puzzle[0]).size,9);
    assert.equal(new Set(puzzle.puzzle[1]).size,9);
    assert.deepEqual(puzzle.puzzle[0].flatMap((v,i)=>v!==puzzle.puzzle[1][i]?[i+1]:[]),puzzle.solution);
  }
  for (let i=1;i<=9;i++) {
    for (const correct of [true,false]) {
      await sql("update pact_admin.rounds set solution=$1,answers='{}',state='playing',ended=null,deadline=now()+interval '1 minute',began=now()-interval '18 seconds' where id=$2",JSON.stringify([i]),c);
      ok(await sql("select pact_admin.directory_play($1,'answer',$2) v",keys[3],JSON.stringify({id:c,answer:[correct?i:i%9+1]})));
      assert.equal(await sql('select state v from pact_admin.rounds where id=$1',c),correct?'won':'lost');
    }
  }
  // Exercise the formal rules with a frozen roster and the existing relay fixture.
  await sql(
    'update pact_admin.sessions set pact29_roster=array(select generate_series(1,20)) where id=$1',
    id,
  );
  assert.equal((await play(1)).allianceLimit, 3);
  assert.equal((await play(1)).allianceRemaining, 2);
  assert.ok((await play(1, 'invite', { n: 4 })).error);
  for (let i = 0; i < 2; i++) {
    await draw();
    const batchRound = await begin('relay');
    await sql("update pact_admin.rounds set puzzle='[1,2,3]' where id=$1", batchRound);
    for (const n of [1, 2, 3]) ok(await answer(n, batchRound, true));
    const result = await play(1);
    assert.equal(result.round.items.length, 2);
    assert.equal(result.allianceRemaining, 1 - i);
    for (const clue of result.round.items) {
      assert.ok(result.intel.some(([num]) => num === clue));
      ok(await play(4, 'lookup', { item: clue }));
    }
  }
  assert.equal(
    await sql(`select exists(select from pact_admin.rounds r where r.sid=$1
      and r.members=array[1,2,3] and r.state='won' and cardinality(r.clue_batch)=2
      and not exists(select from pact_admin.intel i where i.sid=r.sid and i.num=any(r.clue_batch) and not i.truth)) v`, id),
    true,
  );
  await sql('update pact_admin.sessions set pact29_roster=null where id=$1', id);

  ok(await control('dissolve', { members: [1, 2, 3], n: 1, reason: '测试' }));
  ok(await control('pause'));
  ok(await control('finish'));
  assert.ok((await status()).finished);
  id = ok(await control('reset')).id;
  assert.equal((await status()).timers.cardsWatch, 12);
  const firstPin = await sql("select encode(pin,'hex') v from pact_admin.cards where n=1");
  await sql(`insert into pact_admin.cards(n,qr,pin)
    select n,pact_admin.card_hash('fixture-qr-'||n),pact_admin.card_hash('fixture-pin-'||n)
    from generate_series(6,24) n`);
  await sql(`with added as (
    insert into pact_admin.players(session_id,player_number)
    select $1,n from generate_series(6,24) n returning session_id,player_number
  )
  insert into pact_admin.identities(sid,n) select session_id,player_number from added`, id);
  await sql('update pact_admin.sessions set player_count=24 where id=$1', id);
  const expansion = Array.from({length: 16}, (_, i) => ({
    pin: String(800000+i), qr: (1000+i).toString(16).padStart(64,'0'),
  }));
  assert.ok((await control('expandCards', {expected: 23, cards: expansion})).error);
  const duplicate = expansion.map((card, i) => i === 15 ? expansion[0] : card);
  assert.ok((await control('expandCards', {expected: 24, cards: duplicate})).error);
  assert.equal((await status()).count, 24);
  ok(await control('expandCards', {expected: 24, cards: expansion}));
  assert.equal((await status()).count, 40);
  assert.equal(await sql("select encode(pin,'hex') v from pact_admin.cards where n=1"), firstPin);
  assert.equal((await status()).people.find(p => p.n === 40).resource, '贺卡');
  ok(await control('setRoster', { n: 35, expected: 40 }));
  assert.equal((await status()).rosterLimit, 35);

  ok(await control('open'));
  assert.ok((await redeem(cards[0].pin)).token);
  ok(await control('toggle', { n: 5, enabled: false }));
  assert.ok((await redeem(cards[4].pin)).error);
  ok(await control('toggle', { n: 5, enabled: true }));
  ok(
    await control('replace', {
      n: 5,
      cards: [{ pin: '678901', qr: 'e'.repeat(64) }],
    }),
  );
  assert.ok((await redeem(cards[4].pin)).error);
  assert.ok((await redeem('678901')).token);
  await sql("update pact_admin.identities set admitted=true where sid=$1 and n<=19", id);
  assert.ok((await control('start', {mode:'formal'})).error);
  await sql("update pact_admin.identities set admitted=true where sid=$1 and n=20", id);
  ok(await control('rules', {
    version: (await status()).version, mode: 'H', extended: false, duration: 60,
    starts: 4, wins: 3, checks: 3, games: ['common', 'cards'],
  }));
  ok(await control('start', {mode:'formal'}));
  assert.equal((await status()).formalRoster, 20);
  ok(await control('endBriefing'));
  for (const n of [1,2])
    keys[n] = await sql('update pact_admin.identities set credential=gen_random_uuid() where sid=$1 and n=$2 returning credential v', id,n);
  // Check the production generator for every supported alliance size.
  for (const count of [2,3,4,5]) {
    for (let repeat=0;repeat<20;repeat++) {
      const prepared=await sql("select to_jsonb(pact_admin.prepare(jsonb_populate_record(null::pact_admin.rounds,$1::jsonb))) v",
        JSON.stringify({kind:'common',members:Array.from({length:count},(_,i)=>i+1),sid:id}));
      const boards=Object.values(prepared.puzzle);
      assert.equal(boards.length,count);
      assert.ok(boards.every(b=>b.length===5&&new Set(b).size===5));
      assert.deepEqual(boards[0].filter(v=>boards.every(b=>b.includes(v))),[prepared.solution]);
    }
  }
  // The 20-player boundary was tested through the host action above. Widen
  // this fixture's frozen roster to exercise every supported alliance size.
  await sql('update pact_admin.sessions set pact29_roster=array(select generate_series(1,40)) where id=$1', id);
  for (const n of [3,4,5])
    keys[n] = await sql('update pact_admin.identities set credential=gen_random_uuid() where sid=$1 and n=$2 returning credential v', id,n);

  const finishCommon = async (round, members, correct) => {
    const views = await Promise.all(members.map(async n => (await play(n)).round));
    for (const [i, view] of views.entries()) {
      assert.equal(view.id, round);
      assert.equal(view.kind, 'common');
      assert.equal(new Set(view.board).size, 5);
      assert.equal(view.solution, undefined);
      assert.deepEqual((await play(members[i])).round.board, view.board);
    }
    const intersection = views[0].board.filter(mark => views.every(v => v.board.includes(mark)));
    assert.equal(intersection.length, 1);
    const [symbol] = intersection;
    const last = members.at(-1);
    for (const n of members.slice(0,-1)) ok(await answer(n, round, symbol));
    ok(await answer(1, round, symbol));
    assert.equal((await play(last)).round.state, 'playing');
    const lastAnswer = correct ? symbol : views.at(-1).board.find(mark => mark !== symbol);
    ok(await answer(last, round, lastAnswer));
    return { result: await play(1), last, lastAnswer };
  };

  for (const size of [2,3,4,5]) {
    ok(await play(1, 'invite', {n:size}));
    const invite = (await play(size)).requests.find(q => q.to === size && q.status === 'pending');
    ok(await play(size, 'accept', {id:invite.id}));
    const members = Array.from({length:size}, (_, i) => i+1);
    if (size>2) {
      for (const n of members.slice(0,-1))
        ok(await play(n, 'approve', {id:invite.id}));
    }
    assert.deepEqual((await play(1)).members, members);
    assert.equal((await play(1)).allianceRemaining, 3);
    // Roll back each draw so the scored game and its stock stay untouched.
    for (const kind of ['order','split','relay','common']) {
      await db.exec('begin');
      try {
        await setGames(kind);
        await draw();
        const before = await play(1);
        ok(await play(1, 'open', {kind, demo:true}));
        const demoId = (await play(1)).round.id;
        for (const n of members.slice(1).reverse()) {
          const waiting = (await play(1)).round;
          assert.equal(waiting.state, 'waiting');
          assert.equal(waiting.ready.length, size - n + 1);
          assert.equal((await play(n)).practice.id, demoId);
          ok(await play(n, 'ready', {id:demoId}));
          if (n !== 2) ok(await play(n, 'ready', {id:demoId}));
        }
        await sql('update pact_admin.rounds set began=now() where id=$1', demoId);
        const views = await Promise.all(members.map(async n => (await play(n)).round));
        assert.ok(views.every(v => v.state === 'playing' && v.players.length === size));
        const sequence = [...members];
        let value = [1,2,3,4];
        if (kind === 'order') {
          for (const v of views) assert.deepEqual([...v.board].sort(), value);
        } else if (kind === 'split') {
          const digits = [];
          for (const v of views) for (const [i,d] of v.cells) digits[i-1] = d;
          value = digits.join('');
        } else if (kind === 'relay') {
          assert.equal(new Set(views.map(v => v.number)).size, size);
          sequence.sort((a,b) => views[a-1].number - views[b-1].number);
          value = true;
        } else {
          value = views[0].board.find(x => views.every(v => v.board.includes(x)));
        }
        for (const n of sequence) {
          assert.equal((await play(n)).round.state,'playing');
          ok(await answer(n,demoId,value));
        }
        const after = await play(1);
        assert.equal(after.round.state,'won');
        assert.equal(after.round.items,null);
        assert.equal(after.allianceRemaining,before.allianceRemaining);
        assert.deepEqual(after.intel,before.intel);
      } finally {
        await db.exec('rollback');
      }
    }
    await draw();

    const failed = await begin('common');
    const bad = await finishCommon(failed, members, false);
    assert.equal(bad.result.round.state, 'lost');
    assert.equal(bad.result.allianceRemaining, 3);
    assert.equal(bad.result.round.items, null);

    await draw();
    const timed = await begin('common');
    await sql("update pact_admin.rounds set deadline=now()-interval '1 second' where id=$1", timed);
    const expired = await play(1);
    assert.equal(expired.round.state, 'expired');
    assert.equal(expired.round.items, null);
    assert.equal(expired.allianceRemaining, 3);

    await draw();
    const round = await begin('common');
    const success = await finishCommon(round, members, true);
    const items = success.result.round.items;
    assert.equal(success.result.round.state, 'won');
    assert.equal(success.result.allianceRemaining, 2);
    assert.equal(new Set(items).size, size-1);
    for (const n of members) {
      const player = await play(n);
      assert.ok(items.every(item => player.intel.some(([num]) => num === item)));
    }
    await answer(success.last, round, success.lastAnswer);
    const afterRetry = await play(1);
    assert.deepEqual(afterRetry.round.items, items);
    assert.equal(afterRetry.allianceRemaining, 2);
  }

  await draw();
  ok(await play(1, 'open', {kind:'common', demo:true}));
  const practice = (await play(1)).round.id;
  for (const n of [2,3,4,5]) ok(await play(n, 'ready', {id:practice}));
  await sql('update pact_admin.rounds set began=now() where id=$1', practice);
  const demoResult = await finishCommon(practice, [1,2,3,4,5], true);
  assert.equal(demoResult.result.round.state, 'won');
  assert.equal(demoResult.result.round.items, null);
  assert.equal(demoResult.result.allianceRemaining, 2);
  console.log('Common Symbol 2–5 players, retry, timeout, reconnect and demo isolation PASS');

  console.log('v2.7 PASS');
} finally {
  await db.close();
}
