// Records the Nasiko beat as its own clip (inserted before the closing slide by splice_nasiko.py).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const BUILD = path.join(__dirname, 'build');
const dur = JSON.parse(fs.readFileSync(path.join(BUILD, 'durations.json'), 'utf8')).s115_nasiko;
const a = JSON.parse(fs.readFileSync(path.join(BUILD, 'audio', 's115_nasiko.align.json'), 'utf8'));
const text = a.characters.join('').toLowerCase();
const at = (p) => Math.max(0, a.character_start_times_seconds[Math.max(0, text.indexOf(p))] * 1000 - 200);
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 }, recordVideo: { dir: path.join(BUILD, 'raw_nasiko'), size: { width: 1920, height: 1080 } } });
  const p = await ctx.newPage();
  await p.goto('file://' + path.join(__dirname, 'slides.html') + '#nasiko');
  const cues = [['n1', at('nasiko dispatched')], ['n2', at('routed every')], ['n3', at('we killed')], ['n4', at('same run recovered')]];
  await p.evaluate((cues) => cues.forEach(([n, ms]) => setTimeout(() => window.cue(n), ms)), cues);
  await p.waitForTimeout((dur + 1.2) * 1000);
  const v = p.video(); await ctx.close(); await b.close();
  fs.renameSync(await v.path(), path.join(BUILD, 'raw_nasiko.webm'));
  console.log('nasiko clip recorded');
})();
