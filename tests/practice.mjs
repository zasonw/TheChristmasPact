import assert from 'node:assert/strict';
import {
  makeRound,
  phase,
  practiceAction,
  practiceView,
  submit,
} from '../practice.js';

const now = Date.now();
for (const members of [2, 3, 4, 5]) {
  const r = makeRound({ kind: 'common', members }, now);
  assert.ok(r.boards.every((board) => new Set(board).size === 5));
  assert.deepEqual(
    r.boards[0].filter((s) => r.boards.every((board) => board.includes(s))),
    [r.solution],
  );
  for (let i = 0; i < members; i++) submit(r, i, r.solution, now);
  assert.equal(r.result, 'won');
}
const split = makeRound({ kind: 'split', members: 2 }, now);
split.solution = '0042';
submit(split, 0, '0042', now);
submit(split, 0, '7777', now);
assert.equal(split.submissions[0], '0042');
submit(split, 1, '0043', now);
assert.equal(split.result, 'lost');
const relay = makeRound({ kind: 'relay', members: 3 }, now);
relay.boards = [42, 7, 19];
relay.solution = [7, 19, 42];
assert.throws(() => submit(relay, 0, true, now), /先等队友/);
for (const i of [1, 2, 0]) submit(relay, i, true, now);
assert.equal(relay.result, 'won');
const order = makeRound({ kind: 'order', members: 2 }, now);
submit(order, 0, order.boards[0], now);
submit(order, 1, [...order.boards[0]].reverse(), now);
assert.equal(order.result, 'lost');
for (const kind of ['spot', 'cards']) {
  const r = makeRound({ kind, timed: true }, now);
  assert.equal(phase(r, now), 'countdown');
  assert.ok(!practiceView(r, 0, now).board);
  const memory = practiceView(r, 0, r.start);
  assert.ok(!('solution' in memory) && !('target' in memory));
  assert.equal(memory.board.length, kind === 'spot' ? 9 : 8);
  const answer = practiceView(r, 0, r.flip);
  if (kind === 'spot')
    assert.equal(
      memory.board.filter((v, i) => v !== answer.board[i]).length,
      1,
    );
  else {
    assert.equal(new Set(memory.board).size, 8);
    assert.equal(answer.target, memory.board[r.solution]);
    assert.ok(!('board' in answer));
  }
  assert.equal(phase(r, r.deadline), 'expired');
  submit(r, 0, r.solution, r.flip);
  assert.equal(r.result, 'won');
}
const a = practiceAction(
  null,
  { op: 'start', kind: 'cards', request: 'a' },
  now,
  'station',
);
const b = practiceAction(
  null,
  { op: 'start', kind: 'spot', request: 'b' },
  now,
  'station',
);
assert.notEqual(a.data.id, b.data.id);
assert.equal(
  practiceAction(
    a.record,
    { op: 'start', kind: 'cards', request: 'a' },
    now + 250,
    'station',
  ).data.id,
  a.data.id,
);
assert.equal(
  practiceAction(a.record, { op: 'clear' }, now, 'station').record,
  null,
);
assert.throws(() =>
  practiceAction(null, { op: 'start', kind: 'common' }, now, 'station'),
);
console.log(
  'Six practice games, timer boundaries, private snapshots, replay and independent records PASS',
);
