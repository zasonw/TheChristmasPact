import { api } from './access.js';
import { games, renderPracticeBoard } from './practice-ui.js';
import qr from './qrcode.js';

function add(root, tag, text = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  root.append(el);
  return el;
}
function button(root, text, handler) {
  const el = add(root, 'button', text);
  el.type = 'button';
  el.onclick = handler;
  return el;
}
const hostStorage = 'pact-sandbox-host';
const guestStorage = 'pact-sandbox-guest';
const phases = { countdown: '准备开始', memory: '记忆', answer: '作答',
  won: '挑战成功', lost: '挑战失败', expired: '时间到' };

function session({ host, root, feedback, config, invited }) {
  const storage = host ? hostStorage : guestStorage;
  const store = host ? sessionStorage : localStorage;
  let record = JSON.parse(store.getItem(storage) || 'null');
  if (invited && record?.room !== invited) {
    record = { room: invited, key: crypto.randomUUID() };
    store.setItem(storage, JSON.stringify(record));
  }
  let joined = host, busy = false, polling = false, queued = null;
  let signature, timer, clock, round, synced, interval;
  const stop = () => { clearTimeout(timer); clearInterval(interval); };
  const updateClock = () => {
    if (clock && round?.until && ['countdown', 'answer', 'memory'].includes(round.state))
      clock.textContent = phases[round.state] + ' · ' +
        Math.max(0, Math.ceil((round.until - round.now - performance.now() + synced) / 1000)) + ' 秒';
  };
  function render(data) {
    root.replaceChildren();
    clock = null;
    if (!record) {
      if (host) button(root, '创建测试房间', () => sync('create', { timers: config?.timers }));
      else add(root, 'p', '请向主持人索取测试房间链接。');
      return;
    }
    if (!joined) {
      button(root, '加入测试房间', () => sync('join'));
      return;
    }
    add(root, 'p', `${host ? '' : '测试玩家 ' + data.member + ' · '}${data.count}/5 人 · 剩余 ${data.stars} 星 · 库存 ${data.stock} 条`);
    if (host) {
      const url = new URL('/sandbox.html', location.origin);
      url.hash = 'room=' + record.room;
      const link = add(root, 'a', '打开玩家加入链接');
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noreferrer';
      button(root, '复制加入链接', async () => {
        try { await navigator.clipboard.writeText(url.href); feedback.textContent = '链接已复制'; }
        catch { feedback.textContent = '请长按或右键复制加入链接。'; }
      });
      const image = qr(0, 'M');
      image.addData(url.href);
      image.make();
      const picture = add(root, 'canvas');
      const size = image.getModuleCount() * 3 + 24;
      picture.width = picture.height = size;
      picture.setAttribute('aria-label', '玩家加入测试房间的二维码');
      picture.className = 'sandbox-qr';
      const ctx = picture.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, size, size);
      ctx.translate(12, 12);
      image.renderTo2dContext(ctx, 3);
      if (data.round) add(root, 'p', `${games[data.round.kind][0]} · ${phases[data.round.state]} · 已提交 ${data.round.progress} 人`);
      if (data.testing) add(root, 'p', `有 ${data.testing} 位玩家正在测试个人验证。`);
      const isPlaying = ['countdown', 'answer', 'memory'].includes(data.round?.state);
      const row = add(root, 'div');
      row.className = 'practice-games';
      for (const [kind, timerKey] of [['split','split'],['order','order'],['relay','relay'],['common','common']]) {
        const start = button(row, games[kind][0], () => sync('start', {
          kind, answer: config?.timers?.[timerKey] ?? games[kind][3], extended: config?.extended,
        }));
        start.disabled = data.count < 2 || data.stars === 0 || data.testing > 0 || isPlaying;
      }
      if (data.stars === 0 && !isPlaying && !data.testing) {
        button(root, '重置 3 颗星（继续试玩全部 4 款游戏）', () => sync('reset-stars'));
      }
      const remove = add(root, 'details');
      add(remove, 'summary', '删除测试房间');
      add(remove, 'p', '会清除房间内的情报、记录和积分，加入链接也会失效。');
      button(remove, '确认删除测试房间', () => sync('delete'));
    } else {
      add(root, 'p', `测试积分 ${data.points}`);
      if (data.round) {
        add(root, 'h2', games[data.round.kind][0]);
        clock = add(root, 'strong', phases[data.round.state]);
        if (['answer','memory'].includes(data.round.state)) {
          if (data.round.submitted) add(root, 'p', '已提交，请等待结果。');
          else renderPracticeBoard(root, data.round,
            value => sync('submit', { id: data.round.id, value }));
        }
      } else add(root, 'p', '联盟挑战由主持人开启。现在可以先玩个人验证。');
      if (!['countdown','answer','memory'].includes(data.round?.state)) {
        add(root, 'h2', '个人验证试玩');
        for (const kind of ['spot','cards'])
          button(root, '试玩' + games[kind][0], () => sync('try', { kind }));
        add(root, 'h2', '测试情报');
        if (!data.clues.length) add(root, 'p', '完成联盟挑战后可获得情报。');
        for (const clue of data.clues) {
          add(root, 'p', clue.id + ' · ' + clue.text);
          if (clue.check) add(root, 'p', clue.check.state === 'verified'
            ? (clue.check.truth ? '已验证为真' : '已验证为假')
            : clue.check.state === 'failed' ? '验证失败 · 真假未知' : '验证中');
          else for (const kind of ['spot','cards'])
            button(root, games[kind][0] + '验证（−1 测试分）', () => sync('verify', { kind, clue: clue.id }));
        }
      }
    }
  }
  async function sync(op = 'status', fields = {}) {
    if (!root.isConnected) return;
    if (busy) {
      if (polling && op !== 'status') queued ??= [op, fields];
      return;
    }
    polling = op === 'status';
    busy = true;
    clearTimeout(timer);
    try {
      const data = host
        ? await api('admin','practice',{ op: 'room-' + op, room: record?.room, ...fields })
        : await api('sandbox','room',{ op, ...record, ...fields });
      if (data.error) feedback.textContent = data.error;
      else {
        if (op !== 'status' || feedback.textContent === '连接中断，正在重试。')
          feedback.textContent = '';
        if (data.closed) {
          record = null;
          store.removeItem(storage);
          feedback.textContent = '测试房间已删除或过期。';
        }
        if (data.room) {
          record = { room: data.room };
          store.setItem(storage, JSON.stringify(record));
        }
        if (op === 'join' && record) {
          joined = record.joined = true;
          store.setItem(storage, JSON.stringify(record));
        }
        round = data.round;
        synced = performance.now();
        const key = JSON.stringify([data.count, data.stars, data.stock, data.points, host && data.testing,
          data.clues, round?.kind, round?.id, round?.state, round?.submitted, host && round?.progress]);
        if (op !== 'status' || key !== signature) {
          signature = key;
          render(data);
        }
        updateClock();
      }
    } catch {
      feedback.textContent = '连接中断，正在重试。';
    } finally {
      busy = false;
      polling = false;
      const next = queued;
      queued = null;
      if (next && root.isConnected) {
        sync(next[0], next[1]);
      } else if (record && joined && root.isConnected) {
        timer = setTimeout(sync, host ? 2000 : 850);
      }
    }
  }
  interval = setInterval(updateClock, 250);
  if (host && record) sync();
  else if (!host && record?.joined) { joined = true; sync(); }
  else render({});
  return stop;
}

export function openSandbox(config) {
  if (document.querySelector('.sandbox-dialog')) return;
  const dialog = add(document.body, 'dialog');
  dialog.className = 'practice-dialog sandbox-dialog';
  add(dialog, 'h2', '多人测试房间');
  add(dialog, 'p', '玩家用自己的手机参加。正式游戏无需开场。加入链接仅发给测试玩家。');
  button(dialog, '关闭窗口', () => dialog.close());
  const feedback = add(dialog, 'p');
  feedback.setAttribute('role','status');
  const root = add(dialog, 'section');
  const stop = session({ host: true, root, feedback, config });
  dialog.onclose = () => { stop(); dialog.remove(); };
  dialog.showModal();
}

const root = document.getElementById('sandbox-content');
if (root) {
  const invited = new URLSearchParams(location.hash.slice(1)).get('room');
  if (location.hash) history.replaceState(null, '', location.pathname);
  session({ host: false, root, feedback: document.getElementById('sandbox-status'),
    invited: /^[a-f0-9]{64}$/.test(invited) ? invited : null });
}
