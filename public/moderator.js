import { openPractice } from './practice-ui.js';
import { api, exchange } from './access.js';
import { code } from './codes.js';
import qr from './qrcode.js';
const $ = (id) => document.getElementById(id),
  view = $('view'),
  modal = $('modal'),
  body = $('body');
const tabs = [
  '总览',
  '玩家管理',
  '联盟管理',
  '挑战设置',
  '验证台',
  '情报管理',
  '内部结果',
  '操作记录',
  '挑战测试中心',
];
const games = {
  split: '分裂密码',
  relay: '礼物接力',
  order: '默契排列',
  common: '共同图案',
  spot: 'Emoji找不同',
  cards: '扑克牌记忆',
};
const states = {
  waiting: '准备中',
  playing: '挑战中',
  won: '成功',
  lost: '失败',
  expired: '超时',
  changed: '成员变动',
  cancelled: '已取消',
};
let state,
  page = 0,
  offset,
  timer,
  busy = false,
  details = null;
function el(root, tag, text, cls) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  if (cls) item.className = cls;
  root.append(item);
  return item;
}
const line = (root, text) => el(root, 'p', text);
function button(root, label, fn, cls = 'secondary') {
  const b = el(root, 'button', label, cls);
  b.onclick = fn;
  return b;
}
function section(title) {
  const box = el(view, 'section');
  el(box, 'h2', title);
  return box;
}
function name(n) {
  const note = state.people?.find((x) => x.n === n)?.note;
  return code(n) + (note ? ' · ' + note : '');
}
function popup(title) {
  details = null;
  modal.classList.remove('side');
  body.replaceChildren();
  el(body, 'h2', title).id = 'modal-title';
  if (!modal.open) {
    savedFocus = document.activeElement;
    modal.showModal();
  }
}
$('back').onclick = () => modal.close();
modal.onclose = () => {
  if (modal.open) return;
  savedFocus?.focus();
  body.replaceChildren();
  details = null;
};
function logout(text) {
  clearTimeout(timer);
  latest++;
  state = null;
  modal.close();
  view.replaceChildren();
  $('console').hidden = true;
  $('message').textContent = text;
}
$('logout').onclick = async () => {
  try {
    await api('admin', 'logout');
    logout('已退出本设备');
  } catch {
    logout('无法确认退出，请刷新后重试');
  }
};
let dirtyView = false,
  offline = false,
  stamp = 0,
  savedFocus,
  flash = '',
  latest = 0;
const drafts = new Map(),
  filters = new Map();
function now() {
  return state?.paused ? Date.parse(state.paused) : performance.now() + offset;
}
function locked() {
  return !!state.finished || now() >= Date.parse(state.stop);
}
function briefing() {
  return (
    state.start &&
    !state.briefingEndedAt &&
    now() < Date.parse(state.start) + 300000
  );
}
const time = (t) => new Date(t).toLocaleTimeString('zh-CN', { hour12: false });
function tick() {
  if (!state) return;
  const phase = locked()
    ? '已锁定'
    : !state.start
      ? state.admission
        ? '开放入场'
        : '等待开放'
      : briefing()
        ? '规则讲解'
        : '自由博弈';
  const left = Math.max(
    0,
    Math.ceil(
      ((briefing()
        ? Date.parse(state.start) + 300000
        : Date.parse(state.stop)) -
        now()) /
        1000,
    ),
  );
  $('clock').textContent =
    (state.paused ? '已暂停 · ' : '') +
    phase +
    (state.start && !locked()
      ? '　' +
        String(Math.floor(left / 60)).padStart(2, '0') +
        ':' +
        String(left % 60).padStart(2, '0')
      : '');
  $('alert').textContent =
    flash ||
    (state.start && !locked() && Date.parse(state.stop) - now() <= 120000
      ? '请提醒玩家确认盟友，即将自动锁定。'
      : '');
}
setInterval(tick, 250);
function network(bad) {
  offline = bad;
  $('health').textContent =
    (bad ? '断线 · 上次同步 ' : '● 同步于 ') + (stamp ? time(stamp) : '—');
  document.body.classList.toggle('syncing', bad);
  document
    .querySelectorAll('[data-write]')
    .forEach((b) => (b.disabled = bad || busy));
}
async function refresh() {
  clearTimeout(timer);
  if (busy) return;
  const seq = ++latest;
  try {
    const next = await api('admin', 'control', { op: 'status' });
    if (seq !== latest || busy) return;
    if (state && state.id !== next.id) {
      modal.close();
      page = 0;
      drafts.clear();
      filters.clear();
      $('search').value = '';
      $('absent').checked = false;
    }
    const change =
      !state ||
      JSON.stringify({ ...state, now: null }) !==
        JSON.stringify({ ...next, now: null });
    state = next;
    stamp = Date.now();
    offset = Date.parse(next.now) - performance.now();
    $('message').textContent = '';
    $('console').hidden = false;
    network(false);
    if (change) dirtyView = true;
    if (
      dirtyView &&
      !modal.open &&
      !(
        view.contains(document.activeElement) &&
        document.activeElement.matches('input,select,textarea')
      )
    )
      render();
    tick();
  } catch (e) {
    if (e.cause === 403) {
      logout('请使用专属链接打开');
      return;
    }
    network(true);
    $('message').textContent = '连接中，等待同步后再操作。';
  }
  timer = setTimeout(refresh, 3500);
}
async function run(op, fields = {}, after, route = 'control') {
  if (!state || busy || offline) return;
  ++latest;
  busy = true;
  clearTimeout(timer);
  network(false);
  const actionId = fields.actionId || crypto.randomUUID();
  try {
    const res = await api('admin', route, {
      sessionId: state.id,
      op,
      actionId,
      ...fields,
    });
    if (res.error) throw Error();
    if (!after) modal.close();
    if (after) after(res);
    flash = op === 'timers' ? '已保存，从下一轮生效' : '操作已保存';
    setTimeout(() => (flash = ''), 3600);
  } catch (e) {
    if (e.cause === 403) {
      logout('请使用专属链接打开');
      return;
    }
    const msg = '未保存，请核对当前场次和最新设置后重试。';
    flash = msg;
    if (modal.open) {
      body.querySelector('.failure')?.remove();
      el(body, 'p', msg, 'failure');
    }
    if (op === 'note') drafts.get(fields.n).status = '重试';
    if (!e.cause) network(true);
  } finally {
    busy = false;
    if (state) {
      await refresh();
      if (!modal.open) render();
      network(offline);
    }
  }
}
function makeBatch(n, count, op = count === 1 ? 'replace' : 'init') {
  const pins = new Set(),
    cards = [];
  while (cards.length < count) {
    const num = crypto.getRandomValues(new Uint32Array(1))[0];
    if (num >= 4294000000) continue;
    const pin = String(num % 1000000).padStart(6, '0');
    if (pins.has(pin)) continue;
    pins.add(pin);
    const qr = Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
      x.toString(16).padStart(2, '0'),
    ).join('');
    cards.push({ pin, qr });
  }
  const html = cards
    .map((c, i) => {
      const image = qr(0, 'M');
      image.addData(location.origin + '/index.html#card=' + c.qr);
      image.make();
      return (
        '<article><strong>圣诞密约　' +
        code(n + i) +
        '</strong>' +
        image.createSvgTag(3, 12) +
        '<b>' +
        c.pin +
        '</b><small>私人入场卡 · 请勿分享或拍照转发</small></article>'
      );
    })
    .join('');
  const file = new Blob(
    [
      '<!doctype html><meta charset="utf-8"><title>圣诞密约 · 私人卡片</title><style>@page{size:A4;margin:10mm}body{margin:0;display:grid;grid-template-columns:1fr 1fr;font:16px sans-serif;text-align:center}article{box-sizing:border-box;break-inside:avoid;height:68mm;border:1px dashed #888;padding:3mm}svg{display:block;width:43mm;height:43mm;margin:auto}b{letter-spacing:.2em;font: bold 19px monospace}small{display:block;font-size:10px}</style>',
      html,
    ],
    { type: 'text/html' },
  );
  run(op, { n, cards, expected: state.count }, () => {
    popup('请立即保存私人卡片');
    line(body, '仅显示一次。请在本机打开下载文件，打印并遮挡二维码及六位码。');
    const url = URL.createObjectURL(file);
    const a = el(body, 'a', '下载打印稿');
    a.href = url;
    a.download = 'Pact-' + code(n) + '-' + code(n + count - 1) + '.html';
    modal.addEventListener('close', () => URL.revokeObjectURL(url), {
      once: true,
    });
  });
}
function person(r) {
  popup(name(r.n));
  modal.classList.add('side');
  details = r.n;
  const note = el(body, 'input');
  note.maxLength = 120;
  note.placeholder = '本场姓名或私人备注';
  note.value = r.note || '';
  button(
    body,
    '保存备注',
    () => run('note', { n: r.n, note: note.value.trim() }),
    '',
  );
  line(body, r.resource + ' · ' + r.wish);
  for (const [id, text] of r.clues || [])
    line(
      body,
      (id > 100 ? '' : 'I-' + String(id).padStart(3, '0') + ' · ') + text,
    );
  if (state.count) {
    button(body, r.enabled ? '暂停此卡' : '启用此卡', () => {
      if (confirm('确认更改此卡状态？暂停后原设备将退出。'))
        run('toggle', { n: r.n, enabled: !r.enabled });
    });
    button(
      body,
      '更换此卡',
      () => {
        if (confirm('原二维码和六位码将失效，游戏进度保留。确认？'))
          makeBatch(r.n, 1);
      },
      'danger',
    );
  }
}
function editRoster() {
  popup('本场人数');
  const expected = state.rosterLimit;
  const min = Math.max(
    2,
    ...state.people.filter((r) => r.entered).map((r) => r.n),
  );
  const max = Math.min(40, state.count);
  const input = el(
    el(body, 'label', '玩家人数（' + min + '–' + max + '）'),
    'input',
  );
  input.type = 'number';
  input.inputMode = 'numeric';
  input.required = true;
  input.min = min;
  input.max = max;
  input.value = expected;
  const preview = line(body, '');
  input.oninput = () => {
    preview.textContent = input.validity.valid
      ? '本场使用 P01 至 ' +
        code(input.valueAsNumber) +
        '。暂停的卡片仍会停用。'
      : '请输入 ' + min + ' 至 ' + max + ' 之间的整数。';
  };
  input.oninput();
  line(
    body,
    '其余卡片暂不入场，二维码、六位码和备注都保留。重置游戏后沿用此人数。',
  );
  if (min > 2) line(body, code(min) + ' 已入场，不能移除已入场的玩家。');
  button(
    body,
    '保存人数',
    () => {
      if (input.reportValidity())
        run('setRoster', { n: input.valueAsNumber, expected });
    },
    '',
  );
}
const actions = (root) => el(root, 'div', null, 'actions');
const write = (root, text, fn, cls = 'secondary') => {
  const b = button(root, text, fn, cls);
  b.dataset.write = '';
  b.disabled = offline || busy;
  return b;
};
function ask(
  title,
  description,
  op,
  fields = {},
  reason = false,
  route = 'control',
) {
  popup(title + ' · ' + state.id.slice(0, 6));
  line(body, description);
  const input = reason
    ? el(el(body, 'label', '操作原因（必填）'), 'input')
    : null;
  const row = actions(body),
    cancel = button(row, '取消', () => modal.close());
  const actionId = crypto.randomUUID();
  write(
    row,
    title,
    () => {
      if (input && !input.value.trim()) return input.focus();
      run(
        op,
        { ...fields, actionId, reason: input?.value.trim() || title },
        null,
        route,
      );
    },
    'danger',
  );
  cancel.focus();
}
function input(root, title, value, min = 1, max = 600) {
  const x = el(el(root, 'label', title), 'input');
  x.type = 'number';
  x.min = min;
  x.max = max;
  x.required = true;
  x.value = value;
  return x;
}
const presets = {
  split: 15,
  order: 15,
  common: 15,
  relay: 25,
  spotWatch: 15,
  spotAnswer: 10,
  cardsWatch: 10,
  cardsAnswer: 10,
};
function timers() {
  popup('挑战计时');
  const revision = state.version,
    old = state.timers;
  line(body, '单位为秒。正式轮另加 3 秒准备倒数，已开始的轮次保持原时长。');
  const t = el(body, 'table', null, 'timing');
  const head = t.createTHead().insertRow();
  for (const label of ['游戏', '记忆秒数', '作答秒数', '合计'])
    el(head, 'th', label);
  const inputs = {},
    sums = [];
  for (const [k, v] of Object.entries(games)) {
    if (k === 'common' && !Object.hasOwn(old, k)) continue;
    const row = t.createTBody().insertRow();
    el(row, 'td', v);
    const solo = ['spot', 'cards'].includes(k);
    const keys = [solo ? k + 'Watch' : null, solo ? k + 'Answer' : k];
    for (const key of keys) {
      const td = el(row, 'td', key ? '' : '—');
      if (!key) continue;
      const x = input(td, '', old[key]);
      x.setAttribute(
        'aria-label',
        v + (key.endsWith('Watch') ? '记忆' : '作答'),
      );
      inputs[key] = x;
      x.oninput = update;
    }
    const sum = el(row, 'td');
    sums.push(
      () =>
        (sum.textContent =
          keys.reduce((a, b) => a + (b ? Number(inputs[b].value) : 0), 0) +
          ' 秒'),
    );
  }
  function update() {
    sums.forEach((f) => f());
  }
  function fill(data) {
    for (const k in inputs) inputs[k].value = data[k];
    update();
  }
  update();
  const row = actions(body);
  button(row, '恢复已保存', () => fill(old));
  button(row, '试玩预设', () => fill(presets));
  write(
    row,
    '保存计时',
    () => {
      if (!Object.values(inputs).every((x) => x.reportValidity())) return;
      run('timers', {
        version: revision,
        timers: Object.fromEntries(
          Object.entries(inputs).map(([k, x]) => [k, x.valueAsNumber]),
        ),
      });
    },
    '',
  );
}
function settings() {
  popup('本场规则');
  const rules = state.monitor.rules;
  const select = (title, items, value) => {
    const s = el(el(body, 'label', title + '　'), 'select');
    for (const [k, v] of items) s.add(new Option(v, k, false, k === value));
    return s;
  };
  const mode = select(
    '计分组合',
    [
      ['H', 'A–H · 基础'],
      ['I', 'A–I · 扩展'],
      ['J', 'A–J · 扩展'],
    ],
    state.mode,
  );
  const duration = input(body, '全场时长（分钟，正式场建议 60）', state.duration, 10, 180);
  const extended = select(
    '分裂密码',
    [
      [false, '原有长度'],
      [true, '每人两位（2–5 人）'],
    ],
    state.extended,
  );
  const toggles = Object.entries(games).filter(([k]) => k !== 'common' || Object.hasOwn(state.timers, k)).map(([k, v]) => {
    const x = el(el(body, 'label', v + '　'), 'input');
    x.type = 'checkbox';
    x.checked = rules.games.includes(k);
    return [k, x];
  });
  const limits = [
    input(body, '联盟开始上限', rules.starts, 1, 99),
    input(body, '联盟成功上限', rules.wins, 1, 99),
    input(body, '验证上限', rules.checks, 1, 99),
  ];
  const version = state.version;
  write(
    body,
    '保存规则',
    () => {
      if (![duration, ...limits].every((x) => x.reportValidity())) return;
      const [starts, wins, checks] = limits.map((x) => x.valueAsNumber);
      run('rules', {
        mode: mode.value,
        extended: extended.value === 'true',
        duration: duration.valueAsNumber,
        starts,
        wins,
        checks,
        games: toggles.filter(([, x]) => x.checked).map(([k]) => k),
        version,
      });
    },
    '',
  );
}
function adjustTime() {
  popup('加时／减时');
  const stop = Date.parse(state.stop);
  const x = input(body, '调整分钟（负数为减时）', 1, -120, 120);
  const preview = line(body, '');
  x.oninput = () =>
    (preview.textContent =
      '截止时间　' + time(stop) + ' → ' + time(stop + 60000 * x.valueAsNumber));
  x.oninput();
  write(body, '预览并确认', () => {
    if (!x.reportValidity() || !x.valueAsNumber) return;
    if (stop + 60000 * x.valueAsNumber <= now()) return finish();
    ask(
      '确认调时',
      preview.textContent,
      'time',
      { delta: x.valueAsNumber, expected: state.stop },
      true,
    );
  });
}
function finish() {
  ask(
    '提前结束游戏',
    '所有游戏操作将停止，未完成的验证保留扣分。本场结果保留，无法继续。',
    'finish',
  );
}
function adjust(r) {
  popup('调整积分 · ' + name(r.player));
  const x = input(body, '分数变化（负数为扣分）', 1, -999, 999);
  const preview = line(body, '');
  x.oninput = () =>
    (preview.textContent =
      '当前 ' +
      Number(r.total).toFixed(2) +
      ' → 调整后 ' +
      (+r.total + x.valueAsNumber).toFixed(2));
  x.oninput();
  write(body, '下一步', () => {
    if (x.reportValidity() && x.valueAsNumber)
      ask(
        '确认调分',
        name(r.player) + '　' + preview.textContent,
        'score',
        { n: r.player, delta: x.valueAsNumber, expected: r.total },
        true,
      );
  });
}
function lane(l) {
  return state.desks?.find((d) => d.lane === l);
}
function station(root, l, full) {
  const d = lane(l),
    box = el(root, 'section'),
    row = el(box, 'div', null, 'row');
  el(row, 'h2', '验证台 ' + l);
  el(
    row,
    'span',
    !d
      ? '未签发'
      : d.connected
        ? '● 已连接'
        : d.bound
          ? '暂时离线'
          : '等待设备',
    'accent',
  );
  line(
    box,
    d?.n
      ? name(d.n) +
          '　' +
          (games[d.kind] || '已配对') +
          '　' +
          (states[d.state] || '等待开始')
      : '暂无配对',
  );
  if (!full) return;
  const ops = actions(box);
  if (d) {
    for (const [op, label] of [
      ['clear', '清场'],
      ['unbind', '解绑设备'],
    ]) {
      write(ops, label, () => {
        const desc = '仅影响 ' + l + ' 台。' + (d.n ? name(d.n) : '');
        const fields = { lane: l, round: d.round, pair: d.until };
        if (d.state !== 'playing') return ask(label, desc, op, fields);
        popup(label + ' · ' + l + ' 台');
        line(body, desc);
        const row = actions(body);
        for (const fault of [false, true])
          button(row, fault ? '故障冲销' : '正常终止', () =>
            ask(
              label,
              desc + (fault ? ' · 返还次数并冲销积分' : ' · 已扣分保留'),
              op,
              { ...fields, fault },
              true,
            ),
          );
      });
    }
    write(
      ops,
      '撤销链接',
      () =>
        ask(
          '撤销链接',
          l + ' 台原链接将失效',
          'close',
          { lane: l },
          false,
          'station-close',
        ),
      'danger',
    );
  }
  write(ops, d ? '更换长期链接' : '签发长期链接', () => {
    if (!d || confirm('更换 ' + l + ' 台链接？原链接和设备将失效。'))
      run(
        'issue',
        { lane: l },
        (r) =>
          prompt(
            '请私下保存完整链接，仅显示一次',
            location.origin + '/station.html#key=' + r.key,
          ),
        'station-issue',
      );
  });
}
function overview() {
  const people = state.people,
    entered = people.filter((p) => p.entered),
    joined = entered.filter((p) => p.team),
    metrics = el(view, 'div', null, 'metrics');
  for (const [title, num] of [
    ['已入场 / 本场人数', entered.length + ' / ' + people.length],
    ['未结盟', entered.length - joined.length],
    ['联盟数量', new Set(joined.map((p) => p.team)).size],
    ['剩余情报', state.monitor.stock - state.monitor.held],
    ['已预留', state.monitor.held],
  ]) {
    el(el(metrics, 'div', title, 'metric'), 'b', num);
  }
  const grid = el(view, 'div', null, 'grid'),
    box = el(grid, 'section', null, 'maincard'),
    col = el(grid, 'div', null, 'stack');
  for (const l of ['A', 'B']) station(col, l, false);
  const active = state.start && !locked();
  el(
    box,
    'small',
    '场次控制　/　' + state.duration + ' 分钟　·　组合 A–' + state.mode,
  );
  el(
    box,
    'h2',
    state.paused
      ? '已暂停 · ' + (briefing() ? '讲解' : '自由博弈')
      : locked()
        ? '本场已结束'
        : active
          ? briefing()
            ? '规则讲解中'
            : '自由博弈中'
          : state.admission
            ? '等待玩家入场'
            : '准备开放入场',
  );
  line(
    box,
    locked()
      ? '请核对内部结果，再决定是否重置。'
      : active
        ? '截止时间　' + time(state.stop)
        : '尚未入场 ' +
          (people.length - entered.length) +
          ' 人　·　请核对玩家卡和验证台。',
  );
  const row = actions(box);
  if (!state.start) {
    const distribution = ['礼物', '星星', '糖果', '贺卡'].map(resource =>
      resource + ' ' + people.filter(p => p.enabled && p.resource === resource).length);
    line(box, '启用卡片 · ' + distribution.join(' · '));
    if (state.count) write(row, '本场人数', editRoster);
    if (!state.admission && state.count >= 24 && state.count < 40) {
      write(row, '追加玩家卡', () => {
        popup('追加玩家卡');
        line(body, `原有 ${state.count} 张卡继续使用，新卡生成后请保存私人打印稿。`);
        const count = input(body, '追加张数', 40 - state.count, 1, 40 - state.count);
        write(body, '生成私人打印稿', () => {
          if (count.reportValidity()) makeBatch(state.count + 1, count.valueAsNumber, 'expandCards');
        });
      });
    }
    write(row, '本场规则', settings);
  }
  button(row, '挑战计时', timers);
  if (!state.start && !state.count)
    write(
      box,
      '初始化玩家卡',
      () => {
        popup('初始化玩家卡');
        const n = input(body, '卡片数量', 24, Math.max(2, people.length), 24);
        write(
          body,
          '生成私人打印稿',
          () => {
            if (n.reportValidity()) makeBatch(1, n.valueAsNumber);
          },
          '',
        );
      },
      '',
    );
  else if (!state.start) {
    if (!state.admission) write(box, '开放入场', () => run('open'), '');
    else {
      const n = state.attendance ?? entered.length;
      const formal = n >= 20 && n <= 40;
      line(box, formal
        ? `正式场 · 冻结 ${n} 人 · 每盟最多 ${n === 40 ? 5 : n >= 30 ? 4 : 3} 人`
        : `已入场 ${n} 人 · 正式场须有 20–40 人`);
      write(box, formal ? '开始正式场' : '开始试玩', () => {
        if (confirm(formal ? `冻结当前 ${n} 人名单并开始正式场？` : '开始试玩？'))
          run('start', { mode: formal ? 'formal' : 'practice' });
      }, '');
    }
  }
  else if (active) {
    if (!state.paused) write(row, '加时／减时', adjustTime);
    const next = actions(box);
    write(
      next,
      state.paused ? '继续游戏' : '暂停游戏',
      () => run(state.paused ? 'resume' : 'pause'),
      state.paused || !briefing() ? '' : 'secondary',
    );
    if (briefing() && !state.paused)
      write(next, '结束讲解，立即开玩', () => run('endBriefing'), '');
  } else button(box, '查看内部结果', () => go(6), '');
  const danger = section('谨慎操作');
  danger.className = 'dangerzone';
  const ops = actions(danger);
  if (active) write(ops, '提前结束游戏', finish, 'danger');
  const reset = state.start ? '重置游戏' : '取消本场';
  if (state.count || state.start)
    write(
      ops,
      reset,
      () =>
        ask(
          reset,
          '将关闭入场，清除本场 ' +
            entered.length +
            ' 人的入场状态、备注及游戏进度。原链接、卡片、人数与设置保留。',
          state.start ? 'reset' : 'cancelSession',
        ),
      'danger',
    );
}
function table(heads, rows, root = view) {
  const wrap = el(root, 'div', null, 'scroll'),
    t = el(wrap, 'table'),
    h = t.createTHead().insertRow(),
    b = t.createTBody();
  for (const title of heads) el(h, 'th', title);
  for (const row of rows) {
    const tr = b.insertRow();
    for (const v of row) {
      const td = tr.insertCell();
      if (typeof v === 'function') v(td);
      else td.textContent = v ?? '—';
    }
  }
  if (!rows.length) line(wrap, '暂无记录');
}
function edit(td, r) {
  const group = el(td, 'div', null, 'inline'),
    x = el(group, 'input');
  x.value = drafts.get(r.n)?.value ?? r.note ?? '';
  x.placeholder = '姓名／备注';
  x.maxLength = 120;
  x.setAttribute('aria-label', code(r.n) + ' 私人备注');
  const b = write(group, drafts.get(r.n)?.status || '保存', async () => {
    const draft = { value: x.value, status: '保存中' };
    drafts.set(r.n, draft);
    b.textContent = draft.status;
    x.disabled = true;
    await run('note', { n: r.n, note: x.value }, () => drafts.delete(r.n));
    x.disabled = false;
    b.textContent = drafts.has(r.n) ? '重试' : '已保存';
  });
  x.oninput = () => {
    drafts.set(r.n, { value: x.value, status: '保存' });
    b.textContent = '保存';
  };
}
function roundActions(td, r) {
  const group = el(td, 'div', null, 'inline'),
    who = r.members.map(name).join('、');
  if (['waiting', 'playing'].includes(r.state)) {
    write(group, '取消挑战', () => {
      popup('取消挑战');
      line(body, who);
      const a = actions(body);
      for (const fault of [false, true])
        button(a, fault ? '技术故障' : '正常终止', () =>
          ask(
            '取消挑战',
            who + (fault ? ' · 返还次数并冲销扣分' : ' · 保留已用次数及扣分'),
            'cancelRound',
            { round: r.id, fault },
            true,
          ),
        );
    });
  } else if (!r.demo && r.start)
    write(group, '返还次数', () => {
      popup('返还次数 · ' + games[r.kind]);
      line(body, r.id);
      for (const n of r.members)
        write(body, name(n), () =>
          ask(
            '返还次数',
            name(n) +
              ' · ' +
              games[r.kind] +
              ' · 验证将冲销原扣分与奖励，联盟情报保留。',
            'refund',
            { round: r.id, n },
            true,
          ),
        );
    });
}
const opsText = {
  init: '初始化卡片',
  replace: '更换卡片',
  expandCards: '追加玩家卡',
  note: '保存备注',
  open: '开放入场',
  start: '开始游戏',
  reset: '重置游戏',
  cancelSession: '取消本场',
  finish: '提前结束',
  endBriefing: '结束讲解',
  pause: '暂停游戏',
  resume: '继续游戏',
  time: '调时',
  timers: '挑战计时',
  rules: '本场规则',
  toggle: '卡片状态',
  setRoster: '本场人数',
  clear: '清场',
  unbind: '解绑',
  refund: '返还次数',
  score: '调整积分',
  cancelRound: '取消挑战',
  dissolve: '解散联盟',
};
function render() {
  if (!state) return;
  dirtyView = false;
  const positions = [...view.querySelectorAll('.scroll')].map((x) => [
    x.scrollLeft,
    x.scrollTop,
  ]);
  $('title').textContent = state.title + ' · ' + state.id.slice(0, 6);
  $('heading').textContent = tabs[page];
  $('tools').hidden = ![1, 2, 5, 6, 7].includes(page);
  $('absentLabel').hidden = page !== 1;
  $('search').placeholder =
    page === 7 ? '场次、时间、操作、编号、轮次、台号' : '搜索编号或姓名';
  view.replaceChildren();
  const q = $('search').value.trim().toLowerCase(),
    match = (...values) => values.join(' ').toLowerCase().includes(q);
  const people = state.people || [],
    m = state.monitor;
  if (page === 0) overview();
  if (page === 8) button(view, '打开挑战测试中心', () => openPractice('admin', {timers:state.timers, extended:state.extended}), '');
  if (page === 1)
    table(
      ['玩家编号', '姓名／备注', '资源', '状态', '联盟', '验证净分', '操作'],
      people
        .filter(
          (r) =>
            match(name(r.n), r.resource) &&
            (!$('absent').checked || !r.entered),
        )
        .map((r) => [
          code(r.n),
          (td) => edit(td, r),
          r.resource,
          !r.enabled
            ? '已停用'
            : !r.entered
              ? '未入场'
              : r.online
                ? '在线'
                : '离线',
          r.team ? code(r.team) : '—',
          r.net,
          (td) => button(td, '查看身份', () => person(r)),
        ]),
    );
  if (page === 2) {
    const teams = [...new Set(people.map((r) => r.team).filter(Boolean))];
    table(
      ['联盟', '成员', '操作'],
      teams
        .map((id) => [
          id,
          people
            .filter((p) => p.team === id)
            .map((p) => name(p.n))
            .join('、'),
        ])
        .filter((x) => match(...x))
        .map(([id, who]) => [
          code(id),
          who,
          (td) =>
            write(
              td,
              '解散联盟',
              () =>
                ask(
                  '解散联盟',
                  who + ' · 取消当前挑战，保留情报及已用次数。',
                  'dissolve',
                  {
                    n: id,
                    members: people
                      .filter((p) => p.team === id)
                      .map((p) => p.n),
                  },
                  true,
                ),
              'danger',
            ),
        ]),
    );
    el(view, 'h2', '全场挑战记录');
    table(
      ['轮次', '游戏', '成员', '进度', '状态', '记忆＋作答', '余秒', '操作'],
      (m.rounds || [])
        .filter((r) => match(r.id, games[r.kind], ...r.members.map(name)))
        .map((r) => [
          r.id.slice(0, 6),
          (r.demo ? '示范 · ' : '') + games[r.kind],
          r.members.map(name).join('、'),
          (r.state === 'waiting' ? r.ready : r.submitted)?.length +
            '/' +
            r.members.length,
          states[r.state] || '已结束',
          r.timing ? r.timing.watch + ' + ' + r.timing.answer : '—',
          r.left,
          (td) => roundActions(td, r),
        ]),
    );
    const requests = el(view, 'details');
    el(requests, 'summary', '邀请记录');
    for (const [from, to, status] of m.requests || [])
      line(
        requests,
        name(from) +
          ' → ' +
          name(to) +
          ' · ' +
          ({
            pending: '待回应',
            joined: '已加入',
            voting: '表决中',
            expired: '已过期',
            declined: '拒绝',
          }[status] || '已处理'),
      );
  }
  if (page === 3) {
    const box = section('挑战计时');
    line(box, '单位为秒 · 每轮另加 3 秒准备倒数');
    table(
      ['游戏', '记忆', '作答', '合计'],
      Object.entries(games).map(([k, v]) => {
        const a = state.timers[k + 'Watch'] || 0,
          b = state.timers[k + 'Answer'] || state.timers[k];
        return [v, a || '—', b, a + b];
      }),
      box,
    );
    const row = actions(box);
    button(row, '挑战计时', timers, '');
    if (!state.start) button(row, '本场规则', settings);
  }
  if (page === 4) {
    const grid = el(view, 'div', null, 'grid');
    for (const l of ['A', 'B']) station(grid, l, true);
  }
  if (page === 5)
    table(
      ['编号', '情报', '答案', '库存', '持有人', '验证记录'],
      (state.intel || [])
        .filter((r) =>
          match(
            r.id,
            r.text,
            ...r.owners.map(name),
            ...r.verify.map((v) => name(v[0])),
          ),
        )
        .map((r) => [
          r.id,
          r.text,
          r.truth ? '真实' : '错误',
          r.held ? '已预留' : r.owners.length ? '已发放' : '可用',
          r.owners.map(name).join('、'),
          r.verify
            .map(([n, s]) => name(n) + ' ' + (states[s] || '已处理'))
            .join('、'),
        ]),
    );
  if (page === 6) {
    el(
      view,
      'h2',
      locked() ? '最终结果 · 仅主持人可见' : '即时估分 · 尚未结算',
    );
    table(
      ['名次', '玩家', '联盟', '愿望', '验证', '调整', '总分', '操作'],
      (state.results || [])
        .filter((r) => match(name(r.player)))
        .map((r) => [
          r.rank_no,
          name(r.player),
          Number(r.alliance).toFixed(2),
          r.wish_points,
          r.verification,
          r.adjustment,
          Number(r.total).toFixed(2),
          (td) => write(td, '调整积分', () => adjust(r)),
        ]),
    );
  }
  if (page === 7)
    table(
      ['场次 / 时间', '操作', '设备', '对象', '变动', '原因', '结果'],
      (state.logs || [])
        .map((r) => [
          r.sid.slice(0, 6) + ' ' + new Date(r.at).toLocaleString('zh-CN'),
          opsText[r.op] || '验证台操作',
          r.actor,
          [r.n ? code(r.n) : '', r.lane, r.round].join(' '),
          r.change,
          r.reason,
          r.ok ? '成功' : '拒绝',
        ])
        .filter((row) => match(...row)),
    );
  view.querySelectorAll('.scroll').forEach((x, i) => {
    if (positions[i]) x.scrollTo(...positions[i]);
  });
}
function go(i) {
  filters.set(page, $('search').value);
  page = i;
  $('search').value = filters.get(i) || '';
  $('menu').value = i;
  Array.from($('tabs').children).forEach((b, j) =>
    b.toggleAttribute('aria-current', i === j),
  );
  render();
  scrollTo(0, 0);
}
tabs.forEach((title, i) => {
  const b = button($('tabs'), title, () => go(i), '');
  b.dataset.symbol = ['◫', '♙', '◇', '◷', '▣', '✧', '≡', '↺', '▶'][i];
  if (!i) b.setAttribute('aria-current', 'page');
  $('menu').add(new Option(title, i));
});
$('menu').onchange = () => go(+$('menu').value);
$('search').oninput = render;
$('absent').onchange = render;
addEventListener('pagehide', () => logout('已离开控制台'));
exchange('admin')
  .then(refresh)
  .catch(() => logout('链接已失效或无法使用，请联系负责人'));
