// QA views of the car from multiple angles using the free photo camera.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const out = process.argv[2] || 'shots/car_qa';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--enable-unsafe-webgpu','--ignore-gpu-blocklist','--use-angle=metal','--hide-scrollbars','--mute-audio'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', m => { if (m.type() === 'error') logs.push(m.text()); });
page.on('pageerror', e => logs.push('ERR ' + e.message));
await page.goto(process.env.ALLEY_URL || 'http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.__READY__ === true', null, { timeout: 90000 });
const car = await page.evaluate(() => {
  // same formulas as alley.js centerX/alleyYaw
  const A = window.__alley; const z = -45.8;
  const c = 5.0 * Math.sin((z + 9) * 0.031);
  return { cx: c, cz: z, x: c + 0.42 };
});
const views = [
  ['front34', [car.cx - 0.25 + 0.05, 1.22, -41.1], [car.x - 0.05, 0.72, car.cz + 0.2], 42],
  ['front', [car.x - 0.08, 0.92, car.cz + 4.55], [car.x, 0.72, car.cz + 0.5], 36],
  ['side', [car.cx - 1.74, 2.25, car.cz - 0.05], [car.x + 0.05, 0.62, car.cz - 0.05], 84],
  ['side34', [car.cx - 1.35, 1.28, car.cz + 3.6], [car.x + 0.05, 0.68, car.cz], 52],
  ['rear34', [car.cx - 0.95, 1.18, -50.9], [car.x + 0.05, 0.72, car.cz - 0.2], 46],
  ['top34', [car.cx - 1.1, 1.7, -42.7], [car.x, 0.75, car.cz], 48]
];
for (const [name, pos, look, fov] of views) {
  await page.evaluate(([pos, look, fov]) => { window.__alley.setUI(false); window.__alley.setPhotoCamera(pos, look, fov); }, [pos, look, fov]);
  await page.waitForTimeout(3200);
  const info = await page.evaluate(() => { const i = window.__alley.getInfo(); return { exp: i.exposure, fps: i.fps }; });
  await page.screenshot({ path: `${out}/${name}.jpg`, type: 'jpeg', quality: 90 });
  console.log(name, JSON.stringify(info));
}
if (logs.length) console.log('LOGS', logs.slice(0, 8).join('\n'));
await browser.close();
