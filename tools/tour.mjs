// Visit several viewpoints in one browser session and save screenshots (for lookdev review).
// Usage: node tools/tour.mjs --out shots/tour [--presets start,mid,car] [--wait 2600] [--w 1440 --h 900]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
  if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
  return acc;
}, []));
const url = args.url || 'http://127.0.0.1:5173/';
const outDir = args.out || 'shots/tour';
const width = Number(args.w || 1440), height = Number(args.h || 900);
const wait = Number(args.wait || 2600);
const presets = (args.presets || 'start,puddle,mid,bluehour,car,carClose,lookback,sky,vending,wall,roof').split(',');
const exe = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, executablePath: exe, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--disable-frame-rate-limit', '--hide-scrollbars', '--mute-audio'] });
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction('window.__READY__ === true', null, { timeout: 90000 });
for (const name of presets) {
  const info = await page.evaluate((n) => window.__alley.applyPreset(n), name);
  await page.waitForTimeout(wait);
  const inf = await page.evaluate(() => window.__alley.getInfo());
  const file = path.join(outDir, `${name}.jpg`);
  await page.screenshot({ path: file, type: 'jpeg', quality: 90 });
  console.log(name, JSON.stringify({ exp: inf.exposure, target: inf.meter.target, fps: inf.fps, pos: inf.player }));
}
if (logs.length) console.log('LOGS:\n' + logs.slice(0, 25).join('\n'));
await browser.close();
