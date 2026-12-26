// Leaf-system QA: foreground leaves, landed leaves on wet asphalt and motion over time.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const out = process.argv[2] || 'shots/leaf_qa';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--use-angle=metal','--hide-scrollbars','--mute-audio'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', e => logs.push('ERR ' + e.message));
await page.goto(process.env.ALLEY_URL || 'http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.__READY__ === true', null, { timeout: 90000 });
// 1) close drifting leaves at the mid view
await page.evaluate(() => { const A = window.__alley; A.applyPreset('mid'); });
await page.waitForTimeout(2200);
const burst = await page.evaluate(() => window.__alley.leaves.burstClose(6));
await page.waitForTimeout(260);
const snap1 = await page.evaluate(() => ({ stats: window.__alley.leaves.stats, near: window.__alley.leaves.list().filter(l => l.dist < 8).sort((a,b)=>a.dist-b.dist).slice(0,10) }));
await page.screenshot({ path: `${out}/leaves_close_a.jpg`, type: 'jpeg', quality: 92 });
await page.waitForTimeout(850);
const snap2 = await page.evaluate(() => ({ stats: window.__alley.leaves.stats, near: window.__alley.leaves.list().filter(l => l.dist < 8).sort((a,b)=>a.dist-b.dist).slice(0,10) }));
await page.screenshot({ path: `${out}/leaves_close_b.jpg`, type: 'jpeg', quality: 92 });
await page.waitForTimeout(900);
await page.screenshot({ path: `${out}/leaves_close_c.jpg`, type: 'jpeg', quality: 92 });
// 2) landed leaves on the wet road: look down
await page.evaluate(() => { const A = window.__alley; A.applyPreset('puddle', { pitchDeg: -26, dx: 0.1 }); });
await page.waitForTimeout(3200);
const landed = await page.evaluate(() => window.__alley.leaves.list().filter(l => l.mode === 'landed').sort((a,b)=>a.dist-b.dist).slice(0,12));
await page.screenshot({ path: `${out}/leaves_landed.jpg`, type: 'jpeg', quality: 92 });
// 3) motion verification: sample a few flying leaves 0.8 s apart
const m1 = await page.evaluate(() => window.__alley.leaves.list().filter(l=>l.mode==='fly').slice(0,6));
await page.waitForTimeout(800);
const m2 = await page.evaluate(() => window.__alley.leaves.list().filter(l=>l.mode==='fly').slice(0,6));
const info = await page.evaluate(() => window.__alley.getInfo());
console.log(JSON.stringify({ burst, snap1, snap2, landedNear: landed.slice(0,6), move1: m1, move2: m2, fps: info.fps }, null, 1).slice(0, 5500));
if (logs.length) console.log('LOGS:\n' + logs.slice(0, 15).join('\n'));
await browser.close();
