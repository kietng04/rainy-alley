// Leaf system behaviour test: per-leaf independent motion/tumble, gust variation, relifts, LOD, tree sway frames.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
fs.mkdirSync('shots/leaf_test', { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--use-angle=metal','--hide-scrollbars','--mute-audio'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', m => { if (m.type() === 'error') logs.push(m.text()); });
page.on('pageerror', e => logs.push('ERR ' + e.message));
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.__READY__ === true', null, { timeout: 90000 });
await page.evaluate(() => { window.__alley.applyPreset('mid'); });
await page.waitForTimeout(1800);
const snap = () => page.evaluate(() => {
  const A = window.__alley; const L = A.leaves;
  const fly = L.list().filter(l => l.mode === 'fly');
  return { t: performance.now() / 1000, stats: { ...L.stats }, fly: fly.slice(0, 12), landed: L.list().filter(l => l.mode === 'landed').length, gust: +window.__windGust || 0 };
});
const s0 = await snap();
await page.waitForTimeout(1200);
const s1 = await snap();
// match flying leaves by approximate proximity between frames (types + nearest pos) to measure motion & rotation
function nearest(a, pool) { let best = null, bd = 1e9; for (const b of pool) { if (b.type !== a.type) continue; const d = Math.hypot(a.pos[0]-b.pos[0], a.pos[1]-b.pos[1], a.pos[2]-b.pos[2]); if (d < bd) { bd = d; best = b; } } return { b: best, d: bd }; }
const motions = [];
for (const a of s0.fly) {
  const { b, d } = nearest(a, s1.fly);
  if (!b || d > 3.5) continue;
  const dt = s1.t - s0.t;
  const qa = a.q, qb = b.q; const dot = Math.abs(qa[0]*qb[0]+qa[1]*qb[1]+qa[2]*qb[2]+qa[3]*qb[3]);
  const angle = 2 * Math.acos(Math.min(1, dot));
  motions.push({ type: a.type, moved: +d.toFixed(2), vel: +Math.hypot(b.pos[0]-a.pos[0], b.pos[1]-a.pos[1], b.pos[2]-a.pos[2]).toFixed(2), rotDeg: +(angle * 180 / Math.PI).toFixed(0), dir: b.vel, spin: b.spin });
}
// sample many frames over ~11 s for gust / relift / lod / near-cam behaviour
const timeline = [];
const sample = async () => timeline.push(await page.evaluate(() => { const L = window.__alley.leaves; return { gust: +((window.__alley.windState && window.__alley.windState.gust) || 0).toFixed(2), ...L.stats }; }));
for (let i = 0; i < 12; i++) { await page.waitForTimeout(1000); await sample(); }
// sway screenshots (camera static, look up at canopy)
await page.evaluate(() => window.__alley.applyView({ z: 23.5, dx: 0.2, along: -1, pitchDeg: 24, hud: false, snapExposure: true }));
await page.waitForTimeout(1800);
await page.screenshot({ path: 'shots/leaf_test/sway_a.png' });
await page.waitForTimeout(450);
await page.screenshot({ path: 'shots/leaf_test/sway_b.png' });
console.log(JSON.stringify({ motions, timeline, reliftDelta: timeline[timeline.length-1].relifts - s0.stats.relifts, logs }, null, 1));
await browser.close();
