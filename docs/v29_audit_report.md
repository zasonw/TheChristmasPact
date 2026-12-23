# 《圣诞密约 V2.9》仓库差异审查与 R01–R21 状态报告

- **审查对象**：`zasonw/TheChristmasPact`（`main` 分支，最新提交 `e239175`，2026-12-18）
- **对照基准**：[1-Christmas-Pact-V2.9-Full-Master-ZH.md](file:///home/antigravity/upload/1-Christmas-Pact-V2.9-Full-Master-ZH.md)
- **审查方式**：全量静态代码审查（Cloudflare Worker、Supabase 25 个 SQL 迁移、三端前端、PWA 资源、本地测试脚本）+ 本地无依赖单测运行（只读审查，未改动线上数据或生产分支）

> [!IMPORTANT]
> **总体结论**：`main` 分支已完成相当大比例的 V2.9 核心玩法落地（包括 20–40 人冻结名单、固定三颗星与成员对防刷、批量发放与基础保底、全部 6 款小游戏新规则、8 项独立计时、玩家首页四统计、PWA 主屏幕配置以及多人测试沙盒）。
> 但距离完整满足 V2.9 规格仍有 **5 项关键缺口/回退** 需要优先处理（见下节）。

---

## 一、优先关注的关键问题与回退（Top Findings）

> [!CAUTION]
> **1. Laptop 单人六款直测入口在最新提交回退丢失（High · Regression）**
> 提交 `e239175` 将 [moderator.js](file:///home/antigravity/zasonw/TheChristmasPact/public/moderator.js#L1) 与 [moderator.js](file:///home/antigravity/zasonw/TheChristmasPact/public/moderator.js#L945) 中「挑战测试中心」按钮从 `openPractice('admin', ...)` 改成了 `openSandbox(...)`。虽然 [worker.js](file:///home/antigravity/zasonw/TheChristmasPact/worker.js#L216-L234)、[practice.js](file:///home/antigravity/zasonw/TheChristmasPact/practice.js) 与 [practice-ui.js](file:///home/antigravity/zasonw/TheChristmasPact/public/practice-ui.js) 的单人 6 款直测逻辑仍然存在，但主持人目前在 Laptop 端已无法直接点击进入单人 6 款测试界面（无法免手机测试联盟游戏、无法直接测试 Emoji 难度与查看调试答案）。建议在「挑战测试中心」同时保留「单人直测（6款）」和「多人手机沙盒」两个入口。

> [!WARNING]
> **2. 秘密情报扩容至 100–240 条存在主键编号冲突与 48 条硬上限（Blocker）**
> - [deal](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000400_host_roster.sql#L23) 将专属初始情报写入同一张 `pact_admin.intel` 表并使用 `num = 100 + player_no`（即 `101..140`）。一旦秘密情报库按 V2.9 扩充至 `100–240` 条（`I-001`–`I-240`），`101..140` 将直接与专属初始情报主键冲突。
> - [apply_edition](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261216000100_round_settings.sql#L57-L67) 硬编码了 `H=40 / I=44 / J=48` 条上限；[control](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000500_common_symbol.sql#L493) 状态查询硬编码 `num <= 48`；[catalog.mjs](file:///home/antigravity/zasonw/TheChristmasPact/scripts/catalog.mjs#L24-L40) 仍校验旧版 `24` 卡、`8` 初始、`48` 秘密、`164/178/188` 总分。

> [!WARNING]
> **3. 动态人数奖池（262 分基准）与动态情报引擎尚未实施（Major Gap）**
> - [scores27](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261216000100_round_settings.sql#L69-L87) 仍直接读取 `event_content.data->'pools'` 的静态分值，未实现 `T = 262 × N / 20` 与 `P_i = T × weight_i / W` 动态缩放、无场次奖池冻结快照、无开场前 2 倍约束/资源均衡校验预览，且 `enrolled` 子查询未按 `pact29_roster` 过滤。
> - 动态情报引擎（结构化谓词评估、阈值随 `f=T/W` 缩放、25 条测试种子内置与按场次随机打乱、26–40 人扩充、初始防泄露检验与 50/50 假情报难度分布）均未在仓库实现；当前 [deal](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000400_host_roster.sql#L19-L20) 仅按 `player_no - 1` 固定顺序读取外部导入的 `starting29.clues`。

> [!NOTE]
> **4. 四处已确认的规则边界与行为偏差（Medium）**
> - **重置覆盖自定义时长**：[control](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000500_common_symbol.sql#L582) 在 `reset`/`cancelSession` 时硬编码将 `duration_minutes` 重置为 `35`，未保留主持人最近保存的 `60` 分钟配置（违反 11.5.1）。
> - **讲解时长不可独立配置**：多处迁移与 [moderator.js](file:///home/antigravity/zasonw/TheChristmasPact/public/moderator.js#L117) 硬编码讲解时长为 `5 minutes`（`300000ms`），不支持自定义或设为 `0` 分钟。
> - **全真保底可预测且无事前真情报预算预留**：[pact_play](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000600_scored_practice_parity.sql#L260-L272) 仅在 `remaining = 1`（固定第 3 次成功）时强制抽取全真批次，容易形成可预测的第三轮模式，且未事前预留各联盟的真情报预算，也未在 [pact29_remaining](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000200_alliance_rules.sql#L24-L36) 中处理故障撤销后的 `returned`。
> - **拆盟重结可绕过随机抽题**：`team_draws` 以 `(sid, team)` 为键，同一联盟成员退出重结获得新 `team` UUID 后可重新抽取挑战类型（11.6.5 D 要求禁止借取消/重连刷题型）。

---

## 二、模块差异对照表（当前 `main` vs V2.9 规格）

| 模块 | V2.9 规格要求 | 当前 `main` 实现与文件 | 状态与主要差异 |
|---|---|---|---|
| **场次人数与永久卡**（2.1–2.2） | 正式最低 20 人、最高 40 人；冻结名单；保留 P01–P24 原凭证，新增 P25–P40（最终各 10 张）；单卡启停 | [20261217000200_alliance_rules.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000200_alliance_rules.sql#L5-L22)、[20261217000400_host_roster.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000400_host_roster.sql#L13-L16)、`expandCards`、`formal` 启动检查、[moderator.js](file:///home/antigravity/zasonw/TheChristmasPact/public/moderator.js#L745-L792) | **大部分实现**。P25–P40 资源补足（5礼/4星/3糖/4卡）与 20–40 正式开场门槛已实现。缺：开场前资源失衡自动告警提示、迟到/停用与冻结名单边界细化。 |
| **联盟上限、固定三颗星与防刷**（3.1–3.4） | 20–29→3人、30–39→4人、40→5人；每合格成员组合固定 3 星；失败不扣星；成员对历史防刷；单次 2/3/4/5 人发 1/2/3/4 条 | [pact29_remaining](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000200_alliance_rules.sql#L24-L36)、[pact_play](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000600_scored_practice_parity.sql#L113-L119) | **基本实现**。成员集合排序键、成员对防刷、旧组恢复、失败不扣星、批量发放（`size-1`）已落地。小差异：主持规则弹窗仍显示旧 `starts`/`wins` 输入项；0 星可留盟结算的引导文案偏弱。 |
| **奖池设计与动态倍率**（4.1–4.5） | 262 分不规则基础权重（A–H）；`T=262×N/20` 动态倍率；30 人开放 I/J 候选；最低三资源独占人均 ≥ 最高双资源 × 2；开场冻结 | [scores27](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261216000100_round_settings.sql#L69-L87)、[catalog.mjs](file:///home/antigravity/zasonw/TheChristmasPact/scripts/catalog.mjs) | **未实施（沿用 V2.7）**。仍为静态 `event_content.pools`；无动态倍率、无冻结奖池快照、无 262 分与 2 倍约束校验、无主持人开场前奖池预览。 |
| **专属初始情报**（5–6） | 每人 1 条保证真实、不重复；新版 25 条种子（20–25 人），26–40 人待扩充；按场次种子打乱分配（不固定绑定 P 卡） | [deal](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000400_host_roster.sql#L1-L27) | **部分实现**。已支持从 `starting29.clues` 下发独立初始情报并校验 `basis`，但按 `player_no - 1` 顺序读取未打乱；25 条种子 JSON 与谓词校验未纳入工具链；26–40 人内容缺失。 |
| **秘密情报库存、50/50 与保底**（7） | 20–40 人对应 100–240 条；50% 真 / 50% 假；假情报难度 5/15/30；三次成功至少一整批全真且后台预留预算 | [apply_edition](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261216000100_round_settings.sql#L57-L67)、[pact_play](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000600_scored_practice_parity.sql#L260-L272) | **部分实现**。全真轮次保底已写，但固定在第 3 轮触发且无跨联盟真情报预算预留；库存与前端/后台查询卡在 40–48 条上限，且 101–140 编号与初始情报冲突。 |
| **动态情报引擎**（8） | 结构化谓词解析、阈值随 `f=T/W` 缩放、防泄露自动校验、主持人私密预览并冻结 | 无对应模块 | **未实施**。 |
| **六款小游戏规则与八项计时**（10.3、11.5.3、11.6.4–11.6.5） | 分裂密码（全员提交/前导 0/2–5 人）、默契排列（4 图案）、礼物接力、**共同图案（5 Emoji/唯一交集/15s）**、**Emoji 找不同（3×3/单格变/随机难度/15+10s）**、**扑克牌记忆（8 张/10+10s）**；八项独立计时 + 3 秒准备 | [prepare](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000600_scored_practice_parity.sql#L3-L86)、[pact_play](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000600_scored_practice_parity.sql#L288-L326)、[practice.js](file:///home/antigravity/zasonw/TheChristmasPact/practice.js) | **已实现并有测试覆盖**。正式局与测试沙盒的 6 款游戏规则与 8 项计时（局中修改下一轮生效）完全对齐。细微说明：`common` 干扰项目前为严格两两不交（满足唯一交集 = 1，比允许局部重叠更保守）；`spot` 相似对共 3 组（`⭐/🌟`、`🎁/📦`、`🍎/🍏`）。 |
| **正式联盟随机分配与锁定**（11.6.5 D） | 服务端从已启用适配池随机抽题；玩家不可自选或通过刷新/取消重抽 | [pact_play](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000600_scored_practice_parity.sql#L123-L127)、[snapshot_time](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261216000100_round_settings.sql#L31-L41)、[game.js](file:///home/antigravity/zasonw/TheChristmasPact/public/game.js#L766-L781) | **基本实现**。礼盒随机抽题并锁定在 `team_draws`，等待中退出不重抽，正式开打后释放供下次重抽。小漏洞：拆盟重结更换 `team` UUID 可重置 `team_draws`。 |
| **个人验证与 A/B 台站**（9.6、10.1） | 8 位配对码、免费配对、正式扣 1 分/成功 +2 分（净 +1）、结果仅本人手机可见、iPad 不显示真假、5 秒自动清场、两台互不干扰 | [station_worker_action](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261216000300_challenges.sql#L498-L560)、[station.js](file:///home/antigravity/zasonw/TheChristmasPact/public/station.js)、[game.js](file:///home/antigravity/zasonw/TheChristmasPact/public/game.js#L918-L952) | **基本实现**。核心配对、盲选礼盒、示范/正式区分、5 秒自动清场、隐私隔离均已完备。差异：数据库默认 `checks` 仍为 `3`（虽可由后台改为 `5`）；手机配对视图嵌在情报页详情而非独立专注页面；**可选排队系统（9.6.1 / R08）未实施**。 |
| **手机端 UI/UX**（9.1–9.5、9.7） | 顶部固定时钟、专属情报独立入口、2×2 四统计、三颗星联盟卡、验证净分与次数、卡片式情报档案（未读/真假分离+筛选+编号查询）、底部 3 导航、游戏内公开规则入口 | [game.js](file:///home/antigravity/zasonw/TheChristmasPact/public/game.js)、[styles.css](file:///home/antigravity/zasonw/TheChristmasPact/public/styles.css) | **大部分实现**。四统计、专属折叠入口、三导航、情报双状态与四筛选均已上线。缺口：① 缺少全局「公开游戏规则」随时打开弹窗（0.1 要求）；② 玩家端不显示私人愿望（受 [20261215160000_admin_only_wishes.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261215160000_admin_only_wishes.sql) 移除影响，需与 0.1 对齐确认）；③ 首页仍平铺 `s.history` 列表（9.3 建议移入详情）。 |
| **添加到主屏幕 / PWA**（9.8、U02） | Manifest、180/192/512 图标、无凭证 `start_url`、iOS/Android 自愿安装引导、不打断挑战、原凭证安全恢复、实机验证截图 | [pact.webmanifest](file:///home/antigravity/zasonw/TheChristmasPact/public/pact.webmanifest)、[install.js](file:///home/antigravity/zasonw/TheChristmasPact/public/install.js)、[index.html](file:///home/antigravity/zasonw/TheChristmasPact/public/index.html) | **代码已实现，缺实机验收**。Manifest、三尺寸图标、standalone 检测、iOS/Android 分流文案及 `稍后` 记住均已实现且无凭证泄露；未配置 Service Worker（属可选，但需实机核对 Android `beforeinstallprompt` 触发）；缺 U02 实机安装与恢复测试报告/截图。 |
| **主持人 17 项权限与时间控制**（11.4–11.5） | 保留全部 17 项权限 + 自定义全场时长 + 独立讲解时间 + 赛后导出 | [control](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000500_common_symbol.sql#L461-L630)、[moderator.js](file:///home/antigravity/zasonw/TheChristmasPact/public/moderator.js) | **17 项权限已全部实现**。新增的自由输入时长（10–180 分）已实现。缺口：① `reset` 重置时长回 35 分钟的 Bug；② 讲解时长固定 5 分钟不可配置；③ 缺少赛后成绩导出按钮（CSV/JSON）。 |
| **挑战测试中心与测试数据管理**（11.6–11.7） | Laptop 直测 6 款（单人模拟 2–5 人/自动队友/免费与计时/答案调试）；iPad A/B 直测 2 款；测试可关联场次并单条删除或一键清除 | [practice.js](file:///home/antigravity/zasonw/TheChristmasPact/practice.js)、[practice-ui.js](file:///home/antigravity/zasonw/TheChristmasPact/public/practice-ui.js)、[sandbox.js](file:///home/antigravity/zasonw/TheChristmasPact/sandbox.js)、[sandbox-ui.js](file:///home/antigravity/zasonw/TheChristmasPact/public/sandbox-ui.js) | **部分实现 + 有回退**。iPad A/B 直测 2 款可用；多人手机测试沙盒（支持联盟+验证+删房间）已实现；**但 Laptop 单人 6 款直测入口被 `e239175` 覆盖断开**；未实现「自动队友」；测试记录存储在 Cloudflare DO 内存而非关联场次的可逐条删除数据库账本。 |

---

## 三、R01–R21 逐行状态反馈表（按第 14 节交付要求）

| ID | 规格要求简述 | 当前状态 | 原因、相关文件与实测证据 |
|---|---|---|---|
| **R01** | 独立个人验证小游戏测试；六款挑战直接试玩（不开正式场、不配对、不扣分） | **部分实现（存在回退）** | iPad 端验证台可在开场前/空闲时直接测试 2 款验证游戏（[station.js](file:///home/antigravity/zasonw/TheChristmasPact/public/station.js#L74) + [practice-ui.js](file:///home/antigravity/zasonw/TheChristmasPact/public/practice-ui.js)，`tests/practice.mjs` 已通过）。但 Laptop 主持人在 [moderator.js](file:///home/antigravity/zasonw/TheChristmasPact/public/moderator.js#L945) 被提交 `e239175` 改为打开多人沙盒 `openSandbox`，失去单人直测 6 款游戏的 UI 入口。 |
| **R02** | 单人模拟多人、手动切换或自动队友、免费练习、正式计时及答案调试 | **部分实现** | [practice-ui.js](file:///home/antigravity/zasonw/TheChristmasPact/public/practice-ui.js#L84-L184) 已实现单人模拟 2–5 人手动切换、免费/计时、自定义秒数、Emoji 难度选择与结果答案展示（`tests/practice.mjs` PASS）。**缺**：自动队友模式、Laptop UI 入口重新接回。 |
| **R03** | 测试轮与当前场次关联、单条删除、一键清除（可撤销账本） | **部分实现** | 当前测试数据存于 Cloudflare Durable Object（[worker.js](file:///home/antigravity/zasonw/TheChristmasPact/worker.js#L6-L44)），支持单机练习「清除上次测试」与多人沙盒「确认删除测试房间」（`tests/sandbox.mjs` PASS），与正式账本完全隔离；但**未实现与 Supabase 场次关联的持久化测试记录及单条删除**。 |
| **R04** | 八项计时、局中调整下一轮生效、加减时、暂停继续 | **已实现 / 已测试** | [20261217000500_common_symbol.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000500_common_symbol.sql#L1-L2)、`snapshot_time`、暂停/继续/调时均已实现并在 `tests/v27.mjs` 覆盖。*附带 Bug*：`reset` 重置会把全场时长覆盖回 35 分钟，且讲解时长未开放独立配置。 |
| **R05** | 取消卡住挑战、返还次数、加扣分、清场、解散联盟、取消未开始场次、审计记录（旧 17 项全部保留） | **已实现 / 已测试** | 全部 17 项权限均在 [control](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000500_common_symbol.sql#L461-L630) 与 [moderator.js](file:///home/antigravity/zasonw/TheChristmasPact/public/moderator.js) 中完整保留并记入 `host_events`，`tests/v27.mjs` 有对应回归测试。 |
| **R06** | 全员提交完整分裂密码、15s 默契排列、3×3 Emoji 单格变化且难度随机、8 张目标牌记忆 | **已实现 / 已测试** | 正式局 SQL ([20261217000600_scored_practice_parity.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000600_scored_practice_parity.sql)) 与测试引擎 ([practice.js](file:///home/antigravity/zasonw/TheChristmasPact/practice.js)) 完全对齐；本地运行 `node tests/practice.mjs` 100% 通过。 |
| **R07** | 礼物接力、扩充分裂密码、个人验证盲选、联盟随机分配及 3 秒准备 | **已实现 / 已测试** | 礼物接力（25s）、扩充分裂密码开关（`extended`）、个人验证双礼盒盲选（`gifts`）、联盟礼盒随机分配（`team_draws`）与 3 秒同步准备均已实现。*小边界*：拆盟重结会换 `team` UUID，可重置未开打的 `team_draws`。 |
| **R08** | 玩家先练习、排队人数、加入/退出排队、叫号、5 秒清场、跳过未到场 | **部分实现（大部分未实施）** | 仅 iPad 验证结束后 5 秒自动清场已实现（[station.js](file:///home/antigravity/zasonw/TheChristmasPact/public/station.js#L261-L263)）。玩家独立练习、排队人数、加入/退出队列、叫号与跳过未到场均**未实施**（规格标记为可选测试功能）。 |
| **R09** | 个人验证 3 次→5 次、两台 iPad 容量、可选审批、积分权重 | **部分实现 / 待定** | 后台规则界面已支持配置 `checks`（1–99），但数据库默认仍为 `3`（[20261213160000_playtest.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261213160000_playtest.sql#L2)），而非 V2.9 测试默认 `5`；可选审批与权重平衡仍待定。 |
| **R10** | I/J 两种资源组合及按当前奖池重新生成 100–240 条秘密情报库 | **未实施（仅保留 V2.7 旧版）** | `edition` 仍沿用 V2.7 的 `H=40 / I=44 / J=48` 静态上限，尚未按 262 分新奖池生成 100–240 条 50/50 秘密库，且受 `intel.num = 100 + player_no` 编号冲突阻塞。 |
| **R11** | 动态人数奖池倍率（262 分基准，冻结后不变） | **未实施** | [scores27](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261216000100_round_settings.sql#L69-L87) 未引入人数缩放公式与场次奖池快照表。 |
| **R12** | 20–40 人永久卡、原 24 卡兼容、扩充专属情报与愿望 | **部分实现** | `expandCards` 支持在不改动 P01–P24 原凭证前提下追加 P25–P40 并按 5/4/3/4 补足资源（[20261217000400_host_roster.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000400_host_roster.sql#L13-L16)）。但 25 条新版种子尚未打包校验脚本，26–40 人专属情报模板仍**待设计**，且分配未按场次随机打乱。 |
| **R13** | 手机四统计、独立专属入口、情报档案与验证；iPad/Laptop 全面 UI 重构 | **部分实现** | 三端核心结构已重构：手机首页 2×2 四统计、专属情报入口、情报卡片与筛选、三导航；iPad 独立样式与验证流；Laptop 分栏工作台。**剩余缺口**：手机缺少全局公开规则弹窗、首页仍平铺历史记录、配对流程未拆成独立专注页、Laptop 缺少奖池预览与质量校验页。 |
| **R14** | 赛后导出、积分修正、紧急停用、迟到及断线 | **部分实现** | 积分修正（`score`）、单卡停用（`toggle`）、换机/断线恢复均已实现。**未实施**：赛后成绩导出（CSV/JSON）；迟到/紧急停用与 `pact29_roster`/`scores27` 边界需细化。 |
| **R15** | 旧挑战候选（共同记忆、数字接力等 7 款）仅入未来研究库 | **已符合（未实现，按规保留）** | 仓库未擅自开发未批准的 7 款旧候选，符合规范。 |
| **R16** | 旧四资源 K、精确数量组合 L–O 暂不采用 | **已符合（未实现）** | 现行四资源无奖池、无 K/L–O，符合规范。 |
| **R17** | 取代旧五颗星、旧个人 4 开始/3 成功、60/40、旧 25 条草案 | **部分实现** | 正式场（`pact29_roster` 非空）已切换为固定三颗星与成员历史，忽略旧个人 4/3 上限；但主持规则弹窗和试玩分支仍保留 `starts`/`wins` 输入，且情报库未升级至新 25 条 + 50/50 秘密库。 |
| **R18** | 禁止额外凝聚奖励、情报等级、信用评分、实时公开奖池/预计分等 | **已符合** | 玩家端未泄露任何奖池分值、预计分、其他联盟详情或信用分，符合规范。 |
| **R19** | 新增第四款联盟游戏「共同图案」（2–5 人、5 图案、唯一交集、15s、全员正确） | **已实现 / 已测试** | 已在 [20261217000500_common_symbol.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000500_common_symbol.sql)、[game.js](file:///home/antigravity/zasonw/TheChristmasPact/public/game.js#L587-L605) 与 [practice.js](file:///home/antigravity/zasonw/TheChristmasPact/practice.js#L67-L72) 落地，单测与 `tests/v27.mjs` 均已验证 2–5 人全流程。 |
| **R20** | Emoji 随机难度 + 联盟正式题型服务端随机且重连不重抽 + 测试可自由选择 | **部分实现** | Emoji 随机难度与服务端锁定已实现；正式联盟挑战通过 `team_draws` 随机锁定且重连不变；但**因 R01 回退，Laptop 测试中心暂无法自由点选 6 款**，且联盟拆盟重结会生成新 `team` UUID 导致 `team_draws` 重置。 |
| **R21** | 玩家添加到主屏幕（PWA）快捷入口（U02） | **代码已实现 / 实机未验证** | [pact.webmanifest](file:///home/antigravity/zasonw/TheChristmasPact/public/pact.webmanifest)、180/192/512 PNG 图标、[install.js](file:///home/antigravity/zasonw/TheChristmasPact/public/install.js) 与 [index.html](file:///home/antigravity/zasonw/TheChristmasPact/public/index.html) 均已提交且无凭证泄露；但**尚未提供 iPhone Safari / Android Chrome 实机安装、恢复及跨容器测试证据与截图（U02 #5）**。 |

---

## 四、本地实测与自动化验收清单（N01–L01）现状

### 本地运行结果（本次审查直接执行）
- `node tests/practice.mjs` → **PASS**（6 款测试游戏、计时边界、Emoji 3×3 单格随机难度 300 次采样、8 张扑克牌、独立记录）
- `node tests/sandbox.mjs` → **PASS**（2–5 人沙盒、私有情报隔离、全真保底、个人验证净分、删除房间）
- `node tests/codes.mjs` → **PASS**
- **CI 注意**：[.github/workflows/v29-regression.yml](file:///home/antigravity/zasonw/TheChristmasPact/.github/workflows/v29-regression.yml) 仅在 `pull_request` 触发（最近一次通过为 PR #5 `fd4dcf9`），直接推送至 `main` 的 `59e4115` 与 `e239175` 未自动跑 CI，且工作流尚未把 `tests/sandbox.mjs` 与 `tests/sandbox-browser.mjs` 纳入检查。

### 规格 11.3 验收项（N01–L01）覆盖状态
- **已具备自动测试基础**：`N01`（20–40 正式门槛）、`N02`（旧卡兼容/停用/换卡）、`A01`–`A03`（三颗星/批量发放/失败不扣星）、`V01`（个人验证与净分）、`U01`（首页四统计）、`S01`（基础权限隔离与无答案泄露）。
- **缺口或未验证**：`P01`（262 分动态奖池与 2 倍校验 — **未实现**）、`I01`–`I04`（100–240 条 50/50 秘密库、初始防泄露检验、跨联盟真情报预算预留并发 — **未完整实现**）、`U02`（iOS/Android 实机 PWA 安装与恢复 — **未实测**）、`T01`（关联场次单条删除测试账本与重置保留时长 — **未完整实现**）、`L01`（20/30/40 人压力与模拟测试 — **未执行**）。

---

## 五、建议的下一步工作顺序

1. **优先修复高风险回退与小 Bug（改动小、见效快）**：
   - 恢复 Laptop「挑战测试中心」的 `openPractice('admin', ...)` 入口，与多人沙盒 `openSandbox` 并列；
   - 修复 `reset` 将自定义 `duration_minutes` 强行重置回 `35` 的 Bug；
   - 补齐可配置的独立讲解时长（支持 `0` 分钟）与赛后成绩 CSV 导出；
   - 手机端补上「公开游戏规则」随时打开弹窗，并明确私人愿望是否对玩家显示（与 `20261215160000_admin_only_wishes.sql` 决策对齐）。
2. **解开 V2.9 核心数据层阻塞（需先敲定第 12 节 P0 参数）**：
   - 拆分初始情报与秘密情报编号空间（消除 `101..140` 冲突），解除 `48` 条硬编码上限；
   - 落地 262 分基础权重 + `T = 262 × N / 20` 动态奖池快照与开场前校验预览；
   - 落地动态情报引擎（谓词校验、初始防泄露检查、100–240 条 50/50 库）与跨联盟随机保底预留算法。
3. **补全测试与实机验收**：
   - 将 `tests/sandbox.mjs`、`tests/sandbox-browser.mjs` 及新规则测试纳入 CI；
   - 执行 20/30/40 人模拟压测（`L01`）与 iOS Safari / Android Chrome 实机 PWA 验收（`U02`）。
