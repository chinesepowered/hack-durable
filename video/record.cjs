// Records the demo video: slides + the live dashboard, with real crash/recovery against Diagrid.
// Actions are timed to the narration clips; the moment each clip should start is saved to marks.json.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.NPT_URL || 'http://localhost:8000';
const HERE = __dirname;
const BUILD = path.join(HERE, 'build');
const SHOTS = path.join(HERE, '..', 'docs', 'screenshots');
const dur = JSON.parse(fs.readFileSync(path.join(BUILD, 'durations.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const marks = [];
let t0 = 0;
const mark = (id) => { marks.push({ id, at: (Date.now() - t0) / 1000 }); console.log('mark', id, marks.at(-1).at.toFixed(1)); };

async function api(p, body) {
  const r = await fetch(BASE + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  return r.json();
}
async function waitState(pred, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { const s = await api('/api/state'); if (pred(s)) return s; } catch (e) {}
    await sleep(400);
  }
  throw new Error('timeout waiting for ' + label);
}
// Click a button and show a visible "tap" ripple (headless recordings have no cursor).
async function tap(page, nameRe, fallback) {
  const btn = page.getByRole('button', { name: nameRe }).first();
  try {
    await btn.waitFor({ state: 'visible', timeout: 3000 });
    const b = await btn.boundingBox();
    if (b) {
      await page.evaluate(({ x, y }) => {
        const d = document.createElement('div');
        d.style.cssText = `position:fixed;left:${x - 40}px;top:${y - 40}px;width:80px;height:80px;border-radius:50%;` +
          'border:6px solid #f5a524;pointer-events:none;z-index:99999;transition:all .7s ease-out;opacity:1';
        document.body.appendChild(d);
        requestAnimationFrame(() => { d.style.transform = 'scale(2.2)'; d.style.opacity = '0'; });
        setTimeout(() => d.remove(), 900);
      }, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
      await sleep(250);
    }
    await btn.click({ force: true, timeout: 2000 }); // the BONK button pulses; don't wait for it to be 'stable'
    return true;
  } catch (e) {
    console.log('button not found, using API:', String(nameRe));
    await fallback();
    return false;
  }
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  await api('/api/reset', {});
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1,
    recordVideo: { dir: path.join(BUILD, 'raw'), size: { width: 1920, height: 1080 } } });
  const page = await ctx.newPage();
  t0 = Date.now();
  const slides = 'file://' + path.join(HERE, 'slides.html');

  await page.goto(slides + '#title'); mark('s01_title'); await sleep((dur.s01_title + 0.8) * 1000);
  await page.evaluate(() => (location.hash = '#problem')); mark('s02_problem'); await sleep((dur.s02_problem + 0.8) * 1000);
  await page.evaluate(() => (location.hash = '#solution')); mark('s03_solution'); await sleep((dur.s03_solution + 1.0) * 1000);

  await page.goto(BASE + '/'); await sleep(1500);
  await tap(page, /start run/i, () => api('/api/runs', { invoice_id: 'INV-1042' }));
  mark('s04_start'); await sleep(dur.s04_start * 1000 + 400);
  mark('s05_work'); await sleep(dur.s05_work * 1000 + 400);
  await waitState((s) => s.run && s.run.waiting_for_approval, 120000, 'approval');
  await page.screenshot({ path: path.join(SHOTS, '01-waiting-for-approval.png') });
  mark('s06_approve'); await sleep(Math.max(0, dur.s06_approve - 1.3) * 1000);
  await tap(page, /approve/i, () => api('/api/approve', { approved: true, by: 'Nick (AP lead)' }));
  await sleep(1300);

  await waitState((s) => s.danger_zone && s.danger_zone.active, 90000, 'danger zone');
  const tDanger = Date.now();
  mark('s07_danger');
  // Bonk on an absolute deadline inside the danger zone (no screenshots here: they stall the page).
  const bonkAt = tDanger + Math.max(0, dur.s07_danger - 1.1) * 1000;
  while (Date.now() < bonkAt) await sleep(50);
  await tap(page, /bonk/i, () => api('/api/bonk', { by: 'Demo Capybara' }));
  console.log('bonk sent', ((Date.now() - tDanger) / 1000).toFixed(1), 's after danger zone opened');
  mark('s08_crash');
  const s08end = Date.now() + dur.s08_crash * 1000 + 400;
  await sleep(1800);
  await page.screenshot({ path: path.join(SHOTS, '03-crashed.png') });
  await waitState((s) => s.durable.steps.some((x) => x.status === 'restored'), 60000, 'restored');
  await sleep(1500);
  await page.screenshot({ path: path.join(SHOTS, '04-restored-from-diagrid-history.png') });
  await waitState((s) => s.run && s.run.status === 'COMPLETED', 120000, 'durable completed');
  while (Date.now() < s08end) await sleep(200);

  mark('s09_done'); await sleep(1500);
  await page.screenshot({ path: path.join(SHOTS, '05-paid-once-verified.png') });
  await sleep(Math.max(0, dur.s09_done - 1.5) * 1000 + 400);
  await waitState((s) => s.bank.naive.payments.length >= 2, 90000, 'naive double pay');
  mark('s10_naive'); await sleep(2000);
  await page.screenshot({ path: path.join(SHOTS, '06-naive-double-paid.png') });
  await sleep(Math.max(0, dur.s10_naive - 2) * 1000 + 800);

  await page.goto(slides + '#close'); mark('s11_close'); await sleep((dur.s11_close + 1.8) * 1000);
  const total = (Date.now() - t0) / 1000;
  const video = page.video();
  await ctx.close(); await browser.close();
  fs.renameSync(await video.path(), path.join(BUILD, 'raw.webm'));
  fs.writeFileSync(path.join(BUILD, 'marks.json'), JSON.stringify({ marks, total }, null, 2));
  console.log('done', total.toFixed(1), 's');
})().catch((e) => { console.error(e); process.exit(1); });
