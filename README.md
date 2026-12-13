# 圣诞密约 · Moderator & playtest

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

Reducing the count disables links above the new count. Increasing it restores those slots with their original links and scores. The server freezes roster and score changes at minute 28, and players can still read their final saved totals.

Each player link is a private read-only credential. It reveals the session title, player number, and that player's manually entered total.

### 固定名单试玩

先在独立测试项目检查迁移历史。2026-12-13 核对时，现有项目的前两项分别登记为
`20261213151545` 和 `20261213152330`，名称包含仓库文件名。请按名称和实际表结构核对，避免重复建表。
已有两项基础迁移时，只需依次应用 `20261213160000_playtest.sql` 和 `20261213160100_trial_clock.sql`。
第二项需要支持秒级调度的 pg_cron。检查 cron.job 中的 pact-trial-expiry 及 cron.job_run_details。
在测试副本的 public/supabase.js 填写测试项目 URL 和 publishable key，确认连接目标后再试玩。不要将 service role key 放在前端。

1. 主持人建立新场次，保存至少三人，点「分配测试身份」。此时固定人数。普通积分场跳过本步骤。
2. 私下向每人发放各自的游戏链接。链接片段是一次性入场码，兑换后本浏览器保存凭证。退出本机会清除凭证，换机或遗失时需主持人撤销重发。避免共用浏览器。积分链接独立。
3. 开场后 05:00 至 28:00 可操作。1 号邀请 2 号，2 号确认，3 号检查无法查看队友信息。每款先示范、重玩，再跳过示范进入正式局。核对示范不产生扣款、次数和奖励。
4. 分裂密码由发起人提交。核对两人同获一个编号，3 号没有该情报。1 号验证后仅本人可重看真假。测试断网、换盟、超时和临近锁定，关闭主持人页面检查后台收尾。主持人点「查看入场码与扣分」刷新统计。平均用时包括失败、放弃和超时，排除示范及未结束局。
5. 三台手机分别记录等待、成功率、掉线恢复和扣分接受度。观察目标为联盟 70–80%，个人 40–60%。真实场地需测试并发与网络延迟。

每人联盟最多开始 4 次、成功 3 次，个人最多 3 次。准备期间占用参与者，可放弃。联盟成员变化取消该轮。
找不同按格判定。牌题使用两类简单牌组，正式试玩前需扩充题库。测试资源、愿望与随机真假仅用于验证交互。
手动积分保持独立。自动结算、排名、迟到分配、主持人审批和正式情报内容尚未接入。

### 本地回归

使用 Node.js 22+，在仓库根目录运行以下命令。测试使用内存 PostgreSQL 和模拟 Auth，不连接线上服务。
它直接调用清理函数，不安装 pg_cron，也不模拟多连接锁竞争。

```sh
npm install --no-save --package-lock=false @electric-sql/pglite@0.6.3
node tests/play.mjs
```
