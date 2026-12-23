import { api } from './access.js';

export const games = {
  split: [
    '分裂密码',
    '切换成员，查看每人的位置和数字。每人输入同一个完整密码。',
    0,
    15,
  ],
  order: [
    '默契排列',
    '每人依序选择四个图案。所有成员的顺序一致即成功。',
    0,
    15,
  ],
  relay: ['礼物接力', '切换成员查看号码，从最小号码开始依次送出。', 0, 25],
  common: [
    '共同图案',
    '切换成员寻找唯一共同图案。每人各自选中它并提交。',
    0,
    15,
  ],
  spot: ['Emoji找不同', '记住九个图案。切换后选择发生变化的一格。', 15, 10],
  cards: [
    '扑克牌记忆',
    '记住八张牌的位置。翻面后选出指定牌原来的位置。',
    10,
    10,
  ],
};
export function openPractice(role, config = {}) {
  if (document.querySelector('.practice-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'practice-dialog';
  const header = document.createElement('header');
  const content = document.createElement('section');
  const feedback = document.createElement('p');
  feedback.setAttribute('role', 'status');
  dialog.append(header, feedback, content);
  document.body.append(dialog);
  const add = (root, tag, label) => {
    const el = document.createElement(tag);
    el.textContent = label;
    root.append(el);
    return el;
  };
  const button = (root, label, action) => {
    const el = add(root, 'button', label);
    el.type = 'button';
    el.onclick = action;
    return el;
  };
  add(header, 'h2', '挑战测试中心');
  button(header, '退出测试', () => dialog.close());
  let member = 0,
    active,
    poll,
    busy,
    signature,
    current,
    syncTime;
  dialog.addEventListener('close', () => {
    clearTimeout(poll);
    dialog.remove();
  });
  function setup(kind) {
    clearTimeout(poll);
    content.replaceChildren();
    add(content, 'h3', games[kind][0]);
    add(content, 'p', games[kind][1]);
    const input = (label, value, min, max) => {
      const x = add(add(content, 'label', label), 'input', '');
      Object.assign(x, {
        type: 'number',
        value,
        min,
        max,
        step: 1,
        required: true,
      });
      return x;
    };
    const solo = games[kind][2] > 0;
    const members = solo ? null : input('模拟成员', 2, 2, 5);
    const memory = solo ? input('记忆秒数', config.timers?.[kind+'Watch'] ?? games[kind][2], 1, 600) : null;
    const answer = input('作答秒数', config.timers?.[solo?kind+'Answer':kind] ?? games[kind][3], 1, 600);
    let difficulty, extended;
    if (kind === 'split') {
      extended = add(add(content, 'label', '扩充分裂密码（4–5人每人两位）'), 'input', '');
      extended.type = 'checkbox';
      extended.checked = config.extended === true;
    }
    if (kind === 'spot') {
      difficulty = add(add(content, 'label', '难度'), 'select', '');
      for (const [value, label] of [
        ['random', '随机'],
        ['clear', '明显'],
        ['similar', '相近'],
      ]) {
        difficulty.add(new Option(label, value));
      }
    }
    for (const [label, timed] of [
      ['免费练习', false],
      ['计时测试', true],
    ]) {
      button(content, label, () => {
        if (
          [members, memory, answer]
            .filter(Boolean)
            .some((x) => !x.reportValidity())
        )
          return;
        member = 0;
        sync({
          op: 'start',
          request: crypto.randomUUID(),
          kind,
          timed,
          members: members?.valueAsNumber,
          memory: memory?.valueAsNumber,
          answer: answer.valueAsNumber,
          difficulty: difficulty?.value,
          extended: extended?.checked === true,
        });
      });
    }
    button(content, '返回选游戏', menu);
  }
  function menu() {
    clearTimeout(poll);
    active = null;
    content.replaceChildren();
    add(content, 'p', '单人操作所有模拟成员。测试与正式游戏分开。');
    for (const [label, kinds] of [
      ['联盟挑战', ['split', 'order', 'relay', 'common']],
      ['个人验证小游戏', ['spot', 'cards']],
    ]) {
      if (role === 'station' && label === '联盟挑战') continue;
      add(content, 'h3', label);
      const row = add(content, 'div', '');
      row.className = 'practice-games';
      for (const kind of kinds) button(row, games[kind][0], () => setup(kind));
    }
    button(content, '恢复上次测试', () => sync({ op: 'status' }));
    button(content, '清除上次测试', async () => {
      if (!confirm('清除本设备保存的测试轮？')) return;
      await sync({ op: 'clear' });
    });
  }
  function render(round) {
    content.replaceChildren();
    const { kind, state } = round;
    add(content, 'h3', games[kind][0]);
    add(content, 'p', games[kind][1]);
    current = add(content, 'strong', '');
    if (!['memory', 'answer', 'countdown'].includes(state)) {
      add(
        content,
        'p',
        state === 'won'
          ? '测试成功'
          : state === 'lost'
            ? '测试失败'
            : '测试超时',
      );
      if (round.solution != null)
        add(content, 'p', '答案　' + [round.solution].flat().join(' '));
      button(content, '再测试一次', () => setup(kind));
      button(content, '返回选游戏', menu);
      return;
    }
    if (round.count > 1) {
      const row = add(content, 'div', '');
      row.className = 'practice-games';
      for (let i = 0; i < round.count; i++) {
        const b = button(row, '成员 ' + (i + 1), () => {
          member = i;
          sync({ op: 'status' });
        });
        b.disabled = i === member;
      }
      add(content, 'p', '提交进度　' + round.progress + '/' + round.count);
    }
    const submit = (value) => sync({ op: 'submit', id: round.id, value });
    if (state === 'countdown') add(content, 'p', '准备开始');
    else if (round.submitted) add(content, 'p', '已提交，请切换其他成员');
    else renderPracticeBoard(content, round, submit,
      () => sync({ op: 'flip', id: round.id }));
    button(content, '返回选游戏', menu);
  }
  function tick() {
    if (!current || !active?.timed) return;
    const label = { countdown: '准备', memory: '记忆', answer: '作答' }[
      active.state
    ];
    current.textContent = label
      ? label +
        ' ' +
        Math.max(
          0,
          Math.ceil(
            (active.until - active.now - performance.now() + syncTime) / 1000,
          ),
        ) +
        ' 秒'
      : '';
  }
  async function sync(fields) {
    if (busy || !dialog.open) return;
    busy = true;
    clearTimeout(poll);
    try {
      const round = await api(role, 'practice', { ...fields, member });
      if (!dialog.open) return;
      if (round.error) {
        feedback.textContent = round.error;
        if (role === 'station' && round.error.includes('暂不可测试')) {
          content.replaceChildren();
          active = null;
        }
      } else if (round.id) {
        active = round;
        syncTime = performance.now();
        feedback.textContent = '';
        const next = JSON.stringify([
          round.id,
          round.state,
          member,
          round.progress,
        ]);
        if (next !== signature || !content.contains(current)) {
          signature = next;
          render(round);
        }
        tick();
      } else {
        menu();
        feedback.textContent =
          fields.op === 'clear' ? '测试记录已清除' : '没有可恢复的测试记录';
      }
    } catch {
      feedback.textContent = '连接失败，请重试或恢复上次测试。';
    } finally {
      busy = false;
      if (
        dialog.open &&
        active &&
        ['countdown', 'memory', 'answer'].includes(active.state)
      ) {
        poll = setTimeout(() => sync({ op: 'status' }), 650);
      }
    }
  }
  menu();
  dialog.showModal();
}

export function renderPracticeBoard(content, round, submit, flip) {
  const { kind, state } = round;
  let selected;
  const add = (root, tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    root.append(el);
    return el;
  };
  const button = (root, text, click) => {
    const el = add(root, 'button', text);
    el.type = 'button';
    el.onclick = click;
    return el;
  };
  if (kind === 'split') {
    add(
      content,
      'p',
      round.board
        .map(([i, digit]) => '第 ' + i + ' 位是 ' + digit)
        .join('　'),
    );
    const field = add(content, 'input', '');
    field.inputMode = 'numeric';
    field.setAttribute('aria-label', '完整密码');
    button(content, '提交密码', () => submit(field.value.trim()));
  } else if (kind === 'relay') {
    add(content, 'p', '你的号码　' + round.board);
    button(content, '送出礼物', () => submit(true));
  } else {
    if (round.target) add(content, 'p', '请找出 ' + round.target);
    const grid = add(content, 'div', '');
    grid.className =
      'practice-board ' + (kind === 'cards' ? 'practice-cards' : kind === 'common' ? 'practice-common' : '');
    const sequence = [];
    let send;
    const values =
      round.board ?? Array.from({ length: 8 }, (_, i) => String(i + 1));
    values.forEach((value, index) => {
      const b = button(grid, value, () => {
        if (kind === 'order') {
          const at = sequence.indexOf(value);
          if (at >= 0) sequence.splice(at, 1);
          else sequence.push(value);
          b.setAttribute('aria-pressed', String(at < 0));
          send.disabled = sequence.length !== 4;
          send.textContent = '确认提交　' + sequence.join(' ');
        } else {
          selected = kind === 'common' ? value : index;
          send.disabled = false;
          for (const cell of grid.children)
            cell.setAttribute('aria-pressed', String(cell === b));
        }
      });
      b.disabled = state === 'memory';
      if (/[♥♦]/.test(value)) b.classList.add('red');
    });
    if (state === 'answer') {
      selected = null;
      send = button(content, '确认提交', () =>
        submit(kind === 'order' ? sequence : selected),
      );
      send.disabled = true;
    } else if (!round.timed)
      button(content, '进入作答', () => flip());
  }
}
