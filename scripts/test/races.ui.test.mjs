/* v1.77.0 STANDINGS AND GRID (Lee, Dec 3 2026): races inside the Season
   tab (the two half-seasons and custom races), the Week 1 and Week 10 tip,
   the commissioner's switch, Sitting out, Not playing this week, the
   short tiebreaker, the Rivals sheet from Profile, and the Standings
   gutter. The real index.html at phone size, against app-serve.mjs.

     node scripts/test/races.ui.test.mjs     (NOMUT=1 skips part 2, ONLY=R1,R2 runs those breaks)

   Starts its own app-serve on port 8177. Part 2 breaks index.html on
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-races-'));
const DAY = 864e5;
/* The week of the next kickoff is W: weeks 1 to W-1 are final. */
const at = W => new Date(Date.now() - (W - 1) * 7 * DAY + 2 * DAY).toISOString();
const ME = 'u_0';
const base = (W, pool, o = {}) => ({ startISO: at(W), weeks: Math.max(W, 2), playerCount: 12, recPts: 50, recHits: 8,
  pool: { name: 'Sunday Crew', joinCode: 'SUN234', ownerUid: ME, ...pool }, ...o });

const browser = await chromium.launch();
async function open(url, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  if (o.init) await ctx.addInitScript(o.init, o.arg);
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(url) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(url + '/__plan', { data: plan });
  await page.goto(url + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  const T = sel => page.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
  const vis = sel => page.evaluate(s => { const e = document.querySelector(s); if (!e) return false;
    const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);
  const tab = async t => { await page.click(`#grow .tab[data-tab="${t}"]`); await page.waitForTimeout(450); };
  const season = async () => { await page.click('#standTabs .subtab[data-stand="season"]'); await page.waitForTimeout(250); };
  /* Standings on the Season table (one tap), then the menu (a second). */
  const toSeason = async () => { await tab('standings');
    if (!(await page.$eval('#standTabs .subtab[data-stand="season"]', b => b.classList.contains('on')))) await season(); };
  const menu = async () => { await toSeason(); if (!(await vis('#racePop'))) await season();
    return page.$$eval('#racePop [data-race]', a => a.map(x => x.textContent.replace(/\s+/g, ' ').trim())); };
  const label = () => page.$eval('#standTabs .subtab[data-stand="season"]', b => b.textContent.trim());
  const pts = () => page.$$eval('#board .row:not(.rfield) .pts b', a => a.map(x => +x.textContent));
  const log = () => page.evaluate(() => window.__ps.log.filter(x => /^leagueRaces:/.test(x)));
  return { ctx, page, errs, T, vis, tab, season, toSeason, menu, label, pts, log };
}

async function suite(url) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 300); };
  let bn = 0;
  const block = async fn => { bn++; try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + 'block ' + bn + ': ' + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  await block(async () => { // 1. the menu and the races, for the commissioner
    const a = await open(url, base(12, { races: true, customRaces: [{ from: 5, to: 8 }] }));
    await a.toSeason();
    ok('1 the Season tab carries the arrow', await a.page.$eval('#standTabs .subtab[data-stand="season"]', b => !!b.querySelector('svg.cv') && b.getAttribute('aria-haspopup') === 'menu'));
    const m = await a.menu();
    ok('1 the menu lists Season, both halves, the custom race and + Custom race', m.join('|') === 'Season ✓|Week 1-9|Week 10-18|Week 5-8|+ Custom race', m.join('|'));
    ok('1 only the custom race can be removed', (await a.page.$$eval('#racePop [data-rrm]', x => x.map(b => b.dataset.rrm))).join() === '5-8');
    const seasonPts = await (async () => { await a.page.click('#racePop [data-race="season"]'); await a.page.waitForTimeout(300); return a.pts(); })();
    ok('1 the season counts all eleven finished weeks', seasonPts.length === 12 && seasonPts.every(p => p === 550), seasonPts.join());
    await a.menu(); await a.page.click('#racePop [data-race="10-18"]'); await a.page.waitForTimeout(350);
    ok('1 picking a race renames the tab: Week 10-18', await a.label() === 'Week 10-18', await a.label());
    const p2 = await a.pts();
    ok('1 the race counts only its own weeks (10 and 11)', p2.length === 12 && p2.every(p => p === 100), p2.join());
    ok('1 the menu closes after a pick', !(await a.vis('#racePop')));
    await a.menu(); await a.page.click('#racePop [data-race="1-9"]'); await a.page.waitForTimeout(350);
    const p1 = await a.pts();
    ok('1 Week 1-9 counts nine weeks', await a.label() === 'Week 1-9' && p1.every(p => p === 450), (await a.label()) + ' ' + p1.join());
    ok('1 no trophy legend inside a race', !(await a.page.$('#board .trolegend')));
    await a.tab('grid'); await a.tab('standings');
    ok('1 every visit to Standings starts back on Season', await a.label() === 'Season', await a.label());
    await a.toSeason(); await a.season();
    await a.page.evaluate(() => document.querySelector('.wklab').click()); await a.page.waitForTimeout(200);
    ok('1 a tap anywhere else closes the menu', !(await a.vis('#racePop')));
    await a.season(); await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(150);
    ok('1 Escape closes it too, and the tab says it is closed', !(await a.vis('#racePop')) && await a.page.$eval('#standTabs .subtab[data-stand="season"]', b => b.getAttribute('aria-expanded') === 'false'));
    await a.page.click('#standTabs .subtab[data-stand="week"]'); await a.page.waitForTimeout(250);
    ok('1 This Week has no arrow menu and keeps its name', (await a.T('#standTabs .subtab[data-stand="week"]')).toUpperCase() === 'THIS WEEK' && !(await a.vis('#racePop')));
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 2. a player, a league with nothing, a public pool
    const a = await open(url, base(12, { ownerUid: 'u_7', races: true, customRaces: [{ from: 5, to: 8 }] }));
    const m = await a.menu();
    ok('2 a player sees the races but cannot add or remove', m.join('|') === 'Season ✓|Week 1-9|Week 10-18|Week 5-8' && !(await a.page.$('#racePop [data-rrm]')), m.join('|'));
    await a.ctx.close();
    const b = await open(url, base(12, { ownerUid: 'u_7' }));
    await b.toSeason(); await b.season();
    ok('2 a league without races: no arrow, and Season opens no menu', !(await b.page.$('#standTabs .subtab[data-stand="season"] svg')) && !(await b.vis('#racePop')));
    await b.ctx.close();
    const c = await open(url, base(12, { ownerUid: 'u_7', public: true, races: false, customRaces: [{ from: 5, to: 8 }] }));
    const mc = await c.menu();
    ok('2 a public pool always has both halves and never a custom race', mc.join('|') === 'Season ✓|Week 1-9|Week 10-18', mc.join('|'));
    await c.ctx.close();
    const d = await open(url, base(12, { public: true }));
    const md = await d.menu();
    ok('2 even running a public pool, no + Custom race', !md.some(x => /Custom/.test(x)), md.join('|'));
    await d.tab('settings'); await d.page.click('#subSeg [data-sub="league"]'); await d.page.waitForTimeout(250);
    ok('2 and no half-season switch for a public pool', !(await d.vis('#raceOpt')));
    const e = await open(url, base(12, { ownerUid: 'u_0' }));
    const me = await e.menu();
    ok('2 the commissioner of a league with no races gets Season and + Custom race', me.join('|') === 'Season ✓|+ Custom race', me.join('|'));
  });

  await block(async () => { // 3. adding and removing a custom race
    const a = await open(url, base(12, { races: true }));
    await a.menu(); await a.page.click('#racePop [data-race="add"]'); await a.page.waitForTimeout(400);
    ok('3 + Custom race opens the sheet', await a.vis('#psRace'));
    ok('3 the sheet title has no subtitle', (await a.T('#psRace .ps-ttl')) === 'Custom race', await a.T('#psRace .ps-ttl'));
    const rng0 = await a.page.$eval('#raceRng', e => e.textContent.replace(/\s+/g, ' ').trim());
    ok('3 it starts at this week, to Week 18 at most', rng0.replace(/ /g, '') === 'From−Week12+To−Week18+', rng0);
    const ring = await a.page.$eval('#psRace .st button', b => { const s = getComputedStyle(b); return { bg: s.backgroundColor, bw: s.borderTopWidth, r: s.borderTopLeftRadius, c: s.color }; });
    ok('3 the − and + are red rings, not filled', ring.bg === 'rgba(0, 0, 0, 0)' && parseFloat(ring.bw) >= 1 && ring.r === '50%' && /^rgb\(229, 89, 78\)/.test(ring.c), JSON.stringify(ring));
    ok('3 no box around each stepper', await a.page.$eval('#raceRng .st', d => { const s = getComputedStyle(d); return s.borderTopWidth === '0px' && (s.backgroundColor === 'rgba(0, 0, 0, 0)' || s.backgroundColor === 'transparent'); }));
    ok('3 To cannot go past Week 18', await a.page.$eval('#raceRng [data-rstep="to:1"]', b => b.disabled));
    for (let i = 0; i < 11; i++) await a.page.click('#raceRng [data-rstep="from:-1"]');
    ok('3 Weeks 1 to 18 is the season itself: Add is off and says why', await a.page.$eval('#raceGo', b => b.disabled) && /season itself/.test(await a.T('#raceNote')), await a.T('#raceNote'));
    for (let i = 0; i < 9; i++) await a.page.click('#raceRng [data-rstep="to:-1"]');
    ok('3 a half that is already on is refused', (await a.T('#raceRng')).includes('Week 1 +') && /already there/.test(await a.T('#raceNote')) && await a.page.$eval('#raceGo', b => b.disabled), await a.T('#raceRng') + ' / ' + await a.T('#raceNote'));
    ok('3 From cannot pass To', await a.page.$eval('#raceRng [data-rstep="from:-1"]', b => b.disabled));
    for (let i = 0; i < 4; i++) await a.page.click('#raceRng [data-rstep="from:1"]');
    await a.page.click('#raceRng [data-rstep="to:-1"]');
    ok('3 Weeks 5-8 can be added', (await a.T('#raceRng')).includes('Week 5') && (await a.T('#raceRng')).includes('Week 8') && !(await a.page.$eval('#raceGo', b => b.disabled)), await a.T('#raceRng'));
    await a.page.click('#raceGo'); await a.page.waitForTimeout(500);
    const lg = await a.log();
    ok('3 Add asks the desk for exactly that race', lg.length === 1 && lg[0] === 'leagueRaces:p_test:{"add":{"from":5,"to":8}}', lg.join(' '));
    ok('3 the sheet closes and the new race is on screen', !(await a.vis('#psRace')) && await a.label() === 'Week 5-8', await a.label());
    ok('3 a toast says it was added', /Week 5-8 added/.test(await a.T('#toast')), await a.T('#toast'));
    const m = await a.menu();
    ok('3 the menu lists it, checked', m.includes('Week 5-8 ✓'), m.join('|'));
    await a.page.click('#racePop [data-rrm="5-8"]'); await a.page.waitForTimeout(300);
    ok('3 the first tap on Remove only asks: Remove?', (await a.page.evaluate(() => { const b = document.querySelector('#racePop [data-rrm="5-8"]'); return b && b.textContent; })) === 'Remove?' && (await a.log()).length === 1 && await a.vis('#racePop'));
    ok('3 Remove is a full-size tap target', await a.page.$eval('#racePop [data-rrm="5-8"]', b => b.getBoundingClientRect().height >= 44));
    await a.page.click('#racePop [data-rrm="5-8"]'); await a.page.waitForTimeout(500);
    const lg2 = await a.log();
    ok('3 Remove asks the desk to remove it', lg2[1] === 'leagueRaces:p_test:{"remove":{"from":5,"to":8}}', lg2.join(' '));
    ok('3 removing the race on screen goes back to Season', await a.label() === 'Season' && !(await a.menu()).some(x => /5-8/.test(x)), await a.label());
    ok('3 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 4. three is the limit; a refusal is shown
    const a = await open(url, base(12, { customRaces: [{ from: 2, to: 4 }, { from: 5, to: 8 }, { from: 11, to: 14 }] }));
    await a.menu(); await a.page.click('#racePop [data-race="add"]'); await a.page.waitForTimeout(400);
    ok('4 with three custom races, Add is off and says remove one first', await a.page.$eval('#raceGo', b => b.disabled) && /3 custom races/.test(await a.T('#raceNote')), await a.T('#raceNote'));
    await a.ctx.close();
    const b = await open(url, base(12, {}, { fail: { leagueRaces: true } }));
    await b.menu(); await b.page.click('#racePop [data-race="add"]'); await b.page.waitForTimeout(400);
    await b.page.click('#raceGo'); await b.page.waitForTimeout(500);
    ok('4 a desk refusal keeps the sheet open with the reason', await b.vis('#psRace') && /stub failure/.test(await b.T('#raceNote')) && await b.label() === 'Season', await b.T('#raceNote'));
    ok('4 and the button is usable again', !(await b.page.$eval('#raceGo', x => x.disabled)));
  });

  await block(async () => { // 5. the tip, Week 10
    const a = await open(url, base(10, { races: true }));
    await a.tab('standings');
    const tip = await a.T('#raceTip');
    ok('5 Week 10: the tip names the second half race', tip === 'New · Second Half Race: Weeks 10-18 Season standings still count all 18 weeks ×', tip);
    ok('5 only New is red', await a.page.$eval('#raceTip em', e => getComputedStyle(e).color) !== await a.page.$eval('#raceTip b', e => getComputedStyle(e).color));
    const ax = await a.page.evaluate(() => { const cv = document.querySelector('#standTabs .subtab[data-stand="season"] .cv').getBoundingClientRect(); const t = document.querySelector('#raceTip .tip');
      const s = getComputedStyle(t, '::before'), r = t.getBoundingClientRect(); return Math.abs((r.left + parseFloat(getComputedStyle(t).getPropertyValue('--ax'))) - (cv.left + cv.width / 2)); });
    ok('5 its pointer sits under the Season arrow', ax < 2, ax);
    await a.page.click('#raceTipX'); await a.page.waitForTimeout(200);
    ok('5 × hides it', (await a.T('#raceTip')) === '');
    await a.page.click('#standTabs .subtab[data-stand="week"]'); await a.page.waitForTimeout(200);
    ok('5 and it stays hidden for the rest of that visit', (await a.T('#raceTip')) === '');
    await a.tab('picks'); await a.tab('standings');
    ok('5 the second visit shows it again', /Second Half Race/.test(await a.T('#raceTip')));
    await a.tab('picks'); await a.tab('standings');
    ok('5 the third visit too', /Second Half Race/.test(await a.T('#raceTip')));
    await a.tab('picks'); await a.tab('standings');
    ok('5 never a fourth', (await a.T('#raceTip')) === '');
    ok('5 counted per phone', await a.page.evaluate(() => JSON.parse(localStorage.getItem('ps_rtip_p_test_2026_10')).n === 3));
    await a.ctx.close();
    const b = await open(url, base(10, { races: true }));
    await b.toSeason(); await b.season();
    ok('5 tapping the Season arrow opens the menu', await b.vis('#racePop'));
    ok('5 and ends the tip for good', (await b.T('#raceTip')) === '' && await b.page.evaluate(() => JSON.parse(localStorage.getItem('ps_rtip_p_test_2026_10')).done === true));
    await b.page.evaluate(() => document.querySelector('.wklab').click()); await b.tab('picks'); await b.tab('standings');
    ok('5 so the next visit has no tip', (await b.T('#raceTip')) === '');
  });

  await block(async () => { // 6. the tip, Week 1, and when it never shows
    const a = await open(url, base(1, { races: true }));
    await a.tab('standings');
    ok('6 Week 1: the tip names the first half race', /^New · First Half Race: Weeks 1-9 Season standings still count all 18 weeks/.test(await a.T('#raceTip') || ''), await a.T('#raceTip'));
    await a.ctx.close();
    const b = await open(url, base(5, { races: true }));
    await b.tab('standings');
    ok('6 Week 5: no tip', (await b.T('#raceTip')) === '');
    await b.ctx.close();
    const c = await open(url, base(10, {}));
    await c.tab('standings');
    ok('6 Week 10 without the halves: no tip', (await c.T('#raceTip')) === '');
    await c.ctx.close();
    const d = await open(url, base(10, { races: true }));
    ok('6 not on the Picks tab', (await d.T('#raceTip')) === '');
  });

  await block(async () => { // 7. the commissioner's switch
    const a = await open(url, base(12, { races: true }));
    await a.tab('settings'); await a.page.click('#subSeg [data-sub="league"]'); await a.page.waitForTimeout(250);
    ok('7 the commissioner sees Sunday Crew settings: Half-season races, on', /^Sunday Crew settings Half-season races Weeks 1-9 and 10-18, beside the season( New join code The code now is [A-Z0-9]+ New code)? Note to the league At the top of everyone's app for 7 days Write Remove a player Their picks stay on the board\. Undo for 30 days\. Remove$/.test(await a.T('#raceOpt')) && await a.page.$eval('#raceSw', b => b.getAttribute('aria-checked') === 'true'), await a.T('#raceOpt'));
    ok('7 one card, not a box inside a box', await a.page.$eval('#raceOpt', e => getComputedStyle(e).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(e).paddingTop === '0px'));
    await a.page.click('#raceSw'); await a.page.waitForTimeout(400);
    ok('7 turning it off asks the desk', (await a.log()).join() === 'leagueRaces:p_test:{"on":false}', (await a.log()).join());
    ok('7 the switch reads off', await a.page.$eval('#raceSw', b => b.getAttribute('aria-checked') === 'false'));
    const m = await a.menu();
    ok('7 and the halves leave the menu', m.join('|') === 'Season ✓|+ Custom race', m.join('|'));
    await a.ctx.close();
    const b = await open(url, base(12, { ownerUid: 'u_7', races: true }));
    await b.tab('settings'); await b.page.click('#subSeg [data-sub="league"]'); await b.page.waitForTimeout(250);
    ok('7 a player never sees the switch', !(await b.vis('#raceOpt')));
    await b.ctx.close();
    const c = await open(url, base(12, { races: false }, { fail: { leagueRaces: true } }));
    await c.tab('settings'); await c.page.click('#subSeg [data-sub="league"]'); await c.page.waitForTimeout(250);
    await c.page.click('#raceSw'); await c.page.waitForTimeout(400);
    ok('7 a refused switch goes back to how it was', await c.page.$eval('#raceSw', b => b.getAttribute('aria-checked') === 'false') && /stub failure/.test(await c.T('#toast')), await c.T('#toast'));
  });

  await block(async () => { // 8. Sitting out
    const off = { picked: 0, pts: 0, hits: 0 };
    const a = await open(url, base(12, { races: true }, { recPts: null, recHits: null, stdWeek: { u_3: { 10: off, 11: off }, u_5: { 10: { pts: 0, hits: 0 }, 11: { pts: 0, hits: 0 } }, u_6: { 11: off } } }));
    await a.toSeason();
    const f = await a.T('#sitFold');
    ok('8 two players with no picks in the last two weeks fold into Sitting out', f === '2 Sitting out · no picks in 2 weeks ›', f);
    const names = await a.page.$$eval('#board .row .who b', x => x.map(b => b.textContent));
    const all = await a.page.evaluate(() => window.__plan && 0);
    ok('8 they are not in the table above it', await a.page.$$eval('#board > .row', x => x.length) === 10, String(names.length));
    ok('8 one week off is not sitting out', await a.page.$$eval('#board > .row[data-pu="u_6"]', x => x.length) === 1);
    ok('8 an older record without the count still folds (no hits, no points)', !(await a.page.$('#board > .row[data-pu="u_5"]')));
    await a.page.click('#sitFold'); await a.page.waitForTimeout(250);
    const open2 = await a.page.$$eval('#board .sitrows .row', x => x.map(r => r.dataset.pu + ':' + r.querySelector('.rank').textContent.trim()));
    ok('8 a tap opens them, keeping their real place numbers', open2.length === 2 && open2.every(s => /^u_[35]:\d+$/.test(s)) && open2.map(s => +s.split(':')[1]).every(n => n >= 1 && n <= 12), open2.join());
    ok('8 the fold says it is open', await a.page.$eval('#sitFold', b => b.getAttribute('aria-expanded') === 'true'));
    await a.page.click('.wk[data-wk="11"]'); await a.page.waitForTimeout(600);
    await a.page.click('#standTabs .subtab[data-stand="week"]'); await a.page.waitForTimeout(300);
    ok('8 never on This Week (a finished week, so its table is full)', !(await a.page.$('#sitFold')) && await a.page.$$eval('#board > .row', x => x.length) >= 12);
    await a.page.click('.wk[data-wk="12"]'); await a.page.waitForTimeout(500);
    await a.page.click('#standTabs .subtab[data-stand="season"]'); await a.page.waitForTimeout(250);
    await a.menu(); await a.page.click('#racePop [data-race="1-9"]'); await a.page.waitForTimeout(300);
    ok('8 a race that ended before those weeks keeps everyone, its leader included', !(await a.page.$('#sitFold')) && await a.page.$$eval('#board > .row', x => x.length) === 12);
    await a.ctx.close();
    const c = await open(url, base(12, {}, { recPts: null, recHits: null, stdWeek: { u_3: { 9: off, 10: off } }, stdSkip: [11] }));
    await c.toSeason();
    ok('8 before the scorer has written the latest week, the fold uses the two weeks it has', (await c.T('#sitFold')) === '1 Sitting out · no picks in 2 weeks ›', await c.T('#sitFold'));
    await c.ctx.close();
    const b = await open(url, base(12, {}, { me: 3, recPts: null, recHits: null, stdWeek: { u_3: { 10: off, 11: off } } }));
    await b.toSeason();
    ok('8 never you', !(await b.page.$('#sitFold')));
  });

  await block(async () => { // 9. Not playing this week, on the Grid
    const a = await open(url, base(12, {}, { sitOut: ['u_4', 'u_9', 'u_0'], noPicks: true }));
    await a.page.click('.wk[data-wk="11"], #wkStrip [data-w="11"], [data-week="11"]').catch(() => {});
    await a.tab('grid');
    if (!(await a.page.$('#gridFold'))) { await a.page.evaluate(() => { const b = [...document.querySelectorAll('button,[role=button],.wk')].find(x => x.textContent.trim().startsWith('11')); b && b.click(); }); await a.page.waitForTimeout(600); }
    const f = await a.T('#gridFold');
    ok('9 players with no pick in a game that has started fold into one row', f === '2 Not playing this week ›', f);
    ok('9 the count sits on the left', await a.page.$eval('#gridFold', b => b.firstElementChild.firstElementChild.className === 'cnt'));
    ok('9 never you: you stay in the table', await a.page.evaluate(() => !!document.querySelector('#gridBody tbody tr.me:not(.gout)')));
    const rowsBefore = await a.page.$$eval('#gridBody tbody tr.gout', x => x.length);
    await a.page.click('#gridFold'); await a.page.waitForTimeout(300);
    ok('9 closed, then a tap opens the two rows below it', rowsBefore === 0 && await a.page.$$eval('#gridBody tbody tr.gout', x => x.length) === 2);
    ok('9 the fold row is thin', await a.page.$eval('#gridFold', b => b.getBoundingClientRect().height <= 40), await a.page.$eval('#gridFold', b => b.getBoundingClientRect().height));
    ok('9 The pool row reads in white', await a.page.evaluate(() => { const n = document.querySelector('#gridBody tr.poolrow .pname, #gridBody tr.poolrow .pn, #gridBody tr.poolrow td:first-child b'); return !n || getComputedStyle(n).color === getComputedStyle(document.body).getPropertyValue('--paper').trim() || /250, 247, 241/.test(getComputedStyle(n).color); }));
    ok('9 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 10. the tiebreaker, the Rivals sheet, the gutter, the FAQ
    const a = await open(url, base(12, {}, { rivals: { u_0: ['u_3', 'u_5'] } }));
    await a.tab('settings'); await a.page.click('#subSeg [data-sub="profile"]'); await a.page.waitForTimeout(250);
    await a.page.click('#pfOpt [data-ps="riv"]'); await a.page.waitForTimeout(400);
    ok('10 Profile Rivals opens Your rivals in place', await a.vis('#infoSheet') && (await a.page.textContent('#infoTitle')) === 'Your rivals' && await a.page.evaluate(() => document.body.dataset.tab) === 'settings', await a.T('#infoTitle'));
    const dones = await a.page.$$eval('#infoSheet button', x => x.filter(b => { const r = b.getBoundingClientRect(); return r.width > 0 && /done/i.test(b.textContent + (b.getAttribute('aria-label') || '')); }).length);
    ok('10 one Done, the red pill', dones === 1, dones);
    ok('10 the sheet explains Hunting you', /Hunting you means you just became their rival/.test(await a.T('#infoBody')), await a.T('#infoBody'));
    await a.page.click('#infoSheet [data-rvgo="pick"]'); await a.page.waitForTimeout(500);
    ok('10 only Change rivals goes to Standings', await a.page.evaluate(() => document.body.dataset.tab) === 'standings');
    await a.ctx.close();
    const b = await open(url, base(12, {}));
    await b.toSeason();
    const g = await b.page.evaluate(() => { const r = e => document.querySelector(e).getBoundingClientRect(); const row = r('#board .row'), st = r('#standTabs'), me = document.querySelector('#v-standings .mebar');
      const m = me && me.getBoundingClientRect(); return { st: [Math.round(st.left - row.left), Math.round(row.right - st.right)], me: m && m.width ? [Math.round(m.left - row.left), Math.round(row.right - m.right)] : null, vw: innerWidth, right: Math.round(st.right) }; });
    ok('10 the Standings tabs sit inside the same gutter as the rows', Math.abs(g.st[0]) <= 1 && Math.abs(g.st[1]) <= 1 && g.right <= g.vw - 10, JSON.stringify(g));
    ok('10 so does the You bar', !g.me || (Math.abs(g.me[0]) <= 1 && Math.abs(g.me[1]) <= 1), JSON.stringify(g));
    await b.tab('settings'); await b.page.click('#subSeg [data-sub="profile"]'); await b.page.waitForTimeout(200);
    await b.page.click('#pfOpt [data-ps="how"]'); await b.page.waitForTimeout(400);
    const faq = await b.page.$$eval('#psFaq [data-psa]', x => x.map(r => r.textContent.trim()));
    ok('10 How to play has The full season and two half-seasons, after Weekly ties', faq[4] === 'Weekly ties' && faq[5] === 'The full season and two half-seasons', faq.join('|'));
    await b.page.click('#psFaq [data-psa="5"]'); await b.page.waitForTimeout(400);
    ok('10 its answer says how to switch', /Tap the arrow on Season in Standings to switch/.test(await b.T('#psAnsB') || ''), await b.T('#psAnsB'));
  });
  return { out, notes };
}

const MUTATIONS = [
  ['R1', 'no arrow on Season', "  const html=esc(raceLabel(r))+(on?CHEV_SVG:'');", "  const html=esc(raceLabel(r));", ['1 the Season tab carries the arrow']],
  ['R2', 'a race counts every week', "  const inRace=w=>!race||(+w>=race.from&&+w<=race.to);", "  const inRace=w=>true;", ['1 the race counts only its own weeks (10 and 11)', '1 Week 1-9 counts nine weeks']],
  ['R3', 'the tab keeps saying Season', "const raceLabel=r=>r?`Week ${r.from}-${r.to}`:'Season';", "const raceLabel=r=>r?`Wk ${r.from}-${r.to}`:'Season';", ['1 picking a race renames the tab: Week 10-18']],
  ['R4', 'the race survives leaving Standings', "  if(state.tab!=='standings'){ raceMenuClose(); const had=!!state.race; state.race=null;", "  if(state.tab!=='standings'){ raceMenuClose(); const had=false;", ['1 every visit to Standings starts back on Season']],
  ['R5', 'players can add races', "const canAddRace=()=>{ const d=raceDoc(); return !!d&&!d.public&&runsHereNow(); };", "const canAddRace=()=>{ const d=raceDoc(); return !!d; };", ['2 a player sees the races but cannot add or remove', '2 even running a public pool, no + Custom race']],
  ['R6', 'public pools need the switch for halves', "const halvesOn=()=>{ const d=raceDoc(); return !!d&&(d.public||d.races); };", "const halvesOn=()=>{ const d=raceDoc(); return !!d&&d.races; };", ['2 a public pool always has both halves and never a custom race']],
  ['R7', 'public pools show custom races', "  (d.public?[]:d.custom||[]).forEach", "  (d.custom||[]).forEach", ['2 a public pool always has both halves and never a custom race']],
  ['R8', 'the steppers are filled', "border-radius:50%;border:1.5px solid var(--stamp);background:transparent;color:#E5594E;", "border-radius:50%;border:1.5px solid var(--stamp);background:var(--stamp);color:#E5594E;", ['3 the − and + are red rings, not filled']],
  ['R9', 'Weeks 1-18 can be added', "  const dup=racesHere().some(r=>r.from===f&&r.to===t), season=f===1&&t===18,", "  const dup=racesHere().some(r=>r.from===f&&r.to===t), season=false,", ['3 Weeks 1 to 18 is the season itself: Add is off and says why']],
  ['R10', 'no limit of three', "full=(raceDoc()&&raceDoc().custom||[]).length>=3;", "full=false;", ['4 with three custom races, Add is off and says remove one first']],
  ['R11', 'a new race is not shown', "if(PS.poolId===pid){ raceApply(x); state.race=r; }", "if(PS.poolId===pid){ raceApply(x); }", ['3 the sheet closes and the new race is on screen']],
  ['R13', 'the tip shows every visit', "    else if(!v.done&&v.n<3){", "    else if(!v.done){", ['5 never a fourth']],
  ['R14', 'the arrow does not end the tip', "function raceTipDone(){ const r=raceTipRace(); if(r){ const v=raceTipGet(r); if(!v.done){ v.done=true; raceTipSet(r,v); } }", "function raceTipDone(){ const r=raceTipRace(); if(r){ const v=raceTipGet(r); }", ['5 and ends the tip for good', '5 so the next visit has no tip']],
  ['R15', '× comes back on the next render', "document.addEventListener('click',e=>{ if(e.target.closest&&e.target.closest('#raceTipX')){ raceTipVisit.closed=true; raceTipDraw(); } });", "document.addEventListener('click',e=>{ if(e.target.closest&&e.target.closest('#raceTipX')){ $('#raceTip').innerHTML=''; } });", ['5 and it stays hidden for the rest of that visit']],
  ['R16', 'the tip on every week', "  return w===1?HALVES[0]:w===10?HALVES[1]:null;", "  return w<=9?HALVES[0]:HALVES[1];", ['6 Week 5: no tip']],
  ['R17', 'the tip without the halves', "  if(!halvesOn()||DEMO)return null;\n  const w=tkWeek();", "  if(DEMO)return null;\n  const w=tkWeek();", ['6 Week 10 without the halves: no tip']],
  ['R18', 'the pointer misses the arrow', "tp.style.setProperty('--ax',(a.left+a.width/2-b.left)+'px');", "tp.style.setProperty('--ax','40px');", ['5 its pointer sits under the Season arrow']],
  ['R19', 'a player gets the switch', "  const d=raceDoc(), on=!!d&&!d.public&&runsHereNow()&&!DEMO;", "  const d=raceDoc(), on=!!d&&!d.public&&!DEMO;", ['7 a player never sees the switch']],
  ['R20', 'a refused switch stays flipped', "  catch(err){ if(PS.poolId===pid)d.races=!want;", "  catch(err){", ['7 a refused switch goes back to how it was']],
  ['R21', 'a box inside a box', "#raceOpt{background:none;border:0;padding:0}", "#raceOpt{}", ['7 one card, not a box inside a box']],
  ['R32', 'Remove in one tap', "      if(raceRmSure===rm.dataset.rrm){ raceRemove(rm.dataset.rrm); return; }", "      raceRemove(rm.dataset.rrm); return;", ['3 the first tap on Remove only asks: Remove?']],
  ['R35', 'the fold counts weeks the scorer has not written', "function sitWeeks(){ return doneWeeks().filter(w=>PLAYERS.some(u=>((STANDINGS[u]||{}).weeks||{})[String(w)])).slice(-2); }", "function sitWeeks(){ return doneWeeks().slice(-2); }", ['8 before the scorer has written the latest week, the fold uses the two weeks it has']],
  ['R33', 'a finished race folds its leader away', "  if(race&&dw.length&&race.to<dw[0])return html.join('');", "", ['8 a race that ended before those weeks keeps everyone, its leader included']],
  ['R34', 'no Escape', "document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&$('#racePop')){ raceMenuClose();", "document.addEventListener('keydown',e=>{ if(0){ raceMenuClose();", ['1 Escape closes it too, and the tab says it is closed']],
  ['R22', 'one week off is sitting out', "PLAYERS.some(u=>((STANDINGS[u]||{}).weeks||{})[String(w)])).slice(-2); }", "PLAYERS.some(u=>((STANDINGS[u]||{}).weeks||{})[String(w)])).slice(-1).concat(doneWeeks().slice(-1)); }", ['8 one week off is not sitting out']],
  ['R23', 'old records never fold', "return Number.isInteger(rec.picked)?rec.picked===0:(!(rec.hits>0)&&!(rec.pts>0)); });", "return Number.isInteger(rec.picked)?rec.picked===0:false; });", ['8 an older record without the count still folds (no hits, no points)']],
  ['R24', 'Sitting out on This Week too', "  if(view!=='season'||rvPick)return html.join('');", "  if(rvPick)return html.join('');", ['8 never on This Week (a finished week, so its table is full)']],
  ['R25', 'you can sit out', "  if(DEMO||p===ME)return false;\n  dw=dw||sitWeeks();", "  if(DEMO)return false;\n  dw=dw||sitWeeks();", ['8 never you']],
  ['R26', 'no Grid fold', "  const outSet=new Set(outG);", "  outG.length=0; const outSet=new Set(outG);", ['9 players with no pick in a game that has started fold into one row']],
  ['R27', 'you fold on the Grid', "rows.map((r,i)=>i).filter(i=>rows[i].p!==ME&&!seenGs", "rows.map((r,i)=>i).filter(i=>!seenGs", ['9 players with no pick in a game that has started fold into one row']],
  ['R28', 'Profile Rivals jumps to Standings', "    else if(k==='riv'){ try{ openInfo('rhelp'); }catch(_){} }", "    else if(k==='riv'){ try{ psCloseAll(); setTab('standings'); openInfo('rhelp'); }catch(_){} }", ['10 Profile Rivals opens Your rivals in place']],
  ['R29', 'two Done buttons', '#infoSheet[data-kind="rhelp"] #infoDone{display:none}', '#infoSheet[data-kind="rhelp"] #nothing{display:none}', ['10 one Done, the red pill']],
  ['R30', 'the tabs touch the screen edge', '#v-standings .subtabs{margin:0 var(--pad) 12px}', '#v-standings .subtabs{margin:0 0 12px}', ['10 the Standings tabs sit inside the same gutter as the rows']],
  ['R31', 'no FAQ entry', "['Weekly ties'],['The full season and two half-seasons'],", "['Weekly ties'],", ['10 How to play has The full season and two half-seasons, after Weekly ties']],
];

function serve(file, port) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC);
  let srv = await serve(f0, 8177);
  console.log('1. Races, folds, rivals as they are');
  const res0 = await suite('http://127.0.0.1:8177'); srv.kill();
  for (const [n, g] of Object.entries(res0.out)) say(g, n, res0.notes[n] || '');
  if (res0.notes.__stopped) say(false, 'every block ran to the end', res0.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, SRC.replace(find, () => replace));
      srv = await serve(f, 8177);
      const res = (await suite('http://127.0.0.1:8177')).out; srv.kill();
      const missed = expect.filter(x => res[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { await browser.close(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
