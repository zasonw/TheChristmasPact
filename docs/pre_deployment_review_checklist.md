# 《圣诞密约》生产部署前审查清单（Pre-Deployment Review Checklist）

- **适用仓库**：`zasonw/TheChristmasPact`（审查基准 `main @ e239175`）
- **整理日期**：2026-12-22
- **状态**：待产品/主持人逐项勾稽确认。**本清单全部阻塞项签字通过前，不得合并部署或修改线上数据。**
- **依据报告**：
  - [v29_audit_report.md](file:///home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/v29_audit_report.md)（现状与 V2.9 差异审计）
  - [v3_intel_report.md](file:///home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/scratch/v3_intel_report.md)（V3.1 情报引擎与强攻击者模拟）
  - [v3_pool_report.md](file:///home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/scratch/v3_pool_report.md)（单调奖池、安慰池 C15、资源公平性与 `checks` 敏感性模拟）
  - [v29_vs_v3_decision.md](file:///home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/fbb2a20b-33e2-4423-a32c-84fd2cee882d/scratch/v29_vs_v3_decision.md)（Hybrid 决策矩阵与迁移蓝图）

---

## 1. 规则与参数拍板（D1–D8 必须签字）

> 勾选项 `[ ]` 需在开工迁移前明确选择；右侧为模拟验证后的默认建议值。

- [ ] **D1｜整体架构路线**：采用 **Hybrid V3.1 / V2.9 混合架构**（保留 V2.9 三颗星、6 款小游戏、8 项独立计时、17 项权限、PWA、双 iPad 验证台；用 V3.1 动态奖池与情报引擎替代尚未落地的静态 262 方案）。
- [ ] **D2｜死池与安慰奖变体**：选用 **`Variant C15`**（4/6 双资源 + 2/4 三资源活跃；无奖池的有效组合给基准均额 **15% 安慰池**、不触发愿望 `+2`）。
  - 量化依据：零联盟分暴毙率 `P0%` 从 `13.3%–21.1%` 降至 **`0.3%–0.4%`**；有/无情报收益比保留 **`1.51×–1.84×`**；双资源逆向夺冠率稳在 **`9.4%–18.1%`**（硬核场可选 `Variant A`；已淘汰 `Variant B`）。
- [ ] **D3｜诱饵架构与个人验证上限 `checks`**：选用 **`2x2-Entangled` 纠缠四世界诱饵** + 每人默认 **`checks = 1`**（或可选 **`1+1`**：开场 1 次，中场解锁第 2 次）。
  - 量化依据（30 人场、100% 词库、强攻击者）：`1-decoy` 在 `k=1` 即被 100% 破解；`2x2-Entangled` 下 `best_tri` 在 `k=0` 为 **`25.1%`**、`k=1` 锁死在 **`51.1%`**、`k=2` 协作验证升至 **`94.2%`**。
  - `checks` 对齐补测（`Variant C15`，320 局/档）：
    - `checks=3`：`WV% = 12.7%–14.1%`，`Top3 WV% = 13.0%–16.1%`，`2Win% = 7.8%–20.6%`，`I/U(T) = 1.63×–1.77×`，`P0% = 0.4%–0.7%`
    - `checks=1+1`：`WV% = 12.4%–13.5%`，`Top3 WV% = 13.0%–15.6%`，`2Win% = 10.0%–17.4%`，`I/U(T) = 1.58×–1.78×`，`P0% = 0.4%–0.5%`
    - `checks=1`：`WV% = 10.9%–11.9%`，`Top3 WV% = 11.0%–13.3%`，`2Win% = 13.8%–23.3%`，`I/U(T) = 1.51×–1.69×`，`P0% = 0.4%–0.5%`
- [ ] **D4｜秘密愿望可见性**：决定是否恢复玩家手机端可见私人「秘密愿望」及终局 `wish_points`（现行 [20261215160000_admin_only_wishes.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261215160000_admin_only_wishes.sql) 将其隐藏但后台仍计 `+2` 分，与规格 0.1 冲突）。**建议：恢复玩家端可折叠展示。**
- [ ] **D5｜隐藏三胜保底定义**：将 V3.0「3 胜至少 1 轮整批全真（`G1`）」改为 **`G2_clue_in_3`（3 胜累计至少 1 条为真）**。
  - 量化依据：批次纯度零验证泄露率从 **`78%–99%`** 降至 **`0.0%–0.8%`**（`2x2-Entangled` 下两盟汇集仅 `25.0%–25.3%`）。
- [ ] **D6｜正式场最低人数门槛**：维持正式场 **20–40 人**（`12–19` 人仅测试/彩排），或显式增加「小场正式模式（12–19 人）」开关。
- [ ] **D7｜Cloudflare Workers 套餐确认**：确认线上为 **Workers Paid（\$5/月，30s CPU）**；若仍用 Free（10ms CPU），须启用前端逐种子重试降级路径（单次请求只跑 1 个 seed）。
- [ ] **D8｜排期边界（R03 / R08）**：确认是否延后 **R08（iPad 排队叫号）** 与 **R03（测试记录迁入 Supabase 逐条删）**，本轮先保核心引擎、防泄露与现有 DO 测试沙盒。

---

## 2. 冻结推荐数值表（待拍板后写入 `v3/engine.js`）

- [ ] **世界采样约束**：从 **`(3,3,4,4)` 均衡世界（12,096 个，占 46.67%）** 中均匀抽样（可选收紧至 `24` 种补偿型结构 / `6,912` 世界；**禁止**只用 `(2,2,2,2)`，因其先验 `ap=33.3% > 30%`）。
- [ ] **单调闭式奖池公式**：
  - 双资源（线性）：`M_pair(N) = 1.12 + 0.030 × N`（基数 `16 / 12 / 13 / 11`）
  - 三资源（二次）：`M_triple(N) = 0.64 + 0.00160 × N²`（基数 `50 / 48 / 57 / 55`）
  - `29→30` 与 `39→40` 边界已验证平滑（人均总分仅微调 `-0.58` / `-0.42`）。
- [ ] **Tier-1 配额与审计门槛**：池相关轻线索 **`K_t1 = 8` 条**（零死池比较、零逻辑冗余，真世界与 MAP 双上限 **`best_tri <= 0.35 / alive_triples <= 0.30 / alive_pairs <= 0.30`**，`60/60` 一次通过）；第 `#9..#N` 位玩家发 **R1–R7 零泄露「场上资讯」**，UI 与池线索外观完全一致。
- [ ] **Tier-2 词库与库存（`2x2-Entangled`，846 唯一谓词 / 830 独立轴）**：

| 人数 `N` | 12 | 16 | 20 | 25 | 30 | 35 | 40 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 联盟上限 | 3 | 3 | 3 | 3 | 4 | 4 | 5 |
| 双资源金额（4 槽） | 24/18/19/16 | 26/19/21/18 | 28/21/22/19 | 30/22/24/21 | 32/24/26/22 | 35/26/28/24 | 37/28/30/26 |
| 三资源金额（取 2 槽） | 44/42/50/48 | 52/50/60/58 | 64/61/73/70 | 82/79/93/90 | 104/100/119/114 | 130/125/148/143 | 160/154/182/176 |
| **V3.1 推荐 Tier-2 库容** | **60** | **80** | **100** | **120** | **150** | **170** | **190** |

---

## 3. 现行 `main` 必修复缺陷清单（上线前必须合入）

- [ ] **恢复 Laptop 单人 6 款直测入口**：[public/moderator.js](file:///home/antigravity/zasonw/TheChristmasPact/public/moderator.js#L1) 与 `#L945` 并列恢复 `openPractice('admin', ...)` 与 `openSandbox`。
- [ ] **修复 `reset` 强改 35 分钟 Bug**：[20261217000500_common_symbol.sql](file:///home/antigravity/zasonw/TheChristmasPact/supabase/migrations/20261217000500_common_symbol.sql#L582) 保留自定义 `g.duration_minutes`。
- [ ] **开放独立讲解时长配置（0–30 分钟）**：新增 `sessions.briefing_minutes`，替换 `moderator.js#L117`、`20261217000600_scored_practice_parity.sql#L109` 与 `20261217000500_common_symbol.sql#L411` 的硬编码 `5 minutes`。
- [ ] **封堵退盟重结刷题型漏洞**：将 `team_draws` 主键从 `(sid, team)` 改为规范化成员集合 `(sid, members int[])`，同步更新 `snapshot_time()` 与 `control(op='dissolve')` 的清理条件。
- [ ] **补齐 `pact29_remaining` 故障撤销扣回**：确认技术故障 `returned` 记录不占用三颗星剩余次数。
- [ ] **补齐缺失玩家/主持 UI 项**：玩家端全局「公开规则」弹窗（不遮挡顶部倒数、不中断轮询）、主持端「导出赛后成绩（CSV / JSON）」。

---

## 4. 数据库迁移与契约检查（纯前向兼容）

- [ ] 写入 `event_content('3.0', '{"schema":"v3-dynamic"}'::jsonb)` 元数据占位行，避免 `sessions.content_version` 外键报错。
- [ ] 新增 `pact_admin.is_modern_version(v text)` 并替换全部 **18+ 处** `content_version = '2.7'` 硬编码判断。
- [ ] 新建私有表（启用 RLS 并 `revoke all from public, anon, authenticated`）：
  - [ ] `pact_admin.starting_clues`（Tier-1 独立表，彻底脱离 `intel.num = 100 + player_no` 碰撞）
  - [ ] `pact_admin.session_snapshots`（含 `roster_hash` 防名单漂移、`status = 'draft' | 'frozen'`）
  - [ ] `pact_admin.alliance_guarantees`（按规范化成员集合记录 `G2_clue_in_3` 状态与预留）
- [ ] `pact_admin.intel` 新增 `tier`、`fact_key`、`predicate`、`decoy_mask` 字段及局部唯一索引 `intel_v3_unique_fact`。
- [ ] `directory_play` / `pact_play_v27` 对 `'3.0'` 显式返回 `'initial': null` 与 `'startingClue'`，防止 `game.js` 把 `I-001`–`I-040` 误判为初始情报隐藏。
- [ ] 移除所有 `num <= 48` 硬编码（`apply_edition`、`control(op='status')`、`monitor` 统计、`moderator.js#L321` 的 `id > 100`）。
- [ ] 新增 `scores30(g)` 与统一路由 `session_scores(g)`，替换 `final_scores` 及 `control()` 内全部 3 处 `scores27` 直调。
- [ ] 保留旧 `'2.7'` 场次数据与回退路径完整可读、零破坏。

---

## 5. 安全、防泄露与权限门禁

- [ ] 确认任何机密字段（`pools`、`decoy_worlds`、`truth`、`fact_key`、`predicate`、`decoy_mask`、`category`、`leakage_audit`、`alliance_guarantees`）**绝不出现在**：玩家 API 响应、前端静态资源、Web App Manifest、Service Worker 缓存或公开仓库。
- [ ] 玩家直接请求管理接口（`/api/admin/*`）、指定 `gameType` / `difficulty` 或越权查询未发放情报 ID 均被服务端拒绝。
- [ ] 确认 `v3/engine.js` 仅在受 `__Host-pact-admin` 保护的 Worker 路由执行，**不占用** Supabase `pg_advisory_xact_lock`。
- [ ] `freeze_v3_session` 在同一事务校验 `status = 'draft'`、`leakage_audit.passed = true`、`roster_hash` 一致后才允许冻结开场。
- [ ] iPad 验证台不显示情报真假，A/B 两台清场与测试完全隔离互不干扰。

---

## 6. 测试、CI 与实机验收门禁

- [ ] 修复 GitHub Actions CI 触发条件（当前仅 `pull_request` 触发，补充 `push` 到 `main`）并将 `tests/sandbox.mjs` 纳入 CI。
- [ ] 通过全部自动化测试：`tests/practice.mjs`、`tests/sandbox.mjs`、`tests/codes.mjs`、新增 `tests/v3_engine.mjs`（均衡约束 / 零死池比较 / 唯一去重 / `2x2-Entangled` / `G2_clue_in_3` / 单调公式），以及依赖就绪后的 PGlite 迁移测试与 Playwright 三端回归。
- [ ] 完成 **U02 PWA 实机验收**：iPhone Safari 与 Android Chrome 实际添加到主屏幕、关闭/重开恢复原身份、断线重连恢复服务端状态、无凭证泄露（未实测平台必须标为未验证）。
- [ ] 完成 **三端分辨率验收**：Laptop `1280×720 / 1366×768`、iPad 横竖屏 `768×1024 / 1024×768 / 820×1180 / 1180×820`、手机 `320×568 / 375×812 / 390×844 / 430×932`。

---

## 7. 生产发布与现场开场演练（Go-Live Checklist）

- [ ] 备份生产 Supabase 数据库快照；确认回滚步骤（保留旧 `'2.7'` 逻辑与只增前向迁移，不执行破坏性 `DROP`）。
- [ ] 确认在单独的评审分支完成 PR 与审核，**未经用户授权不直接 `push`/`merge`/部署生产**。
- [ ] 正式活动前使用实际 `P01–P40` 卡表（核对资源均衡与二维码/六位码有效）跑通一次完整沙盒彩排：入场 → 生成并审核草稿 → 冻结开场 → 结盟 → 挑战发情报（含失败不扣星与旧组恢复）→ 双 iPad 验证 → 暂停/加减时 → 自动结算 → 导出 CSV。
- [ ] 活动前清除所有测试数据并确认不影响正式玩家卡、凭证与配置。
- [ ] 准备活动现场设备：1 台 Laptop（主持端，防误投影预览页）、2 台 iPad（A/B 验证台）、网络/热点备用与电源。
