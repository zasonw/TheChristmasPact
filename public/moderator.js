import { api, exchange } from './access.js';
import { code } from './codes.js';
import qr from './qrcode.js';
const $ = (id) => document.getElementById(id),
  view = $('view'),
  modal = $('modal'),
  body = $('body');
const tabs = ['总览', '玩家名单', '联盟与挑战', '验证台', '内部结果'];
const games = {
  split: '分裂密码',
  order: '默契排列',
  spot: '图片找不同',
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
  body.replaceChildren();
  el(body, 'h2', title);
  if (!modal.open) modal.showModal();
}
$('back').onclick = () => modal.close();
modal.onclose = () => {
  body.replaceChildren();
  details = null;
};
function logout(text) {
  clearTimeout(timer);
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
function now() {
  return performance.now() + offset;
}
function elapsed() {
  return state.start ? (now() - Date.parse(state.start)) / 1000 : -1;
}
function tick() {
  if (!state) return;
  const t = elapsed(),
    end = state.duration * 60,
    briefing = t >= 0 && t < 300 && !state.briefingEndedAt && !state.finished,
    left = Math.ceil(briefing ? 300 - t : end - t);
  if ($('endBriefing')) $('endBriefing').hidden = !briefing;
  $('clock').textContent =
    t < 0
      ? state.admission
        ? '开放入场'
        : '等待开放'
      : state.finished || t >= end
        ? '已锁定'
        : (briefing ? '讲解 ' : '剩余 ') +
          Math.floor(left / 60) +
          ':' +
          String(left % 60).padStart(2, '0');
  $('alert').textContent =
    t >= end - 120 && t < end && !state.finished
      ? '请提醒玩家确认盟友，即将自动锁定。'
      : '';
}
setInterval(tick, 250);
async function refresh() {
  clearTimeout(timer);
  if (busy || (!state && $('message').textContent === '已退出本设备')) return;
  const prior = state;
  try {
    const next = await api('admin', 'control', { op: 'status' });
    if (busy || prior !== state) return;
    if (prior && prior.id !== next.id) {
      modal.close();
      page = 0;
      $('search').value = '';
      $('absent').checked = false;
    }
    state = next;
    offset = Date.parse(state.now) - performance.now();
    $('message').textContent = '';
    $('console').hidden = false;
    render();
    tick();
  } catch (e) {
    if (e.cause === 403) {
      logout('请使用专属链接打开');
      return;
    }
    $('message').textContent = '正在同步，请稍候…';
  }
  if (state || $('message').textContent.includes('同步'))
    timer = setTimeout(refresh, 4500);
}
async function run(op, fields = {}, after, route = 'control') {
  if (busy || !state) return;
  busy = true;
  clearTimeout(timer);
  try {
    const res = await api('admin', route, {
      op,
      sessionId: state.id,
      ...fields,
    });
    if (res.error) throw Error();
    if (!after) modal.close();
    if (after) after(res);
  } catch (e) {
    if (e.cause === 403) {
      logout('请使用专属链接打开');
      return;
    }
    if (op === 'setRoster') {
      modal.close();
      alert('人数未更改。请检查是否有新玩家入场、游戏已开始或网络中断。');
      return;
    }
    alert('操作未完成，请检查场次、输入和网络后重试。');
  } finally {
    busy = false;
    if (state) await refresh();
  }
}
function makeBatch(n, count) {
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
  run(count === 1 ? 'replace' : 'init', { n, cards }, () => {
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
  const min = Math.max(2, ...state.people.filter(r => r.entered).map(r => r.n));
  const max = state.count;
  const input = el(el(body, 'label', '玩家人数（' + min + '–' + max + '）'), 'input');
  input.type = 'number';
  input.inputMode = 'numeric';
  input.required = true;
  input.min = min;
  input.max = max;
  input.value = expected;
  const preview = line(body, '');
  input.oninput = () => {
    preview.textContent = input.validity.valid
      ? '本场使用 P01 至 ' + code(input.valueAsNumber) + '。暂停的卡片仍会停用。'
      : '请输入 ' + min + ' 至 ' + max + ' 之间的整数。';
  };
  input.oninput();
  line(body, '其余卡片暂不入场，二维码、六位码和备注都保留。重置游戏后沿用此人数。');
  if (min > 2) line(body, code(min) + ' 已入场，不能移除已入场的玩家。');
  button(body, '保存人数', () => {
    if (input.reportValidity()) run('setRoster', { n: input.valueAsNumber, expected });
  }, '');
}
function configure() {
  popup('试玩设置');
  const settings = { ...state.monitor.rules };
  const duration = el(el(body, 'label', '本场时长　'), 'select');
  for (const n of [28, 35])
    duration.add(new Option(n + ' 分钟', n, false, n === state.duration));
  const inputs = {};
  for (const [k, v] of Object.entries({
    starts: '联盟开始次数',
    wins: '联盟成功次数',
    checks: '个人验证次数',
    split: '分裂密码（秒）',
    order: '默契排列（秒）',
    watch: '记忆（秒）',
    answer: '作答（秒）',
  })) {
    const input = el(el(body, 'label', v), 'input');
    input.type = 'number';
    input.min = 1;
    input.max = k === 'checks' ? 3 : 99;
    input.value = settings[k];
    inputs[k] = input;
  }
  const picks = Object.entries(games).map(([key, title]) => {
    const input = el(el(body, 'label', title), 'input');
    input.type = 'checkbox';
    input.checked = settings.games.includes(key);
    return [input, key];
  });
  button(
    body,
    '保存设置',
    () => {
      for (const [k, input] of Object.entries(inputs)) {
        if (!input.reportValidity()) return;
        settings[k] = input.valueAsNumber;
      }
      settings.games = picks.filter(([x]) => x.checked).map(([, k]) => k);
      if (
        !settings.games.some((k) => ['spot', 'cards'].includes(k)) ||
        !settings.games.some((k) => ['split', 'order'].includes(k))
      )
        return alert('请至少选择一个联盟游戏和一个个人游戏。');
      run('configure', { settings, duration: Number(duration.value) });
    },
    '',
  );
}
function render() {
  const people = state.people || [],
    arrived = people.filter((r) => r.entered),
    joined = arrived.filter((r) => r.team),
    m = state.monitor;
  $('title').textContent = state.title + ' · ' + state.id.slice(0, 6);
  $('tabs').replaceChildren();
  tabs.forEach((title, i) =>
    button(
      $('tabs'),
      title,
      () => {
        page = i;
        render();
        scrollTo(0, 0);
      },
      page === i ? '' : 'secondary',
    ),
  );
  $('tools').hidden = page !== 1;
  view.replaceChildren();
  if (page === 0) {
    const box = section('场次总览');
    line(
      box,
      '已入场 ' +
        arrived.length +
        ' / ' +
        people.length +
        '　未到 ' +
        (people.length - arrived.length),
    );
    line(
      box,
      '已结盟 ' +
        joined.length +
        '　自由玩家 ' +
        (arrived.length - joined.length) +
        '　验证 ' +
        m.cost +
        ' 次',
    );
    line(box, '秘密情报剩余 ' + m.stock + '　预留 ' + m.held);
    if (!state.start && state.count && state.rosterLimit != null)
      button(box, '本场人数 · ' + state.rosterLimit + ' 人', editRoster);
    if (!state.start) button(box, '试玩设置', configure);
    if (!state.count && !state.start)
      button(
        box,
        '初始化玩家卡',
        () => {
          popup('初始化玩家卡');
          line(
            body,
            '当前名单 ' + people.length + ' 人。建议 24 张，含 4 张备用。',
          );
          const count = el(body, 'input');
          count.type = 'number';
          count.value = Math.max(24, people.length);
          count.min = Math.max(2, people.length);
          count.max = 200;
          count.required = true;
          button(
            body,
            '生成私人打印稿',
            () => {
              if (count.reportValidity()) makeBatch(1, count.valueAsNumber);
            },
            '',
          );
        },
        '',
      );
    else {
      if (!state.admission && !state.start)
        button(box, '开放入场', () => run('open'), '');
      else if (!state.start)
        button(
          box,
          '开始游戏',
          () => {
            if (
              confirm(
                '已到 ' +
                  arrived.length +
                  ' 人，未到 ' +
                  (people.length - arrived.length) +
                  ' 人。开始 5 分钟讲解？',
              )
            )
              run('start');
          },
          '',
        );
      if (state.start && !state.finished && state.briefingEndedAt === null && elapsed() < 300)
        button(
          box,
          '结束讲解，立即开玩',
          () => {
            if (confirm('立即开放联盟与个人验证？本场结束时间不变。'))
              run('endBriefing');
          },
          '',
        ).id = 'endBriefing';
      if (state.start && !state.finished && elapsed() < state.duration * 60)
        button(
          box,
          '提前结束游戏',
          () => {
            if (
              confirm(
                '立即结束本场并保留结果？未完成的挑战将结束，已开始的验证仍扣分。',
              )
            )
              run('finish');
          },
          'danger',
        );
      if (!state.count)
        line(
          box,
          '本场沿用旧入场方式。请在下一场开始前重置游戏并初始化玩家卡。',
        );
      button(
        box,
        '重置游戏',
        () => {
          popup('确认重置？');
          line(
            body,
            '将结束当前场次并清空本场姓名、备注和游戏进度。长期链接、玩家卡与设置保留。',
          );
          button(body, '取消', () => modal.close());
          button(body, '确认重置', () => run('reset'), 'danger');
        },
        'danger',
      );
    }
    const tips = section('现场提示');
    line(
      tips,
      '① 用玩家编号邀请队友。② 验证成功净赚 1 分，失败扣 1 分。③ 第 ' +
        state.duration +
        ' 分钟锁定联盟。',
    );
    for (const lane of ['A', 'B']) line(tips, deskText(lane));
    line(
      tips,
      '暂未连接　' +
        (arrived
          .filter((r) => !r.online)
          .map((r) => name(r.n))
          .join('、') || '无'),
    );
  } else if (page === 1) {
    const q = $('search').value.toLowerCase().trim();
    for (const r of people) {
      if (
        !name(r.n).toLowerCase().includes(q) ||
        ($('absent').checked && r.entered)
      )
        continue;
      const box = section(name(r.n));
      line(
        box,
        [
          r.enabled === false
            ? '已停用'
            : r.entered
              ? r.online
                ? '在线'
                : '离线'
              : '未入场',
          r.resource,
          r.team ? '联盟 ' + code(r.team) : '未结盟',
        ].join('　'),
      );
      line(box, '验证 ' + r.checks + ' 次 · 净分 ' + r.net);
      button(box, '查看身份与备注', () => person(r));
    }
  } else if (page === 2) {
    for (const team of new Set(joined.map((x) => x.team)))
      line(
        section('联盟 ' + code(team)),
        joined
          .filter((x) => x.team === team)
          .map((x) => name(x.n))
          .join('、'),
      );
    const requests = section('邀请记录');
    for (const [from, to, status] of m.requests || [])
      line(requests, name(from) + ' → ' + name(to) + ' · ' + status);
    for (const r of m.rounds || []) {
      const box = section(
        (r.demo ? '示范 · ' : '') +
          games[r.kind] +
          ' · ' +
          (states[r.state] || r.state),
      );
      line(box, r.members.map(name).join('、'));
      line(
        box,
        '已准备 ' +
          (r.ready || []).map(name).join('、') +
          '　已提交 ' +
          (r.submitted || []).map(Number).map(name).join('、'),
      );
    }
  } else if (page === 3) {
    for (const lane of ['A', 'B']) {
      const desk = state.desks?.find((d) => d.lane === lane),
        box = section(deskText(lane));
      line(box, desk?.n ? '当前玩家 ' + name(desk.n) : '暂无配对');
      button(
        box,
        desk ? '更换长期链接' : '签发长期链接',
        () => {
          if (!desk || confirm('原链接和设备权限会失效，确认更换？'))
            run(
              'issue',
              { lane },
              (r) =>
                prompt(
                  '请私下保存完整链接，仅显示一次',
                  location.origin + '/station.html#key=' + r.key,
                ),
              'station-issue',
            );
        },
        '',
      );
      if (desk) {
        button(box, '解绑设备', () => {
          if (confirm('解绑后可用原链接在新设备打开。'))
            run('unbind', { lane });
        });
        button(
          box,
          '撤销链接',
          () => {
            if (confirm('确认撤销验证台 ' + lane + ' 的链接？'))
              run('close', { lane }, null, 'station-close');
          },
          'danger',
        );
      }
    }
  } else {
    const box = section('内部排名 · 仅主持人可见');
    if (!state.results?.length) line(box, '本场锁定后显示结算结果。');
    for (const r of state.results || [])
      line(
        box,
        '第 ' +
          r.rank_no +
          ' 名　' +
          name(r.player) +
          '　' +
          Number(r.total).toFixed(2) +
          ' 分　联盟 ' +
          (r.combination || '—') +
          ' ' +
          r.alliance +
          '　愿望 ' +
          r.wish_points +
          '　验证 ' +
          r.verification,
      );
  }
}
function deskText(lane) {
  const d = state.desks?.find((x) => x.lane === lane);
  return (
    '验证台 ' +
    lane +
    ' · ' +
    (!d ? '未签发' : d.connected ? '已连接' : d.bound ? '离线' : '等待设备')
  );
}
$('search').oninput = render;
$('absent').onchange = render;
addEventListener('pagehide', () => logout('已离开控制台'));
exchange('admin')
  .then(refresh)
  .catch(() => logout('链接已失效或无法使用，请联系负责人'));
