/* SCORING NEEDS A LOOK (v1.57.0, off screen since v1.74.0): the owner-only bar that shows what the
   desk's ten-minute stale-score check found. Players never see it. The
   check itself is graded in league.test.mjs.

     node scripts/test/health.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8082 (HEALTH_PORT to change). */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '../../index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-health-'));
const PORT = +(process.env.HEALTH_PORT || 8082);
const ME = 'u_0';
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString() };
const ISS = [{ kind: 'scores', text: 'Scores have not updated for 25 min while 2 games are on (KC @ DEN, SF @ SEA).' }, { kind: 'failed', text: '1 league could not be scored: Bravo.' }];
const owner = (o = {}) => ({ ...MID, pool: { ownerUid: ME, name: 'Old Crew' }, league: { owner: true, commissioner: true, uid: ME, coms: [],
  pools: [{ id: 'p_test', name: 'Old Crew', code: 'OLD234', ownerUid: ME, members: [{ uid: ME, name: 'Lee' }] }], progress: { games: 14, open: 14, tbOpen: true, players: [] }, ...(o.league || {}) }, health: ISS, ...o.top });
const comm = () => ({ ...MID, pool: { ownerUid: ME, name: 'Old Crew' }, league: { owner: false, commissioner: true, uid: ME, coms: [],
  pools: [{ id: 'p_test', name: 'Old Crew', code: 'OLD234', ownerUid: ME, members: [{ uid: ME, name: 'Lee' }] }], progress: { games: 14, open: 14, tbOpen: true, players: [] } }, health: ISS });
const player = () => ({ ...MID, pool: { name: 'Old Crew', ownerUid: 'u_7' }, health: ISS });

const browser = await chromium.launch();
async function open(base, plan) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(base + '/__plan', { data: plan });
  await page.goto(base + '/'); await page.waitForTimeout(1300);
  const vis = s => page.evaluate(x => { const e = document.querySelector(x); return !!e && e.getBoundingClientRect().height > 0; }, s);
  const T = s => page.evaluate(x => { const e = document.querySelector(x); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, s);
  return { page, errs, vis, T, league: async () => { await page.click('.tab[data-tab="settings"]'); await page.waitForTimeout(900); } };
}
async function suite(base) {
  const out = {}; const notes = {};
  const ok = (n, c, x = '') => { out[n] = !!c; if (!c) notes[n] = String(x).slice(0, 300); };
  const block = async fn => { try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + String(e.message || e).split('\n')[0] + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };
  /* v1.74.0 the bar is never drawn (Lee, Dec 1 2026: a warning on every tab made a
     working app look broken). The desk still emails the owner (league.test.mjs). */
  await block(async () => {
    const a = await open(base, owner()); await a.league();
    ok('v1.74.0 the owner never sees "Scoring needs a look" on screen, even with problems found', !(await a.vis('#hlBar')), await a.T('#hlBar'));
    await a.page.click('.tab[data-tab="picks"]'); await a.page.waitForTimeout(200);
    ok('v1.74.0 nor on the Picks tab', !(await a.vis('#hlBar')));
    ok('no page errors', a.errs.length === 0, a.errs.join(' | '));
  });
  await block(async () => {
    const a = await open(base, owner({ top: { health: [] } })); await a.league();
    ok('all clear: no bar', !(await a.vis('#hlBar')));
    const b = await open(base, comm()); await b.league();
    ok('a commissioner who is not the owner never sees it', !(await b.vis('#hlBar')));
    const c = await open(base, player());
    ok('a player never sees it', !(await c.vis('#hlBar')));
    const d = await open(base, owner({ top: { health: [{ kind: 'x', text: '<img src=x onerror="window.__x=1">' }] } })); await d.league();
    ok('the words are shown as text, never run as markup', await d.page.evaluate(() => !document.querySelector('#hlBar img') && !window.__x));
    const e = await open(base, owner({ league: { fail: { leagueHealth: 'try_again' } } })); await e.league();
    ok('a failed ask shows nothing and breaks nothing', !(await e.vis('#hlBar')) && e.errs.length === 0, e.errs.join(' | '));
  });
  return { out, notes };
}
const MUTATIONS = [
  ['HL5', 'the bar comes back for the owner', "  const show=false&&!DEMO&&", "  const show=!DEMO&&", ['v1.74.0 the owner never sees "Scoring needs a look" on screen, even with problems found', 'v1.74.0 nor on the Picks tab']],
];
function serve(file) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC);
  let srv = await serve(f0); console.log('1. The owner bar as it is');
  const base = await suite('http://127.0.0.1:' + PORT); srv.kill();
  for (const [n, g] of Object.entries(base.out)) say(g, n, base.notes[n] || '');
  if (base.notes.__stopped) say(false, 'every block ran to the end', base.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, rep, expect] of MUTATIONS) {
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times`); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, SRC.replace(find, () => rep));
      srv = await serve(f); const r = (await suite('http://127.0.0.1:' + PORT)).out; srv.kill();
      const missed = expect.filter(x => r[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check(s)`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} catch (e) { fail++; console.log('STOPPED: ' + (e.stack || e)); }
finally { await browser.close(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
