import { makeRound, phase, practiceView, submit } from './practice.js';

const groupGames = ['split', 'order', 'relay', 'common'];
const verificationGames = ['spot', 'cards'];
const playing = (round, now) =>
  round && ['countdown', 'memory', 'answer'].includes(phase(round, now));

export function sandboxAction(room, body, now, host, inventory) {
  const { op } = body;
  if (op === 'create' && host && !room) {
    if (!inventory?.length) throw Error('当前没有可复制的情报，请先配置情报名单');
    room = {
      host, expires: now + 4 * 60 * 60 * 1000,
      stock: inventory.map(({ id, text, truth }) => ({ id, text, truth })),
      players: [], stars: 3, earned: [], round: null,
    };
  }
  if (!room || now >= room.expires) return { room: null, data: { closed: true } };
  if (host && room.host !== host) throw Error('没有此测试房间的管理权限');
  if (host && op === 'delete') return { room: null, data: { closed: true } };

  let member = room.players.findIndex(p => p.key === body.key);
  if (!host && op === 'join' && member === -1) {
    if (room.players.length >= 5 || room.round)
      throw Error('房间已满或测试已开始，请联系主持人');
    member = room.players.length;
    room.players.push({ key: body.key, points: 0, checks: {}, round: null });
  }
  const player = room.players[member];
  if (!host && !player) throw Error('请先加入房间');
  for (const p of room.players) {
    if (p.round?.clue && phase(p.round, now) === 'expired')
      p.checks[p.round.clue] = { state: 'failed' };
  }
  if (host && op === 'start') {
    if (!groupGames.includes(body.kind) || room.players.length < 2)
      throw Error('请等至少两位玩家加入并选择联盟游戏');
    if (playing(room.round, now) || room.players.some(p => playing(p.round, now)))
      throw Error('有玩家还在测试，请等本轮结束');
    if (!room.stars) throw Error('本联盟已用完三次获奖机会');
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
      if (player.checks[body.clue]) throw Error('该情报已验证过');
    }
    player.round = makeRound({ kind: body.kind, timed: true }, now);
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
