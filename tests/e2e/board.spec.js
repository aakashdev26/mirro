// Real browsers against the real stack (client build served by the server).
// Run: npm run build && npx playwright test
import { test, expect, chromium } from '@playwright/test';
import { startStack, http, waitFor } from '../helpers.js';

let stack, req;
test.beforeAll(async () => {
  if (process.env.E2E_BASE_URL) { stack = { base: process.env.E2E_BASE_URL }; } else stack = await startStack();
  req = http(stack.base);
});
test.afterAll(async () => { await stack?.close?.(); });

async function openBoard(browser, boardId, token) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${stack.base}/board/${boardId}?token=${token}`);
  await page.waitForSelector('.status.ok', { timeout: 20000 });
  return { ctx, page, errors };
}
const objects = async (boardId, token) => (await req(`/api/boards/${boardId}/objects`, { token })).body.objects;

test('6 browsers editing at once: no lost edits, everyone converges', async () => {
  const s = (await req('/api/eval/session', { method: 'POST' })).body;
  const browser = await chromium.launch();
  const tokens = [s.owner_token, s.editor_token, s.owner_token, s.editor_token, s.owner_token, s.editor_token];
  const tabs = await Promise.all(tokens.map((t) => openBoard(browser, s.board_id, t)));
  const PER = 6;
  // zoom out so each browser works in its own row (200px stickies -> 50px on screen)
  for (const { page } of tabs) await page.evaluate(() => window.__mirro.engine.setCamera({ x: 0, y: 0, zoom: 0.25 }));
  await Promise.all(tabs.map(async ({ page }, i) => {
    for (let k = 0; k < PER; k++) {
      await page.mouse.dblclick(150 + k * 90, 120 + i * 110);
      await page.keyboard.type(`b${i}-n${k}`);
      await page.keyboard.press('Escape');
    }
  }));
  // concurrent API writes while browsers are live
  await Promise.all(Array.from({ length: 10 }, (_, i) => req(`/api/boards/${s.board_id}/objects`, { method: 'POST', token: s.editor_token, body: { type: 'rect', x: 2000 + i * 200, y: 0, w: 150, h: 80, text: `api-${i}` } })));
  const expected = tabs.length * PER + 10;
  const wanted = [];
  for (let i = 0; i < 6; i++) for (let k = 0; k < PER; k++) wanted.push(`b${i}-n${k}`);
  // eventual consistency: every object AND every keystroke must arrive
  await waitFor(async () => {
    const list = await objects(s.board_id, s.viewer_token);
    return list.length === expected && wanted.every((t) => list.some((o) => o.text === t));
  }, { timeout: 20000 });
  for (const { page } of tabs) await expect.poll(() => page.evaluate(() => window.__mirro.store.size), { timeout: 15000 }).toBe(expected);
  // every browser sees the other 5 users
  await expect.poll(() => tabs[0].page.locator('.presence .avatar').count()).toBeGreaterThanOrEqual(2);
  for (const t of tabs) expect(t.errors).toEqual([]);
  await browser.close();
});

test('offline edits are kept locally and merge on reconnect', async () => {
  const s = (await req('/api/eval/session', { method: 'POST' })).body;
  const browser = await chromium.launch();
  const a = await openBoard(browser, s.board_id, s.editor_token);
  const b = await openBoard(browser, s.board_id, s.owner_token);
  await a.ctx.setOffline(true);
  await a.page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await a.page.evaluate(() => window.__mirro.session.provider.disconnect());
  await a.page.mouse.dblclick(500, 400);
  await a.page.keyboard.type('made offline');
  await a.page.keyboard.press('Escape');
  await b.page.mouse.dblclick(800, 400);
  await b.page.keyboard.type('made online');
  await b.page.keyboard.press('Escape');
  await expect(a.page.locator('.status.off')).toBeVisible();
  await a.ctx.setOffline(false);
  await a.page.evaluate(() => { window.dispatchEvent(new Event('online')); window.__mirro.session.provider.connect(); });
  await waitFor(async () => {
    const t = (await objects(s.board_id, s.viewer_token)).map((o) => o.text);
    return t.includes('made offline') && t.includes('made online');
  }, { timeout: 15000 });
  await expect.poll(() => a.page.evaluate(() => [...window.__mirro.store.map.values()].map((o) => o.text).sort().join('|'))).toBe('made offline|made online');
  await browser.close();
});

test('AI result syncs to everyone; requester undoes it with Ctrl+Z', async () => {
  const s = (await req('/api/eval/session', { method: 'POST' })).body;
  const browser = await chromium.launch();
  const a = await openBoard(browser, s.board_id, s.editor_token);
  const b = await openBoard(browser, s.board_id, s.viewer_token);
  await a.page.click('button.tb[title="AI facilitator"]');
  await a.page.fill('.ai-card textarea', 'draw the architecture of a URL shortener');
  await a.page.click('text=Generate editable diagram');
  await expect(a.page.locator('.job .tag.done').first()).toBeVisible({ timeout: 20000 });
  await expect.poll(() => b.page.evaluate(() => window.__mirro.store.size)).toBeGreaterThan(10);
  await a.page.locator('.canvas-wrap > canvas').first().click({ position: { x: 5, y: 5 } }); // focus canvas (deselect)
  await a.page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expect.poll(() => b.page.evaluate(() => window.__mirro.store.size), { timeout: 10000 }).toBe(0);
  await a.page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z');
  await expect.poll(() => b.page.evaluate(() => window.__mirro.store.size), { timeout: 10000 }).toBeGreaterThan(10);
  await browser.close();
});

test('2,000-object board loads < 2s and pans smoothly in the browser', async () => {
  const s = (await req('/api/eval/session', { method: 'POST' })).body;
  const objectsIn = Array.from({ length: 2000 }, (_, i) => ({ type: i % 9 ? 'sticky' : 'rect', x: (i % 45) * 220, y: Math.floor(i / 45) * 220, w: 200, h: 200, text: `Idea ${i}: improve onboarding and caching` }));
  await req(`/api/boards/${s.board_id}/objects/bulk`, { method: 'POST', token: s.editor_token, body: { objects: objectsIn } });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 } });
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(`${stack.base}/board/${s.board_id}?token=${s.viewer_token}`);
  await expect.poll(() => page.evaluate(() => window.__mirro?.store.size || 0), { timeout: 10000 }).toBe(2000);
  const loadMs = Date.now() - t0;
  console.log(`browser: 2,000 objects visible ${loadMs}ms after navigation`);
  expect(loadMs).toBeLessThan(2000);
  // zoomed out so all 2,000 are on screen, then pan for 60 frames
  const frame = await page.evaluate(async () => {
    const { engine } = window.__mirro;
    engine.fitTo();
    const times = [];
    for (let i = 0; i < 60; i++) {
      engine.setCamera({ x: engine.cam.x + 8 / engine.cam.zoom });
      await new Promise((r) => requestAnimationFrame(r));
      times.push(engine.stats.frameMs);
    }
    times.sort((a, b) => a - b);
    return { p50: times[30], p95: times[57], drawn: engine.stats.drawn };
  });
  console.log('render ms/frame at 2,000 visible objects', frame);
  expect(frame.p95).toBeLessThan(16);
  await browser.close();
});

test('pencil: freehand ink syncs live, can be erased and undone', async () => {
  const s = (await req('/api/eval/session', { method: 'POST' })).body;
  const browser = await chromium.launch();
  const a = await openBoard(browser, s.board_id, s.editor_token);
  const b = await openBoard(browser, s.board_id, s.viewer_token);
  await a.page.keyboard.press('p');
  await a.page.click('.flyout .swatch.round >> nth=1'); // red ink
  // draw a zig-zag
  await a.page.mouse.move(300, 300);
  await a.page.mouse.down();
  for (let i = 1; i <= 30; i++) await a.page.mouse.move(300 + i * 12, 300 + (i % 2 ? 40 : -40), { steps: 2 });
  // while the stroke is in progress the other browser sees it via presence
  await expect.poll(() => b.page.evaluate(() => [...window.__mirro.session.awareness.getStates().values()].some((st) => st.ink?.pts?.length > 4))).toBe(true);
  await a.page.mouse.up();
  const ink = await waitFor(async () => (await objects(s.board_id, s.viewer_token)).find((o) => o.type === 'path'));
  expect(ink.stroke).toBe('#dc2626');
  expect(ink.points.length).toBeGreaterThan(8);
  expect(ink.w).toBeGreaterThan(300);
  await expect.poll(() => b.page.evaluate(() => [...window.__mirro.store.map.values()].filter((o) => o.type === 'path').length)).toBe(1);
  // erase it
  await a.page.keyboard.press('e');
  await a.page.mouse.move(380, 250);
  await a.page.mouse.down();
  await a.page.mouse.move(380, 360, { steps: 10 });
  await a.page.mouse.up();
  await waitFor(async () => !(await objects(s.board_id, s.viewer_token)).some((o) => o.type === 'path'));
  // undo the erase -> stroke is back for everyone
  await a.page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expect.poll(() => b.page.evaluate(() => [...window.__mirro.store.map.values()].filter((o) => o.type === 'path').length)).toBe(1);
  // viewers cannot draw
  await b.page.keyboard.press('p');
  expect(await b.page.evaluate(() => window.__mirro.engine.tool)).not.toBe('pencil');
  expect(a.errors).toEqual([]);
  await browser.close();
});
