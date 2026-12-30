import { openPractice } from './practice-ui.js';
import { api, exchange } from './access.js';
import { code } from './codes.js';
import { request } from './supabase.js';

const $ = (id) => document.getElementById(id);
const panel = $('panel');
if (location.hash) sessionStorage.removeItem('verificationStation');
const token = sessionStorage.getItem('verificationStation');
const games = {
  spot: {
    name: 'Emoji找不同',
    guide:
      '记住九个Emoji；画面切换后选中唯一变化的位置，再确认提交。',
  },
  cards: {
    name: '扑克牌记忆',
    guide: '记住八张牌的点数、花色和位置。翻面后，点选指定牌原来的位置并确认。',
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
  if (state.ended || state.waiting) {
    show(state.ended ? '本场已结束' : '等待开场', '测试小游戏无需开场或配对。');
    if (!token) action('测试小游戏', () => openPractice('station'), true);
    return;
  }
  show('验证一条情报', '请从自己手机的「情报」页面获取配对码。');
  if (state.stationLocked) {
    const banner = add('p', '');
    banner.className = 'station-lock-banner';
    if (state.stationUnlockAt) {
      banner.dataset.lockUntil = state.stationUnlockAt;
      banner.textContent = '验证台暂未开放，请先交流结盟赢取情报';
    } else {
      banner.textContent = '主持人临时锁定验证台，请先交流结盟';
    }
  }
  const field = add('input', '');
  field.placeholder = '8 位配对码';
  field.inputMode = 'numeric';
  field.autocomplete = 'off';
  field.maxLength = 8;
  field.disabled = Boolean(state.stationLocked);
  const btn = action('确认配对', () => sync('pair', { code: field.value.trim() }));
  btn.disabled = Boolean(state.stationLocked);
  if (!token) action('测试小游戏', () => openPractice('station'), true);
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
    const gifts = add('div', '');
    gifts.className = 'gifts';
    for (const label of ['驯鹿', '松枝']) {
      const b = add('button', '🎁', gifts);
      add('span', label, b);
      b.onclick = () => sync('pick', { label });
    }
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
      ? '开始即用 1 次并扣 1 分。答错或超时也会扣分。'
      : '开始消耗 1 次，扣 1 分。成功加 2 分，净赚 1 分。答错或超时净扣 1 分。',
  );
  const version = state.version;
  if (state.modern)
    add(
      'p',
      '成功 ' + (state.successes ?? 0) + '/3 · 剩余 ' +
        state.remaining +
        ' 次　·　记忆 ' +
        state.rules.watch +
        ' 秒　·　作答 ' +
        state.rules.answer +
        ' 秒',
    );
  action('开始验证（−1分）', () => sync('start', { kind, version }));
  action('返回', details, true);
}
function board(values, count, onSubmit, hints = []) {
  const grid = add('div', '');
  grid.className = 'board ' + (kind === 'cards' ? 'poker' : 'spot');
  const picks = new Set();
  const submit = count ? action('确认提交', () => onSubmit([...picks])) : null;
  if (submit) {
    submit.disabled = true;
    submit.textContent = '确认提交 · 已选 0/' + count;
    submit.className = 'send';
  }
  values.forEach((value, i) => {
    const cell = add('button', value, grid);
    if (kind === 'cards')
      cell.classList.add(
        /[♦♥]/.test(value) ? 'red' : /[♣♠]/.test(value) ? 'black' : 'back',
      );
    const position = i + 1;
    if (hints.includes(position)) cell.className = 'hint';
    cell.disabled = !count;
    cell.onclick = () => {
      if (count === 1 && !picks.has(position)) {
        picks.clear();
        grid.querySelectorAll('.chosen').forEach((b) => {
          b.classList.remove('chosen');
          b.dataset.mark = '';
        });
      }
      if (picks.has(position)) picks.delete(position);
      else if (picks.size < count) picks.add(position);
      cell.classList.toggle('chosen', picks.has(position));
      cell.dataset.mark = picks.has(position) ? '✓' : '';
      submit.disabled = picks.size !== count;
      submit.textContent = '确认提交 · 已选 ' + picks.size + '/' + count;
    };
  });
}
function demo() {
  const spot = kind === 'spot';
  const sample = spot ? ['🎄','🎁','⭐','🔔','🍬','🦌','🧸','🧦','🎀'] : ['8♥','A♠','Q♦','2♣','7♥','K♠','4♦','9♣'];
  const changed = sample.map((v,i)=>i===1?'📦':v);
  show(
    '示范 · 不限时',
    spot ? '记住九个图案，留意第二格的礼物。' : '记住黑桃 A 在哪一格。',
  );
  board(sample, 0);
  action(spot ? '查看第二幅图' : '翻面练习', () => {
    show(
      spot ? '找到变化的位置' : '请找出 A♠（黑桃 A）',
      '点选绿框内的位置，再确认提交。',
    );
    board(
      spot ? changed : Array.from({length:8},(_,i)=>String(i+1)),
      1,
      ([n]) => {
        show(
          n === 2 ? '示范完成' : '再看一次答案',
          spot ? '第二格的礼物变成了包裹。' : '黑桃 A 在第 2 格。',
        );
        board(spot ? changed : sample, 0, null, [2]);
        action('再玩一次', demo, true);
        action('准备正式验证', confirmCharge);
        if (token) action('换个游戏', menu, true);
        else action('暂时离开', () => sync('clear'), true);
      },
      [2],
    );
    action('退出示范', details, true);
  });
  action('退出示范', details, true);
}
function targetText(card) {
  const suit = card.slice(-1),
    title = { '♠': '黑桃', '♥': '红桃', '♦': '方块', '♣': '梅花' }[suit];
  return '请找出 ' + card + '（' + title + ' ' + card.slice(0, -1) + '）';
}
function render() {
  $('instructions').close();
  $('clock').textContent = '';
  $('who').textContent = state.n
    ? code(state.n) + ' · I-' + String(state.item).padStart(3, '0')
    : '';
  if (state.paused)
    return show('游戏已暂停', '本轮计时已冻结，请等待主持人继续。');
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
  show(
    r.watch
      ? '请记住画面'
      : spot
        ? (typeof r.board?.[0] === 'string' ? '找出唯一变化的位置' : '找出三处变化')
        : r.target
          ? targetText(r.target)
          : '请按原规则选择五张牌',
  );
  const values = spot
    ? r.board.map((v, i) => typeof v === 'string' ? v : Array.from(symbols[i])[v])
    : r.board || Array.from({length:r.target?8:6},(_,i)=>String(i+1));
  board(values, r.watch ? 0 : spot ? (typeof r.board?.[0] === 'string' ? 1 : 3) : r.target ? 1 : 5, (answer) => {
    if (locked || queuedAnswer) return;
    queuedAnswer = { answer, pair: state.pair };
    panel.inert = true;
    $('notice').textContent = '正在确认提交…';
    sync('answer', queuedAnswer);
  });
}
function tick() {
  if (state?.paused) return;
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
  for (const el of panel.querySelectorAll('[data-lock-until]')) {
    const nowMs = state.now
      ? Date.parse(state.now) + performance.now() - syncedAt
      : Date.now();
    const leftLock = Math.max(
      0,
      Math.ceil((Date.parse(el.dataset.lockUntil) - nowMs) / 1000),
    );
    el.textContent =
      leftLock > 0
        ? `验证台暂未开放 · 还有 ${Math.floor(leftLock / 60)}:${String(leftLock % 60).padStart(2, '0')} 开放，请先交流结盟赢取情报`
        : '验证台即将开放…';
    if (!leftLock && !busy && el.dataset.synced !== '1') {
      el.dataset.synced = '1';
      sync();
    }
  }
  const r = state?.round;
  if (r?.state !== 'playing' || locked) return;
  const now = Date.parse(state.now) + performance.now() - syncedAt;
  const end = Math.min(
    Date.parse(r.countdown || (r.watch ? r.switchAt : r.until)),
    state.stop ? Date.parse(state.stop) : Infinity,
  );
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
    $('connection').textContent = '● 已连接';
    if (snapshot.stale) {
      signature = null;
      kind = null;
    }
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
      state.paused,
      state.round ? null : state.version,
      state.ended,
      state.pair,
      state.round,
      state.gift,
      state.waiting,
      state.stationLocked,
      state.stationUnlockAt,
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
    $('connection').textContent = '正在同步';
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
