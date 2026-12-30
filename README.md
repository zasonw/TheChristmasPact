# 圣诞密约 · The Christmas Pact · V3.3

<img src="docs/pact-emblem.jpg" width="88" alt="圣诞密约徽章">

《圣诞密约》是一款用手机玩的现场推理游戏。你会拿到一种身份和一条真实情报。你要和伙伴一起赢取更多线索，判断哪些消息可信，在倒计时结束前选好联盟。**大家合作找线索，最后按个人总分决胜。**

## 第一次玩？先走一轮

1. **入场**　用手机扫描自己的二维码，或输入六位入场码。在「主页」记住 P 编号，看看你是 🎁 礼物、❄️ 雪花、🍬 糖果还是 💌 贺卡。找伙伴时只报 P 编号，入场码自己保管。
2. **结盟**　找一位身份不同的玩家。在「联盟」输入对方的 P 编号并发送邀请，请对方接受。开场的专属情报一定是真的，你可以自己决定透露多少。
3. **一起挑战**　打开礼盒，等全员准备好。每组成员有三颗星，赢一次用一颗，输掉不扣星也不扣分。两人赢得一条秘密情报，三人赢得两条。挑战本身不加分。
4. **查证消息**　在「情报」选一条会影响你选队的消息，取八位配对码，到空闲的 A 或 B 台输入。成功后回自己手机看真假。失败只说明挑战没过，情报仍可能是真的。
5. **决定留队还是换队**　倒计时归零时，以当时的联盟为准。两种或三种不同身份可以匹配奖池。所有匹配同一组合的玩家共同平分，即使他们在不同联盟。

**举个例子**　假设 🎁 礼物 + ❄️ 雪花值 24 分。只有你和伙伴匹配时，每人得 12 分。另一支两人队也匹配时，四人各得 6 分。如果你验证成功一次、没有失败，也没有主持人调整，你最后得 7 分。实际奖池以本场为准，V3.1 已取消秘密愿望加分。

## 手册与开场材料

| 适合谁 | 打开哪份 | 使用提示 |
| --- | --- | --- |
| 第一次参加的玩家 | [开场速读卡 · 1 页 PDF](docs/player_briefing_v31.pdf) | 可现场照读。示例为 20 人场，其他场次请按实际人数说明组队上限。 |
| 想边玩边查的玩家 | [一页规则与六款小游戏](docs/player_manual_onepage.pdf) · [文字版](docs/player_manual_onepage.md) | 最多尝试 5 次，成功 3 次即止。 |
| 想看手机操作图解的玩家 | [完整玩家手册 · 12 页 PDF](docs/player_manual_v31.pdf) · [文字版](docs/player_manual_v31.md) | 含组队、交叉核对和验证操作。 |
| 主持人 | [完整主持人手册 · 32 页 PDF](docs/christmas_pact_v31_complete_master_guide.pdf) · [文字版](docs/christmas_pact_v31_complete_master_guide.md) | 含后台和奖池资料，仅供主持人。 |

> 发给玩家时，请单独分享玩家材料。仓库内还包含主持人资料和情报分析。

## 联盟情报共享

正式游戏时间分三段，每批奖励优先跨盟重发的概率依次为 20%、40%、60%。这是抽取偏好，实际比例取决于库存和持有人。优先选择全员未持有的情报，再选择至少一名成员未持有的情报。原持有人保留情报，已有编号不会重复入库，个人验证结果仍保密。若凑不齐整批奖励，该轮不会开始或扣星。

## 个人验证与计分

每人每场默认 **5 次**，A、B 台共用，每条情报限一次。配对和示范免费。正式开始消耗 1 次并扣 1 分，成功加 2 分（净 +1）并私下揭晓真假。失败或超时净 −1 分，次数不退。五次全败得 −5 分，无保底揭晓；成功 3 次即停止，三次全胜得 +3 分。主持人可在开场前设置 1–5 次。联盟三颗星独立计算。

打开自己的情报可查看提到同一组合的其他情报。选择个人标记后可在「我的标记」筛选。标记仅存本机，不会改变官方验证记录。

## 动态奖池

20、30、40 人场每盟上限分别为 3、4、5 人。人数预览显示分值范围。同样人数再次生成时，正式奖池的每个档位和各个 C15 安慰池都可变动，个别分值仍可能相同。正式开场前点「重新随机生成奖池与情报」，检查新分配及审计结果后再冻结。冻结后分值不变，匹配人数仍会影响人均份额。详见[计分与生成附录](docs/scoring_v32.md)。

部署须按顺序核对迁移至 `20261230040202_verification_and_recycling.sql`。新场次默认 5 次，主持人可在开场前调低。旧局的结算记录保留。

## 主持人操作

使用原始主持人私密链接进入后台。验证台 A、B 各用自己的长期链接，在不同设备上打开。请保存完整的原链接，网页会主动清除地址栏里的密钥。换设备前可在「验证台」解绑对应台号。

1. 若从旧版本升级，先核对并保留上一场结果，确认可以清场后再点「重置游戏」。
2. 首次在总览选择「初始化玩家卡」，下载私人打印稿，在本机打开并打印。请逐张测试扫码和六位码，妥善保管下载文件。遗失时只更换对应卡片。
3. 在场次设置核对时长和个人验证上限。开放入场，核对编号，按需填写私人备注。点击开始后有 5 分钟讲解。提前结束会锁定并保留本场结果。
4. 重置需再次确认。新场次关闭入场，沿用卡片和链接，验证尝试上限恢复为 5 次。旧设备必须重新扫码或输入六位码。不要用生产重置按钮测试。

部署时先按顺序核对 Supabase 迁移，确保私有活动资料已导入。Cloudflare Worker 使用同源 API 和独立设备 Cookie。请勿提交任何有效链接、私人打印稿或答案库。运行 node tests/reuse.mjs 测试换机、提前结束和重置。

## 多人测试沙盒

在主持人后台的「挑战测试中心」创建房间。两至五位测试玩家扫描房间二维码或打开加入链接，各自在手机上答题。正式场次无需开场。玩家加入即可独立试玩两款个人验证游戏，试玩不耗情报或积分。主持人可开启联盟挑战。每个房间复制一份已配置的情报库，联盟获胜后领取情报，玩家可在自己手机上用测试积分进行个人验证。

房间玩家编号只在房间内有效，不绑定永久卡。请只把加入链接发给测试人员，因为他们获得的测试情报来自当前配置。主持人可删除整个房间，房间也会在创建四小时后过期。测试库存、提交、积分与正式账本独立。

<details>
<summary>历史版本与维护说明（点击展开）</summary>


以下旧版操作说明仅供维护旧场次时参考。当前后台已取消邮箱登录，验证台无需每局重新签发。

### 圣诞密约 · Moderator & playtest

Deploy this repository to the existing Cloudflare Worker `thechristmaspact` with production branch `main`, repository root `/`, no build command, and deploy command `npx wrangler deploy`. The app serves static files and calls Supabase directly with the project's publishable key.

Apply the Supabase migrations in order. Check applied migration names before upgrading. In **Authentication → Users**, create the moderator account if needed. Then use the Supabase SQL Editor to grant access by its Auth user ID:

```sql
insert into pact_admin.moderators (user_id) values ('<moderator-auth-user-id>')
on conflict do nothing;
```

Only allowlisted users can view or operate sessions. The database stores the start timestamp once and derives the briefing, active, and locked phases from server time. A station refresh requires signing in again. The public repository contains the moderator interface and schema, with no live clue content.

### Player roster and scores

1. Open `/admin.html`, sign in as the moderator, and open or create a session.
2. Enter the number of players (1–200) and save. Share each numbered player's individual score link with that player.
3. Enter a player's new point total and save. Their page refreshes every five seconds while open. Scores can be negative and support two decimal places.

Reducing the count disables links above the new count. Increasing it restores those slots with their original links and scores. The server freezes roster and score changes at minute 35 or immediately after the host confirms an early finish, and players can still read their final saved totals.

Each player link is a private read-only credential. It reveals the session title, player number, and that player's manually entered total.

### 游戏试玩

先在独立测试项目检查迁移历史。2026-12-13 核对时，现有项目的前两项分别登记为
`20261213151545` 和 `20261213152330`，名称包含仓库文件名。请按名称和实际表结构核对，避免重复建表。
已有两项基础迁移时，只需依次应用 `20261213160000_playtest.sql` 和 `20261213160100_trial_clock.sql`。
第二项需要支持秒级调度的 pg_cron。检查 cron.job 中的 pact-trial-expiry 及 cron.job_run_details。
在测试副本的 public/supabase.js 填写测试项目 URL 和 publishable key，确认连接目标后再试玩。不要将 service role key 放在前端。

1. 主持人建立新场次，保存至少三人，点「分配测试身份」。此后可在身份管理追加玩家，不能缩减人数。普通积分场跳过本步骤。
2. 私下向每人发放各自的游戏链接。链接片段是一次性入场码，兑换后本浏览器保存凭证。退出本机会清除凭证，换机或遗失时需主持人撤销重发。避免共用浏览器。积分链接独立。
3. 开场后 05:00 至 35:00 可操作。1 号邀请 2 号，2 号确认，3 号检查无法查看队友信息。每款先示范、重玩，再跳过示范进入正式局。核对示范不产生扣款、次数和奖励。
4. 分裂密码由发起人提交。核对两人同获一个编号，3 号没有该情报。1 号验证后仅本人可重看真假。测试断网、换盟、超时和临近锁定，关闭主持人页面检查后台收尾。主持人点「查看入场码与扣分」刷新统计。平均用时包括失败、放弃和超时，排除示范及未结束局。
5. 三台手机分别记录等待、成功率、掉线恢复和扣分接受度。观察目标为联盟 70–80%，个人 40–60%。真实场地需测试并发与网络延迟。

默认每人联盟最多开始 4 次、成功 3 次，个人验证默认最多 5 次。准备期间占用参与者，可放弃。联盟成员变化取消该轮。
找不同按格判定。牌题使用两类简单牌组，正式试玩前需扩充题库。测试资源、愿望与随机真假仅用于验证交互。
手动积分保持独立。自动结算、排名、迟到分配、主持人审批和正式情报内容尚未接入。

### 主持人身份管理

玩家编号以 P01 至 P200 显示，仅用于识别与邀请。绑定姓名仅供主持人查阅，入场仍需私下发送独立链接。

在已有试玩和时钟迁移之后应用 `20261214010000_player_directory.sql`，然后发布静态文件。旧会话的编号与积分链接保持不变。旧版玩家页面需要刷新才能显示后来追加玩家的初始情报。

1. 打开主持人后台，分配试玩身份后进入「身份管理」。用便于区分的昵称登记玩家，填写角色，选择资源和编号。昵称在本项目内唯一，仅主持人可见。旧数据没有真实姓名，需要主持人首次核对持有人。
2. 下一场从「老玩家」选择档案，沿用角色和资源。新会话重新分发凭证、愿望和初始情报，不继承联盟、验证、挑战次数或扣分。同一人同一场只登记一次。
3. 已有人使用的编号只用于补登记实际持有人。绑定不会清空该编号的进度，也不会使已发链接失效。新人请选择「追加全新编号与身份」，随后点「查看入场码与扣分」取新链接。每场最多 200 人，35 分钟或提前结束后停止登记。同场换机重发原编号的入场码。
4. 用昵称或编号查找。点「查看愿望与情报」显示本人愿望及已发放的编号和内容，15 秒后收起。情报真假不在此处显示。所有获准的主持人共享本项目的档案，请勿投影私人资料。

### 操作与权限

- 开场前在「试玩设置」选游戏，设定个人与联盟次数、看题和作答时长。保存后核对预览。开场后服务器拒绝修改。分配身份后，手动总分只读。
- 手机下方可切换主页、联盟、情报。邀请有效 30 秒。已有联盟接纳新人时，候选人接受后另有 30 秒供全体原成员逐一表决。拒绝、撤回或原名单改变都会结束该请求。
- 联盟示范由发起者和首位加入者开始。其他成员可继续浏览。正式轮需全体准备，可撤回。开局时预留情报或写入扣分，随后同步倒数 3 秒。全场剩余时间放不下完整一轮时拒绝开局。
- 两人示范密码 7249，按奇偶位置分配。三人正式轮为六格，四人起每人一格。默契排列按图案身份比较，每人看到独立打乱、重连不变的卡片。礼物接力仍为候补。
- 主持人总览和进度随场次每 5 秒刷新。玩家连接标记表示过去 15 秒内收到过状态请求。入场链接与逐人明细需点「查看入场码与扣分」获取最新快照。监控不返回题面、答案或真假。
- 本分支在尚未部署的试玩迁移上继续开发。若临时测试库曾使用 03ff7bf 版，请用新的空白测试库从头验证，避免重复执行同名迁移。勿重置现场库。

### 本地回归

使用 Node.js 22+，在仓库根目录运行以下命令。测试使用内存 PostgreSQL 和模拟 Auth，不连接线上服务。
它直接调用清理函数，不安装 pg_cron，也不模拟多连接锁竞争。

```sh
npm install --no-save --package-lock=false @electric-sql/pglite@0.6.3
node tests/play.mjs
node tests/directory.mjs
node tests/codes.mjs
```

三端浏览器回归使用隔离的 Chromium 上下文及内存数据库。测试拦截页面请求，模拟一次提交中断、刷新、凭证重发和恢复。已安装 Chromium 时也可用 CHROMIUM 环境变量指定可执行文件路径。

```sh
npm install --no-save --package-lock=false @electric-sql/pglite@0.6.3 playwright
npx playwright install chromium
node tests/mobile.cjs
```

### 浏览器安全与发布检查

Cloudflare Workers 静态资源通过 `public/_headers` 设置内容安全策略、禁止页面被嵌入、关闭来源网址传递，并禁止浏览器猜测资源类型。切换 Supabase 项目时，同时更新 `public/supabase.js` 和 `public/_headers` 中的连接域名。

运行 `node tests/mobile.cjs`，确认三端在上述策略下可以完成密码答错后重试、共享情报、验证失败后再次扣分确认、重连和私人结果查看。发布时核对 main 提交对应的 Workers Builds 成功状态和 Version ID。

### 双设备个人验证台

在玩家目录迁移之后应用 `20261214120000_verification_station.sql`。请勿再应用旧分支中同名功能的 010000 版本。未开台时仍在玩家手机完成验证。

1. 主持人在单独的设备登录、分配试玩身份，等正在进行的手机验证结束后点「打开个人验证台」。此设备退出管理页面，同一场次再次开台会替换原设备。本场开启后持续使用验证台。
2. 玩家在自己手机选情报并获取两分钟有效的一次性配对码。到验证台输入八位码，核对 P 编号和情报编号，五分钟内选择游戏。示范免费，确认正式开始扣 1 分。
3. 验证台仅显示成败，真假回到玩家手机。点「结束 · 下一位」清场。帮助窗口不会暂停正式计时。

### 主持人提前结束

先应用 20261215130000_moderator_finish.sql，再发布前端。已开始的旧局沿用原截止时间。新局从「开始游戏」起计 35 分钟，包含 5 分钟讲解，最后两分钟提醒。讲解或游戏中可点「立即结束游戏」并确认。系统立即锁定本场并保留记录，未完成的联盟挑战没有奖励，已开始且未成功的正式验证按失败处理。结束后可建立下一场，不能恢复已结束的场次。

</details>
