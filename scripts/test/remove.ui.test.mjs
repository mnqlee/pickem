/* v1.85.0 REMOVE A PLAYER, WITH UNDO (ROADMAP slice 4c): the row under the
   league's settings for whoever runs it, the list (never yourself), the
   check before anything changes, Undo for 30 days, Let back in after
   that, what a refusal and a slow desk look like, and nothing for a
   player or a public pool. The real index.html at phone size, against
   the stand-in desk in app-serve.mjs.

     node scripts/test/remove.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8202. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-remove-'));
const PORT = +(process.env.RM_PORT || 8202);
const DAY = 864e5;
const J = JSON.stringify;
const START = new Date(Date.now() - 9 * 7 * DAY + 2 * DAY).toISOString();
const OLD = [{ uid: 'u_77', name: 'Old Pete', at: new Date(Date.now() - 40 * DAY).toISOString(), left: 0 },
  { uid: 'u_78', name: 'Recent Rita', at: new Date(Date.now() - 18 * DAY).toISOString(), left: 12 }];
const runs = (o = {}) => ({ startISO: START, pool: { ownerUid: 'u_0', name: 'Sunday Crew', joinCode: 'SUN234' },
  league: { commissioner: true, uid: 'u_0', coms: [], pools: [{ id: 'p_test', name: 'Sunday Crew', code: 'SUN234', ownerUid: 'u_0' }] },
  removed: OLD, ...o });

const browser = await chromium.launch();
async function open(url, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.w || 390, height: 844 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('ps_name', 'Lee'); localStorage.setItem('ps_sub', 'league'); } catch (e) {} });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(url) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(url + '/__plan', { data: plan });
  await page.goto(url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  const T = sel => page.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
  const vis = sel => page.evaluate(s => { const e = document.querySelector(s); if (!e) return false;
    const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);
  const log = pre => page.evaluate(p => window.__ps.log.filter(x => x.startsWith(p)), pre);
  const rows = () => page.$$eval('#rmSheet [data-rm]', bs => bs.map(b => b.dataset.rm));
  return { ctx, page, errs, T, vis, log, rows };
}

async function suite(url) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 300); };
  let bn = 0;
  const block = async fn => { bn++; try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + 'block ' + bn + ': ' + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };
  const league = async a => { await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(800); };

  await block(async () => { // 1. the row, the list, the check, remove, undo, let back in
    const a = await open(url, runs());
    await league(a);
    ok('1 whoever runs the league sees Remove a player', /^Remove a player Their picks stay on the board\. Undo for 30 days\. Remove$/.test(await a.T('#rmOpen') || ''), await a.T('#rmOpen'));
    await a.page.click('#rmOpen'); await a.page.waitForTimeout(600);
    ok('1 a tap opens the sheet, named for the league', await a.vis('#rmSheet') && /^Remove a player Sunday Crew/.test(await a.T('#rmSheet') || ''), await a.T('#rmSheet'));
    const r0 = await a.rows();
    ok('1 everyone else is listed, by name, never yourself', J(r0) === J(['u_4', 'u_2', 'u_7', 'u_1', 'u_6', 'u_5', 'u_3']), J(r0));
    ok('1 it asked who was removed, for this league', J(await a.log('leagueRemoved:')) === J(['leagueRemoved:p_test']), J(await a.log('leagueRemoved:')));
    const gone = await a.T('#rmSheet .rm-list');
    ok('1 someone removed 18 days ago can still be undone, and it says how long', /Recent Rita 12 days left to undo Undo/.test(gone || ''), gone);
    ok('1 someone removed over 30 days ago can only be let back in', /Old Pete Removed more than 30 days ago Let back in/.test(gone || ''), gone);
    await a.page.click('#rmSheet [data-rm="u_2"]'); await a.page.waitForTimeout(250);
    ok('1 a tap asks first and changes nothing yet', /^Remove Dad\? From Sunday Crew Their picks and points stay on the board with an asterisk\. Their reminders stop, and the join code won't let them back in\. You can undo this for 30 days\. Not now Remove Dad$/.test(await a.T('#rmSheet') || '')
      && (await a.log('leagueRemove:')).length === 0, await a.T('#rmSheet'));
    await a.page.click('#rmNo'); await a.page.waitForTimeout(200);
    ok('1 Not now goes back to the list and changes nothing', (await a.rows()).length === 7 && (await a.log('leagueRemove:')).length === 0);
    await a.page.click('#rmSheet [data-rm="u_2"]'); await a.page.waitForTimeout(200);
    await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(200);
    ok('1 Escape on the check goes back to the list, sheet still open', await a.vis('#rmSheet') && (await a.rows()).length === 7);
    await a.page.click('#rmSheet [data-rm="u_2"]'); await a.page.waitForTimeout(200);
    await a.page.click('#rmGo'); await a.page.waitForTimeout(900);
    ok('1 Remove asks the desk once, for that player in this league', J(await a.log('leagueRemove:')) === J(['leagueRemove:p_test:u_2']), J(await a.log('leagueRemove:')));
    ok('1 it says so, and where Undo is', /^Dad removed\. Undo is under Removed\.$/.test(await a.T('#toast') || ''), await a.T('#toast'));
    ok('1 they are off the list at once', !(await a.rows()).includes('u_2'), J(await a.rows()));
    ok('1 the focus is kept in the sheet, on Done', await a.page.evaluate(() => document.activeElement && document.activeElement.id === 'rmDone'));
    const g2 = await a.T('#rmSheet .rm-list');
    ok('1 and under Removed with 30 days to undo', /Dad 30 days left to undo Undo/.test(g2 || ''), g2);
    await a.page.click('#rmSheet [data-undo="u_2"]'); await a.page.waitForTimeout(900);
    ok('1 Undo puts them back, picks and all', J(await a.log('leagueRestore:')) === J(['leagueRestore:p_test:u_2']) && /^Dad is back, picks and all$/.test(await a.T('#toast') || ''), J(await a.log('leagueRestore:')) + ' ' + await a.T('#toast'));
    ok('1 and they are on the list again', (await a.rows()).includes('u_2'), J(await a.rows()));
    await a.page.click('#rmSheet [data-allow="u_77"]'); await a.page.waitForTimeout(900);
    ok('1 Let back in clears the block for that player', (await a.log('leagueRestore:')).includes('leagueRestore:p_test:u_77:allow') && /^Old Pete can join again with the code$/.test(await a.T('#toast') || ''), J(await a.log('leagueRestore:')) + ' ' + await a.T('#toast'));
    await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(200);
    ok('1 Escape on the list closes the sheet, focus back on the row', !(await a.vis('#rmSheet')) && await a.page.evaluate(() => document.activeElement && document.activeElement.id === 'rmOpen'));
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 2. a refusal, a slow desk
    const a = await open(url, runs({ rmFail: 'That did not go through. Please try again.' }));
    await league(a);
    await a.page.click('#rmOpen'); await a.page.waitForTimeout(500);
    await a.page.click('#rmSheet [data-rm="u_3"]'); await a.page.waitForTimeout(200); await a.page.click('#rmGo'); await a.page.waitForTimeout(600);
    ok('2 a refusal keeps the check open, says so, and can be tried again', /did not go through/.test(await a.T('#rmErr') || '') && await a.page.$eval('#rmGo', b => !b.disabled && b.innerText === 'Remove Uncle Ray'), await a.T('#rmSheet'));
    await a.ctx.close();
    const b = await open(url, runs({ rmSlowMs: 1500 }));
    await league(b);
    await b.page.click('#rmOpen'); await b.page.waitForTimeout(500);
    await b.page.click('#rmSheet [data-rm="u_3"]'); await b.page.waitForTimeout(200); await b.page.click('#rmGo'); await b.page.waitForTimeout(300);
    await b.page.keyboard.press('Escape'); await b.page.waitForTimeout(150);
    await b.page.mouse.click(195, 40); await b.page.waitForTimeout(150);
    ok('2 while it is removing the sheet cannot be closed, and says Removing', await b.vis('#rmSheet') && /^Removing$/.test(await b.T('#rmGo') || ''), await b.T('#rmSheet'));
    await b.page.waitForTimeout(1600);
    ok('2 then it finishes as normal', J(await b.log('leagueRemove:')) === J(['leagueRemove:p_test:u_3']) && !(await b.rows()).includes('u_3'), J(await b.log('leagueRemove:')));
    await b.ctx.close();
    const c = await open(url, runs({ rsFail: 'That player is not on the removed list any more.' }));
    await league(c);
    await c.page.click('#rmOpen'); await c.page.waitForTimeout(600);
    await c.page.click('#rmSheet [data-undo="u_78"]'); await c.page.waitForTimeout(700);
    ok('2 a refused Undo says why', /not on the removed list/.test(await c.T('#rmErr') || ''), await c.T('#rmSheet'));
    await c.ctx.close();
    const d = await open(url, runs({ rsFail: 'x', rsCode: 'player_name_taken', rsAllowOk: true }));
    await league(d);
    await d.page.click('#rmOpen'); await d.page.waitForTimeout(600);
    await d.page.click('#rmSheet [data-undo="u_78"]'); await d.page.waitForTimeout(700);
    ok('2 an Undo refused because the name is taken says so to the commissioner', (await d.T('#rmErr')) === "Someone here now goes by Recent Rita, so they can't be put back as they were. Let them back in to join with another name.", await d.T('#rmErr'));
    ok('2 and offers Let back in instead, so it is never a dead end', !!(await d.page.$('#rmSheet [data-allow="u_78"]')) && !(await d.page.$('#rmSheet [data-undo="u_78"]')), await d.T('#rmSheet .rm-list'));
    ok('2 the focus goes to the message', await d.page.evaluate(() => document.activeElement && document.activeElement.id === 'rmErr'));
    await d.page.click('#rmSheet [data-allow="u_78"]'); await d.page.waitForTimeout(700);
    ok('2 Let back in then works', (await d.log('leagueRestore:')).includes('leagueRestore:p_test:u_78:allow') && /^Recent Rita can join again with the code$/.test(await d.T('#toast') || ''), J(await d.log('leagueRestore:')));
    await d.ctx.close();
    const e = await open(url, runs({ rmFail: 'You are not in that league any more.', rmCode: 'not_member' }));
    await league(e);
    await e.page.click('#rmOpen'); await e.page.waitForTimeout(500);
    await e.page.click('#rmSheet [data-rm="u_3"]'); await e.page.waitForTimeout(200); await e.page.click('#rmGo'); await e.page.waitForTimeout(600);
    ok('2 removing someone who already left says so about them, not about you', (await e.T('#rmErr')) === 'Uncle Ray already left this league.', await e.T('#rmErr'));
    await e.ctx.close();
    const f = await open(url, runs({ rmListFail: true }));
    await league(f);
    await f.page.click('#rmOpen'); await f.page.waitForTimeout(600);
    ok('2 a list that could not load says so, not that nobody was removed', /^Couldn't check who was removed\. Try again$/.test(await f.T('#rmLoadErr') || ''), await f.T('#rmSheet'));
    await f.page.evaluate(() => { window.__rmListOk = true; }); await f.page.click('#rmRetry'); await f.page.waitForTimeout(600);
    ok('2 Try again loads it', /Old Pete/.test(await f.T('#rmSheet .rm-list') || '') && !(await f.page.$('#rmLoadErr')), await f.T('#rmSheet .rm-list'));
  });

  await block(async () => { // 3. the narrowest phone
    const a = await open(url, runs(), { w: 320 });
    await league(a);
    await a.page.click('#rmOpen'); await a.page.waitForTimeout(600);
    const fit = await a.page.evaluate(() => { const sh = document.getElementById('rmSheet'); const bad = [];
      sh.querySelectorAll('.rm-btn').forEach(b => { const r = b.getBoundingClientRect(); if (r.right > innerWidth - 4 || r.left < 0) bad.push(b.innerText); });
      return { bad, wide: document.documentElement.scrollWidth > innerWidth }; });
    ok('3 at 320 every button fits, nothing scrolls sideways', !fit.bad.length && !fit.wide, J(fit));
  });

  await block(async () => { // 4. who does not see it
    const a = await open(url, { startISO: START, pool: { name: 'Old Crew', ownerUid: 'u_3', joinCode: 'OLD234' } });
    await league(a);
    ok('4 a player has no Remove a player', !(await a.page.$('#rmOpen')));
    await a.ctx.close();
    const b = await open(url, { startISO: START, pool: { name: 'Flea Flicker', ownerUid: 'u_0', public: true, joinCode: 'PUB234' } });
    await league(b);
    ok('4 a public pool has none', !(await b.page.$('#rmOpen')));
  });
  return { out, notes };
}

const MUTATIONS = [
  ['R1', 'no check: a tap removes', "if(p){ RM.who=p; RM.view='confirm'; RM.err=''; rmDraw(); } return; }", "if(p){ RM.who=p; rmGo(); } return; }", ['1 a tap asks first and changes nothing yet']],
  ['R2', 'you are on your own list', "return nowPlayers().filter(u=>u!==ME&&u!==boss&&!RM.gone.has(u))", "return nowPlayers().filter(u=>!RM.gone.has(u))", ['1 everyone else is listed, by name, never yourself']],
  ['R3', 'a removed player stays listed', "    RM.gone.add(who.uid);", "", ['1 they are off the list at once']],
  ['R4', 'a refusal says nothing', "RM.busy=false; RM.err=rmSays(err,who.name,false); rmDraw();", "RM.busy=false; rmDraw();", ['2 a refusal keeps the check open, says so, and can be tried again']],
  ['R5', 'closable mid-way', "function rmClose(){ const S=RM.sheet; if(!S||!S.sh.classList.contains('on')||RM.busy)return;", "function rmClose(){ const S=RM.sheet; if(!S||!S.sh.classList.contains('on'))return;", ['2 while it is removing the sheet cannot be closed, and says Removing']],
  ['R6', 'Undo is sent as Let back in', "rmUndo(u.dataset.undo||u.dataset.allow, !!u.dataset.allow)", "rmUndo(u.dataset.undo||u.dataset.allow, true)", ['1 Undo puts them back, picks and all']],
  ['R7', 'a player sees the tools', "  const d=raceDoc(), on=!!d&&!d.public&&runsHereNow()&&!DEMO;", "  const d=raceDoc(), on=!!d&&!d.public&&!DEMO;", ['4 a player has no Remove a player']],
  ['R8', 'past 30 days still offers Undo', "+(x.left>0&&!RM.stuck.has(x.uid)?`<button", "+(true?`<button", ['1 someone removed over 30 days ago can only be let back in']],
  ['R9', 'Undo keeps them off the list', "RM.gone.delete(uid); RM.stuck.delete(uid);", "RM.stuck.delete(uid);", ['1 and they are on the list again']],
  ['R11', 'Undo refused is a dead end', "if(!allow&&err&&(err.code==='player_name_taken'||err.code==='league_full'))RM.stuck.add(uid);", "", ['2 and offers Let back in instead, so it is never a dead end']],
  ['R12', 'the player-facing line', "  if(c==='not_member')return `${nm} already left this league.`;\n", "", ['2 removing someone who already left says so about them, not about you']],
  ['R13', 'a failed list looks empty', "try{ RM.list=await PS.leagueRemoved(d.id); }catch(e){ RM.list='err'; }", "try{ RM.list=await PS.leagueRemoved(d.id); }catch(e){ RM.list=[]; }", ['2 a list that could not load says so, not that nobody was removed']],
  ['R14', 'focus dropped after a remove', "    rmDraw(); rmFocus(); rmLoad();\n    toast(`${who.name} removed.", "    rmDraw(); rmLoad();\n    toast(`${who.name} removed.", ['1 the focus is kept in the sheet, on Done']],
  ['R10', 'Escape on the check closes everything', "if(RM.view==='confirm'&&!RM.busy){ RM.view='list'; RM.err=''; rmDraw(); } else rmClose();", "rmClose();", ['1 Escape on the check goes back to the list, sheet still open']],
];

function serve(file, port) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC);
  let srv = await serve(f0, PORT);
  console.log('1. Remove a player, as it is');
  const res0 = await suite('http://127.0.0.1:' + PORT); srv.kill();
  for (const [n, g] of Object.entries(res0.out)) say(g, n, res0.notes[n] || '');
  if (res0.notes.__stopped) say(false, 'every block ran to the end', res0.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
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
