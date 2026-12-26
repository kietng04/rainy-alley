// Functional walk-through test: keyboard walking, strafing, drag-look, HUD toggle, auto-exposure convergence.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const exe = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
fs.mkdirSync('shots', { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: exe, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--disable-frame-rate-limit', '--hide-scrollbars', '--mute-audio'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text()); });
page.on('pageerror', (e) => logs.push('PAGEERR ' + e.message));
await page.goto(process.env.ALLEY_URL || 'http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.__READY__ === true', null, { timeout: 90000 });
await page.waitForTimeout(1000);
const info0 = await page.evaluate(() => { window.__alley.applyPreset('start'); return window.__alley.getInfo(); });
await page.waitForTimeout(2500);
await page.screenshot({ path: 'shots/walk_00_before.jpg', type: 'jpeg', quality: 88 });
// walk forward 2.4s
await page.keyboard.down('KeyW');
await page.waitForTimeout(2400);
await page.keyboard.up('KeyW');
await page.waitForTimeout(400);
const info1 = await page.evaluate(() => window.__alley.getInfo());
await page.screenshot({ path: 'shots/walk_01_forward.jpg', type: 'jpeg', quality: 88 });
// strafe right + forward while looking right via drag
await page.mouse.move(720, 450);
await page.mouse.down();
await page.mouse.move(520, 430, { steps: 12 });
await page.mouse.up();
const info2 = await page.evaluate(() => window.__alley.getInfo());
await page.keyboard.down('KeyW');
await page.keyboard.down('ShiftLeft');
await page.waitForTimeout(1500);
await page.keyboard.up('KeyW');
await page.keyboard.up('ShiftLeft');
await page.waitForTimeout(500);
const info3 = await page.evaluate(() => window.__alley.getInfo());
await page.screenshot({ path: 'shots/walk_02_turned.jpg', type: 'jpeg', quality: 88 });
// HUD toggle
const hud0 = await page.evaluate(() => document.getElementById('hud').classList.contains('hidden'));
await page.keyboard.press('KeyH');
const hud1 = await page.evaluate(() => document.getElementById('hud').classList.contains('hidden'));
// FPS sample over 3s
const samples = [];
for (let i = 0; i < 6; i++) { await page.waitForTimeout(500); samples.push(await page.evaluate(() => window.__alley.getInfo().fps)); }
console.log(JSON.stringify({
  before: info0.player, afterWalk: info1.player, moved: +(info0.player.z - info1.player.z).toFixed(2),
  afterDragYaw: info2.player.yawDeg, afterRun: info3.player,
  exposure: { start: info0.exposure, afterWalk: info1.exposure, turned: info3.exposure, meter: info3.meter },
  hudToggled: { before: hud0, after: hud1 }, fpsSamples: samples,
  fps: info3.fps, draws: info0.draws, tris: info0.tris, logs
}, null, 1));
await browser.close();
