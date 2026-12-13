const supabaseUrl = 'https://piycsxltklqtkottkzta.supabase.co';
const publishableKey = 'sb_publishable_zL3wf2c0LfFIujxnBsL6wA_vXR3IgzI';

const login = document.querySelector('#login');
const moderatorConsole = document.querySelector('#console');
const createSession = document.querySelector('#create-session');
const start = document.querySelector('#start');
const logout = document.querySelector('#logout');
const clock = document.querySelector('#clock');
const reminder = document.querySelector('#reminder');
const message = document.querySelector('#message');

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

async function request(path, body, token) {
  const headers = { apikey: publishableKey, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;

  const response = await fetch(supabaseUrl + path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error('Request failed', { cause: response.status });
  return data;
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
}

async function loadSession(token, body = {}) {
  const next = await request('/rest/v1/rpc/pact_moderator_session', body, token);
  if (token !== accessToken) return;

  session = next;
  syncedAt = performance.now();
  render();
}

function signOut() {
  accessToken = undefined;
  session = undefined;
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
