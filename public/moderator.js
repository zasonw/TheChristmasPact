import { request } from './supabase.js';

const login = document.querySelector('#login');
const moderatorConsole = document.querySelector('#console');
const createSession = document.querySelector('#create-session');
const start = document.querySelector('#start');
const logout = document.querySelector('#logout');
const clock = document.querySelector('#clock');
const reminder = document.querySelector('#reminder');
const message = document.querySelector('#message');
const roster = document.querySelector('#roster');
const resizeRoster = document.querySelector('#resize-roster');
const playerList = document.querySelector('#players');
const refreshRoster = document.querySelector('#refresh-roster');

const labels = {
  EMPTY: '尚未建立场次',
  LOBBY: '等待开始',
  BRIEFING: '规则说明',
  ACTIVE: '游戏进行中',
  LOCKED: '游戏已锁定',
};

let accessToken;
let session;
let syncedAt;
let busy = false;
let rosterSessionId;

async function loadRoster(token, body = {}) {
  const id = session.id;
  const players = await request('/rest/v1/rpc/pact_moderator_roster', {
    target_session: id,
    ...body,
  }, token);
  if (token !== accessToken || session?.id !== id) return;

  rosterSessionId = id;
  resizeRoster.elements.count.value = players.length || 20;
  playerList.replaceChildren(...players.map(makePlayerRow));
  render();
}

function makePlayerRow(player) {
  const row = document.createElement('li');
  const form = document.createElement('form');
  form.className = 'roster-form';
  const label = document.createElement('label');
  label.textContent = `玩家 ${String(player.number).padStart(3, '0')} 积分`;
  const points = document.createElement('input');
  Object.assign(points, { type: 'number', min: '-9999999.99', max: '9999999.99',
    step: '0.01', required: true, value: player.points });
  label.append(points);
  const save = document.createElement('button');
  save.textContent = '保存积分';
  form.append(label, save);
  form.addEventListener('submit', event => {
    event.preventDefault();
    run(save, async () => {
      try {
        await loadRoster(accessToken, {
          operation: 'score', target_player: player.number,
          new_points: points.valueAsNumber, expected_points: player.points,
        });
      } catch (error) {
        if (error.cause === 409) await loadRoster(accessToken);
        throw error;
      }
      message.textContent = '积分已保存。';
    }, error => error.cause === 409
      ? '其他主持人已更新积分。名单已刷新，请确认后重试。'
      : '无法保存积分，请检查场次状态。');
  });

  const url = new URL('./player.html', window.location.href);
  url.hash = player.token;
  const link = document.createElement('a');
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noreferrer';
  link.textContent = '玩家积分链接';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'secondary';
  copy.textContent = '复制链接';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(url.href);
      message.textContent = '已复制玩家链接。';
    } catch {
      message.textContent = '请通过链接菜单复制玩家链接。';
    }
  });
  const actions = document.createElement('div');
  actions.className = 'player-links';
  actions.append(link, copy);
  row.append(form, actions);
  return row;
}

function render() {
  if (!session) return;
  const now = Date.parse(session.server_now) + performance.now() - syncedAt;
  const phase = session.started_at
    ? now >= Date.parse(session.lock_at) ? 'LOCKED'
      : now >= Date.parse(session.active_at) ? 'ACTIVE' : 'BRIEFING'
    : session.phase;

  clock.hidden = !session.started_at;
  if (session.started_at) {
    const remaining = Math.max(0, Math.ceil((Date.parse(session.lock_at) - now) / 1000));
    clock.textContent = [Math.floor(remaining / 60), remaining % 60]
      .map(value => String(value).padStart(2, '0')).join(':');
  }

  document.querySelector('#phase').textContent = labels[phase];
  document.querySelector('#session-title').textContent = session.title ?? '';
  createSession.hidden = phase !== 'EMPTY' && phase !== 'LOCKED';
  start.hidden = phase !== 'LOBBY';
  reminder.hidden = phase !== 'ACTIVE' || now < Date.parse(session.started_at) + 26 * 60_000;
  roster.hidden = !session.id;
  const rosterReadOnly = phase === 'LOCKED' || rosterSessionId !== session.id;
  for (const input of roster.querySelectorAll('form input, form button')) {
    input.disabled = rosterReadOnly;
  }
}

async function loadSession(token, body = {}) {
  const next = await request('/rest/v1/rpc/pact_moderator_session', body, token);
  if (token !== accessToken) return;

  session = next;
  syncedAt = performance.now();
  if (rosterSessionId !== session.id) {
    playerList.replaceChildren();
    if (session.id) {
      try {
        await loadRoster(token);
      } catch (error) {
        if (error.cause === 401 || error.cause === 403) throw error;
        message.textContent = '暂时无法读取玩家名单。';
      }
    }
  }
  render();
}

function signOut() {
  accessToken = undefined;
  session = undefined;
  rosterSessionId = undefined;
  playerList.replaceChildren();
  moderatorConsole.hidden = true;
  login.hidden = false;
}

async function run(button, work, errorMessage) {
  if (busy) return;
  busy = true;
  button.disabled = true;
  message.textContent = '';
  try {
    await work();
  } catch (error) {
    message.textContent = errorMessage(error);
  } finally {
    busy = false;
    button.disabled = false;
    render();
  }
}

login.addEventListener('submit', event => {
  event.preventDefault();
  const credentials = Object.fromEntries(new FormData(login));
  run(event.submitter, async () => {
    const auth = await request('/auth/v1/token?grant_type=password', credentials);
    accessToken = auth.access_token;
    try {
      await loadSession(accessToken);
    } catch (error) {
      signOut();
      throw error;
    }
    login.reset();
    login.hidden = true;
    moderatorConsole.hidden = false;
  }, error => error.cause === 403 ? '这个账号没有主持人权限。' : '登录失败，请检查账号或网络后重试。');
});

createSession.addEventListener('submit', event => {
  event.preventDefault();
  const title = new FormData(createSession).get('title').trim();
  if (!title) {
    message.textContent = '请输入场次名称。';
    return;
  }
  run(event.submitter, async () => {
    await loadSession(accessToken, { action: 'create', session_title: title });
    createSession.reset();
  }, () => '无法建立场次，请刷新场次状态后重试。');
});

start.addEventListener('click', () => {
  if (!session || !window.confirm('现在开始计时？第 5 分钟开放游戏，第 28 分钟锁定。')) return;
  run(start, () => loadSession(accessToken, { action: 'start', session_id: session.id }),
    () => '无法确认开始状态，请稍候查看最新状态。');
});

logout.addEventListener('click', () => {
  signOut();
  message.textContent = '';
});

resizeRoster.addEventListener('submit', event => {
  event.preventDefault();
  const count = resizeRoster.elements.count.valueAsNumber;
  run(event.submitter, async () => {
    await loadRoster(accessToken, { operation: 'resize', new_count: count });
    message.textContent = '玩家人数已保存。';
  }, () => '无法保存人数，请检查场次状态。');
});

refreshRoster.addEventListener('click', () => {
  run(refreshRoster, () => loadRoster(accessToken), () => '暂时无法读取玩家名单。');
});

setInterval(render, 250);
setInterval(async () => {
  if (!accessToken || busy) return;
  const token = accessToken;
  busy = true;
  try {
    await loadSession(token);
  } catch (error) {
    if (token !== accessToken) return;
    if (error.cause === 401 || error.cause === 403) {
      signOut();
      message.textContent = '请重新登录。';
    } else {
      message.textContent = '暂时无法同步场次状态，系统会自动重试。';
    }
  } finally {
    busy = false;
  }
}, 5000);
