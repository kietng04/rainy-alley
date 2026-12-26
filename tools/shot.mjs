// Headless visual test harness: opens the scene in Chrome (WebGPU enabled),
// optionally runs a JS snippet to set camera/view, waits for convergence, and saves a PNG.
// Usage: node tools/shot.mjs --out shots/a.png [--w 1440 --h 900] [--wait 2500] [--eval "window.__alley.setView(...)"] [--url http://127.0.0.1:5173/]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
  if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
  return acc;
}, []));

const url = args.url || 'http://127.0.0.1:5173/';
const out = args.out || 'shots/shot.png';
const width = Number(args.w || 1440), height = Number(args.h || 900);
const wait = Number(args.wait || 2600);
const settle = Number(args.settle || 1200);
const dpr = Number(args.dpr || 1);
const exe = args.chrome || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

fs.mkdirSync(path.dirname(out), { recursive: true });

const browser = await chromium.launch({
  headless: true,
  executablePath: exe,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--enable-features=WebGPU', '--disable-frame-rate-limit', '--hide-scrollbars', '--mute-audio']
});
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr });
const logs = [];
page.on('console', (m) => {
  const t = m.type();
  if (t === 'error' || t === 'warning') logs.push(`[${t}] ${m.text()}`);
});
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
try {
  await page.waitForFunction('window.__READY__ === true', null, { timeout: 90000 });
} catch (e) {
  logs.push(`[harness] READY timeout: ${e.message}`);
}
const bootMs = Date.now() - t0;
if (args.eval) {
  try { const r = await page.evaluate(args.eval); if (r !== undefined) console.log('eval =>', JSON.stringify(r)); } catch (e) { logs.push(`[eval] ${e.message}`); }
}
await page.waitForTimeout(wait);
if (settle > 0) await page.waitForTimeout(settle);
const info = await page.evaluate(() => (window.__alley ? window.__alley.getInfo?.() : window.__info) || null).catch(() => null);
await page.screenshot({ path: out, type: out.endsWith('.jpg') ? 'jpeg' : 'png', ...(out.endsWith('.jpg') ? { quality: 92 } : {}) });
console.log(JSON.stringify({ out, width, height, bootMs, info }, null, 0));
if (logs.length) console.log(logs.slice(0, 30).join('\n'));
await browser.close();
