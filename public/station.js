import { api, exchange } from './access.js';
import { code } from './codes.js';
import { request } from './supabase.js';

const $ = (id) => document.getElementById(id);
const panel = $('panel');
if (location.hash) sessionStorage.removeItem('verificationStation');
const token = sessionStorage.getItem('verificationStation');
const games = {
  spot: {
    name: '图片找不同',
    guide:
      '第一幅图消失后，在第二幅图点出三个变化的位置。再点一下可撤销，选满三个后确认提交。',
  },
  cards: {
    name: '扑克牌记忆',
    guide:
      '记住六张牌的位置。翻面后选五张组成最强牌型，再确认提交。由强到弱为同花顺、四条、葫芦、同花、顺子、三条、两对、一对、高牌。',
  },
};
const symbols = [
  '🎄🌵',
  '🎁📦',
  '⭐🌙',
  '🔔🎀',
  '🍎🍋',
  '⛄🧸',
  '🦌🐧',
  '🍪🍩',
  '🧦🧤',
  '🕯💡',
  '🏠⛺',
  '🚗🚲',
];
let state,
  kind,
  signature,
  busy = false,
  nextPoll,
  syncedAt,
  locked = false;
let queuedAnswer;
function add(tag, text, root = panel) {
  const el = document.createElement(tag);
  el.textContent = text;
  root.append(el);
  return el;
}
function action(text, handler, secondary = false) {
  const button = add('button', text);
  button.onclick = handler;
  if (secondary) button.className = 'secondary';
  return button;
}
function show(title, subtitle) {
  panel.replaceChildren();
  add('h2', title);
  if (subtitle) add('p', subtitle);
}
$('help').onclick = () => {
  $('guide').textContent =
    games[kind]?.guide ||
    '在自己的手机打开情报，获取配对码。在这里输入配对码，选择游戏，先试玩或直接确认开始。';
  $('limit').textContent =
    state?.round?.state === 'playing'
      ? '计时继续。请在时间到之前提交，超时验证失败。'
      : '示范不限时、免费。正式开始扣 1 分，成功后请在自己的手机查看真假。';
  $('instructions').showModal();
};
function pairScreen() {
  kind = null;
  if (state.ended) return show('本场已结束', '等待主持人重置');
  if (state.waiting) return show('等待开场', '主持人结束讲解后即可配对');
  show('验证一条情报', '请从自己手机的「情报」页面获取配对码。');
  const field = add('input', '');
  field.placeholder = '8 位配对码';
  field.autocomplete = 'off';
  field.maxLength = 8;
  action('确认配对', () => sync('pair', { code: field.value.trim() }));
}
function menu() {
  if (!token) {
    if (state.gift) {
      kind = state.gift;
      return details();
    }
    show(
      '选择一个礼盒',
      '玩家 ' +
        code(state.n) +
        ' · 情报 I-' +
        String(state.item).padStart(3, '0') +
        ' · 选定后无法更换。示范免费。',
    );
    for (const label of ['🎁 雪花', '🎁 松枝'])
      action(label, () => sync('pick', { label }));
    action('取消配对', () => sync('clear'), true);
    return;
  }
  kind = null;
  show('选择验证游戏', '玩家 ' + code(state.n) + ' · 情报 #' + state.item);
  for (const k of state.rules.games) {
    if (!Object.hasOwn(games, k)) continue;
    action(games[k].name, () => {
      kind = k;
      details();
    }).className = 'game-card secondary';
    add('p', games[k].guide);
  }
  action('取消配对', () => sync('clear'), true);
}
function details() {
  const { watch, answer } = state.rules;
  show(games[kind].name, games[kind].guide);
  add(
    'p',
    '正式轮看题 ' + watch + ' 秒，再用 ' + answer + ' 秒提交。超时失败。',
  );
  action('试玩示范 · 免费', demo);
  action('准备正式验证', confirmCharge, true);
  if (token) action('换个游戏', menu, true);
  else action('取消配对', () => sync('clear'), true);
}
function confirmCharge() {
  show(
    '确认验证 ' +
      (token ? '#' + state.item : 'I-' + String(state.item).padStart(3, '0')),
    '玩家 ' + code(state.n) + ' · ' + games[kind].name,
  );
  add(
    'p',
    token
      ? '开始即扣 1 分。答错或超时也会扣分。'
      : '开始扣 1 分。成功加 2 分，净赚 1 分。答错或超时净扣 1 分。',
  );
  action('开始验证（−1分）', () => sync('start', { kind }));
  action('返回', details, true);
}
function board(values, count, onSubmit, hints = []) {
  const grid = add('div', '');
  grid.className = 'board';
  const picks = new Set();
  const submit = count ? action('确认提交', () => onSubmit([...picks])) : null;
  if (submit) submit.disabled = true;
  values.forEach((value, i) => {
    const cell = add('button', value, grid);
    const position = i + 1;
    if (hints.includes(position)) cell.className = 'hint';
    cell.disabled = !count;
    cell.onclick = () => {
      if (picks.has(position)) picks.delete(position);
      else if (picks.size < count) picks.add(position);
      cell.classList.toggle('chosen', picks.has(position));
      cell.dataset.mark = picks.has(position) ? '✓' : '';
      submit.disabled = picks.size !== count;
      submit.textContent = '确认提交 · ' + picks.size + '/' + count;
    };
  });
}
function demo() {
  const spot = kind === 'spot';
  const sample = spot
    ? ['🎄', '🎁', '⭐']
    : ['A♠', 'A♥', 'A♦', 'K♣', 'K♦', '2♣'];
  show(
    '示范 · 不限时',
    spot
      ? '记住这三个图案，注意中间的礼物。'
      : '三张 A 和两张 K 是葫芦。记住前五个位置，舍弃最后的 2。',
  );
  board(sample, 0);
  action(spot ? '查看第二幅图' : '翻面练习', () => {
    show(
      '跟着绿框点选',
      spot
        ? '点出变成铃铛的那一格。正式轮有三处变化。'
        : '点选前五张牌，再确认提交。正式轮没有绿框提示。',
    );
    const hints = spot ? [2] : [1, 2, 3, 4, 5];
    board(
      spot ? ['🎄', '🔔', '⭐'] : ['1', '2', '3', '4', '5', '6'],
      hints.length,
      (picks) => {
        const correct = hints.every((i) => picks.includes(i));
        show(
          correct ? '示范完成' : '再看一次答案',
          spot ? '中间的礼物变成了铃铛。' : '三张 A 和一对 K 组成葫芦。',
        );
        board(spot ? ['🎄', '🔔', '⭐'] : sample, 0, null, hints);
        action('再玩一次', demo, true);
        action('准备正式验证', confirmCharge);
        if (token) action('换个游戏', menu, true);
        else action('取消配对', () => sync('clear'), true);
      },
      hints,
    );
    action('退出示范', details, true);
  });
  action('退出示范', details, true);
}
function render() {
  $('instructions').close();
  $('clock').textContent = '';
  if (state.idle) return pairScreen();
  const r = state.round;
  if (!r) return menu();
  kind = r.kind;
  if (r.state !== 'playing') {
    const title =
      r.state === 'won'
        ? '验证成功'
        : r.state === 'expired'
          ? '时间到，验证失败'
          : '验证失败';
    show(
      title,
      (!token && r.state === 'won' ? '本轮净赚 1 分。' : '本轮扣 1 分。') +
        '请回自己的手机查看记录。',
    );
    const pair = state.pair;
    setTimeout(() => {
      if (state?.pair === pair && !state.idle) sync('clear');
    }, 5000);
    action('结束 · 下一位', () => sync('clear'));
    return;
  }
  if (r.countdown) return show('准备开始', games[kind].guide);
  const spot = kind === 'spot';
  show(r.watch ? '请记住画面' : spot ? '找出三处变化' : '选择最强的五张牌');
  const values = spot
    ? r.board.map((v, i) => Array.from(symbols[i])[v])
    : r.board || ['1', '2', '3', '4', '5', '6'];
  board(values, r.watch ? 0 : spot ? 3 : 5, (answer) => {
    if (locked || queuedAnswer) return;
    queuedAnswer = { answer, pair: state.pair };
    panel.inert = true;
    $('notice').textContent = '正在确认提交…';
    sync('answer', queuedAnswer);
  });
}
function tick() {
  if (state?.sessionId) {
    const left = state.stop
      ? Math.max(
          0,
          Math.ceil(
            (Date.parse(state.stop) -
              Date.parse(state.now) -
              performance.now() +
              syncedAt) /
              1000,
          ),
        )
      : null;
    $('session').textContent =
      state.title +
      ' · ' +
      state.sessionId.slice(0, 6) +
      (left === null
        ? ''
        : ' · 全场 ' +
          Math.floor(left / 60) +
          ':' +
          String(left % 60).padStart(2, '0'));
  }
  const r = state?.round;
  if (r?.state !== 'playing' || locked) return;
  const now = Date.parse(state.now) + performance.now() - syncedAt;
  const end = Date.parse(r.countdown || (r.watch ? r.switchAt : r.until));
  const left = Math.max(0, Math.ceil((end - now) / 1000));
  $('clock').textContent =
    (r.countdown ? '倒数 ' : r.watch ? '记忆 ' : '作答 ') + left + ' 秒';
  if (!left) {
    locked = true;
    panel.inert = true;
    if (now >= Date.parse(r.until)) $('instructions').close();
    show(now >= Date.parse(r.until) ? '时间到，正在确认结果' : '切换中…');
    sync();
  }
}
async function sync(op = 'status', data = {}) {
  if (busy) {
    if (op !== 'status' && op !== 'answer')
      $('notice').textContent = '正在同步，请稍后再点一次。';
    return;
  }
  clearTimeout(nextPoll);
  busy = true;
  const started = performance.now();
  try {
    const snapshot = !token
      ? await api('station', op, {
          sessionId: state?.sessionId,
          pair: state?.pair,
          ...data,
        })
      : await request('/rest/v1/rpc/pact_station', {
          station_key: token,
          op,
          data: { sessionId: state?.sessionId, pair: state?.pair, ...data },
        });
    if (snapshot.error) {
      $('notice').textContent = snapshot.error;
      if (op === 'answer') queuedAnswer = null;
      if (op === 'status') {
        state = null;
        signature = null;
        show('验证台不可用');
      }
      return;
    }
    if (op === 'answer') queuedAnswer = null;
    if (op !== 'status' || $('notice').textContent.startsWith('连接'))
      $('notice').textContent = '';
    if (state?.sessionId !== snapshot.sessionId) {
      queuedAnswer = null;
      $('notice').textContent = '';
    }
    state = snapshot;
    if (state.lane)
      document.querySelector('.tools strong').textContent =
        '验证台 ' + state.lane;
    syncedAt = started;
    const next = JSON.stringify([
      state.sessionId,
      state.ended,
      state.pair,
      state.round,
      state.gift,
      state.waiting,
    ]);
    if (signature !== next || locked) {
      signature = next;
      locked = false;
      queuedAnswer = null;
      panel.inert = false;
      render();
    }
    tick();
  } catch (e) {
    if (e.cause === 403) {
      state = null;
      show('请使用专属链接打开');
      return;
    }
    $('notice').textContent = '连接中，正在恢复本轮状态…';
  } finally {
    busy = false;
    if (!state && !signature && $('notice').textContent.startsWith('连接')) {
      nextPoll = setTimeout(() => sync(), 1500);
    } else if (state?.idle && !token) {
      nextPoll = setTimeout(() => sync(), 5000);
    } else if (state && !state.idle) {
      const delay =
        queuedAnswer || locked
          ? 200
          : state.round?.state === 'playing'
            ? 750
            : 2000;
      nextPoll = setTimeout(
        () => (queuedAnswer ? sync('answer', queuedAnswer) : sync()),
        delay,
      );
    }
  }
}
setInterval(tick, 100);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    tick();
    sync();
  }
});
exchange('station')
  .then(() => sync())
  .catch(() => show('链接已失效或无法使用，请联系负责人'));
