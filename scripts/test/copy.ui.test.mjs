/* v1.75.1 COPY MY PICKS TO ANOTHER LEAGUE: THE SCREENS.

   Lee, Dec 2026: one message at the end of Picks, "Your picks are in, copy
   to another league", only for someone who plays in two or more leagues
   and has everything in. Everyone else keeps "You're set". Tapping it opens
   the copy sheet, which starts on "Only fill the blanks".

   Run:  node copy.ui.test.mjs          (starts its own app-serve, port 8196)
         NOMUT=1 node copy.ui.test.mjs  (skip the on-purpose breaks)
   The data layer underneath is graded by copy.data.test.mjs. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;
const PORT = 8196, BASE = 'http://127.0.0.1:' + PORT, DAY = 864e5;
const L1 = { id: 'p_test', name: 'Old Crew', players: 12 }, L2 = { id: 'p_two', name: 'Work League', players: 9 }, L3 = { id: 'p_three', name: 'Family', players: 6 };
let browser;
async function serve(appFile) {
  const srv = spawn('node', [ROOT + 'scripts/test/app-serve.mjs'], { env: { ...process.env, PORT: String(PORT), APP_FILE: appFile }, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('server did not start')), 15000);
    srv.stdout.on('data', d => { if (/ready/.test(d)) { clearTimeout(t); res(); } }); });
  return srv;
}
async function open(plan) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); page.setDefaultTimeout(6000);
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  await page.request.post(BASE + '/__plan', { data: { startISO: new Date(Date.now() + 3 * DAY).toISOString(), weeks: 2,
    pool: { name: 'Old Crew', ownerUid: 'u_1', joinCode: 'OLD234' }, playerCount: 12, ...plan } });
  await page.goto(BASE + '/');
  await page.waitForFunction(() => { const b = document.getElementById('boot'); return !b || b.classList.contains('hide'); }, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const T = sel => page.$eval(sel, e => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
  const rows = () => page.$$eval('#cpList .cpr', a => a.map(r => ({ name: r.querySelector('b') ? r.querySelector('b').textContent : '', sub: r.querySelector('i') ? r.querySelector('i').textContent : '',
    on: r.getAttribute('aria-checked') === 'true', res: r.querySelector('.res') ? r.querySelector('.res').textContent : '' })));
  /* On AND actually visible: a sheet inside a hidden view has the class but shows nothing. */
  const sheetOn = async () => (await page.$eval('#psCopy', e => e.classList.contains('on')).catch(() => false)) && await page.isVisible('#psCopy');
  const tapEnd = async () => { await page.evaluate(() => { scrollTo(0, 1e6); }); await page.click('#pdone'); await page.waitForTimeout(700); };
  return { ctx, page, errors, T, rows, sheetOn, tapEnd };
}

async function checks(appFile, only) {
  const res = [];
  const ok = (id, name, cond, info = '') => res.push({ id, name, pass: !!cond, info: String(info).slice(0, 300) });
  const want = id => !only || only.includes(id);
  const srv = await serve(appFile);
  const grp = async (id, fn) => { if (!want(id)) return; try { await fn(); } catch (e) { ok(id, 'group ran to the end', false, String(e).split('\n')[0]); } };
  try {
    /* A. one league: nothing changes */
    await grp('A', async () => {
      const s = await open({ mine: { leagues: [L1] } });
      ok('A', 'one league, all in: the end still says "You\'re set"', (await s.T('#pdone')) === "All 16 picked and your tiebreaker is in. You're set.", await s.T('#pdone'));
      ok('A', 'and it is not a button', (await s.page.$eval('#pdone', e => e.getAttribute('role'))) === 'status' && !(await s.page.$eval('#pdone', e => e.dataset.copy)));
      await s.tapEnd();
      ok('A', 'tapping it opens nothing', !(await s.sheetOn()));
      ok('A', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
    });
    /* B. two or more leagues */
    await grp('B', async () => {
      const s = await open({ mine: { leagues: [L1, L2, L3] } });
      ok('B', 'three leagues, all in: the end reads "Your picks are in, copy to another league"', /^Your picks are in, copy to another league ›$/.test(await s.T('#pdone')), await s.T('#pdone'));
      ok('B', 'and it is a button', (await s.page.$eval('#pdone', e => e.getAttribute('role'))) === 'button');
      await s.ctx.close();
      const n = await open({ mine: { leagues: [L1, L2] }, myPickCount: 10 });
      ok('B', 'picks not finished: it still says what is left, no copy', /^6 games left to pick/.test(await n.T('#pdone')) && !(await n.page.$eval('#pdone', e => e.dataset.copy)), await n.T('#pdone'));
      await n.ctx.close();
      const u = await open({ mine: { leagues: [L1, L2] }, unstaked: 3 });
      ok('B', 'picked but not ranked: it says ranks are missing, no copy', /^3 picks still need a rank/.test(await u.T('#pdone')), await u.T('#pdone'));
      await u.ctx.close();
      const w = await open({ mine: { leagues: [L1, L2], slowMs: 2500 } });
      const first = await w.T('#pdone');
      await w.page.waitForTimeout(2600);
      ok('B', 'when the league list arrives late, the message changes once it is known', /You're set/.test(first) && /copy to another league/.test(await w.T('#pdone')), first + ' -> ' + await w.T('#pdone'));
      ok('B', 'no errors', w.errors.length === 0, w.errors[0]);
      await w.ctx.close();
    });
    /* C. the sheet */
    await grp('C', async () => {
      const s = await open({ mine: { leagues: [L1, L2, L3] }, copy: { other: { p_two: { picks: {}, tb: null } } } });
      const ids = await s.page.evaluate(() => [...document.querySelectorAll('#slate .card')].map(c => c.dataset.game).filter(Boolean));
      await s.page.evaluate(() => { window.__mineAsked = 0; });
      await s.tapEnd();
      ok('C', 'tapping the message opens the copy sheet', await s.sheetOn());
      ok('C', 'titled with the week and the league it copies from', (await s.T('#psCopyT')) === 'Copy your Week 1 picks' && (await s.T('#cpFrom')) === 'From Old Crew', await s.T('#psCopyT') + ' / ' + await s.T('#cpFrom'));
      ok('C', 'it checks the league list with the desk first', (await s.page.evaluate(() => window.__mineAsked)) >= 1);
      const r = await s.rows();
      ok('C', 'lists the other leagues, never the one you are in', r.length === 2 && r.map(x => x.name).join() === 'Work League,Family', JSON.stringify(r));
      ok('C', 'both ticked to start', r.every(x => x.on));
      ok('C', 'each says how far along it is', r.every(x => x.sub === 'Nothing picked yet'), JSON.stringify(r));
      ok('C', 'starts on "Only fill the blanks"', (await s.page.$eval('#cpSeg [data-cpm="fill"]', b => b.getAttribute('aria-pressed'))) === 'true');
      ok('C', 'the button counts the leagues', (await s.T('#cpGo')) === 'Copy to 2 leagues' && !(await s.page.$eval('#cpGo', b => b.disabled)));
      await s.page.click('#cpList [data-cpi="1"]'); await s.page.waitForTimeout(150);
      ok('C', 'untick one and it says 1 league', (await s.T('#cpGo')) === 'Copy to 1 league', await s.T('#cpGo'));
      await s.page.click('#cpList [data-cpi="0"]'); await s.page.waitForTimeout(150);
      ok('C', 'untick both and the button is off', await s.page.$eval('#cpGo', b => b.disabled));
      await s.page.click('#cpList [data-cpi="0"]'); await s.page.click('#cpList [data-cpi="1"]'); await s.page.waitForTimeout(150);
      await s.page.click('#cpGo'); await s.page.waitForTimeout(800);
      const cp = await s.page.evaluate(() => window.__copies || []);
      ok('C', 'copy goes to each chosen league once, with the mode shown', cp.length === 2 && cp.map(c => c.pid).join() === 'p_two,p_three' && cp.every(c => c.mode === 'fill' && c.wk === 1), JSON.stringify(cp.map(c => [c.pid, c.mode, c.wk])));
      ok('C', 'nothing is sent to the league you are in', !cp.some(c => c.pid === 'p_test'));
      ok('C', 'every game is copied, with its team', cp[0] && Object.keys(cp[0].writes).length === ids.length && ids.length > 0, cp[0] && Object.keys(cp[0].writes).length + ' of ' + ids.length);
      const r2 = await s.rows();
      ok('C', 'each league then shows Copied and its new count', r2.every(x => x.res === 'Copied' && x.sub === 'All 16 picked, tiebreaker in'), JSON.stringify(r2));
      ok('C', 'a toast names them', (await s.T('#toast')) === 'Copied to Work League and Family', await s.T('#toast'));
      ok('C', 'the button becomes Done, and Done closes the sheet', (await s.T('#cpGo')) === 'Done' && (await (async () => { await s.page.click('#cpGo'); await s.page.waitForTimeout(400); return !(await s.sheetOn()); })()));
      ok('C', 'v1.79.0 then the end says it is done, and is not a button', (await s.T('#pdone')) === "Copied to your other leagues. You're set." && (await s.page.$eval('#pdone', e => e.getAttribute('role'))) === 'status', await s.T('#pdone'));
      ok('C', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
    });
    /* D. what the sheet says before copying */
    await grp('D', async () => {
      const s = await open({ mine: { leagues: [L1, L2] } });
      const ids = await s.page.evaluate(() => [...document.querySelectorAll('#slate .card')].map(c => c.dataset.game).filter(Boolean));
      await s.ctx.close();
      // the other league holds six picks, all on the other team, ranks 11..16 so nothing clashes
      const other = Object.fromEntries(ids.slice(0, 6).map((id, k) => [id, { winner: 'ZZZ', weight: 11 + k }]));
      const t = await open({ mine: { leagues: [L1, L2] }, copy: { other: { p_two: { picks: other, tb: 40 } } } });
      await t.tapEnd();
      ok('D', 'a league with picks says how many', (await t.rows())[0].sub === '6 of 16 picked, tiebreaker in', JSON.stringify(await t.rows()));
      ok('D', 'fill: says its picks stay and only blanks are filled', (await t.T('#cpNote')).startsWith('Work League keeps its 6 picks. Only blank games are filled.'), await t.T('#cpNote'));
      ok('D', 'fill: says when a copied pick comes over without a rank', /(pick copies|picks copy) without a rank, because that rank is already used there\./.test(await t.T('#cpNote')), await t.T('#cpNote'));
      await t.page.click('#cpSeg [data-cpm="replace"]'); await t.page.waitForTimeout(150);
      ok('D', 'replace: says how many of theirs change', (await t.T('#cpNote')) === 'Work League has 6 picks already. Replacing changes 6 of them.', await t.T('#cpNote'));
      await t.page.click('#cpGo'); await t.page.waitForTimeout(700);
      const cp = await t.page.evaluate(() => window.__copies || []);
      ok('D', 'replace is what gets sent', cp.length === 1 && cp[0].mode === 'replace', JSON.stringify(cp.map(c => c.mode)));
      ok('D', 'no errors', t.errors.length === 0, t.errors[0]);
      await t.ctx.close();
      /* v1.79.0 fill leaves that league's own picks: not "copied", the offer stays */
      const f = await open({ mine: { leagues: [L1, L2] }, copy: { other: { p_two: { picks: other, tb: 40 } } } });
      await f.tapEnd(); await f.page.click('#cpGo'); await f.page.waitForTimeout(700);
      await f.page.click('#cpGo'); await f.page.waitForTimeout(400);
      ok('D', 'v1.79.0 after a fill that kept different picks, the end still offers the copy', /^Your picks are in, copy to another league/.test(await f.T('#pdone')), await f.T('#pdone'));
      await f.ctx.close();
    });
    /* E. when it fails, and a league removed since */
    await grp('E', async () => {
      const s = await open({ mine: { leagues: [L1, L2, L3] }, copy: { failWrite: ['p_two'] } });
      await s.tapEnd(); await s.page.click('#cpGo'); await s.page.waitForTimeout(800);
      const r = await s.rows();
      ok('E', 'a league that refused shows Not copied, the other Copied', r[0].res === 'Not copied' && r[1].res === 'Copied', JSON.stringify(r));
      ok('E', 'the toast says which one, and to try again', (await s.T('#toast')) === 'Not copied to Work League. Try again.', await s.T('#toast'));
      ok('E', 'the sheet stays open with only the failed one ticked, ready to try again', (await s.sheetOn()) && r[0].on && !r[1].on && (await s.T('#cpGo')) === 'Try again', JSON.stringify(r) + ' ' + await s.T('#cpGo'));
      ok('E', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
      const g = await open({ mine: { leagues: [L1, L2, L3], leaguesAfter: [L1, L2] } });
      await g.tapEnd();
      const rr = await g.rows();
      ok('E', 'a league the desk no longer lists is dropped before anything is written', rr.length === 1 && rr[0].name === 'Work League', JSON.stringify(rr));
      await g.page.click('#cpGo'); await g.page.waitForTimeout(700);
      ok('E', 'and nothing is copied into it', !(await g.page.evaluate(() => (window.__copies || []).some(c => c.pid === 'p_three'))));
      await g.ctx.close();
      const f = await open({ mine: { leagues: [L1, L2] }, copy: { failRead: ['p_two'] } });
      await f.tapEnd();
      ok('E', 'a league that cannot be read says so, and the button stays off', (await f.rows())[0].sub === "Couldn't read this league" && await f.page.$eval('#cpGo', b => b.disabled), JSON.stringify(await f.rows()));
      await f.ctx.close();
    });
    /* G. the review's cases */
    await grp('G', async () => {
      const s = await open({ mine: { leagues: [L1, L2] }, copy: { slowMs: 1500 } });
      await s.tapEnd();
      await s.page.waitForTimeout(1700);   // the slow first read
      await s.page.click('#cpGo'); await s.page.waitForTimeout(200);
      await s.page.keyboard.press('Escape'); await s.page.waitForTimeout(200);
      ok('G', 'while copying, the sheet cannot be closed and the button says Copying', (await s.sheetOn()) && (await s.T('#cpGo')) === 'Copying' && await s.page.$eval('#cpGo', b => b.disabled), await s.T('#cpGo'));
      await s.page.waitForTimeout(3500);
      ok('G', 'and it finishes in the same sheet', (await s.T('#cpGo')) === 'Done' && (await s.rows())[0].res === 'Copied', await s.T('#cpGo'));
      await s.ctx.close();
      const a = await open({ mine: { leagues: [L1, L2] } });
      const ids = await a.page.evaluate(() => [...document.querySelectorAll('#slate .card')].map(c => c.dataset.game).filter(Boolean));
      await a.ctx.close();
      const full = Object.fromEntries(ids.map((id, k) => [id, { winner: 'ZZZ', weight: k + 1 }]));
      const f = await open({ mine: { leagues: [L1, L2] }, copy: { other: { p_two: { picks: full, tb: 40 } } } });
      await f.tapEnd();
      ok('G', 'fill against a league with every game picked says so, not "already matches"', (await f.T('#cpNote')) === 'Work League already has a pick for every game.', await f.T('#cpNote'));
      await f.ctx.close();
      const clash = Object.fromEntries(ids.slice(0, 2).map((id, k) => [id, { winner: 'ZZZ', weight: 16 - k }]));
      const u = await open({ mine: { leagues: [L1, L2] }, copy: { other: { p_two: { picks: clash, tb: null } } } });
      await u.tapEnd(); await u.page.click('#cpGo'); await u.page.waitForTimeout(800);
      ok('G', 'after copying, the row still says how many came over without a rank', /, \d+ without a rank$/.test((await u.rows())[0].sub), JSON.stringify(await u.rows()));
      ok('G', 'and so does the toast', /came over without a rank\.$/.test(await u.T('#toast')), await u.T('#toast'));
      await u.ctx.close();
      const x = await open({ mine: { leagues: [L1, L2, L3] } });
      await x.tapEnd(); await x.page.click('#cpList [data-cpi="1"]'); await x.page.waitForTimeout(150);
      await x.page.click('#cpGo'); await x.page.waitForTimeout(800);
      ok('G', 'an unticked league is left alone', JSON.stringify(await x.page.evaluate(() => (window.__copies || []).map(c => c.pid))) === '["p_two"]', JSON.stringify(await x.page.evaluate(() => (window.__copies || []).map(c => c.pid))));
      await x.ctx.close();
      const m = await open({ mine: { leagues: [L1, L2], failAgain: true } });
      await m.tapEnd();
      ok('G', 'if the league check fails now, it says so and copies nothing, even with an older answer on hand', (await m.T('#cpNote')) === 'Could not check your leagues. Try again.' && await m.page.$eval('#cpGo', b => b.disabled), await m.T('#cpNote'));
      ok('G', 'no errors', m.errors.length === 0, m.errors[0]);
      await m.ctx.close();
    });
    /* F. keyboard and closing */
    await grp('F', async () => {
      const s = await open({ mine: { leagues: [L1, L2] } });
      await s.page.evaluate(() => scrollTo(0, 1e6)); await s.page.focus('#pdone'); await s.page.keyboard.press('Enter'); await s.page.waitForTimeout(700);
      ok('F', 'Enter on the message opens the sheet', await s.sheetOn());
      await s.page.keyboard.press('Escape'); await s.page.waitForTimeout(400);
      ok('F', 'Escape closes it', !(await s.sheetOn()));
      await s.tapEnd();
      ok('F', 'the sheet is drawn over the tab bar', await s.page.evaluate(() => { const g = document.getElementById('gbar').getBoundingClientRect(); const d = document.querySelector('.gdock'), was = d.inert; d.inert = false; const e = document.elementFromPoint(g.left + 30, g.top + 30); d.inert = was; return !!e && !!e.closest('#psCopy,#psScrim'); }));
      await s.page.click('#psCopy .ps-done'); await s.page.waitForTimeout(400);
      ok('F', 'Done in the corner closes it', !(await s.sheetOn()));
      ok('F', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
    });
  } finally { srv.kill(); }
  return res;
}

const BREAKS = [
  ['U1 one league is offered a copy (to itself)', "return list.filter(l=>l&&l.id&&l.id!==here);", "return list.filter(l=>l&&l.id);", 'A'],
  ['U2 the sheet starts on Replace', "CP.wk=state.week; CP.mode='fill';", "CP.wk=state.week; CP.mode='replace';", 'C'],
  ['U3 the league list is not checked before copying', "  const asks=MINE.ok||0;\n  await mineLoad(true);", "  const asks=(MINE.ok||0)-1;", 'E'],
  ['U4 the copy message shows before ranks are in', "      else if(allDone){ PD.done={n:open.length,tb:tbNeeded}; pdoneDraw(); }", "      else if(picked===open.length){ PD.done={n:open.length,tb:tbNeeded}; pdoneDraw(); }", 'B'],
  ['U5 the mode is ignored', "const x=await PS.copyPicksTo(r.id,CP.wk,mine,games,tbg,CP.mode);", "const x=await PS.copyPicksTo(r.id,CP.wk,mine,games,tbg,'fill');", 'D'],
  ['U6 a refused copy is shown as Copied', "r.res={...x,ok:x.failed===0&&x.tb!=='failed'};", "r.res={...x,ok:true};", 'E'],
  ['U7 unticked leagues are copied anyway', "const sel=CP.rows.filter(r=>r.on&&r.st&&r.st!=='err');\n  if(!sel.length)return;", "const sel=CP.rows.filter(r=>r.st&&r.st!=='err');\n  if(!sel.length)return;", 'G'],
  ['U8 the end line is not redrawn when the league list arrives', "    myRender();\n    try{ pdoneDraw(); }catch(_){}", "    myRender();", 'B'],
  ['U9 the sheet sits inside something hidden', "  <section class=\"psheet\" id=\"psCopy\"", "<div hidden>  <section class=\"psheet\" id=\"psCopy\"", 'C'],
  ['U10 the sheet can be closed mid-copy', "||(top==='psCopy'&&!!(typeof CP!=='undefined'&&CP.busy))", "", 'G'],
  ['U11 fill says "already matches" for a league full of other picks', "    if(nothing)note=CP.mode==='fill'?", "    if(nothing)note=false?", 'G'],
  ['U12 the no-rank count is dropped after copying', "+(r.res.unranked?`, ${r.res.unranked} without a rank`:'')", "", 'G'],
  ['U14 the end never says the copy is done', "  if(allIn){\n    pd.className='pdone set';", "  if(0){\n    pd.className='pdone set';", 'C'],
  ['U15 a fill that kept other picks counts as copied', "if(CP.mode==='replace')return true; try{", "return true; try{", 'D'],
  ['U13 an older desk answer is trusted when the new one fails', "if((MINE.ok||0)===asks){", "if(!MINE.asked){", 'G'],
];

browser = await chromium.launch();
let fails = 0, total = 0;
const real = await checks(ROOT + 'index.html');
for (const r of real) { total++; if (!r.pass) fails++; console.log(`  ${r.pass ? 'ok  ' : 'FAIL'} [${r.id}] ${r.name}${r.pass ? '' : '   ' + r.info}`); }
let caught = 0;
if (!process.env.NOMUT) {
  const src = fs.readFileSync(ROOT + 'index.html', 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copyui-'));
  for (const [name, find, repl, group] of BREAKS) {
    if (process.env.ONLY && !process.env.ONLY.split(',').some(x => name.startsWith(x + ' '))) continue;
    total++;
    if (src.split(find).length !== 2) { fails++; console.log(`  FAIL break ${name}: text to break found ${src.split(find).length - 1} times`); continue; }
    const f = path.join(dir, 'index.html'); fs.writeFileSync(f, src.replace(find, repl));
    const r = await checks(f, [group]);
    const red = r.filter(x => !x.pass);
    if (red.length) { caught++; console.log(`  ok   break ${name}: caught by "${red[0].name}"`); }
    else { fails++; console.log(`  FAIL break ${name}: nothing turned red`); }
  }
}
await browser.close();
console.log(`\n${total - fails} passed, ${fails} failed${process.env.NOMUT ? '' : ` (${caught} of ${BREAKS.length} breaks caught)`}`);
process.exit(fails ? 1 : 0);
