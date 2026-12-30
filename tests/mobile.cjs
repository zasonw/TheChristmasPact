const { chromium } = require('playwright'),
  { PGlite } = require('@electric-sql/pglite'),
  fs = require('fs');
(async () => {
  const headers = Object.fromEntries(
    fs
      .readFileSync('public/_headers', 'utf8')
      .trim()
      .split('\n')
      .slice(1)
      .map((line) => {
        const i = line.indexOf(':');
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
      }),
  );
  const db = new PGlite();
  const sql = async (q, ...args) => (await db.query(q, args)).rows[0]?.v;
  await db.exec(`create role anon; create role authenticated;create schema auth;create table auth.users(id uuid primary key);
insert into auth.users values(gen_random_uuid());create function auth.uid() returns uuid language sql as 'select id from auth.users';`);
  for (const f of fs.readdirSync('supabase/migrations').sort())
    if (!f.includes('trial_clock'))
      await db.exec(fs.readFileSync('supabase/migrations/' + f, 'utf8'));
  await db.exec('insert into pact_admin.moderators select id from auth.users');
  const id = await sql(
    "insert into pact_admin.sessions(title) values ('trial') returning id v",
  );
  await sql("select pact_moderator_roster($1,'resize',3) v", id);
  const users = await sql("select pact_trial_admin($1,'setup') v", id);
  await db.exec(
    "update pact_admin.sessions set started_at=now()-interval '6 minutes'",
  );
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM,
  });
  try {
    let dropped = false;
    async function phone(i) {
      let page = await browser.newPage({
        viewport: { width: 375, height: 812 },
      });
      page.on('pageerror', console.error);
      page.setDefaultTimeout(20000);
      await page.route('**/*', async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.host === 'localhost')
          return route.fulfill({ path: 'public' + url.pathname, headers });
        let { ticket, key_id, station_key, op, data } =
          req.postDataJSON() || {};
        if (i === 0 && op === 'answer' && data.answer === '7249' && !dropped) {
          dropped = true;
          return route.abort();
        }
        const v = station_key
          ? await sql(
              'select pact_station($1,$2,$3) v',
              station_key,
              op,
              JSON.stringify(data),
            )
          : ticket
            ? await sql('select pact_enter($1) v', ticket)
            : await sql(
                'select pact_play($1,$2,$3) v',
                key_id,
                op,
                JSON.stringify(data),
              );
        await route.fulfill({
          json: v,
          headers: { 'access-control-allow-origin': '*' },
        });
      });
      if (i === 'station') {
        const token = await sql('select pact_start_station($1) v', id);
        await page.addInitScript(
          (value) => sessionStorage.setItem('verificationStation', value),
          token,
        );
        await page.goto('http://localhost/station.html');
        return page;
      }
      await page.goto('http://localhost/index.html#' + users[i].code);
      if (i === 0) await page.locator('#ticket').press('Enter');
      else await page.click('#enter');
      await page.getByText('主页', { exact: true }).waitFor();

      return page;
    }
    if (process.env.SHARED_CLUE_TEST) {
      await db.exec(`insert into pact_admin.stations(sid,managed) select id,true from pact_admin.sessions;
        update pact_admin.intel set owners=array[1,2] where num=5;
        insert into pact_admin.rounds(sid,team,members,leader,kind,demo,state,item)
        select id,gen_random_uuid(),array[1,2],1,'split',false,'won',5 from pact_admin.sessions;`);
      const third = await phone(2);
      const click = (text) => third.getByText(text, { exact: true }).click();
      await click('情报');
      const input = third.getByPlaceholder('I-003 或 003');
      await input.fill('I-006');
      await click('查询编号');
      await third.getByText('这个编号目前无法验证').waitFor();
      await input.fill('I-005');
      await click('查询编号');
      await third.getByText('I-005 转述情报').waitFor();
      await click('前往验证台 · 获取配对码');
      await third.getByText(/^配对码 [0-9]{8}$/).waitFor();
      if (await sql('select count(*)::int v from pact_admin.debits'))
        throw Error('early debit');
      console.log('Shared clue lookup and pairing PASS');
      return;
    }
    const [page, b, c] = await Promise.all([0, 1, 2].map(phone));
    const click = (page, text) => page.getByText(text, { exact: true }).click();
    await click(page, '联盟');
    await page.locator('#game input').fill('P02');
    await click(page, '发送邀请');
    await click(b, '联盟');
    await click(b, '接受');
    await page.getByText(/分裂密码 · 30/).click();
    await click(page, '试玩示范');
    await click(b, '加入示范');
    await page.getByText('第 1 格是 7').waitFor();
    await b.getByText('第 4 格是 9').waitFor();
    if (await c.getByText(/第 1 格/).count())
      throw Error('private fragment leaked');
    async function enter(digits) {
      for (const [i, v] of [...digits].entries())
        await page.locator('.digits input').nth(i).fill(v);
      await click(page, '提交密码');
      await page.getByText('联盟挑战成功').waitFor();
      await b.getByText('联盟挑战成功').waitFor();
    }
    await enter('7249');
    if (!dropped) throw Error('retry not exercised');
    await click(page, '正式开始');
    await click(page, '继续准备');
    await click(page, '确认准备');
    await click(b, '确认准备');
    await page.locator('.digits').waitFor();
    await b.locator('#task h2').first().waitFor();
    const hints = [
      ...(await page.locator('#task h2').allTextContents()),
      ...(await b.locator('#task h2').allTextContents()),
    ];
    // A wrong password ends the round for both players without consuming intel.
    const wrong = hints
      .map((t) => String((Number(t.slice(-1)) + 1) % 10))
      .join('');
    for (const [i, v] of [...wrong].entries())
      await page.locator('.digits input').nth(i).fill(v);
    await click(page, '提交密码');
    for (const tab of [page, b]) {
      await tab.getByText('密码不符').waitFor();
      await click(tab, '返回联盟');
    }
    const monitor = await sql("select pact_trial_admin($1,'monitor') v", id);
    if (monitor.held || monitor.issued !== 3 || monitor.cost)
      throw Error('failed round changed inventory or ledger');
    await page.getByText(/分裂密码 · 30/).click();
    await click(page, '跳过示范，准备正式挑战');
    await click(page, '继续准备');
    for (const tab of [page, b]) await click(tab, '确认准备');
    await page.locator('.digits').waitFor();
    await page.evaluate(() => new Promise(resolve => {
      addEventListener('popstate', resolve, { once: true });
      history.back();
    }));
    await page.locator('.digits').waitFor();
    if (await page.locator('dialog[open]').count()) throw Error('Back opened the leave dialog');
    await click(page, '退出本轮');
    await page.getByText('这会结束全队的本轮挑战。').waitFor();
    await page.locator('dialog[open]').getByRole('button', { name: '返回' }).click();
    await page.locator('.digits').waitFor();

    await b.locator('#task h2').first().waitFor();
    hints.splice(
      0,
      hints.length,
      ...(await page.locator('#task h2').allTextContents()),
      ...(await b.locator('#task h2').allTextContents()),
    );
    await enter(
      hints
        .sort()
        .map((t) => t.slice(-1))
        .join(''),
    );
    await click(page, '查看我的情报');
    await click(b, '返回联盟');
    await click(c, '情报');
    if (await c.getByText(/新获得/).count())
      throw Error('private reward leaked');
    console.log('3 phones PASS');
    await page.getByText(/新获得/).click();
    await page.getByText(/Emoji找不同/).click();
    await page.getByText('试玩示范').first().click();
    await page.getByText('先记住这张图').waitFor();
    await page.reload();
    await page.getByText(/找出 3 处/).waitFor();
    for (let n of [2, 6, 10])
      await page
        .locator('.board button')
        .nth(n - 1)
        .click();
    await page.getByText('确认提交').click();
    await page.getByText(/验证成功/).waitFor();
    await click(page, '正式开始');
    await click(page, '开始验证（−1分）');
    await page.getByText('先记住这张图').waitFor();
    await db.exec(
      "update pact_admin.rounds set began=now()-interval '11 seconds' where state='playing'",
    );
    await page.getByText(/找出 3 处/).waitFor();
    const marks = await sql(
      "select solution v from pact_admin.rounds where state='playing'",
    );
    for (const n of Array.from({ length: 12 }, (_, i) => i + 1)
      .filter((n) => !marks.includes(n))
      .slice(0, 3))
      await page
        .locator('.board button')
        .nth(n - 1)
        .click();
    await click(page, '确认提交');
    await page.getByText(/未通过，本轮已扣/).waitFor();
    if (await page.getByText(/仅你可见/).count())
      throw Error('truth shown on failure');
    await click(page, '返回情报');
    await page.getByText(/Emoji找不同 · 20/).click();
    await click(page, '跳过示范，确认费用');
    await click(page, '开始验证（−1分）');
    await page.getByText('先记住这张图').waitFor();
    const attempt = await sql(
      "select id v from pact_admin.rounds where team is null and not demo and state='playing'",
    );
    const replacement = await sql(
      "select pact_trial_admin($1,'rotate',1) v",
      id,
    );
    users[0] = replacement[0];
    await phoneReplacement();
    async function phoneReplacement() {
      await page.getByText(/凭证已失效/).waitFor();
      await page.goto('http://localhost/index.html#' + users[0].code);
      await page.reload();
      await page.click('#enter');
      await page.getByText(/先记住这张图|找出 3 处不同/).waitFor();
    }
    await db.exec(
      "update pact_admin.rounds set began=now()-interval '11 seconds' where state='playing'",
    );
    await page.getByText(/找出 3 处/).waitFor();
    for (const n of await sql(
      'select solution v from pact_admin.rounds where id=$1',
      attempt,
    ))
      await page
        .locator('.board button')
        .nth(n - 1)
        .click();
    await click(page, '确认提交');
    await page.getByText(/仅你可见/).waitFor();
    if ((await sql('select count(*)::int v from pact_admin.debits')) !== 2)
      throw Error('ledger mismatch');
    if (await b.getByText(/仅你可见/).count()) throw Error('truth leaked');

    const desk = await phone('station');
    await click(b, '情报');
    await b
      .getByText(/未经验证/)
      .first()
      .click();
    await b.getByLabel(/我的标记（仅存本机/).selectOption('存在矛盾');
    await b.getByText('我的标记 · 存在矛盾').waitFor();
    if (await page.getByText('我的标记 · 存在矛盾').count()) throw Error('private mark leaked');
    await b.getByText(/获取配对码/).click();
    const code = (
      await b.locator('h2').filter({ hasText: '配对码' }).innerText()
    ).split(' ')[1];
    await desk.locator('input').fill(code);
    await click(desk, '确认配对');
    await click(desk, '扑克牌记忆');
    await click(desk, '试玩示范 · 免费');
    await click(desk, '翻面练习');
    await desk.locator('.board button').nth(1).click();
    await desk.getByRole('button', { name: /确认提交/ }).click();
    await click(desk, '换个游戏');
    await click(desk, 'Emoji找不同');
    await click(desk, '试玩示范 · 免费');
    await click(desk, '查看第二幅图');
    await desk.locator('.hint').click();
    await desk.getByRole('button', { name: /确认提交/ }).click();
    await click(desk, '准备正式验证');
    if (await sql('select count(*)::int v from pact_admin.debits where n=2'))
      throw Error('charged for demo');
    await click(desk, '开始验证（−1分）');
    await desk.getByText('准备开始').waitFor();
    await b.getByText(/请在主持人的验证台完成挑战/).waitFor();
    await desk.click('#help');
    await db.exec(
      "update pact_admin.rounds set deadline=now()-interval '1 second' where state='playing'",
    );
    await desk.getByText('时间到，验证失败').waitFor();
    await b.getByText('时间到，验证失败').waitFor();
    if (await desk.locator('.board').count())
      throw Error('board remained active');
    if (
      (await sql('select count(*)::int v from pact_admin.debits where n=2')) !==
      1
    )
      throw Error('incorrect station charge');
    await click(desk, '结束 · 下一位');
    await desk.getByText('确认配对').waitFor();
    console.log('station timeout PASS');
    console.log(
      'mobile PASS, width',
      await page.evaluate(() => document.body.scrollWidth),
    );
  } finally {
    await browser.close();
    await db.close();
  }
})().catch((e) => {
  console.error(e.message.slice(-900));
  process.exit(1);
});
