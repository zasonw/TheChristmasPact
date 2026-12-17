const symbols = ["🎁","🔔","🍭","⭐","🎄","🧦","☃️","🦌","🕯️","🍪","🎀","🧤","🛷","❄️","🎅","🍬","🧣","🌟","🏠","🍫","🧸","📦","🍎","🍏"];
const order = ['🎁', '🔔', '🍭', '⭐'];
const timings = {
  split: [0, 15],
  order: [0, 15],
  relay: [0, 25],
  common: [0, 15],
  spot: [15, 10],
  cards: [10, 10],
};
const random = (n) => Math.floor(Math.random() * n);
function shuffle(items) {
  items = [...items];
  for (let i = items.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}
export function makeRound(
  { kind, members, timed, memory, answer, difficulty, extended },
  now,
) {
  if (!Object.hasOwn(timings, kind)) throw new Error('请选择小游戏');
  const solo = kind === 'spot' || kind === 'cards';
  if (!solo && (!Number.isInteger(members) || members < 2 || members > 5))
    throw new Error('请选择 2–5 人');
  const count = solo ? 1 : members;
  const watch = solo ? (memory ?? timings[kind][0]) : 0;
  const duration = answer ?? timings[kind][1];
  if (
    ![watch, duration].every((x) => Number.isInteger(x) && x <= 600) ||
    duration < 1 ||
    (solo && watch < 1)
  )
    throw new Error('计时须为 1–600 秒');
  const start = now + (timed ? 3000 : 0);
  const round = {
    id: crypto.randomUUID(),
    kind,
    count,
    timed: !!timed,
    watch,
    start,
    flip: start + watch * 1000,
    deadline: start + (watch + duration) * 1000,
    flipped: false,
    submissions: {},
    boards: [],
  };
  if (kind === 'split') {
    const length = count <= 3 || extended ? count * 2 : count;
    round.solution = Array.from({ length }, () => random(10)).join('');
    round.boards = Array.from({ length: count }, (_, n) =>
      Array.from(round.solution).flatMap((digit, i) =>
        i % count === n ? [[i + 1, digit]] : [],
      ),
    );
  } else if (kind === 'order') {
    round.boards = Array.from({ length: count }, () => shuffle(order));
  } else if (kind === 'relay') {
    round.boards = shuffle(Array.from({ length: 99 }, (_, i) => i + 1)).slice(
      0,
      count,
    );
    round.solution = [...round.boards].sort((a, b) => a - b);
  } else if (kind === 'common') {
    const [shared, ...decoys] = shuffle(symbols.slice(0, 21));
    round.solution = shared;
    round.boards = Array.from({ length: count }, (_, n) =>
      shuffle([shared, ...decoys.slice(n * 4, n * 4 + 4)]),
    );
  } else if (kind === 'spot') {
    const position = random(9);
    const similar = difficulty === 'similar' || (difficulty !== 'clear' && random(2) === 0);
    let before, replacement;
    if (similar) {
      const [a, b] = [["⭐","🌟"],["🎁","📦"],["🍎","🍏"]][random(3)];
      before = shuffle(symbols.filter((s) => s !== a && s !== b)).slice(0, 8);
      before.splice(position, 0, a);
      replacement = b;
    } else {
      before = shuffle(symbols).slice(0, 9);
      replacement = shuffle(symbols.filter((s) => !before.includes(s)))[0];
    }
    const after = [...before];
    after[position] = replacement;
    round.boards = [before, after];
    round.solution = position;
  } else {
    round.boards = [
      shuffle(
        [...'A23456789TJQK'].flatMap((rank) =>
          [...'♠♥♦♣'].map((s) => (rank === 'T' ? '10' : rank) + s),
        ),
      ).slice(0, 8),
    ];
    round.solution = random(8);
  }
  return round;
}
export function phase(round, now) {
  if (round.result) return round.result;
  if (round.timed && now >= round.deadline) return 'expired';
  if (now < round.start) return 'countdown';
  if (round.watch && !round.flipped && (!round.timed || now < round.flip))
    return 'memory';
  return 'answer';
}
export function practiceView(round, member, now) {
  const state = phase(round, now);
  const solo = round.watch > 0;
  const snapshot = {
    id: round.id,
    kind: round.kind,
    count: round.count,
    state,
    timed: round.timed,
    now,
    until:
      state === 'countdown'
        ? round.start
        : state === 'memory'
          ? round.flip
          : round.deadline,
    progress: Object.keys(round.submissions).length,
    submitted: Object.hasOwn(round.submissions, member),
  };
  if (state === 'memory') snapshot.board = round.boards[0];
  if (state === 'answer') {
    if (!solo) snapshot.board = round.boards[member];
    else if (round.kind === 'spot') snapshot.board = round.boards[1];
    else snapshot.target = round.boards[0][round.solution];
  }
  if (['won', 'lost', 'expired'].includes(state)) {
    snapshot.solution =
      round.kind === 'cards'
        ? round.boards[0][round.solution] +
          ' · 第 ' +
          (round.solution + 1) +
          ' 格'
        : round.kind === 'spot'
          ? '第 ' + (round.solution + 1) + ' 格'
          : (round.solution ?? Object.values(round.submissions)[0]);
  }
  return snapshot;
}
export function submit(round, member, value, now) {
  if (
    phase(round, now) !== 'answer' ||
    Object.hasOwn(round.submissions, member)
  )
    return;
  const { kind } = round;
  if (kind === 'relay') {
    if (
      round.boards[member] !==
      round.solution[Object.keys(round.submissions).length]
    )
      throw Error('先等队友');
    value = round.boards[member];
  } else if (kind === 'order') {
    if (
      !Array.isArray(value) ||
      value.length !== 4 ||
      new Set(value).size !== 4 ||
      !value.every((v) => order.includes(v))
    )
      throw Error('请排列四个图案');
  } else if (kind === 'split') {
    if (
      typeof value !== 'string' ||
      !/^[0-9]+$/.test(value) ||
      value.length !== round.solution.length
    )
      throw Error('请输入完整密码');
  } else if (kind === 'common') {
    if (!round.boards[member].includes(value)) throw Error('请选择一个图案');
  } else if (
    !Number.isInteger(value) ||
    value < 0 ||
    value >= round.boards[0].length
  )
    throw Error('请选择一个位置');
  round.submissions[member] = value;
  const values = Object.values(round.submissions);
  if (values.length === round.count) {
    const won =
      kind === 'relay' ||
      (kind === 'order'
        ? values.every((v) => JSON.stringify(v) === JSON.stringify(values[0]))
        : values.every((v) => v === round.solution));
    round.result = won ? 'won' : 'lost';
  }
}
export function practiceAction(record, body, now, role) {
  const { op } = body;
  if (op === 'clear') return { record: null, data: { ok: true } };
  if (op === 'start') {
    if (role === 'station' && !['spot', 'cards'].includes(body.kind))
      throw Error('验证台仅可测试个人小游戏');
    if (record?.request !== body.request || !record)
      record = { request: body.request, round: makeRound(body, now) };
  }
  if (!record) return { record, data: { idle: true } };
  const { round } = record;
  const member = body.member ?? 0;
  if (!Number.isInteger(member) || member < 0 || member >= round.count)
    throw Error('成员编号无效');
  if (['submit', 'flip'].includes(op) && body.id !== round.id)
    throw Error('试题已更换，请刷新');
  if (op === 'submit') submit(round, member, body.value, now);
  if (op === 'flip' && !round.timed) round.flipped = true;
  return { record, data: practiceView(round, member, now) };
}
