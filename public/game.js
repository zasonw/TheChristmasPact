import { installGuide, openInstallModal, isStandalone } from './install.js';
import { api } from './access.js';
import { code, parseCode } from './codes.js';
import { request } from './supabase.js';
const $ = (id) => document.getElementById(id);
const game = $('game'),
  notice = $('notice'),
  ticket = $('ticket');
const names = {
  split: '分裂密码',
  relay: '礼物接力',
  order: '默契排列',
  common: '共同图案',
  spot: 'Emoji找不同',
  cards: '扑克牌记忆',
};
const states = {
  waiting: '等待全员准备',
  playing: '进行中',
  expired: '已超时',
  won: '成功',
  lost: '失败',
  cancelled: '已取消',
  limit: '次数已满',
};
const icons = [
  ['🎄', '🌵'],
  ['🎁', '📦'],
  ['⭐', '🌙'],
  ['🔔', '🎀'],
  ['🍎', '🍋'],
  ['⛄', '🧸'],
  ['🦌', '🐧'],
  ['🍪', '🍩'],
  ['🧦', '🧤'],
  ['🕯️', '💡'],
  ['🏠', '⛺'],
  ['🚗', '🚲'],
];
let key = localStorage.getItem('pact'),
  busy = false,
  timer,
  previous,
  state,
  synced,
  selected,
  pending,
  polling,
  queued;
let scanned = new URLSearchParams(location.hash.slice(1)).get('card');
ticket.value = scanned ? '' : location.hash.slice(1);
if (location.hash) history.replaceState(null, '', location.pathname);
function updateLoginHints() {
  $('resume').hidden = !key;
  const hint = $('standalone-hint');
  if (hint) hint.hidden = !(isStandalone() && !key);
}
updateLoginHints();
$('resume').onclick = () => {
  history.replaceState(null, '', location.pathname);
  sync();
};
$('login').onsubmit = async (event) => {
  event.preventDefault();
  if (busy) return;
  const ticketCode = scanned || ticket.value.split('#').pop().trim();
  scanned = null;
  if (!ticketCode) {
    ticket.focus();
    return (notice.textContent = '请输入入场码。');
  }
  busy = $('enter').disabled = $('resume').disabled = true;
  notice.textContent = '正在加入游戏…';
  try {
    let token;
    if (/^(?:[0-9]{6}|[a-f0-9]{64})$/.test(ticketCode)) {
      const client = localStorage.getItem('card-client') || crypto.randomUUID();
      localStorage.setItem('card-client', client);
      const redeem = (proof) =>
        api('player', 'redeem', { key: ticketCode, proof, client });
      let result = await redeem();
      if (result.confirm) {
        if (!(await confirmAction('接管 ' + code(result.confirm), '原设备将停止操作。', '接管身份'))) {
          notice.textContent = '已取消换机';
          return;
        }
        result = await redeem(result.proof);
      }
      if (!result.marker) {
        notice.textContent = result.error || '暂时无法入场，请联系主持人';
        return;
      }
      token = result.marker;
    } else if (/^[a-f0-9-]{36}$/i.test(ticketCode)) {
      token = await request('/rest/v1/rpc/pact_enter', { ticket: ticketCode });
    }
    if (!token) throw Error();
    notice.textContent = '';
    key = token;
    localStorage.setItem('pact', key);
    ticket.value = '';
  } catch {
    notice.textContent = '兑换失败，请核对入场码或向主持人申请重发。';
    return;
  } finally {
    busy = $('enter').disabled = $('resume').disabled = false;
  }
  sync();
};
const rpc = (op, data = {}) =>
  key?.startsWith('card-')
    ? api('player', 'play', { marker: key, op, data })
    : request('/rest/v1/rpc/pact_play', { key_id: key, op, data });
async function sync(op = 'status', data) {
  if (busy) {
    if (polling && op !== 'status') queued ??= [op, data];
    return;
  }
  polling = op === 'status';
  busy = true;
  clearTimeout(timer);
  try {
    if (op !== 'status') {
      if (op === 'answer') {
        sessionStorage.setItem(storeKey('retry'), JSON.stringify(data));
        notice.textContent = '正在确认';
        const submit = game.querySelector('.submit');
        if (submit) submit.disabled = true;
      }
      const reply = await rpc(op, data);
      notice.textContent = reply.error || (op === 'invite' ? '邀请已发送' : '');
      if (op === 'lookup' && page === 'intel') {
        selected = reply.ok ? data.item : null;
        navigate('intel');
        notice.textContent = reply.error || '';
      }
      if (op === 'answer') {
        sessionStorage.removeItem(storeKey('retry'));
        previous = null;
      }
      pending = null;
    }
    const s = await rpc('status');
    if (s.error) {
      const isAuthErr = s.error.includes('凭证已失效') || s.error.includes('设备已更换');
      notice.textContent =
        key?.startsWith('card-') && isAuthErr
          ? '场次或设备已更换，请重新扫码或输入六位码。'
          : s.error;
      game.replaceChildren();
      $('login').hidden = false;
      if (isAuthErr && localStorage.getItem('pact') === key)
        localStorage.removeItem('pact');
      state = previous = key = selected = queued = null;
      updateLoginHints();
      return;
    }
    state = s;
    const retry = JSON.parse(
      sessionStorage.getItem(storeKey('retry')) || 'null',
    );
    if (retry) {
      if (
        s.round?.id === retry.id &&
        s.round.state === 'playing' &&
        !s.round.submitted
      )
        queued = ['answer', retry];
      else sessionStorage.removeItem(storeKey('retry'));
    }
    if (notice.textContent.startsWith('连接中')) notice.textContent = '';
    $('login').hidden = true;
    synced = performance.now();
    const signature = JSON.stringify(
      activeRound(s.round)
        ? [s.round, s.active, s.paused, s.stop]
        : { ...s, now: null },
    );
    if (previous !== signature) {
      if (s.round?.id !== turn) scrollTo(0, 0);
      const focused = document.activeElement;
      if (
        focused?.tagName === 'INPUT' &&
        game.contains(focused) &&
        !s.paused &&
        s.active &&
        !activeRound(s.round)
      )
        return;
      const caret =
        focused?.matches('.secret') &&
        !s.paused &&
        s.round?.state === 'playing' &&
        !s.round.submitted
          ? [focused.selectionStart, focused.selectionEnd]
          : null;
      render(s);
      if (caret) {
        const input = game.querySelector('.secret');
        input?.focus({ preventScroll: true });
        input?.setSelectionRange(...caret);
      }
      previous = signature;
    }
    tick();
  } catch {
    notice.textContent = '连接中，正在确认本轮状态';
  } finally {
    busy = false;
    if (queued) {
      const args = queued;
      queued = null;
      sync(...args);
    } else if ($('login').hidden || (!state && key && !ticket.value))
      timer = setTimeout(
        () => sync(),
        state?.round?.state === 'playing' ? 600 : 1500,
      );
  }
}
function tick() {
  if (!state || state.paused) return;
  const now = Date.parse(state.now) + performance.now() - synced;
  const remaining = (end) =>
    Math.max(0, Math.ceil((Date.parse(end) - now) / 1000));
  if ($('clockGame') && state.stop) {
    const seconds = remaining(state.stop);
    const left = seconds;
    $('clockGame').textContent =
      '距结束 ' +
      Math.floor(left / 60) +
      ':' +
      String(left % 60).padStart(2, '0');
    $('warning').textContent =
      seconds <= 120 && seconds ? '请确认当前盟友，即将自动锁定' : '';
    for (const el of game.querySelectorAll('[data-until]')) {
      const secs = remaining(el.dataset.until);
      el.textContent = el.classList.contains('countdown-pill')
        ? secs + ' 秒'
        : ' · ' + secs + ' 秒';
    }
    for (const el of game.querySelectorAll('[data-required]'))
      if (seconds < Number(el.dataset.required)) {
        el.textContent = '剩余时间不足';
        el.disabled = true;
      }
  }
  for (const el of game.querySelectorAll('[data-lock-until]')) {
    const leftLock = remaining(el.dataset.lockUntil);
    el.textContent = leftLock > 0
      ? `验证台暂未开放 · 还有 ${Math.floor(leftLock / 60)}:${String(leftLock % 60).padStart(2, '0')} 开放，请先交流结盟赢取情报`
      : '验证台即将开放…';
    if (!leftLock && !busy && el.dataset.synced !== '1') {
      el.dataset.synced = '1';
      sync();
    }
  }
  const r = state.round;
  if (!$('timer') || !r) return;
  const left = remaining(r.countdown || (r.watch ? r.switchAt : r.until));
  $('timer').textContent =
    (r.countdown ? '同步倒数 ' : r.watch ? '看题 ' : '本轮剩余 ') +
    left +
    ' 秒';
  if (!left || !remaining(r.until)) {
    $('task').hidden = true;
    if (!busy) sync();
  }
}
setInterval(tick, 150);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state) {
    tick();
    sync();
  }
});
function add(root, tag, text = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  root.append(el);
  return el;
}
function section(title, className = '') {
  const box = add(game, 'section');
  if (className) box.className = className;
  if (title) add(box, 'h3', title);
  return box;
}
function sectionHead(box, title, helpKind) {
  const head = add(box, 'div');
  head.className = 'section-head';
  add(head, 'h3', title);
  if (helpKind) help(head, helpKind);
  return head;
}
function actionRow(root) {
  const row = add(root, 'div');
  row.className = 'action-row';
  return row;
}
function actionStack(root) {
  const stack = add(root, 'div');
  stack.className = 'action-stack';
  return stack;
}
const normResource = (resource) => (resource === '星星' ? '雪花' : resource);
const resourceIcons = {
  礼物: '🎁',
  雪花: '❄️',
  星星: '❄️',
  糖果: '🍬',
  贺卡: '💌',
};
const resourceIcon = (resource) => resourceIcons[normResource(resource)] || '🎄';
function button(root, text, fn, secondary = false) {
  const b = add(root, 'button', text);
  b.onclick = fn;
  if (secondary) b.className = 'secondary';
  return b;
}
function field(root, label, value = '') {
  const el = add(add(root, 'label', label), 'input');
  el.inputMode = 'numeric';
  el.value = value;
  return el;
}
const labels = ['', '🎁 礼物', '🔔 铃铛', '🍭 糖果杖', '⭐ 星星'];
const rules = {
  split: '报出你的位置和数字。每位成员都要输入完整密码并确认一次。',
  relay: '先互报礼物号码，再按从小到大的顺序各送出一次。',
  common: '互相描述各自的五个图案，每个人都提交全队唯一共有的图案。',
  order: '口头商量图案顺序。每个人都按约定顺序点击四张卡，再各自提交。',
  spot: '记住九个Emoji，画面切换后选中唯一变化的位置并确认。',
  cards: '记住八张牌的位置，翻面后选中指定扑克牌的位置并确认。',
};
const tabs = { home: '主页', team: '联盟', intel: '情报' };
const requests = {
  pending: '待回应',
  voting: '等待全员同意',
  expired: '邀请已过期',
  joined: '联盟已成立',
  withdrawn: '已撤回',
  rejected: '已婉拒',
  changed: '成员已变动，请重新邀请',
};
const activeRound = (r) => ['waiting', 'playing'].includes(r?.state);
let page = 'home',
  kind,
  ignored,
  answer = [],
  turn,
  guard,
  owner;
const storeKey = (name) =>
  'trial:' + state.session + ':' + state.n + ':' + name;
function navigate(to, choice) {
  notice.textContent = '';
  page = to;
  kind = choice;
  sessionStorage.setItem(
    storeKey('page'),
    JSON.stringify([page, kind, selected]),
  );
  if (state.round && !activeRound(state.round))
    sessionStorage.setItem(storeKey('closed'), state.round.id);
  render(state);
  scrollTo(0, 0);
}
function confirmAction(title, consequence, label) {
  return new Promise(resolve => {
    if (document.querySelector('.action-dialog[open]')) return resolve(false);
    const modal = add(document.body, 'dialog');
    modal.className = 'action-dialog rules-dialog';
    add(modal, 'h3', title).id = 'action-dialog-title';
    modal.setAttribute('aria-labelledby', 'action-dialog-title');
    add(modal, 'p', consequence);
    const actions = add(modal, 'div');
    actions.className = 'dialog-actions';
    button(actions, '返回', () => modal.close(), true).autofocus = true;
    button(actions, label, () => modal.close('accepted'));
    modal.onclose = () => {
      resolve(modal.returnValue === 'accepted');
      modal.remove();
    };
    modal.showModal();
  });
}
async function quit(r) {
  const label = r.demo ? '退出示范' : '结束本轮';
  const consequence = r.demo ? '本次示范将结束。'
    : r.item ? '已扣的 1 分不会退回。' : '这会结束全队的本轮挑战。';
  if (await confirmAction(label, consequence, label)) {
    if (state?.round?.id === r.id && activeRound(state.round)) sync('quit', { id: r.id });
  }
}
window.addEventListener('popstate', () => {
  if (activeRound(state?.round)) {
    history.pushState(null, '', location.href);
  } else if (state) navigate('home');
});
async function launch(k, demo) {
  const item = Number(selected);
  if (!demo && ['spot', 'cards'].includes(k)) {
    if (!Number.isInteger(item) || item < 1 || item > 600) {
      notice.textContent = '这个编号目前无法验证';
      return;
    }
    const remaining = attemptsLeft(state);
    if (await confirmAction('#' + item + ' · ' + names[k],
      `剩余验证 ${remaining}/${state.rules.checks} 次。开始消耗 1 次并扣 1 分，成功得 2 分（净 +1）并得知真假；失败或超时照扣 1 次，净 -1 且真假未知。`, '开始验证（−1分）')) send();
  } else if (demo || await confirmAction('准备正式挑战', '全员准备后开始倒数。', '继续准备')) send();
  function send() {
    if (
      !pending ||
      pending.kind !== k ||
      pending.item !== item ||
      pending.demo !== demo
    )
      pending = { kind: k, demo, item, nonce: crypto.randomUUID() };
    sync('open', pending);
  }
}
function choices(box, k) {
  if (!state.rules.games.includes(k)) return;
  const seconds = state.rules[k] || state.rules.watch + state.rules.answer;
  const btn = button(box, '', () => navigate(page, k), true);
  btn.className = 'game-card secondary';
  const head = add(btn, 'span');
  head.className = 'game-card-head';
  add(head, 'span', names[k] + ' · ' + seconds + ' 秒').className = 'game-card-title';
  const arrow = add(head, 'span', '→');
  arrow.className = 'game-card-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  add(btn, 'span', rules[k]).className = 'game-card-desc';
}
function instructions(k) {
  const box = section();
  sectionHead(box, names[k], k);
  add(box, 'p', rules[k]);
  if (page === 'intel') {
    const meta = add(box, 'p', '看题 ' + state.rules.watch + ' 秒 · 作答 ' + state.rules.answer + ' 秒');
    meta.className = 'meta-line';
  }
  if (k === 'order') {
    const tip = add(box, 'p', '示范建议顺序：铃铛 → 糖果杖 → 星星 → 礼物');
    tip.className = 'status-note';
  }
  if (k === 'split') {
    const tip = add(box, 'p', '例如两人示范中，一人负责第 1、3 格，另一人负责第 2、4 格。');
    tip.className = 'status-note';
  }
  const warnings = [];
  if (page === 'intel' && !attemptsLeft(state)) {
    warnings.push(checkLimit(state));
  }
  if (page === 'team') {
    if (state.allianceRemaining === 0)
      warnings.push('当前联盟已无剩余情报获取次数（☆☆☆），仍可试玩示范或换盟挑战。');
    for (const [n, , busy] of state.teamInfo) {
      if (busy) warnings.push(code(n) + ' 暂时忙碌');
    }
  }
  if (warnings.length) {
    const note = add(box, 'div');
    note.className = 'status-note status-note-warn';
    for (const w of warnings) add(note, 'p', w);
  }
  const actions = actionStack(box);
  button(actions, '试玩示范', () => launch(k, true));
  const official = button(
    actions,
    page === 'intel' ? '跳过示范，确认费用' : '跳过示范，准备正式挑战',
    () => launch(k, false),
    true,
  );
  official.dataset.required =
    3 + (state.rules[k] || state.rules.watch + state.rules.answer);
  if (
    (page === 'intel' && !attemptsLeft(state)) ||
    (page === 'team' && (state.allianceRemaining === 0 || state.teamInfo.some(([, , busy]) => busy)))
  ) {
    official.disabled = true;
  }
  const backBtn = button(actions, '返回', () => navigate(page), true);
  backBtn.classList.add('btn-subtle');
}
function board(root, r, review = false) {
  const cards = r.kind === 'cards',
    order = r.kind === 'order';
  const modernSpot = r.kind === 'spot' && typeof r.board?.[0] === 'string';
  const modernCards = cards && (r.target || r.board?.length === 8);
  const size = order ? 4 : modernSpot || modernCards ? 1 : cards ? 5 : 3;
  const count = add(root, 'p');
  const slots = order ? add(root, 'div') : null;
  if (slots) slots.className = 'order-slots';
  const grid = add(root, 'div');
  grid.className = 'board' + (order ? ' symbols' : cards && modernCards ? ' poker-eight' : '');
  const cells = order
    ? r.board
    : cards
      ? r.board || Array.from({length: modernCards ? 8 : 6}, (_,i)=>i+1)
      : r.board.map((v, i) => typeof v === 'string' ? v : icons[i][v]);
  let submit;
  function toggle(n) {
    if (answer.includes(n)) answer = answer.filter((x) => x !== n);
    else if (size === 1) answer = [n];
    else if (answer.length < size) answer.push(n);
    update();
  }
  function update() {
    if (review || r.watch) return;
    count.textContent =
      (r.kind === 'spot' ? '已标记 ' : '已选择 ') + answer.length + '/' + size;
    if (order) {
      slots.replaceChildren();
      for (let i = 0; i < 4; i++) {
        const v = answer[i];
        button(
          slots,
          v ? labels[v] : '第 ' + (i + 1) + ' 格',
          () => toggle(v),
          true,
        ).disabled = !v;
      }
    }
    Array.from(grid.children).forEach((cell, j) => {
      const n = order ? cells[j] : j + 1;
      cell.classList.toggle('chosen', answer.includes(n));
      cell.dataset.mark = answer.indexOf(n) + 1;
    });
    submit.disabled = answer.length !== size;
  }
  cells.forEach((v, i) => {
    const n = order ? v : i + 1;
    const b = button(grid, order ? labels[v] : String(v), () => toggle(n));
    b.disabled = review || r.watch;
    if (review && (modernCards ? r.solution.includes(n) : r.solution.includes(n) !== cards)) b.classList.add('correct');
  });
  if (!review && !r.watch) {
    submit = button(root, '确认提交', () =>
      sync('answer', { id: r.id, answer: [...answer] }),
    );
    submit.className = 'submit';
    update();
  }
}
function help(box, k) {
  const b = button(
    box,
    '？怎么玩',
    () => {
      const d = add(document.body, 'dialog');
      d.className = 'rules-dialog';
      add(d, 'h3', names[k]);
      add(d, 'p', rules[k]);
      add(d, 'p', '查看帮助不会暂停计时。').className = 'meta-line';
      const actions = add(d, 'div');
      actions.className = 'dialog-actions';
      button(actions, '知道了', () => d.close());
      d.onclose = () => d.remove();
      d.showModal();
    },
    true,
  );
  b.className = 'secondary help';
}
function password(root, r) {
  if (state.modern) {
    const clues = add(root, 'div');
    clues.className = 'clues';
    for (const [pos, digit] of r.cells) {
      const c = add(clues, 'div', '第 ' + pos + ' 位');
      add(c, 'b', digit);
    }
    const x = field(
      root,
      '输入完整密码 · ' + r.length + ' 位',
      answer.join(''),
    );
    x.maxLength = r.length;
    x.autocomplete = 'off';
    x.className = 'secret';
    const submit = button(root, '确认提交', () =>
      sync('answer', { id: r.id, answer: x.value }),
    );
    submit.className = 'submit';
    x.oninput = () => {
      x.value = x.value.replace(/[^0-9]/g, '');
      answer = [...x.value];
      submit.disabled = answer.length !== r.length;
    };
    x.oninput();
    x.onkeydown = (e) => {
      if (e.key === 'Enter') submit.click();
    };
    return;
  }

  add(root, 'p', '共 ' + r.length + ' 格 · ' + code(r.leader) + ' 负责提交');
  for (const [i, v] of r.cells) add(root, 'h2', '第 ' + i + ' 格是 ' + v);
  if (state.n !== r.leader) {
    add(root, 'p', '请告诉队友你的数字，等待队友提交。');
    return;
  }
  const row = add(root, 'div');
  row.className = 'digits';
  const submit = button(root, '提交密码', () =>
    sync('answer', { id: r.id, answer: answer.join('') }),
  );
  submit.className = 'submit';
  const update = () =>
    (submit.disabled = answer.filter(Boolean).length !== r.length);
  for (let i = 0; i < r.length; i++) {
    const input = field(row, '第' + (i + 1) + '格', answer[i] || '');
    input.maxLength = 1;
    input.onfocus = () => input.select();
    input.oninput = () => {
      input.value = input.value.replace(/\D/g, '');
      answer[i] = input.value;
      if (input.value) row.children[i + 1]?.firstElementChild.focus();
      update();
    };
  }
  update();
}
function challenge(r, n) {
  const box = section();
  sectionHead(box, (r.demo ? '示范中 · ' : '') + names[r.kind], r.station ? null : r.kind);
  if (r.state === 'waiting') {
    add(box, 'p', r.demo ? `已准备 ${r.ready.length}/${state.members.length} · 全员加入后开始示范` : '全员准备后自动开始');
    if (!state.modern && r.kind === 'split')
      add(box, 'p', '由 ' + code(r.leader) + ' 提交').className = 'meta-line';
    if (!r.demo) {
      const list = add(box, 'div');
      list.className = 'ready-list';
      for (const i of r.players) {
        const row = add(list, 'div');
        row.className = 'ready-row';
        add(row, 'span', code(i)).className = 'code-pill';
        const isReady = r.ready.includes(i);
        const badge = add(row, 'span', isReady ? '已准备' : '未准备');
        badge.className = 'status-pill';
        badge.dataset.tone = isReady ? 'good' : 'neutral';
      }
      const ready = r.ready.includes(n);
      const actions = actionStack(box);
      button(actions, ready ? '撤回准备' : '确认准备', () =>
        sync(ready ? 'unready' : 'ready', { id: r.id }),
        ready,
      );
      const quitBtn = button(actions, r.demo ? '退出示范' : '退出本轮', () => quit(r), true);
      quitBtn.classList.add('btn-subtle');
      return;
    }
  } else if (r.state === 'playing') {
    add(box, 'strong').id = 'timer';
    const task = add(box, 'div');
    task.id = 'task';
    if (r.station) {
      add(task, 'p', '请在主持人的验证台完成挑战。结果会自动显示在这里。');
      return;
    }
    if (state.modern)
      add(
        task,
        'p',
        '全队进度　' + r.sent.length + ' / ' + r.players.length,
      ).className = 'progress';
    if (r.countdown) add(task, 'p', rules[r.kind]);
    else if (r.submitted) add(task, 'p', '已提交，等待队友');
    else if (r.kind === 'split') password(task, r);
    else if (r.kind === 'common') {
      add(task, 'p', '和队友找出每张题板上都出现的图案。');
      const options = add(task, 'div');
      options.className = 'board common-board';
      const choices = [];
      const confirm = button(task, '确认提交', () => sync('answer', { id: r.id, answer: answer[0] }));
      confirm.className = 'submit';
      const update = () => {
        confirm.disabled = !r.board.includes(answer[0]);
        choices.forEach(([cell,symbol]) => {
          cell.classList.toggle('chosen',answer[0]===symbol);
          cell.setAttribute('aria-pressed',String(answer[0]===symbol));
        });
      };
      for (const symbol of r.board) {
        const choose = button(options, symbol, () => { answer=[symbol]; update(); });
        choices.push([choose,symbol]);
      }
      update();
    } else if (r.kind === 'relay') {
      add(task, 'p', '你的礼物号码');
      add(task, 'strong', r.number).className = 'number';
      button(task, '送出礼物', () =>
        sync('answer', { id: r.id, answer: true }),
      ).className = 'submit';
    } else {
      add(
        task,
        'p',
        r.kind === 'spot'
          ? r.watch
            ? '先记住这张图'
            : typeof r.board?.[0] === 'string' ? '找出唯一变化的位置' : '找出 3 处不同'
          : r.kind === 'order'
            ? r.demo
              ? '铃铛 → 糖果杖 → 星星 → 礼物'
              : '按约定顺序点选，点已放入的卡可撤回'
            : r.watch ? '请记住牌面及位置' : r.target ? '请找出 ' + r.target + ' 原来的位置' : '请按旧版规则作答',
      );
      board(task, r);
    }
    if (r.kind === 'order')
      add(box, 'p', '已提交：' + (r.sent.map(code).join('、') || '暂无'));
  } else {
    const solo = ['spot', 'cards'].includes(r.kind);
    const won = r.state === 'won';
    const why = {
      changed: '联盟成员已变动，本轮已结束',
      short: '剩余时间不足',
      lost: {
        split: '密码不符',
        order: '顺序不一致',
        common: '并非全员答对共同图案',
        spot: '没有找对变化的位置',
        cards: '没有找对指定扑克牌的位置',
      }[r.kind],
      expired: solo
        ? '时间到，验证失败'
        : r.kind === 'order'
          ? '有成员未在时限内提交'
          : '时间到',
    };
    add(
      box,
      'h2',
      won
        ? solo
          ? '验证成功'
          : r.kind === 'order'
            ? '全员顺序一致'
            : '联盟挑战成功'
        : why[r.state] || states[r.state],
    );
    if (r.demo) {
      if (r.kind === 'relay') {
        const numbers = [...r.board].sort((a, b) => a - b);
        add(box, 'p', '按 ' + numbers.join(' → ') + ' 的顺序送出。');
      } else if (r.kind === 'order')
        for (const [id, list] of Object.entries(r.answers || {}))
          add(
            box,
            'p',
            code(id) + ' ' + list.map((i) => labels[i]).join(' → '),
          );
      else if (r.kind === 'common') add(box, 'p', '共同图案：' + r.solution);
      else if (r.board) {
        board(box, r, true);
        add(
          box,
          'p',
          r.kind === 'cards'
            ? '绿色标出正确位置。'
            : '绿色标出变化的位置。',
        );
      } else if (r.solution) {
        add(box, 'p', '完整密码 ' + r.solution);
        r.players.forEach((n, i) =>
          add(
            box,
            'p',
            code(n) +
              ' · ' +
              [...r.solution]
                .map((v, j) =>
                  j % r.players.length === i ? '第' + (j + 1) + '格 ' + v : '',
                )
                .filter(Boolean)
                .join('，'),
          ),
        );
      }
      if (state.active) {
        const actions = actionStack(box);
        button(actions, '正式开始', () => launch(r.kind, false));
        button(actions, '再玩一次', () => launch(r.kind, true), true);
        const backBtn = button(
          actions,
          solo ? '返回情报' : '返回联盟',
          () => navigate(solo ? 'intel' : 'team'),
          true,
        );
        backBtn.classList.add('btn-subtle');
        return;
      }
    } else if (solo) {
      selected = r.item;
      const result = state.debits.find(
        (d) => d[0] === r.item && d[3] === 'won',
      );
      add(
        box,
        'p',
        won
          ? '仅你可见：' + result[1] + ' ' + (result[4] ? '真实' : '错误')
          : '未通过，本轮已扣 1 分',
      ).className = 'status-note' + (won ? ' status-note-good' : ' status-note-warn');
      add(
        box,
        'p',
        '成功 ' + successCount(state) + '/3 · 剩余验证 ' + attemptsLeft(state) + ' 次',
      ).className = 'meta-line';
    } else if (won) {
      const clues = new Map(state.intel);
      for (const item of r.items || [r.item]) {
        const label = state.managed ? 'I-' + String(item).padStart(3, '0') : '#' + item;
        if (clues.has(item)) add(box, 'p', label + ' · ' + clues.get(item)).className = 'status-note status-note-good';
      }
      const actions = actionStack(box);
      button(actions, '查看我的情报', () => navigate('intel'));
      const backBtn = button(actions, '返回联盟', () => navigate('team'), true);
      backBtn.classList.add('btn-subtle');
      return;
    }
    const actions = actionStack(box);
    const backBtn = button(
      actions,
      solo ? '返回情报' : '返回联盟',
      () => navigate(solo ? 'intel' : 'team'),
      true,
    );
    backBtn.classList.add('btn-subtle');
    return;
  }
  const actions = actionStack(box);
  const quitBtn = button(actions, r.demo ? '退出示范' : '退出本轮', () => quit(r), true);
  quitBtn.classList.add('btn-subtle');
}
function isStartingId(s, id) {
  return (
    s?.startingClue == null &&
    (s?.initial != null ? id === s.initial : !s?.managed && id === s?.n)
  );
}
const successCount = s => (s.debits || []).filter(d => d[3] === 'won').length;
function attemptsLeft(s) {
  return successCount(s) >= 3 ? 0 : Math.max(0, s.rules.checks - (s.debits?.length || 0));
}
function checkLimit(s) {
  return successCount(s) >= 3 ? '已成功验证 3 条情报' : '验证次数已用完';
}
function openRulesDialog(s) {
  if (document.querySelector('.rules-dialog[open]')) return;
  const dialog = add(document.body, 'dialog');
  dialog.className = 'rules-dialog';
  const title = add(dialog, 'h3', '圣诞密约 · 玩法规则');
  title.id = 'rules-dialog-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const checks = s?.rules?.checks ?? 5;
  const items = [
    [
      '四种身份卡与结盟上限',
      '入场随机获得 1 张身份卡（🎁 礼物 / ❄️ 雪花 / 🍬 糖果 / 💌 贺卡，仅作配对用，不代表分数）。必须找不同身份的伙伴结盟：每场随机 4 个双身份 + 2 个三身份拥有正式奖池，纯同种或 4 种全齐无奖池。10–29 人每盟最多 3 人；30–39 人最多 4 人；40 人最多 5 人。',
    ],
    [
      '联盟合作挑战（赢取秘密情报 · 无总数上限）',
      '每个新组合自带 3 次成功机会（手机用 3 颗小星显示剩余次数，不是分数）。系统随机分配 4 款合作小游戏之一，赢一次消耗 1 次机会并获得秘密情报（2–5 人分别获 1–4 条，已有编号不重复入库，不直接加分），失败不扣机会不扣分。没有个人情报总数上限：机会用完可留盟等待终局，也可退出找新伙伴组新盟，立刻再获 3 次新机会。',
    ],
    [
      '交叉核对情报',
      '不同联盟可能收到同一编号，重复出现不能证明真假。找描述同一组合的不同线索，比较它们是否矛盾。手机上的个人标记只代表你的判断。',
    ],
    [
      '个人验证挑战（iPad A/B 台 · 辨别情报真假）',
      `专属情报 100% 真实；秘密情报有真有假。想确认某条秘密情报是真是假，每人最多 ${checks} 次，成功 3 次即停止（A/B 台共用，每条限一次）：手机取 8 位码 → 空闲台免费配对 → 点击「正式开始」扣 1 分并随机玩 2 款记忆游戏之一 → 过关得 2 分（净 +1）且仅你本人得知真假；失败或超时照扣 1 次，净 -1 且无法得知真假（失败不代表情报为假）。`,
    ],
    [
      '奖池平分与终局锁定',
      '全场成绩统一用「分」计算。倒数归零自动锁定，匹配同一奖池的所有玩家共同平分该奖池（如 3 组共 9 人选同一组合，则 9 人共同平分），再加个人验证净分。',
    ],
  ];
  const list = add(dialog, 'dl');
  list.className = 'rules-list';
  for (const [heading, desc] of items) {
    add(list, 'dt', heading);
    add(list, 'dd', desc);
  }
  const actions = add(dialog, 'div');
  actions.className = 'dialog-actions';
  button(
    actions,
    '添加到主屏幕',
    () => {
      dialog.close();
      openInstallModal();
    },
    true,
  );
  button(actions, '知道了', () => dialog.close());
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
}
function allianceProgress(root, s) {
  if (s.allianceLimit == null) return;
  const box = add(root, 'div');
  box.className = 'stars-box';
  const top = add(box, 'div');
  top.className = 'stars-head';
  add(top, 'span', `联盟人数 ${s.members.length}/${s.allianceLimit}`).className = 'stars-count';
  if (s.members.length >= 2) {
    const stars = add(
      top,
      'span',
      '★'.repeat(s.allianceRemaining) + '☆'.repeat(3 - s.allianceRemaining),
    );
    stars.className = 'stars';
    stars.setAttribute('aria-hidden', 'true');
    add(
      box,
      'p',
      `剩余 ${s.allianceRemaining} 次情报获取机会 · 每次成功获得 ${s.allianceReward} 条`,
    ).className = 'stars-meta';
  }
  if (s.members.length >= 2 && s.allianceRemaining === 0) {
    const tip = add(
      root,
      'p',
      '本盟 3 颗星已用完：可继续留盟等待终局平分，也可退出找新伙伴组新盟，立刻再获 3 次新机会（无个人情报总数上限）。',
    );
    tip.className = 'zero-star-tip';
  }
}
function renderStationLockBanner(root, s) {
  if (!s?.stationLocked) return null;
  const banner = add(root, 'p');
  banner.className = 'station-lock-banner';
  if (s.stationUnlockAt) {
    banner.dataset.lockUntil = s.stationUnlockAt;
    banner.textContent = '验证台暂未开放，请先交流结盟赢取情报';
  } else {
    banner.textContent = '主持人临时锁定验证台，请先交流结盟';
  }
  return banner;
}
function openPresentClueDialog(clueIdText, clueText) {
  if (document.querySelector('.present-clue-dialog[open]')) return;
  const dialog = add(document.body, 'dialog');
  dialog.className = 'present-clue-dialog';
  dialog.setAttribute('aria-label', '大字出示情报');
  const idEl = add(dialog, 'div', clueIdText);
  idEl.className = 'present-clue-id';
  const textEl = add(dialog, 'p', clueText);
  textEl.className = 'present-clue-text';
  const closeBtn = button(dialog, '关闭出示', () => dialog.close());
  closeBtn.className = 'present-clue-close';
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
}
function renderAllianceCombo(root, s) {
  if (!s.members || s.members.length < 2 || !s.teamInfo?.length) return;
  const uniqueRes = [...new Set(s.teamInfo.map((row) => normResource(row[1])).filter(Boolean))];
  if (!uniqueRes.length) return;
  const countLabel = { 1: '单身份', 2: '双身份', 3: '三身份', 4: '四身份' }[uniqueRes.length] || `${uniqueRes.length}身份`;
  const box = add(root, 'div');
  box.className = 'combo-summary';
  add(box, 'strong', `当前身份组合：${uniqueRes.join(' + ')}（${countLabel}）`);
  const notes = [];
  if (uniqueRes.length === 1) notes.push('（单身份暂无组合）');
  else if (uniqueRes.length === 4) notes.push('（四身份无奖池）');
  if (uniqueRes.length < s.teamInfo.length) notes.push('（同类身份重复不增加组合数）');
  if (notes.length) add(box, 'small', notes.join(' '));
}
function teamPage(s) {
  const box = section(s.members.length > 1 ? '联盟成员' : '尚未结盟');
  allianceProgress(box, s);
  renderAllianceCombo(box, s);
  if (s.teamInfo?.length) {
    const grid = add(box, 'div');
    grid.className = 'member-grid';
    for (const [n, rawResource, busy] of s.teamInfo) {
      const resource = normResource(rawResource);
      const card = add(grid, 'div');
      card.className = 'member-card';
      const emblem = add(card, 'span', resourceIcon(resource));
      emblem.className = 'resource-emblem sm';
      emblem.setAttribute('aria-hidden', 'true');
      const info = add(card, 'div');
      info.className = 'member-info';
      const titleRow = add(info, 'div');
      titleRow.className = 'member-title';
      add(titleRow, 'span', code(n)).className = 'code-pill';
      if (n === s.n) add(titleRow, 'span', '我').className = 'self-tag';
      add(info, 'span', resource || '待分配').className = 'member-resource';
      const badge = add(card, 'span', busy ? '忙碌中' : '空闲');
      badge.className = 'status-pill';
      badge.dataset.tone = busy ? 'warn' : 'good';
    }
  }
  if (!s.active) return;
  if (s.members.length > 1) {
    const leaveActions = actionStack(box);
    const leaveBtn = button(
      leaveActions,
      '退出联盟',
      async () => {
        if (await confirmAction('退出联盟', '退出将结束联盟挑战，保留旧情报和已用次数。', '确认退出联盟'))
          sync('leave');
      },
      true,
    );
    leaveBtn.classList.add('btn-subtle');
    const games = section('联盟挑战');
    if (s.allianceRemaining === 0) {
      add(games, 'p', '当前联盟已无剩余情报获取次数（☆☆☆），可留盟等待终局或换盟挑战。').className = 'status-note';
    } else if (!s.modern) {
      const list = actionStack(games);
      for (const k of ['split', 'order']) choices(list, k);
    } else if (s.gift) {
      const list = actionStack(games);
      choices(list, s.gift);
    } else {
      add(games, 'p', '打开任意礼盒。第一位成员的选择将为全队锁定本轮挑战。');
      const gifts = add(games, 'div');
      gifts.className = 'gifts';
      for (const label of ['驯鹿', '松枝', '花环', '铃铛'].slice(0, s.giftCount)) {
        const b = button(
          gifts,
          '🎁',
          () => sync('draw', { epoch: s.epoch, label }),
          true,
        );
        add(b, 'span', label);
      }
    }
  }
  const invite = section('邀请队友');
  const input = field(
    invite,
    '对方编号（例如 P02）',
    sessionStorage.getItem(storeKey('invite')) || '',
  );
  input.inputMode = 'text';
  input.oninput = () => sessionStorage.setItem(storeKey('invite'), input.value);
  const inviteActions = actionStack(invite);
  button(inviteActions, '发送邀请', () => {
    const n = parseCode(input.value);
    if (!n) {
      notice.textContent = '请输入 P01 至 P200 的玩家编号';
      return;
    }
    sync('invite', { n });
  });
  if (s.requests?.length) {
    const reqList = add(invite, 'div');
    reqList.className = 'request-list';
    for (const q of s.requests) {
      const card = add(reqList, 'article');
      card.className = 'request-card';
      const head = add(card, 'div');
      head.className = 'request-head';
      const route = add(
        head,
        'span',
        q.sender === q.to ? code(q.sender) + ' 申请加入' : code(q.sender) + ' → ' + code(q.to),
      );
      route.className = 'request-route';
      const headRight = add(head, 'div');
      headRight.className = 'request-head-right';
      const statusBadge = add(headRight, 'span', requests[q.status]);
      statusBadge.className = 'status-pill';
      statusBadge.dataset.tone =
        q.status === 'joined' ? 'good' : ['pending', 'voting'].includes(q.status) ? 'warn' : 'neutral';
      const isOpen = ['pending', 'voting'].includes(q.status);
      if (isOpen) {
        const cd = add(headRight, 'span');
        cd.className = 'countdown-pill';
        cd.dataset.until = q.until;
      }
      if (q.status === 'voting') {
        add(card, 'div', `${q.count}/${q.size} 同意`).className = 'request-meta';
      } else if (q.status === 'pending' && q.to === s.n && s.members.length > 1) {
        add(card, 'div', '你当前已在联盟中，接受后将自动退出原联盟并加入新联盟（保留旧情报与已用次数）。').className = 'request-meta';
      }
      if (isOpen) {
        const btns = [];
        if (q.sender === s.n) btns.push(['撤回', 'withdraw', true]);
        if (q.status === 'voting') {
          if (s.n === q.to) btns.push(['撤回申请', 'withdraw', true]);
          else if (!q.voted) {
            btns.push(['同意', 'approve', false]);
            btns.push(['拒绝', 'reject', true]);
          }
        } else if (q.to === s.n) {
          btns.push([s.members.length > 1 ? '退出原盟并接受' : '接受', 'accept', false]);
          btns.push(['婉拒', 'decline', true]);
        }
        if (btns.length) {
          const row = actionRow(card);
          for (const [label, op, isSecondary] of btns) {
            if (op === 'accept' && s.members.length > 1) {
              button(
                row,
                label,
                async () => {
                  if (
                    await confirmAction(
                      '退出原盟并加入',
                      `确认退出当前联盟并接受 ${code(q.sender)} 的邀请？旧情报和已用次数将保留。`,
                      '确认切换联盟',
                    )
                  ) {
                    await sync('leave');
                    await sync('accept', { id: q.id });
                  }
                },
                isSecondary,
              );
            } else {
              button(row, label, () => sync(op, { id: q.id }), isSecondary);
            }
          }
        }
      }
    }
  }
  if (s.history?.length) {
    const historyBox = section('挑战记录');
    const details = add(historyBox, 'details');
    details.className = 'history-details';
    add(details, 'summary', `展开历史记录（${s.history.length} 场）`);
    for (const [k, result] of s.history)
      add(
        details,
        'p',
        names[k] + ' · ' + { changed: '成员变动', ...states }[result],
      );
  }
}
function balance(s) {
  return s.managed
    ? '验证净分 · ' +
        (s.debits || []).reduce(
          (sum, d) => sum + (d[3] === 'won' ? 1 : -1),
          0,
        ) +
        ' 分'
    : '累计验证扣分 · ' + (s.debits?.length || 0) + ' 分';
}
function startingClue(root, s) {
  const intelList = Array.isArray(s.intel) ? s.intel : [];
  const text =
    s.startingClue != null
      ? s.startingClue
      : s.initial != null
        ? intelList.find(([id]) => id === s.initial)?.[1]
        : !s.managed
          ? intelList.find(([id]) => id === s.n)?.[1]
          : null;
  const details = add(root, 'details');
  details.className = 'starting-clue';
  add(details, 'summary', '我的专属情报 · 100% 真实');
  add(details, 'p', text ?? '等待分配');
}
function intelPage(s) {
  startingClue(section('专属情报'), s);
  const box = section('我的秘密情报');
  const label = (id) =>
    s.managed ? 'I-' + String(id).padStart(3, '0') : '#' + id;
  const remaining = attemptsLeft(s);
  const list = new Map(Array.isArray(s.intel) ? s.intel : []);
  if (s.managed && s.active) {
    renderStationLockBanner(box, s);
    add(
      box,
      'p',
      '成功 ' + successCount(s) + '/3 · 剩余验证 ' +
        remaining +
        ' 次（共 ' + s.rules.checks + ' 次）。A/B 台共用，每条仅一次，失败或超时照扣次数且真假未知。可输入别人分享的本场编号，查询和配对免费。',
    ).className = 'meta-line';
    const input = field(box, '输入情报编号');
    input.inputMode = 'text';
    input.placeholder = 'I-003 或 003';
    input.autocomplete = 'off';
    const lookup = () => {
      const match = /^(?:I-)?([0-9]{3})$/i.exec(input.value.trim());
      if (!match || !Number(match[1])) {
        notice.textContent = '请输入完整编号，例如 I-003';
        return;
      }
      sync('lookup', { item: Number(match[1]) });
    };
    const lookupActions = actionStack(box);
    button(lookupActions, '查询编号', lookup);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') lookup();
    };
  }
  for (const [id, clue, , result] of s.debits || [])
    if (result === 'won') list.set(id, clue);
  function select(id) {
    if (!Number.isInteger(id) || id < 1 || id > 600) {
      notice.textContent = '这个编号目前无法验证';
      return;
    }
    selected = id;
    localStorage.setItem(storeKey('read' + id), '1');
    navigate('intel');
  }
  if (selected && s.managed) showDetail();
  const filterWrap = add(box, 'label', '筛选秘密情报');
  filterWrap.className = 'intel-filter';
  const filter = add(filterWrap, 'select');
  const filterKey = storeKey('intel-filter');
  for (const [value, title] of Object.entries({
    all: '全部', marked: '我的标记', pending: '未验证', verified: '已验证', failed: '验证失败',
  })) add(filter, 'option', title).value = value;
  filter.value = sessionStorage.getItem(filterKey) || 'all';
  const archive = add(box, 'div');
  archive.className = 'intel-list';
  const refreshFilter = () => {
    sessionStorage.setItem(filterKey, filter.value);
    for (const card of archive.children) {
      card.hidden = filter.value === 'marked' ? !card.dataset.note :
        filter.value !== 'all' && card.dataset.status !== filter.value;
    }
  };
  filter.onchange = refreshFilter;
  for (const [id, clue] of list) {
    if (isStartingId(s, id)) continue;
    const attempts = (s.debits || []).filter(d => d[0] === id);
    const win = attempts.find(d => d[3] === 'won');
    const failed = attempts.some(d => ['lost', 'expired', 'cancelled'].includes(d[3]));
    const status = win ? (win[4] ? '已验证为真' : '已验证为假')
      : failed ? '验证失败 · 真假未知' : '未经验证';
    const tone = win ? (win[4] ? 'good' : 'rose') : failed ? 'warn' : 'neutral';
    const card = add(archive, 'article');
    card.dataset.status = win ? 'verified' : failed ? 'failed' : 'pending';
    const open = button(card, '', () => select(id), true);
    open.classList.add('intel-card');
    const head = add(open, 'span');
    head.className = 'intel-head';
    const headLeft = add(head, 'span');
    headLeft.className = 'intel-head-left';
    add(headLeft, 'span', label(id)).className = 'intel-id';
    if (unread(id)) add(headLeft, 'span', '新获得').className = 'unread-badge';
    const statusBadge = add(head, 'span', status);
    statusBadge.className = 'intel-status';
    statusBadge.dataset.tone = tone;
    add(open, 'span', clue).className = 'intel-body';
    const note = localStorage.getItem(storeKey('note-' + id));
    if (note) {
      card.dataset.note = note;
      add(open, 'small', '我的标记 · ' + note);
    }

  }
  refreshFilter();
  if (s.active && !s.managed) {
    const input = field(box, '输入情报编号');
    const openActions = actionStack(box);
    button(openActions, '打开编号', () => select(Number(input.value)));
  }
  if (selected && !s.managed) showDetail();
  function showDetail() {
    const clueText = list.get(selected);
    const detail = section(
      label(selected) + ' ' + (clueText || '转述情报'),
    );
    if (clueText && !isStartingId(s, selected)) {
      // Compare only text already visible in this player's own inventory.
      const topics = clueText.match(/「[^「」]+」/g) || [];
      const related = [...list].filter(([id, text]) =>
        id !== selected && !isStartingId(s, id) && topics.some(topic => text?.includes(topic)));
      if (related.length) {
        const compare = add(detail, 'details');
        compare.className = 'starting-clue';
        add(compare, 'summary', '对照我的相关情报 · ' + related.length);
        for (const [id, text] of related) add(compare, 'p', label(id) + '　' + text);
      }
      const key = storeKey('note-' + selected);
      const mark = add(add(detail, 'label', '我的标记（仅存本机，非验证结果）'), 'select');
      for (const value of ['', '⭐ 重点关注', '倾向真实', '倾向虚假', '他人声称已验证', '存在矛盾'])
        add(mark, 'option', value || '未标记').value = value;
      mark.value = localStorage.getItem(key) || '';
      mark.onchange = () => {
        if (mark.value) localStorage.setItem(key, mark.value);
        else localStorage.removeItem(key);
        navigate('intel');
      };
    }
    const result = s.debits?.find((d) => d[0] === selected && d[3] === 'won');
    if (result) {
      add(detail, 'h2', '仅你可见：' + (result[4] ? '真实' : '错误')).className =
        'status-note ' + (result[4] ? 'status-note-good' : 'status-note-rose');
    } else if (s.managed && isStartingId(s, selected)) {
      add(detail, 'p', '初始情报无法验证。').className = 'status-note';
    } else if (s.managed && s.debits?.some((d) => d[0] === selected)) {
      add(detail, 'p', '本条已尝试，无法重复验证。').className = 'status-note status-note-warn';
    } else if (s.managed && !remaining) {
      add(detail, 'p', checkLimit(s)).className = 'status-note status-note-warn';
    } else if (s.active && s.station) {
      if (s.paired) {
        add(
          detail,
          'p',
          '已配对情报 ' + label(s.paired) + '，请在主持人的验证台选择游戏。',
        ).className = 'status-note';
        const actions = actionStack(detail);
        if (clueText && !isStartingId(s, selected)) {
          button(
            actions,
            '大字出示给队友看',
            () => openPresentClueDialog(label(selected), clueText),
            true,
          );
        }
        button(actions, '取消配对', () => sync('unpair'), true).classList.add('btn-subtle');
        return;
      } else if (s.pair?.item === selected) {
        const pairBox = add(detail, 'div');
        pairBox.className = 'pair-code-box';
        add(pairBox, 'h2', '配对码 ' + s.pair.code).className = 'pair-code';
        add(
          pairBox,
          'p',
          '在 A 或 B 台输入此码。配对免费，正式开始消耗 1 次并扣 1 分。',
        ).className = 'meta-line';
        const cd = add(pairBox, 'span');
        cd.className = 'countdown-pill';
        cd.dataset.until = s.pair.until;
        const actions = actionStack(detail);
        if (clueText && !isStartingId(s, selected)) {
          button(
            actions,
            '大字出示给队友看',
            () => openPresentClueDialog(label(selected), clueText),
            true,
          );
        }
        button(actions, '取消配对', () => sync('unpair'), true).classList.add('btn-subtle');
        return;
      } else {
        if (s.stationLocked) renderStationLockBanner(detail, s);
        const actions = actionStack(detail);
        const pairBtn = button(actions, '前往验证台 · 获取配对码', () =>
          sync('pair', { item: selected }),
        );
        if (s.stationLocked) pairBtn.disabled = true;
        if (clueText && !isStartingId(s, selected)) {
          button(
            actions,
            '大字出示给队友看',
            () => openPresentClueDialog(label(selected), clueText),
            true,
          );
        }
        return;
      }
    } else if (s.active) {
      const actions = actionStack(detail);
      for (const k of ['spot', 'cards']) choices(actions, k);
      if (clueText && !isStartingId(s, selected)) {
        button(
          actions,
          '大字出示给队友看',
          () => openPresentClueDialog(label(selected), clueText),
          true,
        );
      }
      return;
    }
    if (clueText && !isStartingId(s, selected)) {
      const actions = actionStack(detail);
      button(
        actions,
        '大字出示给队友看',
        () => openPresentClueDialog(label(selected), clueText),
        true,
      );
    }
  }
  const log = section(balance(s));
  if (s.debits?.length) {
    const debitList = add(log, 'div');
    debitList.className = 'debit-list';
    for (const [id, , k, result] of s.debits) {
      const row = add(debitList, 'div');
      row.className = 'debit-row';
      const positive = s.managed && result === 'won';
      add(
        row,
        'span',
        (positive ? '+1' : '−1'),
      ).className = 'debit-delta ' + (positive ? 'pos' : 'neg');
      add(row, 'span', '#' + id + ' ' + names[k]).className = 'debit-name';
      add(row, 'span', states[result]).className = 'debit-state';
    }
  } else {
    add(log, 'p', '暂无验证记录').className = 'meta-line';
  }
}
function unread(id) {
  return (
    !isStartingId(state, id) &&
    !localStorage.getItem(storeKey('read' + id))
  );
}
function render(s) {
  if (owner !== key) {
    owner = key;
    [page, kind, selected] = JSON.parse(
      sessionStorage.getItem(storeKey('page')) || '["home",null,null]',
    );
  }
  const r = s.round;
  if (turn !== r?.id) {
    answer = [];
    turn = r?.id;
  }
  const ended =
    !s.active && Boolean(s.stop) && Date.parse(s.now) >= Date.parse(s.stop);
  const show =
    !ended &&
    r &&
    (activeRound(r) || sessionStorage.getItem(storeKey('closed')) !== r.id);
  game.replaceChildren();
  const bar = add(game, 'div');
  bar.className = 'gamebar';
  const titleSpan = add(bar, 'span', code(s.n) + ' · ' + s.title);
  titleSpan.className = 'gamebar-title';
  const barRight = add(bar, 'div');
  barRight.className = 'gamebar-right';
  add(barRight, 'strong').id = 'clockGame';
  const rulesBtn = button(barRight, '规则', () => openRulesDialog(state), true);
  rulesBtn.className = 'secondary rules-btn';
  rulesBtn.type = 'button';
  add(bar, 'div').id = 'warning';
  if (
    !show &&
    s.active &&
    page !== 'team' &&
    s.requests?.some(
      (q) =>
        q.status === 'joined' && q.to !== undefined && s.members.includes(q.to),
    ) &&
    sessionStorage.getItem(storeKey('members')) !== s.members.join(',')
  ) {
    const prompt = section('联盟已成立', 'banner-card');
    const close = () =>
      sessionStorage.setItem(storeKey('members'), s.members.join(','));
    const row = actionRow(prompt);
    button(row, '查看挑战', () => {
      close();
      navigate('team');
    });
    button(
      row,
      '稍后',
      () => {
        close();
        prompt.remove();
      },
      true,
    );
  }
  if (s.paused || !s.active || activeRound(r)) {
    document.querySelector('.present-clue-dialog[open]')?.close();
  }
  if (s.paused) {
    add(
      section('游戏已暂停'),
      'p',
      '倒数已冻结。主持人继续后，将自动恢复本轮。',
    );
    return;
  }
  if (s.modern && kind && kind !== s.gift) kind = null;
  if (show) {
    if (!guard && activeRound(r)) {
      history.pushState(null, '', location.href);
      guard = true;
    }
    challenge(r, s.n);
    tick();
    return;
  }
  guard = false;
  if (s.practice && (ignored !== s.practice.id || page === 'team')) {
    const demo = section(
      code(s.practice.leader) + ' 邀请你示范 · ' + names[s.practice.kind],
      'banner-card',
    );
    add(demo, 'p', `全盟 ${s.members.length} 人加入后开始，不扣星、不发情报。`);
    const row = actionRow(demo);
    button(row, '加入示范', () => sync('ready', { id: s.practice.id }));
    button(
      row,
      '稍后',
      () => {
        ignored = s.practice.id;
        navigate('home');
      },
      true,
    );
  }
  if (!s.active) {
    if (!s.stop) {
      add(section('等待主持人开场'), 'p', '请核对身份，编号有误请联系主持人。');
    } else if (ended) {
      const end = section('游戏已结束');
      add(end, 'p', balance(s)).className = 'meta-line';
      if (s.final) {
        add(end, 'h2', '我的总分 · ' + Number(s.final.total).toFixed(2)).className = 'final-total';
        add(
          end,
          'p',
          '联盟 ' +
            (s.final.combination || '未匹配') +
            ' · ' +
            Number(s.final.alliance ?? 0).toFixed(2) +
            ' 分',
        );
        if (Number(s.final.pool_players) > 0) {
          add(end, 'p', `本池共 ${s.final.pool_players} 人共同平分`).className = 'meta-line';
        }
      }
    } else {
      add(
        section('规则讲解中'),
        'p',
        '请先核对身份与专属情报；讲解结束后将自动开放结盟与挑战，无需刷新。',
      );
    }
  }
  if (s.station && ['spot', 'cards'].includes(kind)) kind = null;
  if (kind && s.active) instructions(kind);
  else if (page === 'team') teamPage(s);
  else if (page === 'intel') intelPage(s);
  else {
    const intelList = Array.isArray(s.intel) ? s.intel : [];
    const secretCount = intelList.filter(([id]) => !isStartingId(s, id)).length;
    const used = s.debits?.length || 0;
    const rem = attemptsLeft(s);
    const netScore = (s.debits || []).reduce(
      (sum, d) => sum + (d[3] === 'won' ? 1 : -1),
      0,
    );
    const homeStatus = !s.active
      ? !s.stop
        ? ['等待开场', 'neutral']
        : ended
          ? ['游戏已结束', 'neutral']
          : ['规则讲解中', 'warn']
      : s.members.length > 1
        ? [`已结盟 · ${s.members.length}人`, 'good']
        : ['自由博弈', 'warn'];

    const home = section('', 'player-card');
    const cardHead = add(home, 'div');
    cardHead.className = 'player-card-head';
    add(cardHead, 'span', code(s.n)).className = 'player-code-badge';
    const statusPill = add(cardHead, 'span', homeStatus[0]);
    statusPill.className = 'status-pill';
    statusPill.dataset.tone = homeStatus[1];

    const hero = add(home, 'div');
    hero.className = 'player-hero';
    const playerResource = normResource(s.resource);
    const emblem = add(hero, 'div', resourceIcon(playerResource));
    emblem.className = 'resource-emblem';
    emblem.setAttribute('aria-hidden', 'true');
    const heroText = add(hero, 'div');
    heroText.className = 'player-hero-text';
    add(heroText, 'h2', playerResource || '待分配').className = 'player-resource';
    add(
      heroText,
      'p',
      s.role ? '角色 · ' + s.role : '身份卡 · 配对用',
    ).className = 'player-subtitle';

    const statGrid = add(home, 'div');
    statGrid.className = 'player-stats';
    const tileIntel = add(statGrid, 'div');
    tileIntel.className = 'stat-tile';
    add(tileIntel, 'span', '秘密情报').className = 'stat-label';
    add(tileIntel, 'strong', `${secretCount} 条`).className = 'stat-value';

    const tileScore = add(statGrid, 'div');
    tileScore.className = 'stat-tile';
    add(tileScore, 'span', s.managed ? '验证净分' : '累计扣分').className = 'stat-label';
    add(
      tileScore,
      'strong',
      s.managed ? `${netScore} 分` : `${used} 分`,
    ).className = 'stat-value';
    add(tileScore, 'span', `剩 ${rem} 次 · 成功 ${successCount(s)}/3`).className = 'stat-sub';

    startingClue(home, s);

    if (intelList.some(([id]) => !isStartingId(s, id) && unread(id))) {
      const intelActions = actionStack(home);
      button(intelActions, '查看新获得的情报', () => navigate('intel'));
    }

    if (s.overview) {
      const stats = add(section('全场局势'), 'dl');
      stats.className = 'overview-stats';
      for (const [k, label] of Object.entries({
        players: '玩家总数', allied: '已结盟人数', alliances: '联盟数量', free: '自由玩家',
      })) {
        const item = add(stats, 'div');
        add(item, 'dt', label);
        add(item, 'dd', s.overview[k]);
      }
    }
    if (s.active) {
      const team = section(
        s.members.length > 1
          ? '当前盟友 · ' + s.members.map(code).join('、')
          : '自由博弈',
      );
      allianceProgress(team, s);
      const hasPending = s.requests?.some((q) => ['pending', 'voting'].includes(q.status));
      const row = actionRow(team);
      if (hasPending) button(row, '查看邀请与申请', () => navigate('team'));
      button(
        row,
        s.members.length > 1 ? '查看挑战' : '邀请队友',
        () => navigate('team'),
        Boolean(hasPending),
      );
    }

    installGuide(home);
    const footerActions = actionStack(home);
    footerActions.classList.add('card-footer-actions');
    const leaveDevice = button(
      footerActions,
      '退出本机',
      async () => {
        if (!(await confirmAction('退出本机', '重新入场需要原玩家卡。', '确认退出本机'))) return;
        if (key.startsWith('card-'))
          await api('player', 'leave', { marker: key });
        if (localStorage.getItem('pact') === key)
          localStorage.removeItem('pact');
        location.reload();
      },
      true,
    );
    leaveDevice.classList.add('btn-subtle');
  }
  const nav = add(game, 'nav');
  for (const [to, title] of Object.entries(tabs)) {
    const tab = button(nav, title, () => navigate(to), page !== to);
    if (page === to) tab.setAttribute('aria-current', 'page');
  }
  tick();
}
if (scanned)
  $('login').dispatchEvent(new Event('submit', { cancelable: true }));
else if (key && !ticket.value) sync();
