/* v1.44.10 BOX TAPS: the boxes at the foot of Picks are counted, anonymously,
   and nothing else is. The same checks as regress case 43d2, plus breaks:
   each piece of the counter is removed on purpose and the named checks
   must go red. Starts its own app-serve on port 8079.

     node scripts/test/taps.ui.test.mjs          (NOMUT=1 skips the breaks) */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = { index: fs.readFileSync(path.join(HERE, '../../index.html'), 'utf8'), init: fs.readFileSync(path.join(HERE, '../../firebase-init.js'), 'utf8') };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-taps-'));
const PORT = 8079, BASE = 'http://127.0.0.1:' + PORT;
const browser = await chromium.launch();
let OUT = {}, NOTES = {};
const ok = (n, c, x = '') => { OUT[n] = !!c; if (!c) NOTES[n] = String(x).slice(0, 200); };
async function open(plan) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); page.setDefaultTimeout(6000);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  await page.request.post(BASE + '/__plan', { data: plan });
  await page.goto(BASE + '/'); await page.waitForTimeout(1300);
  return { ctx, page, errors };
}
async function suite() {
  OUT = {}; NOTES = {};
  try {
  const DAY = 864e5, WEEK = 7 * DAY, MIN = 60e3;
  const at = (w, off) => new Date(Date.now() - ((w - 1) * WEEK + off)).toISOString();
  const SUN = 3 * DAY + 61200000 + 260 * MIN;
  const hide = p => p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  const last = p => p.evaluate(() => (window.__usage || []).slice(-1)[0] || null);
  {
    const { ctx, page, errors } = await open({ startISO: at(6, SUN), playerCount: 12 });
    await page.waitForTimeout(600);
    ok('the boxes are showing (week underway, picks done)', await page.evaluate(() => document.querySelectorAll('#c3row [data-c3]').length === 3
       && !!document.querySelector('#c3row [data-c3="games"]')), await page.evaluate(() => document.getElementById('c3row').innerText));
    await page.click('[data-c3="pts"]'); await page.waitForTimeout(450);
    ok('a box still does its job: points opens its sheet', await page.evaluate(() => !document.getElementById('infoSheet').hidden));
    await page.click('#infoX', { timeout: 1500 }).catch(() => {}); await page.waitForTimeout(400);
    await page.click('[data-c3="pts"]'); await page.waitForTimeout(450); await page.click('#infoX', { timeout: 1500 }).catch(() => {}); await page.waitForTimeout(400);
    await page.click('[data-c3="games"]'); await page.waitForTimeout(450); await page.click('#infoX', { timeout: 1500 }).catch(() => {}); await page.waitForTimeout(400);
    await page.click('[data-c3="stand"]'); await page.waitForTimeout(700);
    ok('the place box still opens Standings', await page.evaluate(() => document.querySelector('.tab[data-tab="standings"]').getAttribute('aria-selected') === 'true'));
    await page.waitForTimeout(500);
    await page.click('[data-tab="picks"]'); await page.waitForTimeout(300);
    await page.click('[data-tab="standings"]'); await page.waitForTimeout(300);   // the TAB, not the box
    await hide(page); await page.waitForTimeout(300);
    const r = await last(page) || {};
    ok('v1.44.10 each box is counted on its own: points twice, games once, place once', JSON.stringify(r.taps) === JSON.stringify({ pts: 2, stand: 1, games: 1, finish: 0 }), JSON.stringify(r.taps));
    ok('v1.44.10 tapping the Standings TAB does not count as a tap on the place box', r.taps && r.taps.stand === 1, JSON.stringify(r.taps));
    ok('v1.44.10 the taps are only the four known boxes', Object.keys(r.taps || {}).sort().join() === 'finish,games,pts,stand', Object.keys(r.taps || {}).join());
    ok('v1.44.10 the row with taps still carries no uid, name or email', !('uid' in r) && !/u_[0-9a-f]{8}|@/.test(JSON.stringify(r)), JSON.stringify(r).slice(0, 160));
    ok('v1.44.10 time after the place box lands on Standings', (r.tabs || {}).standings > 0, JSON.stringify(r.tabs));
    ok('no page errors', errors.length === 0, errors[0] || '');
    await ctx.close();
  }
  {
    const { ctx, page, errors } = await open({ startISO: at(6, SUN), playerCount: 12, myPickCount: 10 });
    await page.waitForTimeout(600);
    ok('picks unfinished: the red finish box shows instead of games', await page.evaluate(() => !!document.querySelector('#c3row [data-c3="finish"]')));
    await page.click('[data-c3="finish"]'); await page.waitForTimeout(900);
    await hide(page); await page.waitForTimeout(300);
    const r = await last(page) || {};
    ok('v1.44.10 the finish box is counted too', r.taps && r.taps.finish === 1 && r.taps.pts === 0, JSON.stringify(r.taps));
    ok('no page errors', errors.length === 0, errors[0] || '');
    await ctx.close();
  }
  {
    /* Nothing tapped: the row still goes out, with every box at zero. */
    const { ctx, page, errors } = await open({ startISO: at(6, SUN), playerCount: 12 });
    await page.waitForTimeout(1200); await hide(page); await page.waitForTimeout(300);
    const r = await last(page) || {};
    ok('v1.44.10 a session with no taps sends every box at zero', JSON.stringify(r.taps) === JSON.stringify({ pts: 0, stand: 0, games: 0, finish: 0 }), JSON.stringify(r.taps));
    /* A broken counter must never stop a box working. */
    await page.evaluate(() => { const s = document.createElement('div'); s.dataset.c3 = 'toString'; s.className = 'cellbtn'; document.getElementById('c3row').append(s); s.click(); s.remove(); });
    await page.waitForTimeout(400);
    /* An unknown name falls through to the info sheet (unchanged behaviour); close it. */
    if (await page.evaluate(() => !document.getElementById('infoSheet').hidden)) { await page.click('#infoX').catch(() => {}); await page.waitForTimeout(400); }
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.click('[data-c3="games"]'); await page.waitForTimeout(450);
    ok('v1.44.10 an unknown box name is ignored, and the real box still opens', await page.evaluate(() => !document.getElementById('infoSheet').hidden));
    await page.click('#infoX', { timeout: 1500 }).catch(() => {}); await page.waitForTimeout(300); await hide(page); await page.waitForTimeout(300);
    const r2 = await last(page) || {};
    ok('v1.44.10 the unknown name was never added', Object.keys(r2.taps || {}).sort().join() === 'finish,games,pts,stand' && r2.taps.games === 1, JSON.stringify(r2.taps));
    ok('no page errors', errors.length === 0, errors[0] || '');
    await ctx.close();
  }

  } catch (e) { NOTES.__stopped = String(e.message || e).split('\n')[0]; }
  for (const c of browser.contexts()) await c.close().catch(() => {});
  return { out: OUT, notes: NOTES };
}
const MUTATIONS = [
  ['T1', 'a tap is never counted', "  try{ usageTap(b.dataset.c3); }catch(_){}\n", '', ['v1.44.10 each box is counted on its own: points twice, games once, place once', 'v1.44.10 the finish box is counted too'], 'index'],
  ['T2', 'taps are never sent', "tabs:{...usage.tabs}, taps:{...usage.taps}, wk:state.week", "tabs:{...usage.tabs}, wk:state.week", ['v1.44.10 each box is counted on its own: points twice, games once, place once', 'v1.44.10 a session with no taps sends every box at zero'], 'index'],
  ['T3', 'the Standings tab counts as the place box', "function usageTab(next){ usageBank(); usage.tab=next; }", "function usageTab(next){ usageBank(); usage.tab=next; if(next==='standings')usage.taps.stand+=1; }", ['v1.44.10 tapping the Standings TAB does not count as a tap on the place box', 'v1.44.10 each box is counted on its own: points twice, games once, place once'], 'index'],
  ['T4', 'unknown names are added', "function usageTap(k){ if(!Object.prototype.hasOwnProperty.call(usage.taps,k))return;", "function usageTap(k){ if(!(k in usage.taps))usage.taps[k]=0;", ['v1.44.10 the unknown name was never added'], 'index'],
  ['T5', 'a broken counter stops the box working', "  try{ usageTap(b.dataset.c3); }catch(_){}", "  usageTap(b.dataset.c3); if(b.dataset.c3==='games')throw new Error('counter broke');", ['v1.44.10 an unknown box name is ignored, and the real box still opens'], 'index'],
  ['T6', 'the counter starts with only three boxes', "taps:{pts:0,stand:0,games:0,finish:0},", "taps:{pts:0,stand:0,games:0},", ['v1.44.10 the finish box is counted too', 'v1.44.10 the taps are only the four known boxes'], 'index'],
  ['T7', 'a uid rides along with the taps', "taps:{...usage.taps}, wk:state.week", "taps:{...usage.taps}, uid:(window.PS&&PS.user&&PS.user.uid)||'u_0123456789abcdef01234567', wk:state.week", ['v1.44.10 the row with taps still carries no uid, name or email'], 'index'],
];
function serve(file) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
const stop = p => new Promise(r => { p.removeAllListeners('exit'); p.on('exit', r); p.kill(); });
let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC.index);
  let srv = await serve(f0); console.log('1. Box taps as built');
  const base = await suite(); await stop(srv);
  for (const [n, g] of Object.entries(base.out)) say(g, n, base.notes[n] || '');
  if (base.notes.__stopped) say(false, 'every block ran to the end', base.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, rep, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const hits = SRC.index.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times`); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, SRC.index.replace(find, () => rep));
      srv = await serve(f); const r = await suite(); await stop(srv);
      const missed = expect.filter(x => r.out[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check(s)`, 'NOT caught by: ' + missed.join(' | ') + (r.notes.__stopped ? ' [stopped: ' + r.notes.__stopped + ']' : ''));
    }
  }
} catch (e) { fail++; console.log('STOPPED: ' + (e.stack || e)); }
finally { await browser.close(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
