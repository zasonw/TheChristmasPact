import { request } from './supabase.js';
const $ = (id) => document.getElementById(id);
const game = $('game'),
  notice = $('notice'),
  ticket = $('ticket');
const names = {
  split: '分裂密码',
  order: '默契排列',
  spot: '图片找不同',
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
ticket.value = location.hash.slice(1);
$('resume').hidden = !key;
$('resume').onclick = () => {
  history.replaceState(null, '', location.pathname);
  sync();
};
$('enter').onclick = async () => {
  if (busy) return;
  busy = true;
  try {
    const token = await request('/rest/v1/rpc/pact_enter', {
      ticket: ticket.value.trim().split('#').pop(),
    });
    if (!token) throw Error();
    notice.textContent = '';
    key = token;
    localStorage.setItem('pact', key);
    history.replaceState(null, '', location.pathname);
    ticket.value = '';
  } catch {
    notice.textContent = '兑换失败，请核对入场码或向主持人申请重发。';
    return;
  } finally {
    busy = false;
  }
  sync();
};
const rpc = (op, data = {}) =>
  request('/rest/v1/rpc/pact_play', { key_id: key, op, data });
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
      notice.textContent =
        (await rpc(op, data)).error || (op === 'invite' ? '邀请已发送' : '');
      pending = null;
    }
    const s = await rpc('status');
    if (s.error) {
      notice.textContent = s.error;
      game.replaceChildren();
      $('login').hidden = false;
      state = previous = key = selected = queued = null;
      localStorage.removeItem('pact');
      $('resume').hidden = true;
      return;
    }
    if (notice.textContent.startsWith('同步失败')) notice.textContent = '';
    $('login').hidden = true;
    state = s;
    synced = performance.now();
    const signature = JSON.stringify({ ...s, now: null });
    if (previous !== signature) {
      render(s);
      previous = signature;
    }
    tick();
  } catch {
    notice.textContent = '同步失败，正在重连。请核对记录后再操作。';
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
  if (!state) return;
  const now = Date.parse(state.now) + performance.now() - synced;
  const remaining = (end) =>
    Math.max(0, Math.ceil((Date.parse(end) - now) / 1000));
  if ($('clockGame') && state.stop) {
    const seconds = remaining(state.stop);
    $('clockGame').textContent =
      '距锁定 ' + Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒';
  }
  const r = state.round;
  if (!$('timer') || !r) return;
  const left = remaining(r.watch ? r.switchAt : r.until);
  $('timer').textContent = (r.watch ? '看题 ' : '作答 ') + left + ' 秒';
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
function section(title) {
  const box = add(game, 'section');
  add(box, 'h3', title);
  return box;
}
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
function launch(kind, demo) {
  const item = Number($('number')?.value || selected);
  const solo = ['spot', 'cards'].includes(kind);
  if (!demo && solo && (!Number.isInteger(item) || item < 1 || item > 600)) {
    notice.textContent = '请先选择或输入本局已发放的情报编号。';
    return;
  }
  if (
    !demo &&
    !confirm(
      solo
        ? '验证 #' +
            item +
            ' · ' +
            names[kind] +
            '。开始即扣 1 分，无论成功或失败。确认开始？'
        : '发起正式挑战，等待全员准备？',
    )
  )
    return;
  if (
    !pending ||
    pending.kind !== kind ||
    pending.item !== item ||
    pending.demo !== demo
  )
    pending = { kind, demo, item, nonce: crypto.randomUUID() };
  sync('open', pending);
}
function choices(box, kind) {
  add(
    box,
    'h4',
    names[kind] +
      ' · ' +
      {
        split: '30 秒，由发起人提交',
        order: '20 秒，全员排成相同顺序',
        spot: '看 10 秒，点出三处变化',
        cards: '看 10 秒，选择最强五张',
      }[kind],
  );
  button(box, '试玩示范', () => launch(kind, true), true);
  button(box, '跳过示范，正式开始', () => launch(kind, false));
}
function board(root, r, review = false) {
  const grid = add(root, 'div');
  grid.className = 'board';
  const cards = r.kind === 'cards',
    order = r.kind === 'order';
  const cells = order
    ? r.board
    : cards
      ? r.board || [1, 2, 3, 4, 5, 6]
      : r.board.map((v, i) => icons[i][v]);
  let picks = [];
  const size = order ? 4 : cards ? 5 : 3;
  let submit;
  cells.forEach((v, i) => {
    const n = i + 1;
    const b = button(grid, String(v), () => {
      if (picks.includes(n)) picks = picks.filter((x) => x !== n);
      else if (picks.length < size) picks.push(n);
      Array.from(grid.children).forEach((cell, j) => {
        cell.classList.toggle('chosen', picks.includes(j + 1));
        cell.dataset.mark = picks.indexOf(j + 1) + 1;
      });
      submit.disabled = picks.length !== size;
    });
    b.disabled = review || r.watch;
    if (review && !order && r.solution.includes(n) !== cards)
      b.classList.add('correct');
  });
  if (!review && !r.watch) {
    submit = button(root, '确认提交', () =>
      sync('answer', { id: r.id, answer: picks }),
    );
    submit.disabled = true;
  }
}
function challenge(r, n) {
  const box = section(
    (r.demo ? '示范 · ' : '') + names[r.kind] + ' · ' + states[r.state],
  );
  const data = { id: r.id };
  if (r.state === 'waiting') {
    add(
      box,
      'p',
      '已准备 ' + (r.ready.join('、') || '暂无') + ' · 全员准备后立即计时',
    );
    if (!r.ready.includes(n))
      button(box, r.demo ? '准备示范' : '确认正式参加', () =>
        sync('ready', data),
      );
  } else if (r.state === 'playing') {
    add(box, 'strong').id = 'timer';
    const task = add(box, 'div');
    task.id = 'task';
    if (r.submitted) add(task, 'p', '已提交，等待其他成员');
    else if (r.kind === 'split') {
      add(task, 'h2', '第 ' + r.position + ' 段 · ' + r.fragment);
      add(task, 'p', '按段号口头拼接，由 #' + r.leader + ' 一次提交。');
      if (n === r.leader) {
        const input = field(task, '完整密码');
        button(task, '提交密码', () =>
          sync('answer', { ...data, answer: input.value.trim() }),
        );
      }
    } else {
      add(
        task,
        'p',
        r.kind === 'spot'
          ? r.watch
            ? '记住这幅图'
            : '点选三个发生变化的格子，再点可取消'
          : r.kind === 'order'
            ? '商量顺序后依次点选四个图案'
            : '记住各位置，翻面后选五张。强 → 弱：同花顺、四条、葫芦、同花、顺子、三条、两对、一对、高牌。',
      );
      board(task, r);
    }
  } else {
    if (r.demo && r.board) {
      board(box, r, true);
      if (r.kind === 'order')
        for (const [id, list] of Object.entries(r.answers))
          add(
            box,
            'p',
            '#' + id + ' ' + list.map((i) => r.board[i - 1]).join(' '),
          );
      else
        add(
          box,
          'p',
          r.kind === 'cards'
            ? '绿色标出最佳五张，三张 A 加一对 K 组成葫芦。'
            : '绿色圈出三处变化。',
        );
    }
    if (r.demo && r.solution && r.kind === 'split')
      add(box, 'p', '按段号拼接：' + r.solution);
    if (r.demo && state.active) {
      button(box, '再玩一次', () => launch(r.kind, true), true);
      button(box, '正式开始', () => launch(r.kind, false));
    }
    return;
  }
  button(box, '放弃本轮', () => sync('quit', data), true);
}
function render(s) {
  selected = $('number')?.value || selected || s.intel[0][0];
  const inviteValue = $('inviteNumber')?.value;
  game.replaceChildren();
  const home = section(s.title + ' · 玩家 #' + s.n);
  add(home, 'p', '资源 · ' + s.resource + '　秘密愿望 · ' + s.wish);
  add(home, 'strong').id = 'clockGame';
  if (!s.active)
    add(
      home,
      'p',
      !s.stop
        ? '等待主持人开场'
        : Date.parse(s.now) >= Date.parse(s.stop)
          ? '已锁定'
          : '规则说明中，第 5 分钟开放',
    );
  const running = ['waiting', 'playing'].includes(s.round?.state);
  if (s.round) challenge(s.round, s.n);
  const team = section('我的联盟 · ' + s.members.join('、'));
  if (s.active) {
    if (s.invite) add(team, 'p', '收到来自 #' + s.from + ' 所在联盟的邀请');
    if (s.members.length > 1)
      button(
        team,
        '退出联盟',
        () => {
          if (confirm('退出将取消本盟进行中的挑战，已用次数保留。'))
            sync('leave');
        },
        true,
      );
    else if (s.invite)
      button(team, '接受邀请', () => sync('accept', { team: s.invite }));
    if (!running) {
      const input = field(team, '邀请玩家编号', inviteValue);
      input.id = 'inviteNumber';
      button(team, '发送邀请', () =>
        sync('invite', { n: Number(input.value) }),
      );
      if (s.members.length > 1)
        for (const k of ['split', 'order']) choices(team, k);
    }
  }
  const intel = section('我的情报');
  for (const [id, clue] of s.intel) {
    const line = add(intel, 'p', '#' + id + ' ' + clue);
    if (s.active && !running)
      button(
        line,
        '选中',
        () => {
          $('number').value = id;
          selected = id;
          $('number').scrollIntoView({ block: 'center' });
        },
        true,
      );
  }
  if (s.active && !running) {
    field(intel, '验证编号（也可输入他人转述的编号）', selected).id = 'number';
    for (const k of ['spot', 'cards']) choices(intel, k);
  }
  const log = section('验证扣分 · −' + (s.debits?.length || 0) + ' 分');
  for (const [id, clue, k, result, truth] of s.debits || [])
    add(
      log,
      'p',
      '−1 · #' +
        id +
        ' ' +
        names[k] +
        ' ' +
        states[result] +
        (truth === null ? '' : ' · ' + clue + ' ' + (truth ? '真实' : '错误')),
    );
  add(
    log,
    'h3',
    '联盟挑战 · ' + (s.history?.length || 0) + '/4 次，最多成功 3 次',
  );
  for (const [k, result] of s.history || [])
    add(log, 'p', names[k] + ' · ' + states[result]);
  button(
    log,
    '退出本机',
    () => {
      localStorage.removeItem('pact');
      location.reload();
    },
    true,
  );
}
if (key && !ticket.value) sync();
