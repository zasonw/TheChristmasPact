import { code, parseCode } from './codes.js';
import { request as legacy } from './supabase.js';
import { api, exchange } from './access.js';
const privateAccess = Symbol();
const recovery = document.querySelector('#recovery');
async function request(path, data, token) {
  if (token !== privateAccess) return legacy(path, data, token);
  const op = {
    pact_moderator_session: 'session',
    pact_moderator_roster: 'roster',
    pact_trial_admin: 'trial',
    pact_directory: 'directory',
  }[path.split('/').pop()];
  try {
    return await api('admin', op, data);
  } catch (e) {
    if (e.cause === 403) signOut();
    throw e;
  }
}

const login = document.querySelector('#login');
const moderatorConsole = document.querySelector('#console');
const createSession = document.querySelector('#create-session');
const finish = document.querySelector('#finish');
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

async function loadRoster(token, body = {}, saved = body.target_player) {
  const id = session.id;
  const players = await request(
    '/rest/v1/rpc/pact_moderator_roster',
    {
      target_session: id,
      ...body,
    },
    token,
  );
  if (token !== accessToken || session?.id !== id) return;

  rosterSessionId = id;
  resizeRoster.elements.count.value = players.length || 20;
  const drafts = new Map();
  if (saved != null) {
    for (const row of playerList.children) {
      const input = row.querySelector('input');
      const n = Number(row.dataset.player);
      if (n !== saved && input.value !== input.defaultValue) drafts.set(n, row);
    }
  }
  playerList.replaceChildren(
    ...players.map((p) => drafts.get(p.number) || makePlayerRow(p)),
  );
  filterPlayers();
  render();
}

function makePlayerRow(player) {
  const row = document.createElement('li');
  row.dataset.player = player.number;
  const form = document.createElement('form');
  form.className = 'roster-form';
  const label = document.createElement('label');
  label.textContent = `玩家 ${code(player.number)} 积分`;
  const points = document.createElement('input');
  Object.assign(points, {
    type: 'number',
    min: '-9999999.99',
    max: '9999999.99',
    step: '0.01',
    required: true,
    defaultValue: player.points,
  });
  label.append(points);
  const save = document.createElement('button');
  save.textContent = '保存积分';
  form.append(label, save);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(
      save,
      async () => {
        try {
          await loadRoster(accessToken, {
            operation: 'score',
            target_player: player.number,
            new_points: points.valueAsNumber,
            expected_points: player.points,
          });
        } catch (error) {
          if (error.cause === 409)
            await loadRoster(accessToken, {}, player.number);
          throw error;
        }
        message.textContent = `玩家 ${code(player.number)} 的积分已保存。`;
      },
      (error) =>
        error.cause === 409
          ? '其他主持人已更新积分。名单已刷新，请确认后重试。'
          : '无法保存积分，请检查场次状态。',
    );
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
    ? now >= Date.parse(session.lock_at)
      ? 'LOCKED'
      : now >= Date.parse(session.active_at)
        ? 'ACTIVE'
        : 'BRIEFING'
    : session.phase;

  clock.hidden = !session.started_at;
  if (session.started_at) {
    const remaining = Math.max(
      0,
      Math.ceil((Date.parse(session.lock_at) - now) / 1000),
    );
    clock.textContent = [Math.floor(remaining / 60), remaining % 60]
      .map((value) => String(value).padStart(2, '0'))
      .join(':');
  }

  document.querySelector('#phase').textContent = labels[phase];
  document.querySelector('#session-title').textContent = session.title ?? '';
  createSession.hidden = phase !== 'EMPTY' && phase !== 'LOCKED';
  start.hidden = phase !== 'LOBBY';
  finish.hidden = phase !== 'BRIEFING' && phase !== 'ACTIVE';
  reminder.hidden =
    phase !== 'ACTIVE' || now < Date.parse(session.lock_at) - 120_000;
  roster.hidden = !session.id;
  document.querySelector('#settings').hidden = !!session.started_at;
  const fixed = snapshot?.count && snapshot.game === session.id;
  document.querySelector('#station').hidden =
    !stationAvailable || !fixed || phase === 'LOCKED';
  byId('lanes').hidden =
    byId('station').hidden || accessToken !== privateAccess;
  resizeRoster.hidden = !!fixed;
  playerList.hidden = !!fixed;
  document.querySelector('#setup').hidden = !!fixed || !!session.started_at;
  const rosterReadOnly = phase === 'LOCKED' || rosterSessionId !== session.id;
  for (const input of roster.querySelectorAll('form input, form button')) {
    input.disabled = rosterReadOnly;
  }
}

// A null key reads no station data. Older deployments lack this RPC.
let stationAvailable = false;
async function checkStation(token) {
  try {
    const result = await request(
      '/rest/v1/rpc/pact_station',
      { station_key: null, op: 'status' },
      token,
    );
    if (token === accessToken && result?.error) stationAvailable = true;
  } catch {
    // Keep phone-only play available until the station migration is installed.
  }
}

async function loadSession(token, body = {}) {
  const next = await request(
    '/rest/v1/rpc/pact_moderator_session',
    body,
    token,
  );
  if (token !== accessToken) return;

  session = next;
  if (session.id) await refreshMonitor(token, session.id);
  if (token !== accessToken) return;
  syncedAt = performance.now();
  if (rosterSessionId !== session.id) {
    playerList.replaceChildren();
    trial.replaceChildren();
    clearDirectory();
    byId('player-search').value = '';
    filterPlayers();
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
  stationAvailable = false;
  accessToken = undefined;
  session = snapshot = undefined;
  document.querySelector('#monitor').hidden = true;
  rosterSessionId = undefined;
  playerList.replaceChildren();
  trial.replaceChildren();
  clearDirectory();
  moderatorConsole.hidden = true;
  login.hidden = false;
  recovery.hidden = false;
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

login.addEventListener('submit', (event) => {
  event.preventDefault();
  const credentials = Object.fromEntries(new FormData(login));
  run(
    event.submitter,
    async () => {
      const auth = await request(
        '/auth/v1/token?grant_type=password',
        credentials,
      );
      accessToken = auth.access_token;
      void checkStation(accessToken);
      try {
        await loadSession(accessToken);
      } catch (error) {
        signOut();
        throw error;
      }
      login.reset();
      login.hidden = true;
      moderatorConsole.hidden = false;
    },
    (error) =>
      error.cause === 403
        ? '这个账号没有主持人权限。'
        : '登录失败，请检查账号或网络后重试。',
  );
});

createSession.addEventListener('submit', (event) => {
  event.preventDefault();
  const title = new FormData(createSession).get('title').trim();
  if (!title) {
    message.textContent = '请输入场次名称。';
    return;
  }
  run(
    event.submitter,
    async () => {
      await loadSession(accessToken, {
        action: 'create',
        session_title: title,
      });
      createSession.reset();
    },
    () => '无法建立场次，请刷新场次状态后重试。',
  );
});

start.addEventListener('click', () => {
  const check = snapshot?.count
    ? '固定名单 ' +
      snapshot.count +
      ' 人，未入场 ' +
      snapshot.missing.length +
      ' 人。'
    : '';
  if (
    !session ||
    !window.confirm(check + '现在开始计时？第 5 分钟开放游戏，第 35 分钟锁定。')
  )
    return;
  run(
    start,
    () => loadSession(accessToken, { action: 'start', session_id: session.id }),
    () => '无法确认开始状态，请稍候查看最新状态。',
  );
});

finish.addEventListener('click', () => {
  if (!session?.started_at) return;
  if (busy) {
    message.textContent = '正在同步，请稍后再点一次。';
    return;
  }
  const id = session.id;
  if (!window.confirm(
    '确定立即结束「' + session.title + '」？所有玩家将停止操作，未完成的挑战将结束。已开始的验证仍扣分。本场记录保留，结束后无法继续。'
  )) return;
  run(
    finish,
    () => loadSession(accessToken, { action: 'finish', session_id: id }),
    () => '无法确认结束状态，请检查网络并刷新场次。',
  );
});

logout.addEventListener('click', async () => {
  if (accessToken === privateAccess)
    try {
      await api('admin', 'logout');
    } catch {
      message.textContent = '未能退出，请重试';
      return;
    }
  signOut();
  message.textContent = '';
});

resizeRoster.addEventListener('submit', (event) => {
  event.preventDefault();
  const count = resizeRoster.elements.count.valueAsNumber;
  run(
    event.submitter,
    async () => {
      await loadRoster(accessToken, { operation: 'resize', new_count: count });
      message.textContent = '玩家人数已保存。';
    },
    () => '无法保存人数，请检查场次状态。',
  );
});

refreshRoster.addEventListener('click', () => {
  run(
    refreshRoster,
    () => loadRoster(accessToken),
    () => '暂时无法读取玩家名单。',
  );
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

const trial = document.querySelector('#trial');
function trialAdmin(button, op, slot) {
  if (op === 'setup' && !confirm('确认分配试玩身份？之后仅能追加玩家。'))
    return;
  if (op === 'rotate' && !confirm('原凭证将立即失效，确认重发？')) return;
  run(
    button,
    async () => {
      const game = session.id;
      const rows = await request(
        '/rest/v1/rpc/pact_trial_admin',
        { game, op, slot },
        accessToken,
      );
      await refreshMonitor(accessToken, game);
      if (session?.id !== game || !accessToken) return;
      trial.replaceChildren();
      if (accessToken === privateAccess && snapshot?.edition) {
        const results = await api('admin', 'trial', { game, op: 'results' });
        if (session?.id !== game || accessToken !== privateAccess) return;
        if (results.length) {
          const table = document.createElement('section');
          const title = document.createElement('h3');
          title.textContent = '内部排名 · 仅主持人可见';
          table.append(title);
          for (const r of results) {
            const line = document.createElement('p');
            line.textContent =
              '#' +
              r.rank_no +
              ' · ' +
              code(r.player) +
              ' · ' +
              Number(r.total).toFixed(2) +
              ' 分 · 联盟 ' +
              (r.combination || '—') +
              ' ' +
              r.alliance +
              ' · 愿望 ' +
              r.wish_points +
              ' · 验证 ' +
              r.verification;
            table.append(line);
          }
          trial.append(table);
        }
      }
      const directory = await loadDirectory(
        game,
        {},
        assignments.hidden && op !== 'setup',
      );
      if (!directory || session?.id !== game || !accessToken) return;
      const profiles = new Map(directory.people.map((p) => [p.id, p.name]));
      const holders = new Map(
        directory.slots.map((s) => [s.n, profiles.get(s.profile) || '未登记']),
      );
      if (!rows.length) trial.textContent = '本场未启用试玩。';
      const attempts = rows.flatMap((row) => row.history || []);
      for (const kind of ['spot', 'cards']) {
        const done = attempts.filter(
          ([game, status]) => game === kind && status !== 'playing',
        );
        if (!done.length) continue;
        const wins = done.filter(([, status]) => status === 'won').length;
        const average =
          done.reduce((sum, entry) => sum + entry[2], 0) / done.length;
        const summary = document.createElement('p');
        const rate = Math.round((100 * wins) / done.length);
        summary.textContent = `${gameNames[kind]} · 成功 ${wins}/${done.length} (${rate}%) · 平均 ${average.toFixed(1)} 秒`;
        trial.append(summary);
      }
      for (const row of rows) {
        const line = document.createElement('p');
        line.dataset.player = row.n;
        const status = row.code ? '未入场' : row.online ? '在线' : '暂未连接';
        const team = row.team ? `联盟 ${row.team}` : '自由玩家';
        const history = (row.history || []).map(
          ([kind, state, time]) =>
            `${gameNames[kind]} ${roundLabels[state] || state} ${time ?? '…'}s`,
        );
        line.textContent = `${code(row.n)} · ${holders.get(row.n)} · ${status} · ${team} · 挑战 ${row.starts} 次 · ${row.net == null ? '累计扣 ' + row.cost : '验证净分 ' + row.net} 分 ${history.join(' / ')}`;
        if (accessToken === privateAccess) {
          const edit = document.createElement('button');
          edit.className = 'secondary';
          const display = () =>
            (edit.textContent = '私人备注 · ' + (row.note || '添加姓名'));
          display();
          edit.onclick = () => {
            const note = prompt(
              code(row.n) + ' 私人备注（最多 120 字）',
              row.note || '',
            );
            if (note === null) return;
            run(
              edit,
              async () => {
                await api('admin', 'trial', {
                  op: 'note',
                  slot: row.n,
                  game,
                  note,
                });
                row.note = note;
                display();
              },
              () => '备注未保存，请检查字数和连接。',
            );
          };
          line.append(edit);
        }
        if (row.code) {
          const input = document.createElement('input');
          input.readOnly = true;
          input.value = new URL('./index.html#' + row.code, location.href).href;
          input.onclick = () => input.select();
          const copy = document.createElement('button');
          copy.textContent = '复制入场链接';
          copy.onclick = async () => {
            try {
              await navigator.clipboard.writeText(input.value);
              copy.textContent = '已复制';
            } catch {
              input.select();
            }
          };
          line.append(input, copy);
        }
        const reset = document.createElement('button');
        reset.className = 'secondary';
        reset.textContent = row.code ? '重发入场码' : '撤销凭证并重发';
        reset.onclick = () => trialAdmin(reset, 'rotate', row.n);
        line.append(reset);
        trial.append(line);
      }
      filterPlayers();
    },
    () => '请检查是否已部署试玩迁移、保存至少两人且未分配身份。',
  );
}
document.querySelector('#setup').onclick = (e) => trialAdmin(e.target, 'setup');
document.querySelector('#audit').onclick = (e) =>
  trialAdmin(e.target, 'status');

let snapshot;
const byId = (id) => document.getElementById(id);
const roundLabels = {
  waiting: '准备中',
  playing: '进行中',
  won: '成功',
  lost: '失败',
  expired: '已超时',
  cancelled: '已放弃',
  changed: '成员变更',
  limit: '达到上限',
  short: '剩余时间不足',
};
const requestLabels = {
  pending: '待回应',
  voting: '入盟表决',
  expired: '已过期',
  joined: '已加入',
  rejected: '已拒绝',
  changed: '成员已变动',
  withdrawn: '已撤回',
};
const gameNames = {
  split: '分裂密码',
  order: '默契排列',
  spot: '图片找不同',
  cards: '扑克牌记忆',
};
function filterPlayers() {
  const search = byId('player-search').value.trim();
  const number = parseCode(search);
  const list =
    snapshot?.count && snapshot.game === session?.id ? trial : playerList;
  const rows = list.querySelectorAll('[data-player]');
  for (const row of rows)
    row.hidden = !!search && Number(row.dataset.player) !== number;
  byId('lookup').hidden = !rows.length;
  byId('no-match').hidden =
    !rows.length || !!list.querySelector('[data-player]:not([hidden])');
}
byId('player-search').oninput = filterPlayers;
async function refreshMonitor(token, game) {
  try {
    const data = await request(
      '/rest/v1/rpc/pact_trial_admin',
      { game, op: 'monitor' },
      token,
    );
    if (token !== accessToken || session?.id !== game) return;
    if (snapshot?.game !== game) fillConfig(data.rules);
    const changed = !!snapshot?.count !== !!data.count;
    snapshot = { ...data, game };
    if (changed) filterPlayers();
    previewConfig(data.rules);
    byId('monitor').hidden = !data.count;
    if (!data.count) return;
    if (token === privateAccess) {
      const labels = {
        CONNECTED: '已连接',
        CLOSED: '已关闭',
        OFFLINE: '离线',
        WAITING: '等待设备',
      };
      const desks = await Promise.all(
        ['A', 'B'].map(
          async (lane) =>
            lane +
            ' 台 · ' +
            labels[
              (await api('admin', 'station-status', { sessionId: game, lane }))
                .state
            ],
        ),
      );
      if (token !== accessToken || game !== session?.id) return;
      byId('lane-state').textContent = desks.join('　');
    }
    const { count, missing, members, stock, held, issued, cost } = data;
    byId('overview').textContent = [
      `已入场 ${count - missing.length}/${count}`,
      `未入场 ${missing.map(code).join('、') || '无'}`,
      `已结盟 ${members}`,
      `自由玩家 ${count - members}`,
      `可用情报 ${stock - held}`,
      `预留 ${held}`,
      `已发放 ${issued}`,
      `验证 ${cost} 次`,
    ].join(' · ');
    byId('invitations').replaceChildren();
    for (const [sender, n, status, count, size] of data.requests || []) {
      const line = document.createElement('p');
      line.textContent = `${code(sender)} → ${code(n)} · ${requestLabels[status]} · ${count}/${size}`;
      byId('invitations').append(line);
    }
    drawProgress();
  } catch {
    // The legacy score-only deployment does not have this RPC.
    if (snapshot?.game === game) byId('overview').textContent = '正在同步…';
  }
}
function drawProgress() {
  const filter = byId('filter').value;
  const search = byId('search').value.trim();
  const now = Date.parse(session?.server_now);
  byId('progress').replaceChildren();
  for (const r of snapshot?.rounds || []) {
    if (
      search &&
      !r.members.includes(parseCode(search)) &&
      !r.id.startsWith(search)
    )
      continue;
    const live = ['waiting', 'playing'].includes(r.state);
    if (
      filter === 'demo'
        ? !r.demo
        : filter === 'ended'
          ? live
          : filter && r.state !== filter
    )
      continue;
    const line = document.createElement('p');
    const solo = ['spot', 'cards'].includes(r.kind);
    const elapsed = now - Date.parse(r.start);
    const phase =
      r.state !== 'playing'
        ? roundLabels[r.state]
        : elapsed < 0
          ? '倒数'
          : solo && elapsed < snapshot.rules.watch * 1000
            ? '看题'
            : '作答';
    const progress =
      r.state === 'waiting'
        ? `已准备 ${r.ready.length}/${r.members.length} · 未准备 ${r.members
            .filter((n) => !r.ready.includes(n))
            .map(code)
            .join('、')}`
        : `已提交 ${r.submitted.map(code).join('、') || '无'}`;
    const result = live
      ? `剩余 ${Math.max(0, Math.ceil((Date.parse(r.end) - now) / 1000))} 秒`
      : `发放 ${r.reward} 人`;
    line.textContent = [
      r.id.slice(0, 8),
      r.demo && '示范',
      gameNames[r.kind],
      phase,
      `成员 ${r.members.map(code).join('、')}`,
      `发起 ${code(r.leader)}`,
      progress,
      result,
      solo && !r.demo && '扣 1 分',
    ]
      .filter(Boolean)
      .join(' · ');
    byId('progress').append(line);
  }
}
byId('search').oninput = drawProgress;
byId('filter').onchange = drawProgress;

const limits = {
  starts: '联盟挑战次数',
  wins: '联盟成功上限',
  checks: '个人验证次数',
  split: '密码秒数',
  order: '排列秒数',
  watch: '看题秒数',
  answer: '个人作答秒数',
};
const settings = byId('settings');
for (const [name, text] of Object.entries(limits)) {
  const label = document.createElement('label');
  label.textContent = text;
  const input = document.createElement('input');
  Object.assign(input, {
    type: 'number',
    min: 1,
    max: 99,
    name,
    required: true,
  });
  label.append(input);
  byId('limits').append(label);
}
function fillConfig(rules) {
  for (const name of Object.keys(limits))
    settings.elements[name].value = rules[name];
  for (const input of settings.querySelectorAll('[name=games]'))
    input.checked = rules.games.includes(input.value);
}
function previewConfig(rules) {
  byId('preview').textContent =
    rules.games.map((k) => gameNames[k]).join('、') +
    ' · ' +
    Object.entries(limits)
      .map(([key, text]) => text + ' ' + rules[key])
      .join(' · ') +
    ' · 审批关闭';
}
settings.onsubmit = (event) => {
  event.preventDefault();
  const form = new FormData(settings);
  const rules = { games: form.getAll('games') };
  for (const name of Object.keys(limits)) rules[name] = Number(form.get(name));
  run(
    event.submitter,
    async () => {
      const game = session.id;
      await request(
        '/rest/v1/rpc/pact_trial_admin',
        { game, op: 'configure', settings: rules },
        accessToken,
      );
      await refreshMonitor(accessToken, game);
      message.textContent = '试玩设置已保存。';
    },
    () => '至少选一款游戏，成功上限不得超过挑战次数，仅开场前可修改。',
  );
};

const assignments = byId('assignments');
function clearDirectory() {
  assignments.replaceChildren();
  assignments.hidden = true;
}
const directoryError = () =>
  '操作未完成。请检查昵称是否重复、编号是否已登记或本场是否锁定，然后刷新身份名单。';
function directoryRequest(game, fields = {}) {
  return request(
    '/rest/v1/rpc/pact_directory',
    { game, ...fields },
    accessToken,
  );
}
async function loadDirectory(game, fields = {}, hidden = false) {
  const token = accessToken;
  const data = await directoryRequest(game, fields);
  if (session?.id !== game || token !== accessToken) return;
  if (hidden) return data;
  assignments.hidden = false;
  assignments.replaceChildren();
  const add = (tag, text, parent = assignments) => {
    const el = document.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
  };
  add('h3', '身份管理 · ' + data.slots.length + ' 人');
  add(
    'p',
    '昵称仅主持人可见。老玩家沿用角色与资源，每场独立计分。开场后请选择资源相符的编号或追加新编号。同场换机请在入场码列表重发原编号。',
  );
  const names = new Map(
    data.people.map((p) => [p.id, p.name + ' · ' + p.role]),
  );
  const saved = new Map(data.people.map((p) => [p.id, p.resource]));
  const used = new Set(data.slots.map((p) => p.profile));
  const locked =
    session.started_at &&
    Date.parse(session.server_now) >= Date.parse(session.lock_at);
  if (!locked) {
    const choose = add('label', '玩家');
    const person = add('select', '', choose);
    person.add(new Option('新玩家', ''));
    for (const [id, name] of names)
      if (!used.has(id))
        person.add(new Option('老玩家 · ' + name + ' · ' + saved.get(id), id));
    const entry = add('label', '新玩家昵称');
    const nickname = add('input', '', entry);
    nickname.maxLength = 48;
    const roleField = add('label', '角色名称');
    const role = add('input', '', roleField);
    role.value = '玩家';
    role.maxLength = 48;
    const resources = add('label', '新玩家资源');
    const resource = add('select', '', resources);
    resource.add(new Option('使用编号默认资源', ''));
    for (const v of snapshot?.edition
      ? ['礼物', '星星', '糖果', '贺卡']
      : ['铃铛', '松枝', '蜡烛'])
      resource.add(new Option(v, v));
    person.onchange = () => {
      for (const el of [entry, roleField, resources])
        el.hidden = !!person.value;
    };
    const target = add('label', '本场身份');
    const slot = add('select', '', target);
    for (const row of data.slots)
      if (!row.profile)
        slot.add(
          new Option(
            code(row.n) +
              ' · ' +
              row.resource +
              (row.entered ? ' · 已入场' : ' · 未登记'),
            row.n,
          ),
        );
    if (data.slots.length < 200)
      slot.add(new Option('追加全新编号与身份', 'new'));
    if (slot.options.length) {
      const save = add('button', '确认登记');
      save.onclick = () => {
        const name = person.value
          ? names.get(person.value)
          : nickname.value.trim();
        if (!name) {
          message.textContent = '请输入昵称。';
          return;
        }
        const append = slot.value === 'new';
        const res = person.value ? saved.get(person.value) : resource.value;
        const selected = data.slots.find((row) => row.n === Number(slot.value));
        if (!person.value && !role.value.trim()) {
          message.textContent = '请输入角色名称。';
          return;
        }
        if (
          selected &&
          res &&
          res !== selected.resource &&
          (session.started_at || selected.entered)
        ) {
          message.textContent =
            '该编号的资源已固定。请选择其他编号或追加新编号。';
          return;
        }
        if (
          !confirm(
            name +
              (person.value ? '' : ' · ' + role.value.trim()) +
              (res ? ' · 资源 ' + res : '') +
              ' · ' +
              slot.selectedOptions[0].text +
              '。' +
              (append
                ? '将新建独立身份。'
                : '请核对实际持有人，原进度和凭证保留。') +
              '确认后本场绑定不可替换。',
          )
        )
          return;
        run(
          save,
          async () => {
            await loadDirectory(game, {
              action: append ? 'append' : 'assign',
              slot: append ? null : Number(slot.value),
              person: person.value || null,
              nickname: person.value ? null : name,
              role_label: role.value.trim(),
              chosen_resource: res || null,
            });
            trial.replaceChildren();
            await refreshMonitor(accessToken, game);
            message.textContent =
              '已登记。点「查看入场码与扣分」获取最新链接。';
          },
          directoryError,
        );
      };
    }
  }
  const search = add('input', '');
  search.placeholder = '查找昵称或编号';
  search.setAttribute('aria-label', search.placeholder);
  const list = add('div', '');
  for (const row of data.slots) {
    const title =
      code(row.n) +
      ' · ' +
      (names.get(row.profile) || '未登记') +
      ' · ' +
      row.resource +
      (row.entered ? ' · 已兑换' : ' · 未兑换');
    const line = add('div', title, list);
    line.dataset.label = title.toLowerCase();
    const reveal = add('button', '查看愿望与情报', line);
    reveal.className = 'secondary';
    const privateView = add('div', '', line);
    privateView.hidden = true;
    let timeout;
    function hide() {
      clearTimeout(timeout);
      privateView.replaceChildren();
      privateView.hidden = true;
      reveal.textContent = '查看愿望与情报';
    }
    reveal.onclick = () => {
      if (!privateView.hidden) {
        hide();
        return;
      }
      run(
        reveal,
        async () => {
          const info = await directoryRequest(game, {
            action: 'details',
            slot: row.n,
          });
          if (!line.isConnected) return;
          reveal.textContent = '收起私人资料';
          privateView.hidden = false;
          add('p', '秘密愿望 · ' + info.wish, privateView);
          for (const [id, clue] of info.clues || [])
            add('p', '#' + id + ' · ' + clue, privateView);
          timeout = setTimeout(hide, 15000);
        },
        directoryError,
      );
    };
  }
  search.oninput = () => {
    for (const line of list.children)
      line.hidden = !line.dataset.label.includes(
        search.value.trim().toLowerCase(),
      );
  };
  return data;
}
byId('directory').onclick = (e) =>
  run(e.target, () => loadDirectory(session.id), directoryError);
document.querySelector('#station').onclick = (event) => {
  if (accessToken === privateAccess) {
    if (
      !confirm('生成本场验证台链接？原台链接将失效。请只在受控验证设备打开。')
    )
      return;
    return run(
      event.currentTarget,
      async () => {
        const result = await api('admin', 'station-issue', {
          lane: byId('lane').value,
          sessionId: session.id,
        });
        if (!result.key) throw Error();
        prompt(
          '请立即复制私密链接，只显示一次',
          new URL('./station.html#key=' + result.key, location.href).href,
        );
      },
      () => '生成失败，请检查场次状态。',
    );
  }
  if (
    !session ||
    !confirm('本场个人验证将转到这台设备。原验证台会失效，返回后台需重新登录。')
  )
    return;
  run(
    event.currentTarget,
    async () => {
      const token = await request(
        '/rest/v1/rpc/pact_start_station',
        { game: session.id },
        accessToken,
      );
      sessionStorage.setItem('verificationStation', token);
      signOut();
      location.replace('./station.html');
    },
    () => '无法开启验证台，请等待手机验证结束，并确认场次仍开放。',
  );
};

byId('close-lane').onclick = (e) => {
  const lane = byId('lane').value;
  if (confirm('撤销 ' + lane + ' 台的链接和设备权限？本轮不会重置。'))
    run(
      e.currentTarget,
      async () => {
        await api('admin', 'station-close', { sessionId: session.id, lane });
        await refreshMonitor(accessToken, session.id);
      },
      () => '未能撤销，请刷新确认。',
    );
};
async function resume() {
  try {
    await exchange('admin');
    accessToken = privateAccess;
    stationAvailable = true;
    await loadSession(privateAccess);
    recovery.hidden = true;
    moderatorConsole.hidden = false;
  } catch (e) {
    signOut();
    message.textContent =
      e.cause === 403
        ? '请使用有效的主持人私密链接。'
        : '无法连接主持人服务，请刷新重试。';
  }
}
addEventListener('pagehide', signOut);
resume();
