import { openPractice } from './practice-ui.js';
import { openSandbox } from './sandbox-ui.js';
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
  details = null,
  v3State = null,
  v3Generating = false,
  v3Progress = '',
  poolPreviewN = null,
  poolPreviewManual = false;
const normResZh = (r) => (r === '星星' ? '雪花' : r);
const RES_ZH_MAP = { G: '礼物', S: '雪花', C: '糖果', K: '贺卡' };
const RES_ICON = { 礼物: '🎁', 雪花: '❄️', 糖果: '🍬', 贺卡: '💌' };
const resIcon = (r) => RES_ICON[normResZh(r)] || '🎄';
function computeV3PoolsForN(n, variant = 'C15') {
  const N = Math.min(40, Math.max(10, Math.round(Number(n) || 20)));
  const v = variant === 'A' ? 'A' : 'C15';
  const mp = 1.12 + 0.030 * N;
  const mt = 0.64 + 0.00160 * N * N;
  const pairValues = [16, 12, 13, 11].map((b) => Math.round(b * mp));
  const tripleValues = [50, 48, 57, 55].map((b) => Math.round(b * mt));
  const avgPair = pairValues.reduce((a, b) => a + b, 0) / 4;
  const avgTriple = tripleValues.reduce((a, b) => a + b, 0) / 4;
  const consolationPair = v === 'A' ? 0 : Math.round(avgPair * 0.15);
  const consolationTriple = v === 'A' ? 0 : Math.round(avgTriple * 0.15);
  const allianceCap = N === 40 ? 5 : N >= 30 ? 4 : 3;
  return {
    N,
    mp,
    mt,
    pairValues,
    tripleValues,
    consolationPair,
    consolationTriple,
    allianceCap,
    variant: v,
  };
}
function getV3Variant() {
  return (
    state?.variant ||
    state?.v3Variant ||
    state?.v3Draft?.config_params?.variant ||
    state?.v3Draft?.variant ||
    localStorage.getItem('pact-v3-variant') ||
    'C15'
  );
}
function getBriefingMinutes() {
  const v =
    state?.briefing ?? state?.briefing_minutes ?? state?.briefingMinutes;
  return typeof v === 'number' && !Number.isNaN(v) ? v : 5;
}
function getStationUnlockMinutes() {
  const v = state?.stationUnlockMinutes ?? state?.station_unlock_minutes;
  return typeof v === 'number' && !Number.isNaN(v) ? v : 5;
}
function stationLockLabel() {
  if (!state?.stationLocked) return '验证台已开放';
  if (state.stationUnlockAt) {
    const unlockMs = Date.parse(state.stationUnlockAt);
    if (now() >= unlockMs) return '验证台已开放';
    const d = new Date(unlockMs);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `验证台已锁定 · ${hh}:${mm} 开放`;
  }
  return '验证台已临时锁定';
}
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
  v3State = null;
  v3Generating = false;
  v3Progress = '';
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
function briefingMs() {
  return Math.max(0, getBriefingMinutes()) * 60000;
}
function briefing() {
  const ms = briefingMs();
  return (
    state.start &&
    !state.briefingEndedAt &&
    ms > 0 &&
    now() < Date.parse(state.start) + ms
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
        ? Date.parse(state.start) + briefingMs()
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
  const badge = $('stationLockBadge');
  if (badge) {
    const label = stationLockLabel();
    badge.textContent = label;
    const isLocked = label !== '验证台已开放';
    badge.className = 'station-lock-badge ' + (isLocked ? 'locked' : 'open');
  }
}
setInterval(tick, 250);
function network(bad) {
  offline = bad;
  $('health').textContent =
    (bad ? '断线 · 上次同步 ' : '● 同步于 ') + (stamp ? time(stamp) : '—');
  document.body.classList.toggle('syncing', bad);
  document
    .querySelectorAll('[data-write]')
    .forEach((b) => (b.disabled = bad || busy || b.dataset.locked === '1'));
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
      v3State = null;
      v3Progress = '';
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
  line(body, String(r.resource || '').replaceAll('星星', '雪花') + ' · ' + String(r.wish || '').replaceAll('星星', '雪花'));
  const startClue = r.startingClue ?? r.starting_clue;
  if (startClue) {
    el(body, 'p', '专属情报（100% 真实）· ' + startClue, 'clue-starting');
  }
  const secretList = r.secretClues ?? r.secret_clues ?? r.clues ?? [];
  if (secretList.length) {
    el(body, 'small', '持有秘密情报（' + secretList.length + ' 条）');
    for (const item of secretList) {
      const [id, text] = Array.isArray(item)
        ? item
        : [item?.id ?? item?.num, item?.text ?? item?.clue];
      line(
        body,
        (id != null ? 'I-' + String(id).padStart(3, '0') + ' · ' : '') +
          (text ?? ''),
      );
    }
  }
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
  const variant = select(
    'V3.2 积分池方案',
    [
      ['C15', 'C15 · 15% 安慰池（默认）'],
      ['A', 'A · 无安慰池（纯死池 0 分）'],
    ],
    getV3Variant(),
  );
  const mode = select(
    '计分组合',
    [
      ['H', 'A–H · 基础'],
      ['I', 'A–I · 扩展'],
      ['J', 'A–J · 扩展'],
    ],
    state.mode,
  );
  const duration = input(
    body,
    '全场时长（分钟，10–180，默认 40）',
    state.duration ?? 40,
    10,
    180,
  );
  const briefingInput = input(
    body,
    '规则讲解时长（分钟，0–30，默认 5）',
    getBriefingMinutes(),
    0,
    30,
  );
  const stationUnlockInput = input(
    body,
    '验证台延迟开放（分钟，0–30，默认 5）',
    getStationUnlockMinutes(),
    0,
    30,
  );
  const extended = select(
    '分裂密码',
    [
      [false, '原有长度'],
      [true, '每人两位（2–5 人）'],
    ],
    state.extended,
  );
  const toggles = Object.entries(games)
    .filter(([k]) => k !== 'common' || Object.hasOwn(state.timers, k))
    .map(([k, v]) => {
      const x = el(el(body, 'label', v + '　'), 'input');
      x.type = 'checkbox';
      x.checked = rules.games.includes(k);
      return [k, x];
    });
  const limits = [
    input(body, '联盟开始上限', rules.starts, 1, 99),
    input(body, '联盟成功上限', rules.wins, 1, 99),
    input(body, '个人验证尝试上限（默认 5，成功 3 次即止）', Math.min(5, Math.max(1, rules.checks ?? 5)), 1, 5),
  ];
  const version = state.version;
  write(
    body,
    '保存规则',
    () => {
      if (![duration, briefingInput, stationUnlockInput, ...limits].every((x) => x.reportValidity()))
        return;
      const [starts, wins, checks] = limits.map((x) => x.valueAsNumber);
      localStorage.setItem('pact-v3-variant', variant.value);
      run('rules', {
        mode: mode.value,
        variant: variant.value,
        extended: extended.value === 'true',
        duration: duration.valueAsNumber,
        briefing: briefingInput.valueAsNumber,
        briefing_minutes: briefingInput.valueAsNumber,
        stationUnlockMinutes: stationUnlockInput.valueAsNumber,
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
async function generateV3World() {
  if (!state || busy || offline || v3Generating) return;
  const maxAttempts = 15;
  v3Generating = true;
  v3Progress = `生成中…（第 1/${maxAttempts} 次尝试）`;
  render();
  let lastRes = null;
  const variant = getV3Variant();
  const checks = state.monitor?.rules?.checks ?? 5;
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      v3Progress = `生成中…（第 ${attempt}/${maxAttempts} 次尝试）`;
      render();
      const seed = crypto.getRandomValues(new Uint32Array(1))[0];
      const res = await api('admin', 'v3-generate', {
        sessionId: state.id,
        seed,
        variant,
        checks,
      });
      lastRes = res;
      if (res.passed) {
        v3State = {
          sessionId: state.id,
          passed: true,
          seed: res.seed ?? seed,
          roster_hash: res.roster_hash ?? res.preview?.roster_hash ?? null,
          roster_n: res.preview?.roster_n ?? res.roster_n ?? null,
          variant: res.preview?.variant ?? variant,
          audit: res.audit ?? null,
          preview: res.preview ?? null,
          attempts: attempt,
        };
        flash = `本场 V3.2 奖池与情报已生成（第 ${attempt} 次尝试通过审计）`;
        setTimeout(() => (flash = ''), 4500);
        await refresh();
        return;
      }
      if (!res.retryable) {
        v3State = {
          sessionId: state.id,
          passed: false,
          seed: res.seed ?? seed,
          audit: res.audit ?? null,
          preview: res.preview ?? null,
          error: res.error || '生成未通过防泄露审计',
          attempts: attempt,
        };
        flash = v3State.error;
        setTimeout(() => (flash = ''), 4500);
        return;
      }
    }
    v3State = {
      sessionId: state.id,
      passed: false,
      seed: lastRes?.seed ?? null,
      audit: lastRes?.audit ?? null,
      preview: lastRes?.preview ?? null,
      error: `连续 ${maxAttempts} 次尝试未找到通过防泄露审计的世界，请重试。`,
      attempts: maxAttempts,
    };
    flash = v3State.error;
    setTimeout(() => (flash = ''), 4500);
  } catch (e) {
    if (e.cause === 403) {
      logout('请使用专属链接打开');
      return;
    }
    v3State = {
      sessionId: state.id,
      passed: false,
      error: '生成失败，请检查网络连接后重试。',
    };
    flash = v3State.error;
    setTimeout(() => (flash = ''), 4500);
  } finally {
    v3Generating = false;
    v3Progress = '';
    if (state) render();
  }
}
function activeV3Draft() {
  const local = v3State && v3State.sessionId === state?.id ? v3State : null;
  const server = state?.v3Draft || state?.v3 || null;
  if (!local && !server) return null;
  return {
    passed: local?.passed ?? (server?.leakage_audit?.passed ?? server?.passed ?? false),
    seed: local?.seed ?? server?.generator_seed ?? server?.seed ?? null,
    roster_hash: local?.roster_hash ?? server?.roster_hash ?? null,
    roster_n: local?.roster_n ?? server?.roster_n ?? null,
    variant:
      local?.variant ??
      server?.config_params?.variant ??
      server?.variant ??
      getV3Variant(),
    audit: local?.audit ?? server?.leakage_audit ?? server?.audit ?? null,
    preview: local?.preview ?? server?.preview ?? server ?? null,
    attempts: local?.attempts ?? null,
    error: local?.error ?? null,
  };
}
function renderV3Preview(box, n, formal) {
  const draft = activeV3Draft();
  const currentHash = state.rosterHash ?? state.roster_hash ?? null;
  const drifted = Boolean(
    draft &&
      draft.passed &&
      ((currentHash && draft.roster_hash && currentHash !== draft.roster_hash) ||
        state.v3Draft?.roster_drifted === true ||
        state.v3Draft?.rosterDrifted === true ||
        (draft.roster_n != null && draft.roster_n !== n)),
  );
  const v3Box = el(box, 'div', null, 'v3-panel');
  const genRow = actions(v3Box);
  const genBtn = write(
    genRow,
    v3Generating ? v3Progress : draft?.passed ? '重新随机生成奖池与情报' : '生成/预览本场世界与情报',
    generateV3World,
    draft?.passed && !drifted ? 'secondary' : '',
  );
  if (!formal || v3Generating) {
    genBtn.dataset.locked = '1';
    genBtn.disabled = true;
  }
  if (drifted) {
    el(
      v3Box,
      'p',
      '⚠ 警告：当前名单、资源或愿望已发生变动（roster_hash 不一致），请重新点击「生成/预览本场世界与情报」后再开场。',
      'v3-warning',
    );
  }
  if (!draft) {
    if (formal)
      line(
        v3Box,
        '正式开场前请先生成并预览本场 V3.2 世界与情报（自动重试最多 15 次以适配 Workers 免费版 10ms CPU 限制）。',
      );
    return { ready: false, drifted: false };
  }
  const detailsEl = el(v3Box, 'details', null, 'v3-preview');
  if (!draft.passed || drifted) detailsEl.open = true;
  const sum = el(detailsEl, 'summary');
  el(sum, 'span', '本场 V3.2 世界与情报预览（仅主持人可见）');
  el(
    sum,
    'span',
    draft.passed ? '审计 PASS' : '审计 FAIL',
    'v3-badge ' + (draft.passed ? 'pass' : 'fail'),
  );
  if (draft.error) el(detailsEl, 'p', draft.error, 'v3-warning');
  const pv = draft.preview || {};
  const audit = draft.audit || pv.leakage_audit || {};
  const variantLabel =
    draft.variant === 'A'
      ? 'A · 无安慰池（死池 0 分）'
      : 'C15 · 15% 安慰池（死池保底、无愿望 +2）';
  line(
    detailsEl,
    `方案：${variantLabel} · 人数 ${draft.roster_n ?? n} · 种子 ${draft.seed ?? '—'}` +
      (draft.attempts ? ` · 第 ${draft.attempts} 次通过` : '') +
      (draft.roster_hash ? ` · hash ${String(draft.roster_hash).slice(0, 8)}` : ''),
  );
  const t1Total =
    pv.tier1_count ??
    pv.tier1Count ??
    (Array.isArray(pv.tier1_clues) ? pv.tier1_clues.length : null);
  const t1Pool = pv.tier1_pool_hints ?? pv.tier1PoolHints ?? null;
  const t1Table = pv.tier1_table_info ?? pv.tier1TableInfo ?? null;
  const t2Total =
    pv.tier2_count ??
    pv.tier2Count ??
    (Array.isArray(pv.tier2_clues) ? pv.tier2_clues.length : null);
  const t2True = pv.tier2_true ?? pv.tier2True ?? (t2Total != null ? t2Total / 2 : null);
  const t2False = pv.tier2_false ?? pv.tier2False ?? (t2Total != null ? t2Total / 2 : null);
  if (t1Total != null || t2Total != null) {
    const t1Str =
      t1Total != null
        ? `Tier-1 专属情报 ${t1Total} 条` +
          (t1Pool != null && t1Table != null ? `（池提示 ${t1Pool} + 桌面信息 ${t1Table}）` : '')
        : '';
    const t2Str =
      t2Total != null
        ? `Tier-2 秘密情报 ${t2Total} 条` +
          (t2True != null && t2False != null ? `（真 ${t2True} / 假 ${t2False}）` : '')
        : '';
    line(detailsEl, [t1Str, t2Str].filter(Boolean).join('　·　'));
  }
  const auditParts = [];
  if (audit.best_tri != null)
    auditParts.push(`best_tri ${(Number(audit.best_tri) * 100).toFixed(1)}%`);
  if (audit.alive_triples != null)
    auditParts.push(`alive_tri ${(Number(audit.alive_triples) * 100).toFixed(1)}%`);
  if (audit.alive_pairs != null)
    auditParts.push(`alive_pair ${(Number(audit.alive_pairs) * 100).toFixed(1)}%`);
  if (audit.m1_size != null) auditParts.push(`|M1|=${audit.m1_size}`);
  if (audit.cpu_ms != null) auditParts.push(`CPU ${Number(audit.cpu_ms).toFixed(1)}ms`);
  if (auditParts.length) line(detailsEl, '防泄露指标：' + auditParts.join(' · '));

  const pools = Array.isArray(pv.pools) ? pv.pools : [];
  if (pools.length) {
    const alive = pools.filter((p) => p.alive);
    const dead = pools.filter((p) => !p.alive);
    const fmt = (p) =>
      `${p.key || (p.resources || []).join('+')} (${p.points}分${p.consolation ? '·安慰池' : ''})`;
    if (alive.length)
      line(detailsEl, `活跃组合（${alive.length}）：` + alive.map(fmt).join('、'));
    if (dead.length)
      line(detailsEl, `非活跃组合（${dead.length}）：` + dead.map(fmt).join('、'));
  } else if (Array.isArray(pv.active_combos) && pv.active_combos.length) {
    line(detailsEl, '活跃组合：' + pv.active_combos.join('、'));
  }
  return { ready: Boolean(draft.passed && !drifted), drifted };
}
function renderPrizePoolPanel(root) {
  const panel = el(root, 'section', null, 'pool-panel');
  const head = el(panel, 'div', null, 'row');
  el(head, 'h2', '奖池档位与当前分配（仅主持人可见）');

  const people = state.people || [];
  const enabledCount =
    state.enabledCount ?? people.filter((p) => p.enabled).length;
  const draft = activeV3Draft();
  const variant = draft?.variant || getV3Variant();
  const clampedEnabled = Math.min(
    40,
    Math.max(10, Math.round(Number(enabledCount) || 0)),
  );
  const currentN =
    poolPreviewManual && poolPreviewN != null
      ? Math.min(40, Math.max(10, Math.round(Number(poolPreviewN) || clampedEnabled)))
      : clampedEnabled;

  // Part A — 人数预览 · 基准分值（本场随机分配见下方）
  const partA = el(panel, 'div', null, 'pool-subblock');
  const pickerRow = el(partA, 'div', null, 'pool-n-picker');
  el(pickerRow, 'h3', '人数预览 · 基准分值（本场随机分配见下方）');
  const pickerControls = el(pickerRow, 'div', null, 'inline');
  const lbl = el(pickerControls, 'label', '预览人数 N（10–40）');
  lbl.className = 'inline';
  const nInput = el(lbl, 'input');
  nInput.type = 'number';
  nInput.inputMode = 'numeric';
  nInput.min = '10';
  nInput.max = '40';
  nInput.value = String(currentN);
  nInput.setAttribute('aria-label', '奖池预览人数');
  const resetBtn = button(
    pickerControls,
    '恢复本场人数',
    () => {
      poolPreviewManual = false;
      poolPreviewN = clampedEnabled;
      nInput.value = String(clampedEnabled);
      resetBtn.hidden = true;
      updateTierStrip(clampedEnabled);
    },
    'secondary pool-reset-btn',
  );
  resetBtn.hidden = !(poolPreviewManual && enabledCount >= 10);

  const strip = el(partA, 'div', null, 'pool-tier-strip');
  const sandboxNote = el(partA, 'p', '', 'pool-note');
  const updateTierStrip = (targetN) => {
    const calc = computeV3PoolsForN(targetN, variant);
    strip.replaceChildren();
    const cards = [
      ['适用人数 / 每盟上限', `${calc.N} 人 · 最多 ${calc.allianceCap} 人/盟`],
      ['活跃双身份奖池（4 档）', `${calc.pairValues.join(' / ')} 分`],
      ['活跃三身份奖池（4 选 2）', `${calc.tripleValues.join(' / ')} 分`],
      [
        `未激活组合（${calc.variant}）`,
        calc.variant === 'A'
          ? '死池 0 分'
          : `双池 ${calc.consolationPair} 分 · 三池 ${calc.consolationTriple} 分`,
      ],
    ];
    for (const [label, val] of cards) {
      const card = el(strip, 'div', null, 'pool-tier-card');
      el(card, 'span', label, 'pool-tier-label');
      el(card, 'b', val, 'pool-tier-value');
    }
    if (enabledCount < 10) {
      sandboxNote.hidden = false;
      sandboxNote.textContent = `当前启用 ${enabledCount} 人（试玩/沙盒模式），以上按 ${calc.N} 人正式场公式预览；可调整人数查看 10–40 人档位。`;
    } else {
      sandboxNote.hidden = true;
      sandboxNote.textContent = '';
    }
  };
  updateTierStrip(currentN);
  nInput.oninput = () => {
    const raw = nInput.valueAsNumber;
    if (!Number.isFinite(raw)) return;
    const clamped = Math.min(40, Math.max(10, Math.round(raw)));
    poolPreviewManual = true;
    poolPreviewN = clamped;
    resetBtn.hidden = !(poolPreviewManual && enabledCount >= 10);
    updateTierStrip(clamped);
  };
  nInput.onchange = () => {
    const raw = nInput.valueAsNumber;
    const clamped = Number.isFinite(raw)
      ? Math.min(40, Math.max(10, Math.round(raw)))
      : clampedEnabled;
    nInput.value = String(clamped);
    poolPreviewManual = true;
    poolPreviewN = clamped;
    resetBtn.hidden = !(poolPreviewManual && enabledCount >= 10);
    updateTierStrip(clamped);
  };

  // Part B — 当前本场奖池分配（全部 10 个有效组合）
  const partB = el(panel, 'div', null, 'pool-subblock');
  const partBHead = el(partB, 'div', null, 'row');
  el(partBHead, 'h3', '当前本场奖池分配（全部 10 个有效组合）');
  const rawPools = draft?.preview?.pools || state?.v3Draft?.pools || [];
  const pools = Array.isArray(rawPools) ? rawPools : [];

  if (pools.length > 0) {
    const teams = new Map();
    for (const p of people) {
      if (!p.entered || !p.team) continue;
      let members = teams.get(p.team);
      if (!members) {
        members = [];
        teams.set(p.team, members);
      }
      members.push(p);
    }
    const matchedByKey = new Map();
    const teamsByKey = new Map();
    for (const [teamId, members] of teams.entries()) {
      const uniq = [
        ...new Set(members.map((m) => normResZh(m.resource)).filter(Boolean)),
      ].sort();
      if (uniq.length < 2) continue;
      const k = uniq.join('|');
      matchedByKey.set(k, (matchedByKey.get(k) || 0) + members.length);
      let list = teamsByKey.get(k);
      if (!list) {
        list = [];
        teamsByKey.set(k, list);
      }
      list.push({
        teamId,
        members: members
          .slice()
          .sort((a, b) => a.n - b.n)
          .map((m) => code(m.n)),
      });
    }

    const normalizedPools = pools.map((p) => {
      const rawRes =
        Array.isArray(p.resources) && p.resources.length
          ? p.resources
          : [...String(p.key || '')].map((ch) => RES_ZH_MAP[ch] || ch);
      const resList = rawRes.map(normResZh);
      const isTriple = p.kind === 'triple' || resList.length === 3;
      const matchKey = resList.slice().sort().join('|');
      const alive = Boolean(p.alive);
      const points = Number(p.points ?? 0);
      const consolation = Boolean(p.consolation) || (!alive && points > 0);
      return { resList, isTriple, matchKey, alive, points, consolation };
    });
    const sortRank = (r) =>
      r.alive ? (r.isTriple ? 0 : 1) : r.isTriple ? 2 : 3;
    normalizedPools.sort(
      (a, b) => sortRank(a) - sortRank(b) || b.points - a.points,
    );

    const aliveCount = normalizedPools.filter((r) => r.alive).length;
    const totalMatched = normalizedPools.reduce(
      (sum, r) => sum + (matchedByKey.get(r.matchKey) || 0),
      0,
    );
    el(
      partBHead,
      'small',
      `活跃 ${aliveCount} / ${normalizedPools.length} 组合 · 当前匹配 ${totalMatched} 人`,
    );

    table(
      ['类型', '身份组合', '状态', '奖池分值', '当前匹配人数与成员', '预计人均'],
      normalizedPools.map((r) => {
        const matched = matchedByKey.get(r.matchKey) || 0;
        const poolTeams = teamsByKey.get(r.matchKey) || [];
        const badgeText = r.alive
          ? '正式奖池'
          : r.consolation
            ? '未激活 · 安慰池'
            : '未激活 · 0分';
        return [
          r.isTriple ? '三身份' : '双身份',
          r.resList.map((res) => `${resIcon(res)} ${res}`).join(' + '),
          (td) =>
            el(td, 'span', badgeText, 'pool-badge ' + (r.alive ? 'alive' : 'dead')),
          `${r.points} 分`,
          (td) => {
            if (!poolTeams.length) {
              td.textContent = '0 人';
              return;
            }
            const d = el(td, 'details', null, 'pool-members');
            el(d, 'summary', `${matched} 人（${poolTeams.length} 组 · 展开）`);
            for (const t of poolTeams) {
              el(d, 'div', `${code(t.teamId)}：${t.members.join('、')}`, 'pool-team-line');
            }
          },
          matched > 0 ? `${(r.points / matched).toFixed(2)} 分` : '—',
        ];
      }),
      partB,
    );
  } else {
    el(
      partB,
      'p',
      '本场尚未生成正式奖池分配。正式场（10–40 人）开放入场后，点击上方「生成/预览本场世界与情报」，即可在此实时查看全部 10 个组合（6 双 + 4 三）的具体分值、匹配人数与预计人均。',
      'pool-note',
    );
  }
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
    ['未发放情报', state.monitor.stock || '0（可跨盟再发）'],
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
    `场次控制　/　${state.duration} 分钟（讲解 ${getBriefingMinutes()} 分钟 · 验证台延迟 ${getStationUnlockMinutes()} 分钟）　·　方案 ${getV3Variant()}`,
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
  if (active && state.contentVersion === '3.0') {
    const lockRow = el(box, 'div', null, 'station-lock-row');
    const isLocked = stationLockLabel() !== '验证台已开放';
    const badge = el(
      lockRow,
      'span',
      stationLockLabel(),
      'station-lock-badge ' + (isLocked ? 'locked' : 'open'),
    );
    badge.id = 'stationLockBadge';
    write(
      lockRow,
      state.stationLocked ? '立即开放验证台' : '临时锁定验证台',
      () => run(state.stationLocked ? 'unlockStation' : 'lockStation'),
      state.stationLocked ? '' : 'secondary',
    );
  }
  const row = actions(box);
  if (!state.start) {
    const normRes = (r) => (r === '星星' ? '雪花' : r);
    const distribution = ['礼物', '雪花', '糖果', '贺卡'].map(resource =>
      resource + ' ' + people.filter(p => p.enabled && normRes(p.resource) === resource).length);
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
    const enabledCount = state.enabledCount ?? people.filter((p) => p.enabled).length;
    const formal = enabledCount >= 10 && enabledCount <= 40;
    const sandboxBtn = () =>
      button(
        box,
        '进入多人沙盒（2–5 人）',
        () => openSandbox({ timers: state.timers, extended: state.extended }),
        formal ? 'secondary' : '',
      );
    if (!state.admission) {
      write(box, '开放入场', () => run('open'), '');
      if (!formal) {
        line(box, `当前启用 ${enabledCount} 张卡 · 正式场须 10–40 人；5 人以内可直接进入「多人沙盒模式」。`);
        sandboxBtn();
      } else {
        button(
          row,
          '多人沙盒（2–5 人）',
          () => openSandbox({ timers: state.timers, extended: state.extended }),
          'secondary',
        );
      }
    } else {
      line(
        box,
        formal
          ? `正式场 · 启用 ${enabledCount} 张卡（已入场 ${entered.length} 人，开场后未入场玩家仍可随时扫码直接开始）· 每盟最多 ${enabledCount === 40 ? 5 : enabledCount >= 30 ? 4 : 3} 人`
          : `当前启用 ${enabledCount} 张卡（已入场 ${entered.length} 人）· 正式场须 10–40 人；5 人以内可直接用「多人沙盒模式」`,
      );
      if (!formal) sandboxBtn();
      else {
        button(
          row,
          '多人沙盒（2–5 人）',
          () => openSandbox({ timers: state.timers, extended: state.extended }),
          'secondary',
        );
      }
      const { ready, drifted } = renderV3Preview(box, enabledCount, formal);
      const startBtn = write(
        box,
        formal ? '冻结并开始正式场' : '开始试玩',
        () => {
          if (
            confirm(
              formal
                ? `冻结当前启用 ${enabledCount} 张卡（目前已有 ${entered.length} 人入场，晚到玩家开场后可直接扫码进入）与 V3.2 世界草稿并开始正式场？`
                : '开始试玩？',
            )
          )
            run('start', { mode: formal ? 'formal' : 'practice' });
        },
        formal ? '' : 'secondary',
      );
      if (formal && (!ready || drifted)) {
        startBtn.dataset.locked = '1';
        startBtn.disabled = true;
      }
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
  renderPrizePoolPanel(view);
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
  unlockStation: '开放验证台',
  lockStation: '锁定验证台',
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
  saveV3Draft: '生成V3.2世界草稿',
};
const BALANCED_RESOURCES = ['礼物', '雪花', '糖果', '贺卡'];
let balancedTarget = 20;
function computeBalancedPlan(people, targetN) {
  const n = Math.min(40, Math.max(10, Math.floor(targetN)));
  const base = Math.floor(n / 4);
  const rem = n % 4;
  const quotas = Object.fromEntries(
    BALANCED_RESOURCES.map((r, i) => [r, base + (i < rem ? 1 : 0)]),
  );
  const byRes = new Map(BALANCED_RESOURCES.map((r) => [r, []]));
  const extra = [];
  for (const p of people) {
    const bucket = byRes.get(p.resource === '星星' ? '雪花' : p.resource);
    if (bucket) bucket.push(p);
    else extra.push(p);
  }
  const sortPriority = (a, b) =>
    Number(Boolean(b.entered)) - Number(Boolean(a.entered)) ||
    Number(Boolean(b.enabled)) - Number(Boolean(a.enabled)) ||
    a.n - b.n;
  const chosen = new Set();
  const leftovers = [];
  for (const r of BALANCED_RESOURCES) {
    const list = (byRes.get(r) || []).sort(sortPriority);
    const q = quotas[r];
    for (let i = 0; i < list.length; i++) {
      if (i < q) chosen.add(list[i].n);
      else leftovers.push(list[i]);
    }
  }
  leftovers.push(...extra);
  leftovers.sort(sortPriority);
  for (const p of leftovers) {
    if (chosen.size >= n) break;
    chosen.add(p.n);
  }
  const normRes = (r) => (r === '星星' ? '雪花' : r);
  const split = Object.fromEntries(BALANCED_RESOURCES.map((r) => [r, 0]));
  for (const p of people) {
    const r = normRes(p.resource);
    if (chosen.has(p.n) && Object.hasOwn(split, r)) split[r]++;
  }
  const changes = people
    .filter((p) => chosen.has(p.n) !== Boolean(p.enabled))
    .map((p) => ({
      n: p.n,
      enabled: chosen.has(p.n),
      entered: Boolean(p.entered),
      resource: normRes(p.resource),
    }));
  const disabledEntered = changes.filter((c) => !c.enabled && c.entered);
  return { targetN: n, quotas, split, chosen, changes, disabledEntered };
}
function formatSplit(split) {
  return BALANCED_RESOURCES.map((r) => `${r} ${split[r] ?? 0}`).join(' · ');
}
async function applyBalancedEnable(targetN, needExpand) {
  if (!state || busy || offline) return;
  ++latest;
  busy = true;
  clearTimeout(timer);
  network(false);
  let toggled = 0;
  let failed = 0;
  try {
    let workingPeople = state.people || [];
    if (needExpand && workingPeople.length < targetN && state.count >= targetN) {
      const expandRes = await api('admin', 'control', {
        sessionId: state.id,
        op: 'setRoster',
        n: targetN,
        expected: state.rosterLimit,
        actionId: crypto.randomUUID(),
      });
      if (expandRes.error) throw Error('setRoster');
      const next = await api('admin', 'control', { op: 'status' });
      state = next;
      workingPeople = next.people || [];
    }
    const plan = computeBalancedPlan(workingPeople, targetN);
    for (const c of plan.changes) {
      const res = await api('admin', 'control', {
        sessionId: state.id,
        op: 'toggle',
        n: c.n,
        enabled: c.enabled,
        actionId: crypto.randomUUID(),
      });
      if (res.error) failed++;
      else toggled++;
    }
    modal.close();
    flash = failed
      ? `已切换 ${toggled} 张卡，${failed} 张未保存，请核对最新列表后重试。`
      : `已均衡启用 ${plan.chosen.size} 张卡（切换 ${toggled} 张）· ${formatSplit(plan.split)}`;
    setTimeout(() => (flash = ''), 4500);
  } catch (e) {
    if (e.cause === 403) {
      logout('请使用专属链接打开');
      return;
    }
    const msg = '批量调整未完成，请核对当前人数与卡片状态后重试。';
    flash = msg;
    if (modal.open) {
      body.querySelector('.failure')?.remove();
      el(body, 'p', msg, 'failure');
    }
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
function openBalancedConfirm(targetN, people) {
  const maxAvailable = Math.min(40, state.count || people.length);
  const needExpand = targetN > people.length && state.count >= targetN;
  const plan = computeBalancedPlan(people, Math.min(targetN, people.length));
  popup('一键均衡启用卡片');
  if (targetN > maxAvailable) {
    line(body, `当前仅初始化了 ${maxAvailable} 张卡，请先在「总览」初始化或追加玩家卡。`);
    button(body, '返回', () => modal.close());
    return;
  }
  const base = Math.floor(targetN / 4);
  const rem = targetN % 4;
  const targetQuota = Object.fromEntries(
    BALANCED_RESOURCES.map((r, i) => [r, base + (i < rem ? 1 : 0)]),
  );
  line(body, `目标启用 ${targetN} 张卡（保留全部现有 P01–P${String(maxAvailable).padStart(2, '0')} 二维码与六位码）。`);
  if (needExpand) {
    line(body, `将先将本场人数上限从 ${people.length} 调至 ${targetN}，再自动均衡启用/停用。`);
    line(body, '目标分配：' + formatSplit(targetQuota));
  } else {
    const toEnable = plan.changes.filter((c) => c.enabled).length;
    const toDisable = plan.changes.filter((c) => !c.enabled).length;
    line(body, '目标分配：' + formatSplit(plan.split));
    line(
      body,
      plan.changes.length
        ? `将仅切换 ${plan.changes.length} 张变动卡片（启用 ${toEnable} 张，暂停 ${toDisable} 张）。`
        : '当前启用卡片已符合均衡方案，无需更改。',
    );
    if (plan.disabledEntered.length) {
      el(
        body,
        'p',
        '⚠ 将暂停已入场玩家：' + plan.disabledEntered.map((c) => name(c.n)).join('、'),
        'v3-warning',
      );
    }
  }
  const row = actions(body);
  button(row, '取消', () => modal.close());
  const confirmBtn = write(
    row,
    needExpand || plan.changes.length ? '确认均衡启用' : '完成',
    () => (needExpand || plan.changes.length ? applyBalancedEnable(targetN, needExpand) : modal.close()),
    '',
  );
  confirmBtn.focus();
}
function renderBalancedEnableBar(people) {
  const bar = el(view, 'section', null, 'balance-bar');
  const head = el(bar, 'div', null, 'row');
  el(head, 'h2', '一键均衡启用 N 张卡');
  const curSplit = Object.fromEntries(BALANCED_RESOURCES.map((r) => [r, 0]));
  let curEnabled = 0;
  for (const p of people) {
    if (p.enabled) {
      curEnabled++;
      const r = p.resource === '星星' ? '雪花' : p.resource;
      if (Object.hasOwn(curSplit, r)) curSplit[r]++;
    }
  }
  el(head, 'small', `当前已启用 ${curEnabled} 张 · ${formatSplit(curSplit)}`);
  const controls = el(bar, 'div', null, 'inline balance-controls');
  const lbl = el(controls, 'label', '启用人数（10–40）');
  lbl.className = 'inline';
  const numInput = el(lbl, 'input');
  numInput.type = 'number';
  numInput.inputMode = 'numeric';
  numInput.min = 10;
  numInput.max = 40;
  numInput.value = balancedTarget;
  const preview = el(bar, 'p', '');
  const updatePreview = () => {
    const val = numInput.valueAsNumber;
    if (!Number.isInteger(val) || val < 10 || val > 40) {
      preview.textContent = '请输入 10 至 40 之间的整数。';
      return;
    }
    balancedTarget = val;
    const base = Math.floor(val / 4);
    const rem = val % 4;
    const targetSplit = Object.fromEntries(
      BALANCED_RESOURCES.map((r, i) => [r, base + (i < rem ? 1 : 0)]),
    );
    preview.textContent =
      `目标分配：${formatSplit(targetSplit)}（复用现有 P01–P40 永久二维码与六位码，仅切换变动卡片）`;
  };
  numInput.oninput = updatePreview;
  updatePreview();
  const btn = write(
    controls,
    '均衡启用',
    () => {
      if (!numInput.reportValidity()) return;
      openBalancedConfirm(numInput.valueAsNumber, people);
    },
    '',
  );
  if (state.start || !state.count) {
    btn.dataset.locked = '1';
    btn.disabled = true;
    numInput.disabled = true;
    preview.textContent = state.start
      ? '开场后不可批量调整启用卡片。'
      : '请先在「总览」初始化玩家卡。';
  }
}
function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function exportResultsCsv() {
  const rows = state.results || [];
  const peopleByN = new Map((state.people || []).map((p) => [p.n, p]));
  const header = [
    '名次',
    '玩家编号',
    '姓名备注',
    '资源',
    '联盟组合',
    '联盟分',
    '愿望分',
    '验证净分',
    '主持人调整',
    '总分',
  ];
  const lines = [header.map(csvEscape).join(',')];
  for (const r of rows) {
    const p = peopleByN.get(r.player);
    lines.push(
      [
        r.rank_no ?? '',
        code(r.player),
        p?.note ?? '',
        (p?.resource === '星星' ? '雪花' : p?.resource) ?? '',
        r.combination ?? '',
        Number(r.alliance ?? 0).toFixed(2),
        r.wish_points ?? 0,
        r.verification ?? 0,
        r.adjustment ?? 0,
        Number(r.total ?? 0).toFixed(2),
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  const blob = new Blob(['\uFEFF' + lines.join('\r\n') + '\r\n'], {
    type: 'text/csv;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `圣诞密约-成绩-${state.id.slice(0, 6)}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function render() {
  if (!state) return;
  dirtyView = false;
  const positions = [...view.querySelectorAll('.scroll')].map((x) => [
    x.scrollLeft,
    x.scrollTop,
  ]);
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
  if (page === 8) {
    const grid = el(view, 'div', null, 'test-grid');
    const soloCard = el(grid, 'section');
    el(soloCard, 'h2', '单人 6 款小游戏直测');
    line(
      soloCard,
      '无需开房，在本机直接体验全部 6 款挑战（分裂密码、默契排列、礼物接力、共同图案、Emoji找不同、扑克牌记忆），默认沿用本场计时与规则设置。',
    );
    button(
      soloCard,
      '进入单人 6 游戏直测',
      () => openPractice('admin', { timers: state.timers, extended: state.extended }),
      '',
    );
    const multiCard = el(grid, 'section');
    el(multiCard, 'h2', '多人手机沙盒彩排');
    line(
      multiCard,
      '生成独立临时测试房间与二维码，支持多部手机扫码联机彩排，与正式场数据完全隔离，测试结束后一键删除。',
    );
    button(
      multiCard,
      '打开多人沙盒彩排',
      () => openSandbox({ timers: state.timers, extended: state.extended }),
      'secondary',
    );
  }
  if (page === 1) {
    renderBalancedEnableBar(people);
    table(
      ['玩家编号', '姓名／备注', '身份', '状态', '联盟', '验证净分', '操作'],
      people
        .filter(
          (r) =>
            match(name(r.n), r.resource === '星星' ? '雪花' : r.resource) &&
            (!$('absent').checked || !r.entered),
        )
        .map((r) => [
          code(r.n),
          (td) => edit(td, r),
          r.resource === '星星' ? '雪花' : r.resource,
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
  }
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
    const bar = el(view, 'div', null, 'row');
    el(
      bar,
      'h2',
      locked() ? '最终结果 · 仅主持人可见' : '即时估分 · 尚未结算',
    );
    const exportBtn = button(bar, '导出赛后成绩 (CSV)', exportResultsCsv, '');
    exportBtn.disabled = !(state.results && state.results.length);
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
    renderPrizePoolPanel(view);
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
