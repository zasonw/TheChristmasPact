import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
export async function capture(status, play, desk) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
  });
  try {
    const errors = [];
    const end = new Date(Date.now() + 30000).toISOString();
    const admin = await status(),
      player = await play(1),
      tablet = await desk(1);
    player.round = {
      id: 'example',
      state: 'playing',
      kind: 'split',
      leader: 1,
      players: [1, 2],
      sent: [],
      length: 4,
      cells: [
        [1, '0'],
        [3, '4'],
      ],
      until: end,
    };
    tablet.round = {
      id: 'example',
      state: 'playing',
      kind: 'spot',
      watch: false,
      board: ['🎄','🎁','⭐','🔔','🍬','🦌','🧸','🧦','🎀'],
      until: end,
    };
    Object.assign(tablet, {
      idle: false,
      n: 1,
      item: 3,
      lane: 'A',
      sessionId: admin.id,
    });
    for (const [path, data, sizes, selector] of [
      [
        'admin',
        admin,
        [
          [1366, 768],
          [1280, 720],
          [1440, 900],
          [1536, 864],
          [1093, 614],
        ],
        '#view button',
      ],
      [
        'station',
        tablet,
        [
          [768, 1024],
          [820, 1180],
          [1024, 768],
          [1180, 820],
        ],
        '.board button',
      ],
      [
        'index',
        player,
        [
          [320, 568],
          [375, 812],
          [390, 844],
          [430, 932],
        ],
        '.secret',
      ],
    ]) {
      const p = await browser.newPage({ reducedMotion: 'reduce' });
      p.setDefaultTimeout(4000);
      p.on('pageerror', (e) => {
        errors.push(e.message);
        console.error(e.message);
      });
      await p.addInitScript(() => localStorage.setItem('pact', 'card-test'));
      await p.route('**/*', (route) => {
        const url = new URL(route.request().url());
        return url.pathname.startsWith('/api/')
          ? route.fulfill({ json: data })
          : route.fulfill({ path: 'public' + url.pathname });
      });
      await p.goto('https://localhost/' + path + '.html');
      await p.locator(selector).first().waitFor();
      for (const [width, height] of sizes) {
        await p.setViewportSize({ width, height });
        const shot = async (name) => {
          await p.waitForTimeout(60);
          await p.screenshot({
            path: process.env.SCREENSHOTS + '/' + name + '.png',
          });
          assert.ok(
            await p.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            name,
          );
        };
        if (path === 'admin') {
          for (let i = 0; i < 8; i++) {
            await p.locator('#tabs button').nth(i).click();
            await p.evaluate(() => scrollTo(0, 0));
            await shot('admin-' + width + '-' + i);
            if (width === 1366 && i === 3) {
              await p.locator('#view button').first().press('Enter');
              assert.equal(await p.locator('dialog input').count(), 8);
              await shot('timers');
              await p.keyboard.press('Escape');
              assert.ok(!(await p.locator('dialog').isVisible()));
            }
          }
        } else {
          await shot(path + '-' + width);
          if (path === 'station')
            assert.ok(
              await p.evaluate(() =>
                [...document.querySelectorAll('main button')].every(
                  (b) => b.getBoundingClientRect().bottom <= innerHeight,
                ),
              ),
              width + ' submit',
            );
        }
      }
      await p.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
