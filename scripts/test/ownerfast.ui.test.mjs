/* v1.61.0 THE OWNER TAB IS THERE THE MOMENT LEAGUE OPENS.

   Lee's recording: League opened, then the Owner tab popped in two or
   three seconds later, because who-is-this was only asked of the desk on
   arrival at League. Now it is asked in the background at boot, unless
   this phone already knows the person runs nothing.

     node scripts/test/ownerfast.ui.test.mjs      (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8086. Part 2 breaks index.html on
   purpose, in a temp copy, and the named checks must go red. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-ownfast-'));
const PORT = 8086, BASE = 'http://127.0.0.1:' + PORT;
const U = n => 'u_' + String(n).padStart(24, '0');
const ME = 'u_0';             // app-serve signs in as u_0
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString() };
const owner = { ...MID, league: { owner: true, uid: ME, coms: [], pools: [] }, delay: { leagueMe: 1200 } };

const browser = await chromium.launch();
async function open(plan, init) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  if (init) await page.addInitScript(init);
  await page.request.post(BASE + '/__plan', { data: plan });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  const asked = () => page.evaluate(() => window.__ps.log.filter(x => x === 'leagueMe').length);
  return { ctx, page, errs, asked };
}

async function suite() {
  const out = {}, notes = {};
  const ok = (n, c, x = '') => { out[n] = !!c; if (!c) notes[n] = String(x).slice(0, 200); };
  const guard = async fn => { try { await fn(); } catch (e) { notes.__stopped = String(e.message).slice(0, 160); }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  await guard(async () => {
    const s = await open(owner);
    await s.page.waitForTimeout(2600);            // sitting on Picks, desk answers in 1.2s
    ok('owner: the desk is asked at boot, before League is opened', (await s.asked()) >= 1, await s.asked());
    await s.page.click('.tab[data-tab="settings"]');
    await s.page.waitForTimeout(60);
    ok('owner: the Owner tab is already there when League opens',
      await s.page.evaluate(() => { const b = document.querySelector('#subSeg [data-sub="owner"]'); return !!b && !b.classList.contains('hide') && b.offsetParent !== null; }));
    ok('owner: no errors', s.errs.length === 0, s.errs[0]);
  });
  await guard(async () => {
    const s = await open(MID);
    await s.page.waitForTimeout(2200);
    ok('player, first time on this phone: asked once at boot', (await s.asked()) === 1, await s.asked());
    await s.page.click('.tab[data-tab="settings"]'); await s.page.waitForTimeout(500);
    ok('player: not asked again on opening League', (await s.asked()) === 1, await s.asked());
    ok('player: no Owner tab', await s.page.evaluate(() => document.querySelector('#subSeg [data-sub="owner"]').classList.contains('hide')));
    ok('player: the phone remembers they run nothing', await s.page.evaluate(u => { const c = JSON.parse(localStorage.getItem('ps_lg') || 'null'); return !!c && c.uid === u && c.none === 1; }, ME));
  });
  await guard(async () => {
    const s = await open(MID, () => localStorage.setItem('ps_lg', JSON.stringify({ uid: 'u_0', none: 1 })));
    await s.page.waitForTimeout(2200);
    ok('player this phone already knows: no call at boot', (await s.asked()) === 0, await s.asked());
    ok('player: no errors', s.errs.length === 0, s.errs[0]);
  });
  await guard(async () => {
    /* someone else's "none" on this phone must not stop the ask */
    const s = await open(owner, () => localStorage.setItem('ps_lg', JSON.stringify({ uid: 'u_99', none: 1 })));
    await s.page.waitForTimeout(2600);
    ok('another person\'s "runs nothing" does not apply to this one', (await s.asked()) >= 1, await s.asked());
  });
  return { out, notes };
}

function serve(file) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, PORT: String(PORT), ...(file ? { APP_FILE: file } : {}) }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', d => { if (String(d).includes('ready')) resolve(p); });
    p.on('exit', c => reject(new Error('app-serve stopped, code ' + c)));
  });
}
const stop = p => new Promise(r => { p.removeAllListeners('exit'); p.on('exit', r); p.kill(); });

let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  console.log('1. The Owner tab without the wait');
  let srv = await serve(null);
  const base = await suite();
  for (const [n, v] of Object.entries(base.out)) say(v, n, base.notes[n]);
  if (base.notes.__stopped) say(false, 'a block stopped early', base.notes.__stopped);
  await stop(srv);

  if (!process.env.NOMUT) {
    console.log('\n2. Deliberate breaks');
    const M = [
      ['O1 no ask at boot', "try{ if(state.tab!=='settings'&&!LG.asked&&!lgKnownNone())lgLoad(); }catch(_){}", '', 'owner: the Owner tab is already there when League opens'],
      ['O2 players not remembered', "else localStorage.setItem(LG_KEY,JSON.stringify({uid:u,none:1}));", 'else localStorage.removeItem(LG_KEY);', 'player: the phone remembers they run nothing'],
      ['O3 the memory ignored', "try{ if(state.tab!=='settings'&&!LG.asked&&!lgKnownNone())lgLoad(); }", "try{ if(state.tab!=='settings'&&!LG.asked)lgLoad(); }", 'player this phone already knows: no call at boot'],
      ['O4 the memory not tied to the person', 'return !!(c&&u&&c.uid===u&&c.none===1);', 'return !!(c&&c.none===1);', 'another person\'s "runs nothing" does not apply to this one'],
    ];
    for (const [name, find, rep, check] of M) {
      if (SRC.split(find).length !== 2) { say(false, name + ': find string must match exactly once'); continue; }
      const f = path.join(TMP, 'index.html'); fs.writeFileSync(f, SRC.replace(find, rep));
      srv = await serve(f);
      const r = await suite();
      await stop(srv);
      say(r.out[check] === false, name + ' -> caught by "' + check + '"', String(r.out[check]));
    }
  }
} finally { await browser.close(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
