import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { practiceAction } from '../practice.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
});
try {
  const page = await browser.newPage({
    viewport: { width: 768, height: 1024 },
  });
  let record;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/station/status')
      return route.fulfill({ json: { lane: 'A', idle: true, waiting: true } });
    if (path === '/api/station/practice') {
      const result = practiceAction(
        record,
        route.request().postDataJSON(),
        Date.now(),
        'station',
      );
      record = result.record;
      return route.fulfill({ json: result.data });
    }
    return route.fulfill({ path: 'public' + path });
  });
  await page.goto('https://localhost/station.html');
  const click = (label) =>
    page.getByRole('button', { name: label, exact: true }).click();
  await click('测试小游戏');
  await click('扑克牌记忆');
  await click('免费练习');
  await page.locator('.practice-board button').nth(7).waitFor();
  assert.equal(await page.locator('.practice-board button').count(), 8);
  await page.setViewportSize({ width: 1024, height: 768 });
  await click('进入作答');
  const target = record.round.solution;
  await page.locator('.practice-board button').nth(target).click();
  await click('确认提交');
  await page.getByText('测试成功', { exact: true }).waitFor();
  await click('退出测试');
  await click('测试小游戏');
  await click('恢复上次测试');
  await page.getByText('测试成功', { exact: true }).waitFor();
  await click('返回选游戏');
  page.on('dialog', (d) => d.accept());
  await click('清除上次测试');
  await page.getByText('测试记录已清除', { exact: true }).waitFor();
  assert.equal(record, null);
  assert.deepEqual(errors, []);
  console.log(
    'Station before session start, portrait and landscape, resume and clear PASS',
  );
} finally {
  await browser.close();
}
