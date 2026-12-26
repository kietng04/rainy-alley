import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--use-angle=metal','--hide-scrollbars','--mute-audio'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const errs = []; page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); page.on('pageerror', e => errs.push('ERR ' + e.message));
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.__READY__ === true', null, { timeout: 90000 });
await page.evaluate(() => { window.__alley.applyPreset('mid'); });
await page.waitForTimeout(1200);
const start = await page.evaluate(() => { const A = window.__alley; return { relifts: A.leaves.stats.relifts, spawned: A.leaves.stats.spawned }; });
const rows = [];
for (let i = 0; i < 16; i++) {
  await page.waitForTimeout(800);
  rows.push(await page.evaluate(() => { const A = window.__alley; const s = A.leaves.stats, w = A.wind.state; const info = A.getInfo(); return { t: +(performance.now()/1000).toFixed(1), gust: +w.gust.toFixed(2), dir: [+w.dir.x.toFixed(2), +w.dir.z.toFixed(2)], fly: s.flying, landed: s.landed, near: s.nearCam, hero: s.hero, relifts: s.relifts, spawned: s.spawned, hi: s.lodHi, lo: s.lodLo, sh: s.shadows, fps: info.fps }; }));
}
console.log(JSON.stringify({ start, rows, errs }, null, 0));
await browser.close();
