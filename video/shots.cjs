// Extra README screenshots from a separate run (kept out of the recording so it never stalls).
const { chromium, devices } = require('playwright');
const path = require('path');
const BASE = process.env.NPT_URL || 'http://localhost:8000';
const SHOTS = path.join(__dirname, '..', 'docs', 'screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, body) => (await fetch(BASE + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
async function until(pred, ms) { const end = Date.now() + ms; while (Date.now() < end) { const s = await api('/api/state'); if (pred(s)) return s; await sleep(300); } throw new Error('timeout'); }
(async () => {
  const b = await chromium.launch();
  const page = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  await api('/api/reset', {});
  await page.goto(BASE + '/');
  await api('/api/runs', { invoice_id: 'INV-1042' });
  await until((s) => s.run && s.run.waiting_for_approval, 120000);
  await api('/api/approve', { approved: true, by: 'Nick (AP lead)' });
  await until((s) => s.danger_zone && s.danger_zone.active, 60000);
  await sleep(1500);
  await page.screenshot({ path: path.join(SHOTS, '02-danger-zone.png') });
  await api('/api/bonk', { by: 'Screenshot Capybara' });
  await until((s) => s.run && s.run.status === 'COMPLETED', 120000);
  const phone = await b.newContext({ ...devices['iPhone 13'] });
  const pp = await phone.newPage();
  await pp.goto(BASE + '/bonk'); await sleep(2500);
  await pp.screenshot({ path: path.join(SHOTS, '07-bonk-phone.png') });
  await b.close();
  console.log('shots done');
})().catch((e) => { console.error(e); process.exit(1); });
