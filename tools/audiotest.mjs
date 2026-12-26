// Audio QA: unlock via real click, verify running 48k context, bus levels, footsteps, spatial car level, mute toggle.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
fs.mkdirSync('shots/audio_qa', { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--use-angle=metal','--hide-scrollbars','--autoplay-policy=user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errs = [];
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', e => errs.push('ERR ' + e.message));
await page.goto(process.env.ALLEY_URL || 'http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.__READY__ === true', null, { timeout: 90000 });
await page.waitForTimeout(800);
const before = await page.evaluate(() => window.__alley.audio.getState());
await page.click('#audioBtn', { force: true });
await page.waitForTimeout(1400);
const unlocked = await page.evaluate(() => window.__alley.audio.getState());
const avg = async (n = 8, ms = 260) => page.evaluate(async ({ n, ms }) => {
  const audio = window.__alley.audio; const acc = {}; let cnt = 0;
  for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, ms)); audio.readLevels(); const l = audio.levels; for (const k of Object.keys(l)) { acc[k] = (acc[k] || 0) + l[k]; } cnt++; }
  const out = {}; for (const k of Object.keys(acc)) out[k] = +(acc[k] / cnt).toFixed(4);
  return { levels: out, stats: window.__alley.audio.getState().stats, wind: window.__alley.wind.state.gust };
}, { n, ms });
// ambience at the start
await page.evaluate(() => window.__alley.applyPreset('mid'));
await page.waitForTimeout(700);
const ambMid = await avg(8, 250);
// walk 2.6 s => footsteps
await page.keyboard.down('KeyW');
await page.waitForTimeout(2600);
await page.keyboard.up('KeyW');
const walk = await avg(4, 180);
await page.waitForTimeout(400);
// spatial car audio at the start vs near the car
await page.evaluate(() => window.__alley.applyPreset('start'));
await page.waitForTimeout(700);
const carFar = await avg(7, 220);
await page.evaluate(() => window.__alley.applyPreset('carClose'));
await page.waitForTimeout(700);
const carNear = await avg(7, 220);
// mute toggle
const mute1 = await page.evaluate(() => { const b = document.getElementById('audioBtn'); const r = window.__alley.audio.toggleMute(); return { r, state: window.__alley.audio.getState().muted }; });
await page.waitForTimeout(500);
const muted = await avg(4, 180);
const mute2 = await page.evaluate(() => { const r = window.__alley.audio.toggleMute(); return { r, state: window.__alley.audio.getState().muted }; });
await page.waitForTimeout(500);
const unmuted = await avg(4, 180);
await page.evaluate(() => { const A = window.__alley; A.applyView({ z: 37.2, dx: 0.25, along: -1, pitchDeg: 1.5, hud: true, snapExposure: true }); document.getElementById('clickhint').style.display = 'block'; });
await page.waitForTimeout(1800);
await page.screenshot({ path: 'shots/audio_qa/ui_audio.jpg', type: 'jpeg', quality: 92 });
console.log(JSON.stringify({ before: { state: before.state, unlocked: before.unlocked, supported: before.supported }, unlocked: { state: unlocked.state, sampleRate: unlocked.sampleRate, ready: unlocked.ready, unlocked: unlocked.unlocked }, ambMid, walk, carFar, carNear, mute1, muted, mute2, unmuted, errs: errs.slice(0, 10) }, null, 1));
await browser.close();
