import { makeRound, phase, practiceView, submit } from './practice.js';

const groupGames = ['split', 'order', 'relay', 'common'];
const verificationGames = ['spot', 'cards'];
const playing = (round, now) =>
  round && ['countdown', 'memory', 'answer'].includes(phase(round, now));

export const DEFAULT_SANDBOX_INVENTORY = [
  { id: 'T-001', text: '「礼物+雪花」在本场试玩中属于有效双身份组合。', truth: true },
  { id: 'T-002', text: '「糖果+贺卡」在本场试玩中属于有效双身份组合。', truth: true },
  { id: 'T-003', text: '「礼物+糖果」在本场试玩中属于有效双身份组合。', truth: true },
  { id: 'T-004', text: '「雪花+贺卡」在本场试玩中属于有效双身份组合。', truth: true },
  { id: 'T-005', text: '本场试玩共有 4 个双身份组合和 2 个三身份组合有正式奖池。', truth: true },
  { id: 'T-006', text: '「礼物+雪花+糖果」在本场试玩中属于存活三身份奖池。', truth: true },
  { id: 'T-007', text: '「雪花+糖果+贺卡」在本场试玩中属于存活三身份奖池。', truth: true },
  { id: 'T-008', text: '本场试玩最高的三身份奖池分值低于 80 分。', truth: true },
  { id: 'T-009', text: '同一组合如果有多组联盟同时选择，将按总人数共同平分。', truth: true },
  { id: 'T-010', text: '集齐全部 4 种身份卡（礼物+雪花+糖果+贺卡）没有正式奖池。', truth: true },
  { id: 'T-011', text: '「雪花」出现在本场试玩前两高的双身份奖池中。', truth: true },
  { id: 'T-012', text: '「礼物+雪花+糖果」的分值高于「礼物+雪花」。', truth: true },
  { id: 'T-013', text: '「礼物+贺卡」在本场试玩中是分值最高的三身份奖池。', truth: false },
  { id: 'T-014', text: '「雪花+糖果」在本场试玩中属于最高分值的正式奖池。', truth: false },
  { id: 'T-015', text: '「礼物+糖果+贺卡」在本场试玩中属于分值最高的组合。', truth: false },
  { id: 'T-016', text: '「礼物+雪花+贺卡」在本场试玩中拥有超过 90 分的奖池。', truth: false },
  { id: 'T-017', text: '纯同一种身份卡（例如 3 个雪花）也能平分正式奖池。', truth: false },
  { id: 'T-018', text: '联盟合作挑战赢一次会直接给每人加 2 分。', truth: false },
  { id: 'T-019', text: '本场试玩中「糖果+贺卡」的分值高于全部三身份奖池。', truth: false },
  { id: 'T-020', text: '本场试玩中没有任何双身份组合拥有正式奖池。', truth: false },
  { id: 'T-021', text: '个人验证失败意味着该条秘密情报一定为假。', truth: false },
  { id: 'T-022', text: '「雪花+贺卡」的分值高于「礼物+雪花+糖果」。', truth: false },
  { id: 'T-023', text: '「礼物+糖果」在本场试玩中的分值超过 60 分。', truth: false },
  { id: 'T-024', text: '本场试玩中只有 1 个三身份组合拥有正式奖池。', truth: false },
];

export function sandboxAction(room, body, now, host, inventory) {
  const { op } = body;
  if (op === 'create' && host && !room) {
    const source = inventory?.length ? inventory : DEFAULT_SANDBOX_INVENTORY;
    let timers = null;
    if (body.timers && typeof body.timers === 'object') {
      timers = {};
      for (const k of ['spotWatch', 'spotAnswer', 'cardsWatch', 'cardsAnswer']) {
        const v = body.timers[k];
        if (Number.isInteger(v) && v >= 1 && v <= 600) timers[k] = v;
      }
    }
    room = {
      host, expires: now + 4 * 60 * 60 * 1000,
      stock: source.map(({ id, text, truth }) => ({ id, text, truth })),
      players: [], stars: 3, trueBatch: false, earned: [], round: null,
      timers,
    };
  }
  if (!room || now >= room.expires) return { room: null, data: { closed: true } };
  if (host && room.host !== host) throw Error('没有此测试房间的管理权限');
  if (host && op === 'delete') return { room: null, data: { closed: true } };

  let member = room.players.findIndex(p => p.key === body.key);
  if (!host && op === 'join' && member === -1) {
    if (room.players.length >= 5 || playing(room.round, now))
      throw Error('房间已满或正在挑战中，请稍候再加入');
    member = room.players.length;
    room.players.push({ key: body.key, points: 0, checks: {}, round: null });
  }
  const player = room.players[member];
  if (!host && !player) throw Error('请先加入房间');
  for (const p of room.players) {
    if (p.round?.clue && phase(p.round, now) === 'expired')
      p.checks[p.round.clue] = { state: 'failed' };
  }
  if (host && op === 'reset-stars') {
    if (playing(room.round, now) || room.players.some(p => playing(p.round, now)))
      throw Error('有玩家还在测试，请等本轮结束');
    room.stars = 3;
    room.trueBatch = false;
    const trueLeft = room.stock.filter(c => c.truth).length;
    if (room.stock.length < 12 || trueLeft < 4) {
      const existingIds = new Set([...room.stock, ...room.earned].map(c => c.id));
      for (const c of DEFAULT_SANDBOX_INVENTORY) {
        if (!existingIds.has(c.id)) room.stock.push({ id: c.id, text: c.text, truth: c.truth });
      }
      if (room.stock.length < 12 || room.stock.filter(c => c.truth).length < 4) {
        room.stock = DEFAULT_SANDBOX_INVENTORY.map(({ id, text, truth }) => ({ id, text, truth }));
      }
    }
  }
  if (host && op === 'start') {
    if (!groupGames.includes(body.kind) || room.players.length < 2)
      throw Error('请等至少两位玩家加入并选择联盟游戏');
    if (playing(room.round, now) || room.players.some(p => playing(p.round, now)))
      throw Error('有玩家还在测试，请等本轮结束');
    if (!room.stars) throw Error('本联盟已用完三次获奖机会，可点击「重置 3 颗星」继续试玩');
    const needsTrue = room.stars === 1 && !room.trueBatch;
    const eligible = room.stock.filter(c => !needsTrue || c.truth);
    if (eligible.length < room.players.length - 1) throw Error('测试情报库存不足');
    room.round = makeRound({ ...body, members: room.players.length, timed: true }, now);
    for (const p of room.players) p.round = null;
  }
  if (!host && ['verify', 'try'].includes(op)) {
    if (playing(room.round, now) || playing(player.round, now)) throw Error('请等本轮测试结束');
    if (!verificationGames.includes(body.kind)) throw Error('请选择个人验证游戏');
    if (op === 'verify') {
      if (!room.earned.some(c => c.id === body.clue)) throw Error('请先完成联盟挑战获取情报');
      const attempts = Object.values(player.checks);
      if (attempts.length >= 5 || attempts.filter(c => c.state === 'verified').length >= 3)
        throw Error('本轮测试已达验证上限');
      if (player.checks[body.clue]) throw Error('该情报已验证过');
    }
    const soloTimers = {};
    if (room.timers) {
      const memory = room.timers[body.kind + 'Watch'];
      const answer = room.timers[body.kind + 'Answer'];
      if (Number.isInteger(memory) && memory >= 1 && memory <= 600) soloTimers.memory = memory;
      if (Number.isInteger(answer) && answer >= 1 && answer <= 600) soloTimers.answer = answer;
    }
    player.round = makeRound({ kind: body.kind, timed: true, ...soloTimers }, now);
    if (op === 'verify') {
      player.round.clue = body.clue;
      player.points--;
      player.checks[body.clue] = { state: 'pending' };
    }
  }
  if (!host && op === 'submit') {
    const round = player.round || room.round;
    if (!round || body.id !== round.id) throw Error('题目已更换，请刷新');
    const wasActive = playing(round, now);
    submit(round, player.round ? 0 : member, body.value, now);
    if (wasActive && round.result) {
      if (player.round?.clue) {
        const won = round.result === 'won';
        if (won) player.points += 2;
        player.checks[round.clue] = won
          ? { state: 'verified', truth: room.earned.find(c => c.id === round.clue).truth }
          : { state: 'failed' };
      } else if (!player.round && round.result === 'won') {
        const batch = [];
        for (let i = 1; i < round.count; i++) {
          const eligible = room.stock.filter(c => room.stars !== 1 || room.trueBatch || c.truth);
          const clue = eligible[Math.floor(Math.random() * eligible.length)];
          room.stock.splice(room.stock.indexOf(clue), 1);
          batch.push(clue);
        }
        room.stars--;
        room.trueBatch ||= batch.every(clue => clue.truth);
        room.earned.push(...batch);
      }
    }
  }
  const current = player?.round || room.round;
  let round = null;
  if (current) {
    if (host) {
      round = { kind: current.kind, state: phase(current, now), progress: Object.keys(current.submissions).length };
    } else {
      round = practiceView(current, player.round ? 0 : member, now);
      delete round.solution;
    }
  }
  const data = { count: room.players.length, stars: room.stars, stock: room.stock.length,
    earned: room.earned.length, testing: room.players.filter(p => playing(p.round, now)).length, round };
  if (player) {
    data.member = member + 1;
    data.points = player.points;
    data.clues = room.earned.map(({ id, text }) => ({ id, text, check: player.checks[id] }));
  }
  return { room, data };
}
