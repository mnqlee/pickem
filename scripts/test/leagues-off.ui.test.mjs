/* v1.85.0 LEAGUES CLOSED (Lee, Dec 9 2026). Live moves onto this build in
   the middle of the season with everyone in one pool, so until next season
   it hides Start a league, public pools, joining another league and the
   leagues list. Everyone keeps the League and Profile tabs. A new player
   with no code lands in the one pool, as before. The real index.html at
   phone size, against the stand-in desk in app-serve.mjs, once with
   leagues closed (plan.leaguesOpen false), once as the page ships
   ('default': the page's own setting) and once open, to prove the checks
   can see what they say is hidden.

     node scripts/test/leagues-off.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8204. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-lgoff-'));
const PORT = +(process.env.LO_PORT || 8204);
const DAY = 864e5;
const J = JSON.stringify;
const MAIN = (SRC.match(/const DEFAULT_JOIN='([A-Z0-9]+)'/) || [])[1];
const SHIPS_OPEN = /const LEAGUES_OPEN_DEFAULT=true;/.test(SRC);
const START = new Date(Date.now() - 9 * 7 * DAY + 2 * DAY).toISOString();
const MID = { startISO: START, weeks: 12, playerCount: 12 };
const PUBP = { p_pub1: { name: 'Flea Flicker', ownerUid: '', public: true, races: true } };
/* Signed in, no league yet on this phone or anywhere. */
const fresh = (o = {}) => ({ ...MID, noPool: true, follow: true, mine: { leagues: [] }, pools: { ...PUBP }, ...o });
/* In the one pool, which Lee runs; two players so the small-league banner would show if allowed. */
const runs = (o = {}) => ({ startISO: START, playerCount: 2, pool: { ownerUid: 'u_0', name: 'Main Pool', joinCode: MAIN },
  league: { commissioner: true, uid: 'u_0', coms: [], pools: [{ id: 'p_test', name: 'Main Pool', code: MAIN, ownerUid: 'u_0' }] },
  mine: { leagues: [{ id: 'p_test', name: 'Main Pool', players: 2, runs: true }] }, ...o });
const player = (o = {}) => ({ startISO: START, playerCount: 2, pool: { ownerUid: 'u_3', name: 'Main Pool', joinCode: MAIN },
  mine: { leagues: [{ id: 'p_test', name: 'Main Pool', players: 2, runs: false }] }, ...o });

const browser = await chromium.launch();
async function open(url, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(s => { try { localStorage.setItem('ps_name', 'Lee'); if (s) localStorage.setItem('ps_sub', s); } catch (e) {} }, o.sub || '');
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(url) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(url + '/__plan', { data: plan });
  await page.goto(url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(o.wait || 1800);
  const T = sel => page.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
  const vis = sel => page.evaluate(s => { const e = document.querySelector(s); if (!e) return false;
    const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);
  const log = pre => page.evaluate(p => window.__ps.log.filter(x => x.startsWith(p)), pre);
  const finish = async () => { for (let i = 0; i < 10 && await vis('#ob'); i++) {
    const sk = await page.$('#obSkip'); const go = await page.$('#obGo:not([hidden])');
    if (sk && await sk.isVisible()) await sk.click(); else if (go && await go.isVisible()) await go.click(); else break;
    await page.waitForTimeout(700); } await page.waitForTimeout(1000); };
  const league = async () => { await page.click('.tab[data-tab="settings"]'); await page.waitForTimeout(500);
    await page.evaluate(() => { const b = document.querySelector('#subSeg [data-sub="league"]'); if (b) b.click(); }); await page.waitForTimeout(500); };
  const profile = async () => { await page.evaluate(() => { const b = document.querySelector('#subSeg [data-sub="profile"]'); if (b) b.click(); }); await page.waitForTimeout(500); };
  return { ctx, page, errs, T, vis, log, finish, league, profile };
}
/* Everything that leads to another league, as one list of what is on screen. */
const ways = a => a.page.evaluate(() => {
  const seen = s => [...document.querySelectorAll(s)].some(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  const words = document.body.innerText;
  return { yourLeagues: seen('#myOpt .yl-card'), plus: seen('#lgHead .lgh-plus'), joinTile: seen('[data-pl="joinopen"]'), startTile: seen('[data-pl="startopen"]'),
    banner: seen('#sban .sban'), startWords: /Start a league/.test(words), publicWords: /Join a public pool/.test(words) };
});

async function suite(url) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 300); };
  let bn = 0;
  const block = async fn => { bn++; try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + 'block ' + bn + ': ' + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  await block(async () => { // 1. closed: whoever runs the pool
    const a = await open(url, { ...runs(), leaguesOpen: false });
    const w0 = await ways(a);
    ok('1 closed: no small-league banner offering a public pool on Picks', !w0.banner && !w0.publicWords, J(w0));
    await a.league();
    const w = await ways(a);
    ok('1 closed: no Your leagues list, no Join with a code, no Start a league, no + in the header', !w.yourLeagues && !w.plus && !w.joinTile && !w.startTile && !w.startWords, J(w));
    ok('1 closed: the League tab still has the pool and the commissioner tools', /Main Pool/.test(await a.T('#lgHead') || '') && await a.vis('#raceOpt') && await a.vis('#ntOpen') && await a.vis('#rmOpen'), (await a.T('#tkOpt') || '').slice(0, 80));
    ok('1 closed: the phone never asks the desk for a list of leagues', (await a.log('leagueMine')).length === 0, J(await a.log('league')));
    await a.profile();
    ok('1 closed: the Profile tab is all there', await a.vis('#pcard') && /\bEDIT\b/i.test(await a.T('#pcard') || '') && !!(await a.page.$('#pcard [data-ps="edit"]')), await a.T('#pcard'));
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 2. closed: a player
    const a = await open(url, { ...player(), leaguesOpen: false });
    await a.league();
    const w = await ways(a);
    ok('2 closed: a player sees no way to another league either', !w.yourLeagues && !w.plus && !w.joinTile && !w.startTile && !w.banner, J(w));
    ok('2 closed: a player still has Who\'s playing and the invite to this pool', await a.vis('#plOpt') && /Who.s playing/.test(await a.T('#plOpt') || ''), await a.T('#plOpt'));
    /* v1.86.0 (audit finding 6) leaving would put them straight back in the one pool. */
    await a.page.click('#subSeg [data-sub="profile"]'); await a.page.waitForTimeout(400);
    ok('2 closed: no Leave on Profile; Delete my account stays', !(await a.vis('#pfLeaveRow')) && await a.vis('#pfOpt [data-ps="delete"]'));
    await a.page.click('#pfOpt [data-ps="delete"]'); await a.page.waitForTimeout(500);
    ok('2 closed: the delete sheet is only about deleting, with no Leave button', (await a.T('#psDeleteT')) === 'Delete your account?' && !(await a.page.$('#dlList .dl-leave')) && /Main Pool|league/i.test(await a.T('#dlList') || ''), await a.T('#psDelete'));
  });

  await block(async () => { // 3. closed: a brand-new account with no code
    const a = await open(url, { ...fresh(), leaguesOpen: false });
    ok('3 closed: a new account is never asked how it wants to play', !/How do you want to play\?/.test(await a.T('#obBody') || '') && (await a.log('leaguePublic')).length === 0, await a.T('#obBody'));
    await a.page.waitForTimeout(1200);
    ok('3 closed: it joins the one pool, by its code, and opens the app', (await a.log('joinPool:')).includes('joinPool:' + MAIN) && !(await a.vis('#ob')), J(await a.log('joinPool')));
  });

  await block(async () => { // 4. as the page ships
    const a = await open(url, { ...runs(), leaguesOpen: 'default' });
    await a.league();
    const w = await ways(a);
    ok('4 as shipped: the page\'s own setting decides', SHIPS_OPEN ? (w.yourLeagues && w.startTile) : (!w.yourLeagues && !w.startTile && !w.plus), J({ SHIPS_OPEN, ...w }));
  });

  await block(async () => { // 5. open (the test copy): the checks can see what they hide
    const a = await open(url, { ...runs(), leaguesOpen: true });
    const w0 = await ways(a);
    await a.league();
    const w = await ways(a);
    ok('5 open: the banner, Your leagues, Join, Start and the + are all there', w0.banner && w.yourLeagues && w.plus && w.joinTile && w.startTile, J({ w0, w }));
    await a.ctx.close();
    const b = await open(url, { ...fresh(), leaguesOpen: true });
    ok('5 open: a new account is asked how it wants to play', /How do you want to play\?/.test(await b.T('#obBody') || ''), await b.T('#obBody'));
  });
  return { out, notes };
}

const MUTATIONS = [
  ['O1', 'the leagues list ignores the setting', "function mineOn(){ return LEAGUES_OPEN&&!DEMO&&", "function mineOn(){ return !DEMO&&",
    ['1 closed: no Your leagues list, no Join with a code, no Start a league, no + in the header', '2 closed: a player sees no way to another league either', '1 closed: the phone never asks the desk for a list of leagues']],
  /* O2 only where leagues ship open: in the live copy the banner also waits
     for the list of leagues, which a closed page never asks for, so this
     line is a second guard there and removing it alone changes nothing. */
  ['O2', 'the banner ignores the setting', "  if(!LEAGUES_OPEN)return false;   // v1.85.0 no public pools offered while leagues are closed\n", "",
    SHIPS_OPEN ? ['1 closed: no small-league banner offering a public pool on Picks'] : []],
  ['O6', 'Leave shows while closed', "DEMO||!LEAGUES_OPEN||!name||runs||", "DEMO||!name||runs||",
    ['2 closed: no Leave on Profile; Delete my account stays']],
  ['O7', 'the delete sheet offers Leave while closed', "LEAGUES_OPEN?`<button type=\"button\" class=\"dl-leave\"", "true?`<button type=\"button\" class=\"dl-leave\"",
    ['2 closed: the delete sheet is only about deleting, with no Leave button']],
  ['O3', 'a new account is offered a public pool', "  if(!d.leagues.length){ if(!LEAGUES_OPEN)return 'default'; await obCommishAsk(); return 'play'; }", "  if(!d.leagues.length){ await obCommishAsk(); return 'play'; }",
    ['3 closed: a new account is never asked how it wants to play', '3 closed: it joins the one pool, by its code, and opens the app']],
  ['O5', 'signed in with no league: the old sign-in screens instead of the pool', "          if(w==='default'&&!LEAGUES_OPEN&&typeof PS.joinPool==='function'){", "          if(false){",
    ['3 closed: it joins the one pool, by its code, and opens the app']],
  ['O4', 'the override is ignored', "const LEAGUES_OPEN=typeof window.__LEAGUES_OPEN__==='boolean'?window.__LEAGUES_OPEN__:LEAGUES_OPEN_DEFAULT;", "const LEAGUES_OPEN=LEAGUES_OPEN_DEFAULT;",
    SHIPS_OPEN ? ['1 closed: no Your leagues list, no Join with a code, no Start a league, no + in the header'] : ['5 open: the banner, Your leagues, Join, Start and the + are all there']],
];

function serve(file, port) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  if (!MAIN) throw new Error('could not read DEFAULT_JOIN from index.html');
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC);
  let srv = await serve(f0, PORT);
  console.log(`1. Leagues closed, as it is (this page ships ${SHIPS_OPEN ? 'OPEN' : 'CLOSED'}, main pool ${MAIN})`);
  const res0 = await suite('http://127.0.0.1:' + PORT); srv.kill();
  for (const [n, g] of Object.entries(res0.out)) say(g, n, res0.notes[n] || '');
  if (res0.notes.__stopped) say(false, 'every block ran to the end', res0.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      if (!expect.length) { console.log(`  skip ${id} ${what}: not a break in this copy (see its note)`); continue; }
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const unknown = expect.filter(x => !(x in res0.out));
      if (unknown.length) { say(false, `${id} ${what}`, 'names a check that does not exist: ' + unknown.join(' | ')); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, SRC.replace(find, replace));
      srv = await serve(f, PORT);
      const res = (await suite('http://127.0.0.1:' + PORT)).out; srv.kill();
      const missed = expect.filter(x => res[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { await browser.close(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
