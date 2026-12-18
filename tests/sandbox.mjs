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
console.log('Sandbox tests passed for 2–5 players, private clues, verification, retry and cleanup');
