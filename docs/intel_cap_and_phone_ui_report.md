# 情报上限 Bug 修复与手机端 UI/UX 升级验证报告

- **Commit**：`d6ba6a4`（已推送至 `origin/main`）
- **GitHub Actions**：`V3.1 regression` Run `#51357251031` — **PASS**（1m48s）
- **改动文件**：
  - [20261222000100_v31_hybrid.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261222000100_v31_hybrid.sql)（-6 行）
  - [game.js](file:///home/antigravity/zasonw/TheChristmasPact/public/game.js)（+628 / -...）
  - [styles.css](file:///home/antigravity/zasonw/TheChristmasPact/public/styles.css)（+314 / -...）
  - [no_intel_cap.mjs](file:///home/antigravity/zasonw/TheChristmasPact/tests/no_intel_cap.mjs)（新增回归测试）

> [!NOTE]
> 关于 `agy plugin install https://github.com/backnotprop/pstack`：当前远程 Linux VM 未安装 `agy` CLI，因此无法在容器内代为执行该命令。请在本地终端运行该命令，或在 Antigravity 插件页面管理。

> [!IMPORTANT]
> **线上数据库提醒**：`supabase/migrations/20261222000100_v31_hybrid.sql` 尚未应用到线上 Supabase 项目（`piycsxltklqtkottkzta`，当前仍处于 `20261217000600_scored_practice_parity`），等待你明确确认后再部署。奖池数学逻辑（`Mp` / `Mt` / `C15` / `(3,3,4,4)`）未做任何改动。

---

## 一、问题根因与 Bug 修复

### 1. 移除个人情报 / 联盟挑战次数上限
从你提供的截图中可以看到，`P01` 在「默契排列」页面被 **`P01 已达到上限`** 拦截。

- **后端根因**：[`20261222000100_v31_hybrid.sql`](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261222000100_v31_hybrid.sql#L850-L855) 的 `pact_play`（`op = 'ready'`）在 `cap is null` 时仍执行旧版个人上限检查（默认 `starts = 4, wins = 3`），导致玩家获取 3 条情报后，即使换盟也无法再发起联盟挑战。
  - **修复**：移除了该 `if cap is null and exists(... having count(*) >= starts or count(*) filter (where state = 'won') >= wins)` 拦截块；保留 `pact_trial_admin` 参数校验（兼容旧测试）以及正式场按组合计数的 3 颗星规则 `pact29_remaining` / `G2_clue_in_3`（换新盟友即重置为 3 次机会）。
- **前端根因**：[`game.js`](file:///home/antigravity/zasonw/TheChristmasPact/public/game.js) 中 `instructions()` 与 `teamPage()` 同步判断 `state.allianceLimit == null && (starts >= state.rules.starts || wins >= state.rules.wins)` 并禁用按钮、显示 `已达到上限` / `已达上限`。
  - **修复**：彻底移除上述前端限制与提示文案，仅在成员确实 `忙碌中` 或当前固定组合的 3 颗星用完（`allianceRemaining === 0`）时禁用。
- **沙盒核查**：检查了 `sandbox.js` 与 `public/sandbox-ui.js`，沙盒仅作为主持人测试室保留手动「重置 3 颗星」按钮，与正式逻辑无关。

### 2. 顺带修复的界面逻辑小 Bug
- **顶栏被提示卡顶下**：原 `render()` 在 `联盟已成立` 提示卡之后才渲染 `.gamebar`，已调整为 `.gamebar` 始终置顶。
- **自申请文案混淆**：玩家主动申请入盟（`sender === to`）时，原 UI 显示 `P03 → P03`，已改为 `P03 申请加入`。
- **测试断言兼容**：未读徽章保留清晰文字 `新获得`，确保与 `tests/mobile.cjs` 断言完全一致。

---

## 二、手机端 UI/UX 升级（按钮逻辑、间距与玩家卡）

1. **彻底解决按钮换行与文字贴太近的问题**：
   - 新增 [`sectionHead`](file:///home/antigravity/zasonw/TheChristmasPact/public/game.js)、`actionRow`、`actionStack` 辅助布局函数，取消 `#game button.help` 的 `position: absolute`，标题与 `？怎么玩` 永远不重叠。
   - 将 `teamPage` 内联在 `<p>` 中的邀请操作升级为独立 `.request-card`（头部路线 + 状态胶囊 + 倒计时胶囊，下方独立 `.action-row` 放置按钮）。
   - 统一 `instructions()`、`challenge()`、弹窗、`intelPage()`、首页提示条的按钮间距（`14px–16px`），避免 `.secondary` 的全局 `margin-top` 在 Flex 行中破坏对齐。
   - 底部导航改为三等分 Flex 按钮；320px 窄屏下 4 个礼盒改为整齐的 **2×2 网格**；`.status-note` 改为均匀圆角边框。
2. **全新玩家身份卡与视觉体系**：
   - 延续深祖母绿 + 暖香槟金配色（无紫黑、无发光霓虹边框、无横向溢出）。
   - **首页 `.player-card`**：玩家编号徽章、实时状态胶囊、资源图标徽章（礼物 / 雪花 / 糖果 / 贺卡）、秘密情报与验证净分双栏统计、专属情报折叠卡与底部独立 `退出本机` 按钮。
   - **联盟 `.member-grid` / `.member-card`**：结构化展示队友资源、`我` 标记及 `空闲`/`忙碌中` 状态。
   - **语义化 `.intel-card`**：ID 徽章、`新获得` 徽章、状态配色胶囊（已验证为真=翠绿 / 已验证为假=暖玫红 / 验证失败=琥珀 / 未经验证=中性）。

---

## 三、真实手机端截图（Playwright + Chromium）

所有截图均在 **零 `pageerror`** 且 **零横向溢出**（`scrollWidth <= innerWidth`）条件下采集。注：`ui_01`、`ui_02`、`ui_04`、`ui_05` 在测量完原始溢出后，仅在截图脚本内临时将 `#game nav` 设为静态流式布局以便 `fullPage: true` 完整展示底部内容而不产生 Chromium 固定底栏拼接重影；`ui_03` 保持原生 `position: fixed`。

### 1. 首页玩家身份卡（375×812，`scrollWidth=375/375`）
![首页玩家身份卡](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/ui_01_home_player_card.png)

### 2. 联盟成员卡、礼盒与邀请请求卡（375×812，`scrollWidth=375/375`）
![联盟成员卡与邀请卡](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/ui_02_team_cards_and_requests.png)

### 3. 默契排列说明页（拿满 3 条情报换盟后无「已达到上限」，375×812，`scrollWidth=375/375`）
![默契排列无上限验证](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/ui_03_instructions_no_cap.png)

### 4. 情报列表页（展示 6 条秘密情报与详情面板，375×812，`scrollWidth=375/375`）
![多条情报卡片与详情](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/ui_04_intel_4plus_cards.png)

### 5. 窄屏 320px 兼容性与 2×2 礼盒网格（320×568，`scrollWidth=320/320`）
![320px窄屏适配](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/ui_05_narrow_320_check.png)

---

## 四、测试与 CI 验证结果

| 检查项 | 结果 |
| --- | --- |
| `node --check v3/engine.js worker.js sandbox.js practice.js public/*.js` | **PASS** |
| `node tests/no_intel_cap.mjs`（Case A 拿 6 条秘密情报 & Case B 20人换盟重置 3 星） | **PASS** |
| `node tests/practice.mjs` / `sandbox.mjs` / `v3_engine.mjs` | **PASS** |
| `node tests/access.mjs` / `codes.mjs` / `directory.mjs` / `play.mjs` / `reuse.mjs` / `v27.mjs` | **PASS** |
| `CHROMIUM=/usr/bin/google-chrome node tests/practice-browser.mjs` | **PASS** |
| `CHROMIUM=/usr/bin/google-chrome node tests/sandbox-browser.mjs` | **PASS** |
| `CHROMIUM=/usr/bin/google-chrome node tests/mobile.cjs`（复测） | **PASS** |
| `CHROMIUM=/usr/bin/google-chrome SHARED_CLUE_TEST=1 node tests/mobile.cjs` | **PASS** |
| GitHub Actions `V3.1 regression #51357251031` (`d6ba6a4`) | **PASS**（1m48s） |
