// Records the pitch video: slides + the live dashboard with a real crash/recovery on Diagrid Cloud.
// Every visual beat is timed to the narration; the start of each clip is saved to build/marks.json,
// and mux.py lays the audio, a cold open and burned-in captions over the recording.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const BASE = process.env.NPT_URL || 'http://localhost:8000';
const PROJECT = process.env.DIAGRID_PROJECT || 'npt-signed';
const HERE = __dirname;
const ROOT = path.join(HERE, '..');
const BUILD = path.join(HERE, 'build');
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const dur = JSON.parse(fs.readFileSync(path.join(BUILD, 'durations.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const marks = [];
const extra = {};
let t0 = 0;
const now = () => (Date.now() - t0) / 1000;
const mark = (id) => { marks.push({ id, at: now() }); console.log('mark', id, now().toFixed(1)); };

async function api(p, body) {
  const r = await fetch(BASE + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  return r.json();
}
async function waitState(pred, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { const s = await api('/api/state'); if (pred(s)) return s; } catch (e) {}
    await sleep(300);
  }
  throw new Error('timeout waiting for ' + label);
}

// --- narration-synced reveals on the slides ---------------------------------------------------
function phraseTime(id, phrase) {
  const a = JSON.parse(fs.readFileSync(path.join(BUILD, 'audio', id + '.align.json'), 'utf8'));
  const text = a.characters.join('').toLowerCase();
  const i = text.indexOf(phrase.toLowerCase());
  return i < 0 ? 0 : a.character_start_times_seconds[i];
}
async function cueAt(page, id, cues) {
  const items = cues.map(([name, phrase]) => ({ name, ms: Math.max(0, phraseTime(id, phrase) * 1000 - 200) }));
  await page.evaluate((items) => items.forEach(({ name, ms }) => setTimeout(() => window.cue(name), ms)), items);
}

// --- dashboard camera: smooth zoom onto a region, and a big beat label ----------------------------
async function zoom(page, selectors, max = 1.9) {
  await page.evaluate(({ selectors, max }) => {
    const dash = document.querySelector('.dash');
    if (!dash) return;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    const z = window.__z || { s: 1, tx: 0, ty: 0 };
    dash.style.transformOrigin = '0 0';
    dash.style.transition = 'transform 1.1s cubic-bezier(.22,.8,.22,1)';
    dash.style.willChange = 'transform';
    if (!selectors || !selectors.length) {
      window.__z = { s: 1, tx: 0, ty: 0 };
      dash.style.transform = 'translate(0px, 0px) scale(1)';
      return;
    }
    let x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      x1 = Math.min(x1, (r.left - z.tx) / z.s); y1 = Math.min(y1, (r.top - z.ty) / z.s);
      x2 = Math.max(x2, (r.right - z.tx) / z.s); y2 = Math.max(y2, (r.bottom - z.ty) / z.s);
    }
    if (x1 > x2) return;
    const W = innerWidth, H = innerHeight, w = x2 - x1, h = y2 - y1;
    const top = 96, bottom = 120; // room for the beat label and the captions
    const s = Math.max(1, Math.min(max, (W - 80) / w, (H - top - bottom) / h));
    const DW = dash.offsetWidth, DH = dash.offsetHeight;
    let tx = W / 2 - s * (x1 + w / 2);
    let ty = top + (H - top - bottom) / 2 - s * (y1 + h / 2);
    tx = Math.min(0, Math.max(W - s * DW, tx));
    ty = Math.min(0, Math.max(H - s * DH - 300, ty)); // may lift the bottom panels clear of the captions
    window.__z = { s, tx, ty };
    dash.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
  }, { selectors, max });
}
async function label(page, text, tone = 'yuzu') {
  await page.evaluate(({ text, tone }) => {
    let el = document.getElementById('__beat');
    if (!el) {
      el = document.createElement('div');
      el.id = '__beat';
      el.style.cssText = 'position:fixed;top:20px;left:50%;transform:translateX(-50%);z-index:100000;' +
        'padding:14px 34px;border-radius:999px;background:rgba(7,12,26,.94);color:#fff;' +
        'font:800 36px/1.2 Inter,ui-sans-serif,system-ui,sans-serif;letter-spacing:-.3px;white-space:nowrap;' +
        'box-shadow:0 14px 44px rgba(0,0,0,.5);border:3px solid #f5a524;opacity:0;transition:opacity .35s,border-color .35s;';
      document.body.appendChild(el);
    }
    const c = { yuzu: '#f5a524', red: '#ff5d5d', teal: '#2ec4b6', green: '#3ddc84' };
    el.style.borderColor = c[tone] || c.yuzu;
    if (!text) { el.style.opacity = '0'; return; }
    el.textContent = text;
    el.style.opacity = '1';
  }, { text, tone });
}
// Click with a visible tap ripple (headless recordings have no cursor).
async function tap(page, nameRe, fallback) {
  const btn = page.getByRole('button', { name: nameRe }).first();
  try {
    await btn.waitFor({ state: 'visible', timeout: 3000 });
    const b = await btn.boundingBox();
    if (b) {
      await page.evaluate(({ x, y }) => {
        const d = document.createElement('div');
        d.style.cssText = `position:fixed;left:${x - 46}px;top:${y - 46}px;width:92px;height:92px;border-radius:50%;` +
          'border:7px solid #f5a524;pointer-events:none;z-index:99999;transition:all .7s ease-out;opacity:1';
        document.body.appendChild(d);
        requestAnimationFrame(() => { d.style.transform = 'scale(2.3)'; d.style.opacity = '0'; });
        setTimeout(() => d.remove(), 900);
      }, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
      await sleep(220);
    }
    await btn.click({ force: true, timeout: 2000 }); // the BONK button pulses: don't wait for it to be "stable"
    return true;
  } catch (e) {
    console.log('button not found, using API:', String(nameRe));
    await fallback();
    return false;
  }
}
// Show the tap ripple on a button without clicking it (the action goes through the API instead).
async function ripple(page, nameRe) {
  try {
    const b = await page.getByRole('button', { name: nameRe }).first().boundingBox();
    if (b) await page.evaluate(({ x, y }) => {
      const d = document.createElement('div');
      d.style.cssText = `position:fixed;left:${x - 46}px;top:${y - 46}px;width:92px;height:92px;border-radius:50%;` +
        'border:7px solid #f5a524;pointer-events:none;z-index:99999;transition:all .7s ease-out;opacity:1';
      document.body.appendChild(d);
      requestAnimationFrame(() => { d.style.transform = 'scale(2.3)'; d.style.opacity = '0'; });
      setTimeout(() => d.remove(), 900);
    }, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    await sleep(250);
  } catch (e) {}
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  await api('/api/reset', {});
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1,
    recordVideo: { dir: path.join(BUILD, 'raw'), size: { width: 1920, height: 1080 } } });
  const page = await ctx.newPage();
  t0 = Date.now();
  const slides = 'file://' + path.join(HERE, 'slides.html');

  // ---------------------------------------------------------------- pitch
  await page.goto(slides + '#title'); mark('s01_title'); await sleep((dur.s01_title + 0.6) * 1000);
  await page.evaluate(() => (location.hash = '#problem')); mark('s02_problem');
  await cueAt(page, 's02_problem', [['crash', 'agents crash'], ['twice', 'paying the vendor twice'], ['cost', 'one failed run'], ['scale', 'one crash per thousand']]);
  await sleep((dur.s02_problem + 0.7) * 1000);
  await page.evaluate(() => (location.hash = '#solution')); mark('s03_solution');
  await cueAt(page, 's03_solution', [['diagrid', 'durable Diagrid'], ['relate', 'relate graph'], ['key', 'idempotency key'], ['nasiko', 'registered in Nasiko']]);
  await sleep((dur.s03_solution + 0.9) * 1000);

  // ---------------------------------------------------------------- live demo
  await page.goto(BASE + '/'); await sleep(900);
  await label(page, 'LIVE · a real run on Diagrid Cloud', 'teal');
  await sleep(700);
  await tap(page, /start run/i, () => api('/api/runs', { invoice_id: 'INV-1042' }));
  mark('s04_start');
  await sleep(dur.s04_start * 1000 + 250);

  mark('s05_work');
  await label(page, '🧠 GPT reads it · 🔎 fraud agent queries the graph');
  await zoom(page, ['.agent-durable']);
  await sleep(dur.s05_work * 1000 + 250);
  await waitState((s) => s.run && s.run.waiting_for_approval, 120000, 'approval');
  await page.screenshot({ path: path.join(SHOTS, '01-waiting-for-approval.png') });

  mark('s06_approve');
  await label(page, "⏸ Run paused: waiting for Maya's approval (external event)");
  await sleep(Math.max(0, dur.s06_approve - 2.6) * 1000);
  await ripple(page, /approve/i);
  await api('/api/approve', { approved: true, by: 'Maya (AP lead)' });
  await label(page, '▶ Approval event arrived: the same run resumes', 'green');
  await sleep(2400);
  await zoom(page, null);

  await waitState((s) => s.danger_zone && s.danger_zone.active, 90000, 'danger zone');
  const tDanger = Date.now();
  mark('s07_danger');
  await label(page, '💥 kill -9 while the payment is in flight', 'red');
  const bonkAt = tDanger + Math.max(0, dur.s07_danger - 1.0) * 1000;
  while (Date.now() < bonkAt) await sleep(40);
  extra.bonk = now();
  await tap(page, /bonk/i, () => api('/api/bonk', { by: 'Demo Capybara' }));
  console.log('bonk', ((Date.now() - tDanger) / 1000).toFixed(1), 's after the danger zone opened');

  mark('s08_crash');
  const s08end = Date.now() + dur.s08_crash * 1000 + 300;
  await label(page, '☠️ Both agents killed · back in 3 s', 'red');
  await zoom(page, ['.hero'], 1.25);
  await sleep(1800);
  await page.screenshot({ path: path.join(SHOTS, '03-crashed.png') });
  await waitState((s) => s.durable.steps.some((x) => x.status === 'restored'), 60000, 'restored');
  await label(page, '↺ Same run resumes from Diagrid history', 'teal');
  await zoom(page, ['.agent-durable']);
  await sleep(1600);
  await page.screenshot({ path: path.join(SHOTS, '04-restored-from-diagrid-history.png') });
  await waitState((s) => s.bank.durable.requests >= 2, 60000, 'payment retried');
  await label(page, '🔑 Same idempotency key: 2 requests → 1 payment', 'teal');
  await zoom(page, ['.p-ledger', '.p-spend'], 1.8);
  await waitState((s) => s.run && s.run.status === 'COMPLETED', 120000, 'durable completed');
  while (Date.now() < s08end) await sleep(100);
  await waitState((s) => s.receipt || false, 12000, 'receipt').catch(() => {});

  mark('s09_done');
  await label(page, '✅ Same run · paid once · verified', 'green');
  await zoom(page, ['.p-ledger', '.p-verify'], 1.7);
  await sleep(1500);
  await page.screenshot({ path: path.join(SHOTS, '05-paid-once-verified.png') });
  await sleep(Math.max(0, dur.s09_done - 1.5) * 1000 + 300);

  await waitState((s) => s.bank.naive.payments.length >= 2, 90000, 'naive double pay');
  mark('s10_naive');
  await label(page, '❌ Naive twin: started over and paid twice', 'red');
  await zoom(page, ['.p-ledger'], 1.9);
  await sleep(3800);
  await zoom(page, ['.agent-naive'], 1.6);
  await sleep(1200);
  await page.screenshot({ path: path.join(SHOTS, '06-naive-double-paid.png') });
  await sleep(Math.max(0, dur.s10_naive - 5.0) * 1000 + 500);
  await zoom(page, null); await label(page, ''); await sleep(900);

  // ---------------------------------------------------------------- proof from Diagrid's CLI
  const st = await api('/api/state');
  const run = st.run.id;
  const exp = execFileSync('diagrid', ['workflow', 'archive', 'export', run, '--id', 'ap-agent', '--project', PROJECT,
    '--out', 'receipt.json'], { cwd: BUILD, encoding: 'utf8' }).trim();
  const ver = execFileSync('diagrid', ['workflow', 'archive', 'verify', 'receipt.json', '--project', PROJECT],
    { cwd: BUILD, encoding: 'utf8' }).trim();
  extra.run = run; extra.verify = ver;
  const term = `<span class="cmd">$ diagrid workflow archive export ${run} \\\n    --id ap-agent --project ${PROJECT} --out receipt.json</span>\n` +
    `${esc(exp)}\n\n<span class="cmd">$ diagrid workflow archive verify receipt.json \\\n    --project ${PROJECT}</span>\n` +
    esc(ver).replace('Archive verified', '<span class="ok">Archive verified</span>').replace(/identity:(\s+)verified/, 'identity:$1<span class="ok">verified</span>');
  await page.goto(slides + '#proof');
  await page.evaluate(({ term, run }) => { document.getElementById('proof-term').innerHTML = term; document.getElementById('proof-run').textContent = run; }, { term, run });
  mark('s11_proof');
  await page.evaluate(() => { setTimeout(() => window.cue('c1'), 900); setTimeout(() => window.cue('c2'), 2600); setTimeout(() => window.cue('c3'), 4300); });
  await sleep((dur.s11_proof + 1.4) * 1000);

  await page.goto(slides + '#close'); mark('s12_close'); await sleep((dur.s12_close + 2.0) * 1000);

  const total = now();
  const video = page.video();
  await ctx.close(); await browser.close();
  fs.renameSync(await video.path(), path.join(BUILD, 'raw.webm'));
  fs.writeFileSync(path.join(BUILD, 'marks.json'), JSON.stringify({ marks, total, ...extra }, null, 2));
  console.log('done', total.toFixed(1), 's');
})().catch((e) => { console.error(e); process.exit(1); });
