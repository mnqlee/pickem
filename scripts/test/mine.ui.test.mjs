/* YOUR LEAGUES and JOIN ANOTHER LEAGUE (v1.59.0): the list of the leagues
   I play in with Switch, and joining one more without leaving this one.
   The desk side (/mine and the index) is graded in league.test.mjs.

     node scripts/test/mine.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8084 (MINE_PORT to change). */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '../../index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-mine-'));
const PORT = +(process.env.MINE_PORT || 8084);
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString() };
const LEAGUES = [{ id: 'p_test', name: 'Old Crew', players: 5, runs: false }, { id: 'p_sun', name: 'Sunday Crew', players: 9, runs: false },
  { id: 'p_evil', name: '<img src=x onerror="window.__x=1">', players: 3, runs: false }];
const CODES = { SUN234: { poolId: 'p_new', name: 'Westside', players: 9 }, OLD234: { poolId: 'p_test', name: 'Old Crew', players: 5, already: true },
  FULL22: { error: 'league_full' }, NAME22: { poolId: 'p_nm', name: 'Westside', players: 9, taken: ['Lee', 'Lee B'] } };
const player = (m = {}) => ({ ...MID, members: ['Lee', 'Zoe', 'Ana', 'Coach K', 'Bo'], pool: { name: 'Old Crew', ownerUid: 'u_3', joinCode: 'OLD234' },
  mine: { leagues: LEAGUES, codes: CODES, ...m } });

const browser = await chromium.launch();
/* v1.66.0 the code box opens from "Join with a code", as a person would tap it. */
const jn = async p => { if (!(await p.isVisible('#jnCode').catch(() => false))) { await p.click('#myOpt [data-pl="joinopen"]'); await p.waitForTimeout(150); } };
async function open(base, plan, ctxIn) {
  const ctx = ctxIn || await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(base + '/__plan', { data: plan });
  await page.goto(base + '/'); await page.waitForTimeout(1300);
  const vis = s => page.evaluate(x => { const e = document.querySelector(x); return !!e && e.getBoundingClientRect().height > 0; }, s);
  const T = s => page.evaluate(x => { const e = document.querySelector(x); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, s);
  const log = () => page.evaluate(() => (window.__ps && window.__ps.log || []).filter(x => typeof x === 'string'));
  const opened = () => page.evaluate(() => { try { return sessionStorage.getItem('__opened'); } catch (e) { return null; } });
  return { ctx, page, errs, vis, T, log, opened, league: async () => { await page.click('.tab[data-tab="settings"]'); await page.waitForTimeout(900); } };
}
const sheetOn = p => p.evaluate(() => { const s = document.querySelector('#jnSheet'); return !!s && s.classList.contains('on'); });
async function suite(base) {
  const out = {}; const notes = {};
  const ok = (n, c, x = '') => { out[n] = !!c; if (!c) notes[n] = String(x).slice(0, 300); };
  const block = async fn => { try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + String(e.message || e).split('\n')[0] + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };
  await block(async () => {
    const a = await open(base, player({ againSlowMs: 4000 })); await a.league();
    /* v1.78.0 one list: name, the line under it, Viewing on the open one; a tap on another switches */
    const rows = await a.page.$$eval('#myOpt .yl-row', r => r.map(x => [x.querySelector('b').textContent, x.querySelector('.yl-r').textContent.trim(), x.querySelector('.yl-sub') ? x.querySelector('.yl-sub').textContent : '', x.dataset.pl === 'switch']));
    ok('Your leagues lists every league I play in, the open one first', rows.length === 3 && rows[0][0] === 'Old Crew' && rows[0][1] === 'Viewing', JSON.stringify(rows));
    ok('Switch is on every league but the open one', rows.length === 3 && !rows[0][3] && rows[1][3] && rows[2][3], JSON.stringify(rows));
    ok('each shows its head count', rows.some(r => r[0] === 'Sunday Crew' && /9 players/.test(r[2])), JSON.stringify(rows));
    ok('league names are text, never markup', await a.page.evaluate(() => !document.querySelector('#myOpt img') && !window.__x));
    // tampered switch: a league the desk never named
    await a.page.evaluate(() => { const b = document.querySelector('#myOpt [data-pl="switch"]'); b.dataset.id = 'p_stranger'; b.click(); });
    await a.page.waitForTimeout(300);
    ok('Switch refuses a league the desk did not list', (await a.opened()) === null, await a.opened());
    // join box
    await jn(a.page);
    const go = () => a.page.evaluate(() => document.querySelector('#jnGo').disabled);
    ok('Join waits for a whole code', await go() === true);
    await jn(a.page); await a.page.fill('#jnCode', 'sun-23'); await a.page.waitForTimeout(80);
    ok('five characters is not enough', await go() === true);
    await jn(a.page); await a.page.fill('#jnCode', 'zzz-999'); await a.page.waitForTimeout(80);
    ok('lowercase and a dash are fine', await go() === false);
    await a.page.click('#jnGo'); await a.page.waitForTimeout(300);
    ok('a wrong code says so in red, and nothing opens', (await a.T('#jnNote')) === 'That code does not match a league.' && !(await sheetOn(a.page)) && await a.vis('#jnNote .lg-bad'), await a.T('#jnNote'));
    await jn(a.page); await a.page.fill('#jnCode', 'full22'); await a.page.click('#jnGo'); await a.page.waitForTimeout(300);
    ok('a full league says so', (await a.T('#jnNote')) === 'This league is full. Ask your commissioner.', await a.T('#jnNote'));
    await jn(a.page); await a.page.fill('#jnCode', 'sun234'); await a.page.waitForTimeout(60);
    ok('typing again clears the old message', (await a.T('#jnNote')) === '', await a.T('#jnNote'));
    await a.page.click('#jnGo'); await a.page.waitForTimeout(400);
    ok('a right code opens the joined sheet', await sheetOn(a.page));
    ok('it names the league and says the picks are separate', (await a.T('#jnSheet')).replace(/^Done ?/, '') === "You're in: Westside 9 players. Your picks there are separate from Old Crew. Stay here Switch to Westside", await a.T('#jnSheet'));
    ok('joining did not switch the league open on this phone', (await a.opened()) === null && !(await a.log()).some(x => /^leagueOpen/.test(x)));
    ok('v1.74.0 the Join sheet gives way to it, and the code is not kept', await a.page.evaluate(() => !document.getElementById('psJoin').classList.contains('on') && !(document.getElementById('jnCode') && document.getElementById('jnCode').value)));
    ok('Your leagues now includes it', (await a.T('#myOpt')).includes('Westside'));
    await a.page.keyboard.press('Tab'); await a.page.keyboard.press('Tab'); await a.page.keyboard.press('Tab');
    ok('Tab stays inside the sheet', await a.page.evaluate(() => !!document.activeElement.closest('#jnSheet')));
    await a.page.click('#jnStay'); await a.page.waitForTimeout(250);
    ok('Stay here closes it and stays', !(await sheetOn(a.page)) && (await a.opened()) === null);
    await a.page.waitForTimeout(100);
    ok('v1.74.0 after "You\'re in", the focus goes back to the Join with a code row', await a.page.evaluate(() => document.activeElement && document.activeElement.dataset.pl === 'joinopen'));
    ok('no page errors', a.errs.length === 0, a.errs.join(' | '));
  });
  await block(async () => { // v1.79.0 that league already has this name
    const a = await open(base, player()); await a.league();
    await jn(a.page); await a.page.fill('#jnCode', 'name22'); await a.page.click('#jnGo'); await a.page.waitForTimeout(400);
    ok('names: a taken name asks for another right in the sheet', await a.vis('#jnName') && /Your name in Westside/.test(await a.T('#jnAsk')) && (await a.page.inputValue('#jnName')) === 'Lee' && !(await sheetOn(a.page)), await a.T('#jnAsk'));
    ok('names: the hint shows and Join is off', await a.vis('#jnHint') && /There's already a Lee in Westside\. Add your last initial, like Lee B\./.test(await a.T('#jnHint')) && await a.page.$eval('#jnGo', b => b.disabled), await a.T('#jnHint'));
    await a.page.fill('#jnName', 'Lee B'); await a.page.click('#jnGo'); await a.page.waitForTimeout(400);
    ok('names: a second taken name redraws the hint for that name', (await a.page.inputValue('#jnName')) === 'Lee B' && /There's already a Lee B in Westside\. Add your last initial, like Lee B B\./.test(await a.T('#jnHint')) && await a.vis('#jnHint'), await a.T('#jnAsk'));
    await a.page.fill('#jnName', 'Lee Bo'); await a.page.waitForTimeout(80);
    ok('names: a new name hides the hint and lights up Join', !(await a.vis('#jnHint')) && await a.page.$eval('#jnGo', b => !b.disabled));
    await a.page.click('#jnGo'); await a.page.waitForTimeout(400);
    ok('names: Join sends the new name and opens "You\'re in"', (await a.log()).includes('joinName:Lee Bo') && await sheetOn(a.page) && !(await a.vis('#jnName')), JSON.stringify(await a.log()));
    ok('names: no page errors', a.errs.length === 0, a.errs.join(' | '));
  });
  await block(async () => {
    const a = await open(base, player()); await a.league();
    await jn(a.page); await a.page.fill('#jnCode', 'SUN234'); await a.page.click('#jnGo'); await a.page.waitForTimeout(400);
    await a.page.click('#jnSwitch'); await a.page.waitForTimeout(600);
    ok('Switch to it opens that league', (await a.opened()) === 'p_new', await a.opened());
  });
  await block(async () => {
    const a = await open(base, player()); await a.league();
    await a.page.click('#myOpt [data-pl="switch"][data-id="p_sun"]'); await a.page.waitForTimeout(600);
    ok('Switch in Your leagues opens that league', (await a.opened()) === 'p_sun', await a.opened());
  });
  await block(async () => {
    const a = await open(base, player()); await a.league();
    await jn(a.page); await a.page.fill('#jnCode', 'OLD234'); await a.page.click('#jnGo'); await a.page.waitForTimeout(400);
    ok('the code of the league already open says "already in", no sheet', (await a.T('#jnNote')) === 'You are already in this league.' && !(await sheetOn(a.page)), await a.T('#jnNote'));
    await jn(a.page); await a.page.fill('#jnCode', 'SUN234'); await a.page.click('#jnGo'); await a.page.waitForTimeout(400);
    await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(250);
    ok('Escape closes the sheet', !(await sheetOn(a.page)));
  });
  await block(async () => {
    const a = await open(base, player({ joinSlowMs: 1500 })); await a.league();
    await jn(a.page); await a.page.fill('#jnCode', 'SUN234'); await a.page.click('#jnGo'); await a.page.waitForTimeout(250);
    ok('while joining the button says Joining and cannot be pressed again', (await a.T('#jnGo')) === 'Joining' && await a.page.evaluate(() => document.querySelector('#jnGo').disabled));
    await a.page.keyboard.press('Escape'); await a.page.evaluate(() => { const n = document.getElementById('jnNo'); if (n) n.click(); }); await a.page.waitForTimeout(150);
    ok('v1.74.0 while joining, Not now and Escape cannot close the sheet', await a.page.evaluate(() => document.getElementById('psJoin').classList.contains('on') && document.getElementById('jnNo').disabled));
    await a.page.evaluate(() => document.querySelector('#jnForm').requestSubmit()); await a.page.waitForTimeout(1700);
    ok('a second submit while busy asks once', (await a.log()).filter(x => /^leagueJoinCode:/.test(x)).length === 1, JSON.stringify(await a.log()));
  });
  await block(async () => {
    const a = await open(base, player({ leagues: [LEAGUES[0]] })); await a.league();
    ok('in one league only: just that league, marked Viewing, and Join with a code', JSON.stringify(await a.page.$$eval('#myOpt .yl-row', r => r.map(x => x.innerText.replace(/\s+/g, ' ').trim()))) === JSON.stringify(['O Old Crew 5 players Viewing'])
      && await a.vis('#myOpt .ytile[data-pl="joinopen"]') && await a.vis('#myOpt .ytile[data-pl="startopen"]'), await a.T('#myOpt'));
    ok('the code box is folded until Join with a code is tapped', !(await a.vis('#jnCode')) && await a.page.evaluate(() => !document.getElementById('psJoin').classList.contains('on')));
    await a.page.click('#myOpt [data-pl="joinopen"]'); await a.page.waitForTimeout(400);
    ok('a tap opens it with the cursor in the box', await a.vis('#jnCode') && await a.page.evaluate(() => document.activeElement && document.activeElement.id === 'jnCode'));
    /* v1.74.0 Lee's recording: the box sat at the foot of the page, under where the keyboard comes up */
    ok('v1.74.0 the code box comes down from the top of the screen, clear of the keyboard', await a.page.evaluate(() => { const sh = document.getElementById('psJoin').getBoundingClientRect(), c = document.getElementById('jnCode').getBoundingClientRect(); return sh.top <= 1 && c.bottom < innerHeight * 0.4; }));
    ok('v1.74.0 Not now sits above the red Join, and Join is last', await a.page.evaluate(() => { const n = document.getElementById('jnNo').getBoundingClientRect(), g = document.getElementById('jnGo').getBoundingClientRect(); return n.bottom <= g.top && document.querySelector('#jnForm').lastElementChild.id === 'jnGo'; }));
    await a.page.fill('#jnCode', 'AB'); await a.page.click('#jnNo'); await a.page.waitForTimeout(400);
    ok('v1.74.0 Not now closes it and the page wakes', await a.page.evaluate(() => !document.getElementById('psJoin').classList.contains('on') && !document.getElementById('settingsBox').inert));
    await a.page.waitForTimeout(100);
    ok('v1.74.0 closing hands the focus back to the Join with a code row', await a.page.evaluate(() => document.activeElement && document.activeElement.dataset.pl === 'joinopen'));
    await a.page.click('#myOpt [data-pl="joinopen"]'); await a.page.waitForTimeout(400);
    ok('v1.74.0 opened again, the half-typed code is gone', (await a.page.inputValue('#jnCode')) === '');
    await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(400);
    ok('v1.74.0 Escape closes it too', await a.page.evaluate(() => !document.getElementById('psJoin').classList.contains('on')));
  });
  await block(async () => {
    // remembered: second open draws the list before the desk answers
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const a = await open(base, player(), ctx); await a.league(); await a.page.close();
    const b = await open(base, player({ slowMs: 4000 }), ctx);
    await b.page.click('.tab[data-tab="settings"]'); await b.page.waitForTimeout(300);
    ok('on the next visit the list is drawn at once from this phone', await b.vis('#myOpt') && (await b.T('#myOpt')).includes('Sunday Crew'));
    const c = await open(base, player({ fail: 'try_again' }), ctx); await c.league();
    ok('a failed ask keeps the remembered list and shows no error', await c.vis('#myOpt') && !/did not go through/.test(await c.T('#myOpt')) && c.errs.length === 0, c.errs.join('|'));
    await c.page.click('#myOpt [data-pl="switch"][data-id="p_sun"]'); await c.page.waitForTimeout(500);
    ok('a remembered league is not opened while the desk cannot confirm it', (await c.opened()) === null, await c.opened());
    // removed from Sunday Crew since: the remembered list still shows it until the desk answers
    const d = await open(base, player({ slowMs: 1200, leagues: [LEAGUES[0], LEAGUES[2]] }), ctx);
    await d.page.click('.tab[data-tab="settings"]'); await d.page.waitForTimeout(250);
    const shown = (await d.T('#myOpt')) || '';
    await d.page.click('#myOpt [data-pl="switch"][data-id="p_sun"]'); await d.page.waitForTimeout(1800);
    ok('a tap on a remembered league waits for the desk, and a league I left is not opened', shown.includes('Sunday Crew') && (await d.opened()) === null && !(await d.T('#myOpt')).includes('Sunday Crew'), shown + ' -> ' + (await d.opened()));
    // someone else's remembered list on this phone
    await d.page.evaluate(() => { const k = Object.keys(localStorage).find(x => /^ps_mine_/.test(x)); const v = JSON.parse(localStorage.getItem(k)); v.uid = 'u_someone_else'; localStorage.setItem(k, JSON.stringify(v)); });
    await d.page.close();
    const e = await open(base, player({ fail: 'try_again' }), ctx); await e.league();
    ok("another person's remembered list on this phone is never used", (await e.page.locator('#myOpt [data-pl="switch"]').count()) === 0, await e.T('#myOpt'));
    await e.page.close();
    const f = await open(base, player(), ctx); await f.league();
    const had = await f.page.evaluate(() => Object.keys(localStorage).some(x => /^ps_mine_/.test(x)));
    f.page.on('dialog', dl => dl.accept());
    /* The stand-in signs the same person back in after the reload, and
       v1.61.0 asks the desk at boot; make that fail so what is left is
       only what sign-out left. */
    await f.page.request.post(base + '/__plan', { data: player({ fail: 'try_again' }) });
    await f.page.evaluate(() => document.querySelector('#logout').click()); await f.page.waitForTimeout(1500);
    const left = await f.page.evaluate(() => Object.keys(localStorage).some(x => /^ps_mine_/.test(x)));
    ok('signing out clears the remembered list', had && !left, had + ' ' + left);
  });
  await block(async () => {
    // a commissioner: leagues they run are listed once, marked Commissioner (v1.78.0)
    const me = 'u_000000000000000000000000';
    const plan = { ...player({ leagues: [LEAGUES[0], { id: 'p_mine', name: 'My Own', players: 4, runs: true }, LEAGUES[1]] }),
      league: { commissioner: true, uid: me, coms: [], pools: [{ id: 'p_mine', name: 'My Own', code: 'MYO234', ownerUid: me, members: [{ uid: me, name: 'Lee' }] }] } };
    const a = await open(base, plan); await a.league();
    ok('a league I run is not listed twice', ((await a.T('#myOpt')).match(/My Own/g) || []).length === 1 && /My Own Commissioner/.test(await a.T('#myOpt')), await a.T('#myOpt'));
  });
  return { out, notes };
}
const MUTATIONS = [
  ['MY30', 'a taken name in the sheet is a dead end', "    if(e&&e.code==='player_name_taken'){ const d=e.data||{}; JN.ask=", "    if(0){ const d=e.data||{}; JN.ask=", ['names: a taken name asks for another right in the sheet']],
  ['MY31', 'the sheet sends no name', "  try{ r=await PS.leagueJoinCode(code,asked||undefined); }", "  try{ r=await PS.leagueJoinCode(code); }", ['names: Join sends the new name and opens "You\'re in"']],
  ['MY33', 'the hint is not redrawn', "else if(!ak.querySelector('#jnName')||ak.dataset.k!==k){", "else if(!ak.querySelector('#jnName')){", ['names: a second taken name redraws the hint for that name']],
  ['MY32', 'Join on with the same name', "  if(go)go.disabled=JN.busy||jnClean(box&&box.value).length!==6||same;", "  if(go)go.disabled=JN.busy||jnClean(box&&box.value).length!==6;", ['names: the hint shows and Join is off']],
  ['MY1', 'the open league is not first', "return [...by.values()].sort((a,b)=>(a.id===here?-1:b.id===here?1:a.name.localeCompare(b.name)));", "return [...by.values()].sort((a,b)=>a.name.localeCompare(b.name));", ['Your leagues lists every league I play in, the open one first']],
  ['MY2', 'Switch on the open league too', "    if(isHere)return `<div class=\"my-row yl-row\">${who}<span class=\"yl-r\">Viewing</span></div>`;\n", "", ['Switch is on every league but the open one']],
  ['MY3', 'names as markup', "<div class=\"lg-who\"><b>${esc(l.name)}</b>${sub?", "<div class=\"lg-who\"><b>${l.name}</b>${sub?", ['league names are text, never markup']],
  ['MY4', 'any league can be switched to', "  if((MINE.list||[]).some(l=>l.id===id))lgSwitch(id,b);", "  lgSwitch(id,b);", ['Switch refuses a league the desk did not list']],
  ['MY5', 'join switches leagues at once', "      jnSheet(r);\n", "      jnSheet(r); PS.leagueOpen(r.poolId);\n", ['joining did not switch the league open on this phone']],
  ['MY6', 'no busy guard', "  if(JN.busy||code.length!==6)return;", "  if(code.length!==6)return;", ['a second submit while busy asks once']],
  ['MY7', 'the error is never shown', "    else JN.note={ok:false,text:String(e&&e.message||'That did not go through. Please try again.')};", "    else {}", ['a wrong code says so in red, and nothing opens']],
  ['MY8', 'a join is not added to the list', "      list.push({id:r.poolId,name:r.name,players:r.players,runs:false}); MINE.list=list; mineSet(list);", "", ['Your leagues now includes it']],
  ['MY9', 'not remembered', "MINE.ok=(MINE.ok||0)+1; mineSet(d.leagues); }", "MINE.ok=(MINE.ok||0)+1; }", ['on the next visit the list is drawn at once from this phone']],
  ['MY10', 'managed leagues listed twice', "    if(o.players==null)o.players=l.players; by.set(l.id,o); });", "    if(o.players==null)o.players=l.players; by.set(l.id+'+',{...o,id:l.id+'+'}); });", ['a league I run is not listed twice']],
  ['MY11', 'the open league code opens a sheet', "    if(r.poolId===here){ JN.note={ok:true,text:'You are already in this league.'}; }\n    else{", "    {", ['the code of the league already open says "already in", no sheet']],
  ['MY12', 'Tab leaves the sheet', "      else if(e.key==='Tab'){ const f=[...sh.querySelectorAll('button')];", "      else if(0){ const f=[...sh.querySelectorAll('button')];", ['Tab stays inside the sheet']],
  ['MY13', 'no Join with a code tile', '<div class="yl-tiles"><button type="button" class="ytile" data-pl="joinopen"', '<div class="yl-tiles"><button type="button" class="ytile" style="display:none" data-pl="joinopen"', ['in one league only: just that league, marked Viewing, and Join with a code']],
  ['MY20', 'the row opens nothing', "  else if(b.dataset.pl==='joinopen'||b.dataset.pl==='joinfocus')jnSheetOpen();", "  else if(0)jnSheetOpen();", ['a tap opens it with the cursor in the box']],
  ['MY22', 'Not now does nothing', "if(e.target.closest&&e.target.closest('#jnNo')&&PS_STACK", "if(0&&e.target.closest&&e.target.closest('#jnNo')&&PS_STACK", ['v1.74.0 Not now closes it and the page wakes']],
  ['MY21', 'the code sheet comes up from the bottom', ".psheet.ps-from-top{top:0;bottom:auto;", ".psheet.ps-from-top{", ['v1.74.0 the code box comes down from the top of the screen, clear of the keyboard']],
  ['MY23', 'closing keeps the half-typed code', "JN.ask=null; JN.pname=''; const j=$('#jnCode'); if(j)j.value='';", "JN.ask=null; JN.pname='';", ['v1.74.0 opened again, the half-typed code is gone']],
  ['MY24', 'Join above Not now', '      <button type="button" class="lg-go gn-ghost" id="jnNo">Not now</button>\n      <button type="submit" class="lg-go gn-keep" id="jnGo" disabled>Join</button></form>', '      <button type="submit" class="lg-go gn-keep" id="jnGo" disabled>Join</button>\n      <button type="button" class="lg-go gn-ghost" id="jnNo">Not now</button></form>', ['v1.74.0 Not now sits above the red Join, and Join is last']],
  ['MY26', 'closing "You\'re in" drops the focus', "sh.classList.remove('on'); jnFocusRow(); };", "sh.classList.remove('on'); };", ['v1.74.0 after "You\'re in", the focus goes back to the Join with a code row']],
  ['MY27', 'a join on its way can be closed', "||(top==='psJoin'&&!!JN.busy)", "", ['v1.74.0 while joining, Not now and Escape cannot close the sheet']],
  ['MY25', 'a join leaves the code sheet open behind', "      if(PS_STACK[PS_STACK.length-1]==='psJoin')psClose();", "", ['v1.74.0 the Join sheet gives way to it, and the code is not kept']],
  ['MY15', 'a remembered league opens without asking', "  if(!MINE.asked){\n    const label=b.textContent;", "  if(0){\n    const label=b.textContent;", ['a tap on a remembered league waits for the desk, and a league I left is not opened', 'a remembered league is not opened while the desk cannot confirm it']],
  ['MY16', "another person's list is used", "return v&&v.uid===lgUid()&&Array.isArray(v.list)?v.list:null;", "return v&&Array.isArray(v.list)?v.list:null;", ["another person's remembered list on this phone is never used"]],
  ['MY17', 'sign-out keeps the list', "  keptClear(); psForget();\n  location.reload();", "  location.reload();", ['signing out clears the remembered list']],
  ['MY14', 'the dash is not allowed', "  return s.replace(/[\\s-]/g,'').toUpperCase();", "  return s.replace(/\\s/g,'').toUpperCase();", ['lowercase and a dash are fine']],
];
function serve(file) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC);
  let srv = await serve(f0); console.log('1. Your leagues and joining another, as they are');
  const base = await suite('http://127.0.0.1:' + PORT); srv.kill();
  for (const [n, g] of Object.entries(base.out)) say(g, n, base.notes[n] || '');
  if (base.notes.__stopped) say(false, 'every block ran to the end', base.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, rep, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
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
