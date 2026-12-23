# 圣诞密约 V3.1 · 晚到补入场 & 5 人沙盒模式完整验证报告

> **代码版本**：`zasonw/TheChristmasPact` · 分支 `main @ 24ec729`  
> **远端 CI**：GitHub Actions `V3.1 regression` **run `#51349765740` — `PASS`（1m48s）**  
> **验证方式**：独立双线深审计（晚到补入场 / 5 人沙盒）→ 独立安全审查（`Diff & Security Reviewer`）→ PGlite 全量迁移 + 本地 CI → **7 张真实 Playwright Chromium 实机截图**

---

## 一、根因排查总览（为什么之前会出现这两个问题）

| 问题分类 | 精确根因定位 | 修复方案 |
|---|---|---|
| **1. 开场后晚到玩家无法继续游戏** | V3.1 的 `compute_roster_hash`、`v3RosterContext`、`freeze_v3_session` 和 `attendance` 只统计**开场前已扫码入场**的玩家（`admitted or credential is not null`）。开场后未扫码玩家不在 `pact29_roster` 内，`redeem` 却误放行发了 Cookie，随后 `pact_play` 返回 `本场名单已锁定`，`game.js` 又将其误报为「场次或设备已更换」，导致无限重扫死循环。 | V3.1 改为按**全部已启用卡片**（`enabled = true` 且 `n <= roster_limit`）哈希、生成 Tier-1 专属线索并冻结；`redeem` 仅在 `content_version = '3.0'` 且开场后动态补入场时自动加入 `pact29_roster`、规范化 `星星→雪花`、并补发零泄露保底线索 `LATE-xx`；`scores30` 与 `overview` 仅统计**实际已入场玩家**，避免未到场卡片拉低均分。 |
| **2. 5 人开游戏无法进入/使用沙盒模式** | ① `总览` 页在 `< 10` 人时没有沙盒入口（藏在最后一个标签页「挑战测试中心」）；② `sandbox.js` 强依赖数据库 `status.intel` 非空，而 V3.1 冻结前 `status.intel` 为 `null`，直接报错「当前没有可复制的情报」；③ 5 人点击「开始试玩」（`mode: 'practice'`）时，SQL 误调 `freeze_v3_session()` 报错 `409 INVALID_REQUEST`；④ `sandbox.js` 在第 1 轮开始后**永久锁死** `if (room.round)`，导致第 5 人或晚到者永远进不来，且 3 星用完无法测第 4 款联盟游戏。 | ① `总览` 页直接增加醒目的 **「进入多人沙盒（2–5 人）」** 按钮（`< 10` 人为主按钮，`>= 10` 人为快捷按钮）；② 新增 24 条（12 真 / 12 假）内置独立测试情报名单 `DEFAULT_SANDBOX_INVENTORY`（数据库为空时自动兜底，且不泄露正式场真实情报）；③ `op = 'start'` 在 `mode = 'practice'` 时跳过 `freeze_v3_session()` 并回退 `2.7`；④ 仅在**进行中**禁止加入（轮次间隙第 5 人可随时加入）；⑤ 新增主持人 **「重置 3 颗星（继续试玩全部 4 款游戏）」** 功能，并在真情报不足 `< 4` 条时自动补齐库存。 |
| **3. 联调额外发现并修复的关键隐患** | ① **`s.intel` 为 `null` 崩溃**：V3.0 开场时玩家秘密情报为空，`pact_play` 未加 `coalesce`，导致 `s.intel.filter` 抛异常白屏；② **`isStartingId` 误判**：`startingClue` 为空时会把秘密情报 `I-0xx` 误当必真专属情报；③ **沙盒轮询丢点击 & 队友刷新清板**：非 `status` 操作重叠轮询被吞、队友开始个人验证触发全体重绘；④ **终局结算页被旧回合卡住**：游戏倒数归零时，玩家仍停留在上一局 `默契排列` 胜负卡片上，未自动切到 `游戏已结束`。 | ① `pact_play` 对 `intel` 加 `coalesce(..., '[]'::jsonb)`，前端全量 `Array.isArray(s.intel)` 兜底；② 修复 `isStartingId()`；③ `sandbox-ui.js` 增加操作队列、改为 `host && data.testing`、`guestStorage` 迁至 `localStorage` 防手机换标签丢座位、支持主持人单人计时白名单与 `memory` 参数修复；④ `game.js` 检测到 `ended` 时立即跳过旧回合卡，直达 `游戏已结束` 结算页。 |

---

## 二、代码与数据库改动清单（共 9 个文件，`+349 / -55`）

- [20261222000100_v31_hybrid.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261222000100_v31_hybrid.sql) — 全启用卡 `compute_roster_hash` / `v3RosterContext` / `freeze_v3_session`、`enabledCount`、`mode='practice'` 免冻结、`pact_play` `intel` `coalesce`、晚到补入场 `pact_admin.redeem`（限定 `V3.0` 动态补齐 `pact29_roster` + `LATE-xx` 保底线索 + `revoke all`）、实时已入场 `public.pact_play` overview 与 `scores30`。
- [sandbox.js](file:///home/antigravity/zasonw/TheChristmasPact/sandbox.js) — 内置 24 条零剧透兜底测试情报（保留非空自定义名单兼容）、轮次间隙允许第 5 人加入、`reset-stars` 重置三星与真情报补仓、单人计时白名单与 `memory` 参数修复。
- [worker.js](file:///home/antigravity/zasonw/TheChristmasPact/worker.js) — 管理员专属路由开放 `room-reset-stars`。
- [public/moderator.js](file:///home/antigravity/zasonw/TheChristmasPact/public/moderator.js) — 正式场按 `enabledCount` 判定、总览直达「进入多人沙盒（2–5 人）」按钮与开场确认文案明确说明晚到可直接进入。
- [public/sandbox-ui.js](file:///home/antigravity/zasonw/TheChristmasPact/public/sandbox-ui.js) — `localStorage` 座位恢复、非 `status` 点击排队防丢、`host && data.testing` 隔离队友清板、透传主持人计时、三星耗尽后显示重置按钮。
- [public/game.js](file:///home/antigravity/zasonw/TheChristmasPact/public/game.js) — `s.intel` 空值保护、`isStartingId` 对齐、仅对鉴权失效清凭证（不再吞掉真实业务报错）、讲解阶段提示横幅、终局自动切离旧回合卡片。
- [public/practice-ui.js](file:///home/antigravity/zasonw/TheChristmasPact/public/practice-ui.js) — `默契排列` 选中按钮补充 `aria-pressed` 视觉高亮。
- [public/practice.css](file:///home/antigravity/zasonw/TheChristmasPact/public/practice.css) — 沙盒 5 列 `共同图案` 适配 375px–390px 窄屏，无横向溢出。
- [tests/sandbox.mjs](file:///home/antigravity/zasonw/TheChristmasPact/tests/sandbox.mjs) — 新增空情报 24 条兜底、第 1 轮结束后第 5 人补加入、`reset-stars` 畅玩全部 4 款联盟游戏、单人计时校验。

---

## 三、独立安全审查 & 全量测试结果

### 独立审查（`Diff & Security Reviewer`）
- **初审结果**：`0 × P0`（零机密泄露、零权限提升），指出 `2 × P1` 与若干 `P2` 改进项，**已全部在提交 `24ec729` 前修复**：
  1. **P1-1（已修）**：`pact_admin.redeem` 补入场追加 `pact29_roster` 严格限定为 `g.content_version = '3.0'`，100% 保护旧版 `2.7` 锁名单契约。
  2. **P1-2（已修）**：`sandbox.js` 恢复为 `inventory?.length ? inventory : DEFAULT_SANDBOX_INVENTORY`，确保 `tests/sandbox-browser.mjs` 1 条夹具测试通过。
  3. **P2-1/2/4（已修）**：`reset-stars` 同步检查 `trueLeft < 4` 补齐真情报；白名单过滤 `spotWatch`/`spotAnswer`/`cardsWatch`/`cardsAnswer`；`isStartingId()` 与 `startingClue()` 规则完全对齐。

### 自动化回归与 CI 验证矩阵

| 验证项目 | 结果 |
|---|---|
| `node --check`（全部 9 个 JS 模块） | **PASS** |
| `tests/practice.mjs`（6 款独立练习游戏） | **PASS** |
| `tests/sandbox.mjs`（2–5 人、兜底情报、第 5 人中途加入、重置三星、计时） | **PASS** |
| `tests/sandbox-browser.mjs`（真实浏览器沙盒邀请/答题/重连/删房） | **PASS** |
| `tests/v3_engine.mjs`（`N=10..40` 单调性、零 `星星` 泄露、基准耗时） | **PASS** |
| `tests/access.mjs` / `codes.mjs` / `directory.mjs` / `play.mjs` | **PASS** |
| `tests/reuse.mjs` / `tests/v27.mjs`（旧版 `2.3`/`2.7` 兼容回归） | **PASS** |
| `tests/practice-browser.mjs` / `tests/mobile.cjs`（width 375） | **PASS** |
| `verify_latejoin_and_sandbox.mjs`（PGlite + 真实 Chromium 7 图 E2E） | **PASS** |
| GitHub Actions **`V3.1 regression #51349765740`** (`main @ 24ec729`) | **PASS（1m48s）** |

---

## 四、7 张真实 Playwright Chromium 实机验证截图

### 1. 主持人总览（5 人模式 · 直达沙盒入口 + 顶部旧角标已清除）
> 证明：顶部已无 `Tes · f6e7f2`；`启用卡片` 正确显示 `雪花`；当启用 `5` 张卡（`< 10`）时，总览主卡片直接提供醒目的金色 **「进入多人沙盒（2–5 人）」** 按钮，无需再翻找菜单。

![主持人总览 5 人模式直达沙盒入口](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/shot_01_admin_overview_5p_sandbox_entry.png)

### 2. 多人沙盒主持人弹窗（空 DB 情报兜底 + 第 1 轮结束后第 5 人成功加入）
> 证明：在数据库 `status.intel` **完全为空**的情况下成功建房（自动启用 24 条内置兜底测试情报，发出第 1 轮 3 条后剩 `21` 条）；前 4 人打完 `分裂密码`（`挑战成功 · 已提交 4 人`）后，**第 5 位玩家成功补加入房间（`5/5 人 · 剩余 2 星`）**，4 款联盟小游戏全部可点。

![多人沙盒主持人弹窗 5/5 人已加入](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/shot_02_sandbox_host_5p_joined.png)

### 3. 沙盒第 5 位玩家手机端（390×844 · 5 人 `共同图案` 实机画面）
> 证明：第 5 位玩家正常同步进入 5 人 `共同图案` 正式作答，5 个图案按钮整齐排在同一行、触控面积充足、**零横向溢出**，实时倒计时正常。

![第 5 位玩家手机端共同图案](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/shot_03_sandbox_5p_common_game_phone.png)

### 4. 沙盒第 5 位玩家赢情报并完成个人验证（真假揭晓 + 净分 `+1`）
> 证明：5 人赢下挑战后获得 4 条新情报（全库库存由 `21` 降为 `17`），第 5 位玩家使用 `扑克牌记忆` 成功验证 `T-006`（内容含 `雪花`）→ 显示 **`已验证为真`**，**`测试积分 1`**。

![第 5 位玩家沙盒赢情报并完成验证](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/shot_04_sandbox_5p_clues_and_verify.png)

### 5. V3.1 正式场开场前总览（20 张已启用卡 · 仅 15 人入场即可生成并开场）
> 证明：即使只有 **15 / 20** 人提前入场，主持人仍可按 20 张已启用卡（`礼物 5 · 雪花 5 · 糖果 5 · 贺卡 5`）成功生成 V3.1 世界（**`审计 PASS`**、`Tier-1 20 条`、`Tier-2 100 条 真50/假50`），且 **「冻结并开始正式场」** 按钮可点击。

![V3.1 正式场 15/20 入场即可开场](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/shot_05_v3_admin_prestart_15of20.png)

### 6. 晚到玩家 `P18` 开场后扫码直接进入正式局（零报错、实时局势更新）
> 证明：在主持人已经开场并结束讲解（进入「自由博弈中」）之后，晚到玩家 `P18` 扫码立即自动进入游戏！显示 **`资源 · 雪花`**、100% 真实的专属情报（`持有「糖果」和「贺卡」的玩家人数相同。`）、`我的秘密情报 0 条`（零 `null` 崩溃）、无「本场名单已锁定」，且 `全场局势 · 玩家总数` 实时变为 **`16`**（15 + P18）。

![晚到玩家 P18 开场后直接进入游戏](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/shot_06_v3_latejoin_phone_home.png)

### 7. 晚到玩家 `P18` 结盟赢情报 + `P21` 中途补卡 + 终局自动结算页
> 证明：`P18` 与 `P01` 成功结盟并赢下 `默契排列` 获得秘密情报 `I-077`（`我的秘密情报 1 条`）；同时验证中途临时新增卡片 `P21` 也可正常入场并获零泄露兜底线索（`玩家总数` 实时变为 **`17`**）；游戏结束时无需刷新、自动跳过旧回合卡直达 **`游戏已结束`**：`我的总分 · 10.50`、`联盟 P1 · 10.50 分`、`本池共 2 人共同平分`、并揭晓秘密愿望。  
> *（注：因 Playwright `fullPage: true` 截长图特性，底部 `position: fixed` 的「主页/联盟/情报」导航栏会定在首屏高度位置；真实手机视口中始终固定贴底。）*

![晚到玩家 P18 终局自动结算页](/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/shot_07_v3_latejoin_alliance_and_score.png)

---

## 五、线上生效状态说明

- **Cloudflare Workers / 前端**：已推送至 `main @ 24ec729` 并通过全部 CI，自动构建部署后**沙盒模式修复、5 人直达入口、终局自动跳转结算页**会立即在线上生效。
- **线上 Supabase 数据库（`TheChristmasPact`）**：目前**仍停留在旧版 `20261217000600_scored_practice_parity`（`v2.7`）**，尚未执行 [20261222000100_v31_hybrid.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261222000100_v31_hybrid.sql)。待你确认后即可一键应用至线上库，届时 V3.1 的晚到补入场、`雪花` 身份卡、`Lock-5m` 验证台延迟开放与新情报引擎即全面上线。
