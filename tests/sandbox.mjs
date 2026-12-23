import assert from 'node:assert/strict';
import { sandboxAction } from '../sandbox.js';
const inventory = Array.from({ length: 30 }, (_, i) => ({
  id: 'I-' + String(i + 1).padStart(3, '0'), text: 'Fixture ' + i, truth: i % 2 === 0,
}));
const original = structuredClone(inventory);
for (const count of [2,3,4,5]) {
  let room, now = 0;
  const run = (op, options = {}, host = null) => {
    const write = sandboxAction(room, { op, ...options }, now, host, inventory);
    room = write.room;
    return write.data;
  };
  const guests = Array.from({ length: count }, () => crypto.randomUUID());
  const host = 'authorized host';
  assert.equal(run('create', {}, host).stock, 30);
  for (const key of guests) run('join', { key });
  assert.equal(run('join', { key: guests[0] }).count, count);
  assert.throws(() => run('start', { kind: 'common' }, 'another host'));
  assert.throws(() => run('status', { key: 'unregistered' }));
  for (const kind of ['spot', 'cards']) {
    const key = guests[0];
    const warmup = run('try', { key, kind });
    assert.equal(warmup.round.state, 'countdown');
    assert.equal(warmup.earned, 0);
    assert.equal(warmup.points, 0);
    assert.equal(run('status', {key: guests[1]}).round, null);
    assert.throws(() => run('start', {kind: 'common'}, host));
    now = room.players[0].round.flip;
    const solution = room.players[0].round.solution;
    const won = run('submit', {key, id: warmup.round.id, value: solution});
    assert.equal(won.round.state, 'won');
    assert.equal(won.points, 0);
    assert.equal(won.stars, 3);
    assert.equal(won.stock, 30);
    assert.deepEqual(room.players[0].checks, {});
  }
  for (const won of [false, true, true, true]) {
    const stock = room.stock.length, stars = room.stars;
    run('start', { kind: 'common' }, host);
    const id = room.round.id;
    const shared = room.round.solution;
    now += 3000;
    const players = guests.map(key => run('status', { key }));
    assert.ok(players.every(p => p.round.board.length === 5 && p.round.solution == null));
    assert.deepEqual(players[0].round.board.filter(x => players.every(p => p.round.board.includes(x))), [shared]);
    for (const key of guests) {
      const snapshot = run('status', { key });
      const value = won || key !== guests[0] ? shared : snapshot.round.board.find(x => x !== shared);
      run('submit', { key, id, value, member: count - 1 });
    }
    run('submit', { key: guests[0], id, value: shared });
    const snapshot = run('status', { key: guests[0] });
    assert.equal(snapshot.round.state, won ? 'won' : 'lost');
    assert.equal(snapshot.stars, stars - Number(won));
    assert.equal(snapshot.stock, stock - (won ? count - 1 : 0));
    assert.ok(snapshot.clues.every(clue => !('truth' in clue)));
  }
  assert.equal(room.trueBatch, true);
  const key = guests[0], clue = room.earned[0];
  run('verify', { key, clue: clue.id, kind: 'cards' });
  assert.equal(run('status', { key }).points, -1);
  const id = room.players[0].round.id, solution = room.players[0].round.solution;
  now += 13000;
  const result = run('submit', { key, id, value: solution });
  assert.equal(result.points, 1);
  assert.deepEqual(result.clues[0].check, { state: 'verified', truth: clue.truth });
  assert.equal(run('status', { key: guests[1] }).clues[0].check, undefined);
  assert.throws(() => run('verify', { key, clue: clue.id, kind: 'cards' }));
  assert.equal(run('delete', {}, host).closed, true);
  assert.equal(run('status', { key }).closed, true);
}
assert.deepEqual(inventory, original);

// Test fallback 24-clue inventory when DB intel is empty/null, late 5th player after Round 1, and reset-stars for all 4 alliance games.
{
  let room, now = 0;
  const run = (op, options = {}, host = null, inv = null) => {
    const write = sandboxAction(room, { op, ...options }, now, host, inv);
    room = write.room;
    return write.data;
  };
  const host = 'host-empty-intel';
  const created = run('create', { timers: { spotWatch: 12, spotAnswer: 8 } }, host, []);
  assert.equal(created.stock, 24, 'expected 24-clue fallback inventory');
  assert.equal(created.stars, 3);
  const guests = Array.from({ length: 5 }, () => crypto.randomUUID());
  for (let i = 0; i < 4; i++) run('join', { key: guests[i] });
  // Play and finish Round 1 (split) with 4 players
  run('start', { kind: 'split' }, host);
  assert.throws(() => run('join', { key: guests[4] }), 'cannot join mid-round');
  now += 3000;
  const sol1 = room.round.solution;
  const id1 = room.round.id;
  for (let i = 0; i < 4; i++) run('submit', { key: guests[i], id: id1, value: sol1 });
  assert.equal(run('status', { key: guests[0] }).stars, 2);
  // 5th player joins AFTER Round 1 has ended!
  const fifth = run('join', { key: guests[4] });
  assert.equal(fifth.count, 5);
  assert.equal(fifth.member, 5);
  // Win 2 more rounds to reach 0 stars
  for (const kind of ['order', 'relay']) {
    run('start', { kind }, host);
    const id = room.round.id;
    now += 3000;
    if (kind === 'order') {
      const target = [...room.round.boards[0]];
      for (const k of guests) run('submit', { key: k, id, value: target });
    } else {
      const ordered = [...room.round.solution];
      for (const num of ordered) {
        const idx = room.round.boards.indexOf(num);
        run('submit', { key: guests[idx], id, value: true });
      }
    }
  }
  assert.equal(run('status', { key: guests[4] }).stars, 0);
  // Reset stars and play the 4th alliance game (common) with all 5 players
  const reset = run('reset-stars', {}, host);
  assert.equal(reset.stars, 3);
  assert.ok(reset.stock >= 12);
  run('start', { kind: 'common' }, host);
  const id4 = room.round.id, shared = room.round.solution;
  now += 3000;
  for (const k of guests) run('submit', { key: k, id: id4, value: shared });
  assert.equal(run('status', { key: guests[4] }).round.state, 'won');
  assert.equal(run('status', { key: guests[4] }).stars, 2);
  // Verify solo try honors host timers (spotWatch=12, spotAnswer=8)
  const solo = run('try', { key: guests[4], kind: 'spot' });
  assert.equal(room.players[4].round.watch, 12);
  assert.equal(room.players[4].round.deadline - room.players[4].round.flip, 8000);
  assert.equal(solo.round.state, 'countdown');
}
console.log('Sandbox tests passed for 2–5 players, fallback clues, late 5th join, reset-stars, timers, private clues, verification, retry and cleanup');
