import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { sandboxAction } from '../sandbox.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const code = 'a'.repeat(64);
const inventory = [{ id: 'I-001', text: '测试情报', truth: true }];
let room, now = 0;

try {
  async function tab(viewport) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(8000);
    await page.route('http://localhost/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/')) {
        const body = route.request().postDataJSON();
        const host = url.pathname === '/api/admin/practice' ? 'fixture-host' : null;
        if (host) body.op = body.op.slice(5);
        const result = sandboxAction(room, body, now, host, inventory);
        room = result.room;
        await route.fulfill({ json: { ...result.data, ...(body.op === 'create' ? { room: code } : {}) } });
      } else if (url.pathname === '/fixture.html') {
        await route.fulfill({ contentType: 'text/html', body: '<link rel="stylesheet" href="/practice.css"><script type="module">import {openSandbox} from "/sandbox-ui.js"; openSandbox({});</script>' });
      } else {
        await route.fulfill({ path: 'public' + url.pathname, body: await readFile('public' + url.pathname) });
      }
    });
    return page;
  }
  const host = await tab({ width: 1024, height: 768 });
  await host.goto('http://localhost/fixture.html');
  await host.getByRole('button', { name: '创建测试房间' }).click();
  const link = await host.getByRole('link', { name: '打开玩家加入链接' }).getAttribute('href');
  assert.match(link, /sandbox.html#room=/);
  await host.locator('canvas').waitFor();
  const guests = await Promise.all([tab({ width: 375, height: 812 }), tab({ width: 390, height: 844 })]);
  for (const page of guests) {
    await page.goto(link);
    await page.getByRole('button', { name: '加入测试房间' }).click();
  }
  const first = guests[0];
  await first.getByRole('button', { name: '试玩扑克牌记忆', exact: true }).click();
  await first.getByText(/准备开始/).waitFor();
  now = room.players[0].round.flip;
  const position = String(room.players[0].round.solution + 1);
  await first.getByRole('button', { name: position, exact: true }).click();
  await first.getByRole('button', { name: '确认提交', exact: true }).click();
  await first.getByText('挑战成功', { exact: true }).waitFor();
  await first.getByText('测试积分 0', { exact: true }).waitFor();
  assert.equal(room.stock.length, 1);
  assert.equal(room.earned.length, 0);
  await host.getByText(/2\/5 人/).waitFor();
  await host.getByRole('button', { name: '共同图案' }).click();
  await host.getByText(/共同图案 · 准备开始/).waitFor();
  now += 3000;
  const shared = room.round.solution;
  for (const page of guests) {
    await page.getByRole('button', {name: shared, exact: true}).click();
    await page.getByRole('button', {name: '确认提交', exact: true}).click();
  }
  for (const page of guests) await page.getByText('I-001 · 测试情报').waitFor();
  await guests[0].reload();
  await guests[0].getByText('I-001 · 测试情报').waitFor();
  await host.getByText('删除测试房间', {exact: true}).click();
  await host.getByRole('button', { name: '确认删除测试房间' }).click();
  await guests[1].getByText('测试房间已删除或过期。').waitFor();
  assert.equal(room, null);
  console.log('Host and separate phones: invite, shared challenge, clue award, reconnect and delete passed');
} finally {
  await browser.close();
}
