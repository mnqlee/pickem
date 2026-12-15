/* THE COMMISSIONER TICKET (v1.54.0): who has picked, on the real
   index.html at phone size, against the stand-in league desk in
   app-serve.mjs. The desk's own answer is graded by league.test.mjs
   (section 9); this grades what the person running a league sees.

     node scripts/test/ticket.ui.test.mjs        (NOMUT=1 skips part 2)

   It starts its own app-serve on port 8096. Part 2 breaks index.html on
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-ticket-'));
const U = n => 'u_' + String(n).padStart(24, '0');
const J = JSON.stringify;
const ME = U(0);
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString() };

/* Twelve players, as in Lee's approved picture: 8 locked in, 2 partly
   (one short of games, one short of the tiebreaker), 2 not started. */
const NAMES = ['Tony V.', 'Sam P.', 'Chris L.', 'Dana K.', 'Mike R.', 'Kevin A.', 'Rob S.', 'Matt B.', 'Jason N.', 'Jeremy H.', 'Lubby L.', 'Star D.'];
const crew = () => NAMES.map((name, i) => ({ uid: U(100 + i), name,
  picked: i < 2 ? 0 : i === 2 ? 9 : 14, openLeft: i < 2 ? 14 : i === 2 ? 5 : 0, tb: i > 3 }));
const progress = (o = {}) => ({ games: 14, open: 14, tbOpen: true, players: crew(), ...o });
const runsHere = (o = {}) => ({ ...MID, league: { commissioner: true, uid: ME, coms: [],
  pools: [{ id: 'p_test', name: 'Old Crew', code: 'OLD234', ownerUid: ME, members: crew().map(p => ({ uid: p.uid, name: p.name })) }],
  progress: progress(o.progress || {}), ...(o.fail ? { fail: o.fail } : {}) } });

const browser = await chromium.launch();

async function open(base, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.w || 390, height: 844 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  await page.request.post(base + '/__plan', { data: plan });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  await page.click('.tab[data-tab="settings"]');
  await page.waitForTimeout(700);
  const T = sel => page.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
  // Fixed sheets have no offsetParent, so "shown" is a real box on screen.
  const vis = sel => page.evaluate(s => { const e = document.querySelector(s); if (!e) return false;
    const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);
  const calls = pre => page.evaluate(p => window.__ps.log.filter(x => x.startsWith(p)), pre);
  const count = s => page.evaluate(s => { const e = document.querySelector(`#tkOpt .gk-sbtn[data-n="${s}"] .gk-v .u`); return e ? parseInt(e.textContent, 10) : null; }, s);
  return { ctx, page, errs, T, vis, calls, count };
}

async function suite(base) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 400); };
  const block = async fn => { try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  await block(async () => { // 1. the ticket, as approved
    const a = await open(base, runsHere());
    const t = await a.T('#tkOpt');
    ok('1 the person running the league open on this phone sees the commissioner pass', await a.vis('#tkOpt .gk.gk-c'), t);
    ok('1 three counts: 8 locked in, 2 partly, 2 not yet', J([await a.count('in'), await a.count('part'), await a.count('out')]) === J([8, 2, 2]), t);
    /* v1.80.0 the commissioner pass (Lee's mockups, Dec 7 2026) */
    ok('1 COMMISSIONER on the edge, the league name on top', (await a.T('#tkOpt .gk-admit')) === 'COMMISSIONER' && /^OLD CREW$/i.test(await a.T('#tkOpt .gk-name')), t);
    const asked = await a.calls('leagueProgress:');
    const wk = asked[0] ? +asked[0].split(':')[2] : NaN;
    ok('1 the lock line: "Week N · first lock in" for the week the desk was asked for', new RegExp('^Week ' + wk + ' · first lock in \\d+d \\d+h$').test(await a.T('#tkOpt .gk-inv')), J(asked) + ' ' + await a.T('#tkOpt .gk-inv'));
    ok('1 Partly and Not started open their names; Locked in is a number', !!(await a.page.$('#tkOpt [data-tk="part"]')) && !!(await a.page.$('#tkOpt [data-tk="out"]')) && !(await a.page.$('#tkOpt [data-tk="in"]')));
    ok('1 the stub: the code, and the invite', /^CODE OLD234$/.test(await a.T('#tkOpt .gk-stub [data-gkc="code"]')) && /^INVITE$/i.test(await a.T('#tkOpt .gk-stub [data-gkc="link"]')), await a.T('#tkOpt .gk-stub'));
    ok('1 Who\'s playing under the pass, for the whole roster', /Who's playing \d+ of \d+ seats/.test(await a.T('#tkOpt .gk-who')), await a.T('#tkOpt'));
    ok('1 no Nudge on the pass itself', !(await a.page.$('#tkOpt #tkNudge')));
    ok('1 no "Counts only" line under the ticket (Lee, Nov 19 2026: too many words)', !/Counts only/.test(t) && !/Nobody's teams or ranks/.test(t), t);
    ok('1 it sits above Start a league and Your leagues', await a.page.evaluate(() => { const k = document.getElementById('tkOpt'), l = document.getElementById('lgOpt'); return !!(k.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING); }));
    ok('1 one ask of the desk for one visit to Settings', asked.length === 1, J(asked));
    await a.page.click('.tab[data-tab="picks"]'); await a.page.waitForTimeout(300);
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(500);
    ok('1 coming straight back does not ask again', (await a.calls('leagueProgress:')).length === 1, J(await a.calls('leagueProgress:')));
    ok('1 no em dash anywhere in it', !/—/.test(t), t);
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 1b. browsing an old week does not change the ticket's week
    const a = await open(base, runsHere());
    const first = await a.calls('leagueProgress:');
    await a.page.click('.tab[data-tab="picks"]'); await a.page.waitForTimeout(300);
    await a.page.evaluate(() => { const b = document.querySelector('.wk[data-wk="2"]'); if (b) b.click(); });
    await a.page.waitForTimeout(400);
    await a.page.evaluate(() => window.TKT_AGE());
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(600);
    const all = await a.calls('leagueProgress:');
    ok('1b looking back at week 2 still shows the week of the next kickoff', all.length === 2 && all[1] === first[0], J(all));
  });

  await block(async () => { // 2. the names behind a count
    const a = await open(base, runsHere());
    await a.page.click('#tkOpt [data-tk="out"]'); await a.page.waitForTimeout(200);
    ok('2 Not started opens a list of exactly those players, with what is left', await a.vis('#tkSheet') && /^Haven't started\s*Week \d+$/.test(await a.T('#tkTitle'))
      && J(await a.page.$$eval('#tkList .tk-it', r => r.map(x => x.querySelector('.nm').textContent + '|' + x.querySelector('.lf').textContent))) === J(['Sam P.|14 left', 'Tony V.|14 left']), await a.T('#tkList'));
    ok('2 it says what the counts mean', (await a.T('#tkSub')) === 'No games have kicked off yet' && (await a.page.$eval('#tkSub', e => getComputedStyle(e).letterSpacing)) === 'normal', await a.T('#tkSub'));
    ok('2 and Nudge sits at its foot, for everyone not finished', (await a.T('#tkFoot #tkNudge')) === 'Nudge 4 players', await a.T('#tkFoot'));
    await a.page.click('#tkDone'); await a.page.waitForTimeout(150);
    ok('2 Done closes it', !(await a.vis('#tkSheet')));
    await a.page.focus('#tkOpt [data-tk="out"]'); await a.page.keyboard.press('Enter'); await a.page.waitForTimeout(200);
    ok('2 the sheet is named by its title and takes the focus', await a.page.evaluate(() => { const sh = document.getElementById('tkSheet');
      return sh.getAttribute('aria-labelledby') === 'tkTitle' && sh.contains(document.activeElement); }));
    await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(150);
    ok('2 Escape closes it and the focus goes back to the count that opened it', !(await a.vis('#tkSheet'))
      && await a.page.evaluate(() => document.activeElement && document.activeElement.dataset.tk === 'out'));
    await a.page.click('#tkOpt [data-tk="part"]'); await a.page.waitForTimeout(200);
    const part = J(await a.page.$$eval('#tkList .tk-it', r => r.map(x => x.querySelector('.nm').textContent + '|' + x.querySelector('.lf').textContent)));
    ok('2 partly: games left first, then who only needs the tiebreaker', part === J(['Chris L.|5 left', 'Dana K.|Tiebreaker']), part);
    await a.page.fill('#tkFind', 'dana'); await a.page.waitForTimeout(100);
    ok('2 search narrows the list', /^DK Dana K\./.test(await a.T('#tkList')) && (await a.page.$$('#tkList .tk-it')).length === 1, await a.T('#tkList'));
    await a.page.fill('#tkFind', 'zzz'); await a.page.waitForTimeout(100);
    ok('2 a search with no match says so', (await a.T('#tkList')) === 'No player matches', await a.T('#tkList'));
    await a.page.click('#tkScrim', { position: { x: 20, y: 20 } }); await a.page.waitForTimeout(150);
    ok('2 tapping outside closes it too', !(await a.vis('#tkSheet')));
    ok('2 the list holds no team and no rank', !/\b(BUF|MIA|KC|DEN|rank|points)\b/.test(part), part);
  });

  await block(async () => { // 3. who does not see it
    const a = await open(base, { ...MID });
    ok('3 a player sees no ticket and the desk is not asked', !(await a.vis('#tkOpt .gk')) && (await a.calls('leagueProgress')).length === 0, J(await a.calls('leagueProgress')));
    await a.ctx.close();
    const b = await open(base, { ...MID, league: { commissioner: true, uid: ME, coms: [],
      pools: [{ id: 'P9', name: 'Other League', code: 'OTH234', ownerUid: ME, members: [] }], progress: progress() } });
    ok('3 a commissioner who runs a different league sees no ticket here', !(await b.vis('#tkOpt .gk')) && (await b.calls('leagueProgress')).length === 0, J(await b.calls('leagueProgress')));
    await b.ctx.close();
    const c = await open(base, { ...MID, league: { owner: true, uid: ME, coms: [],
      pools: [{ id: 'p_test', name: 'Old Crew', code: 'OLD234', ownerUid: U(5), members: [] }], progress: progress() } });
    ok('3 the owner sees no ticket for a league somebody else runs', !(await c.vis('#tkOpt .gk')), await c.T('#tkOpt'));
  });

  await block(async () => { // 4. everyone in, and the week closed
    const all = crew().map(p => ({ ...p, picked: 14, openLeft: 0, tb: true }));
    const a = await open(base, runsHere({ progress: { players: all } }));
    ok('4 everyone locked in: the ALL IN stamp, with the week', await a.vis('#tkOpt .gk-stamp') && /^ALL IN WEEK \d+$/.test(await a.T('#tkOpt .gk-stamp')), await a.T('#tkOpt'));
    ok('4 and nothing to open or nudge', !(await a.page.$('#tkOpt [data-tk]')));
    await a.ctx.close();
    const b = await open(base, runsHere({ progress: { open: 0, firstLockMin: null } }));
    ok('4 every game kicked off: "picks closed", no countdown', /^Week \d+ · picks closed$/.test(await b.T('#tkOpt .gk-inv')) && !(await b.vis('#tkCd')), await b.T('#tkOpt'));
    await b.page.click('#tkOpt [data-tk="out"]'); await b.page.waitForTimeout(200);
    ok('4 a closed week has no Nudge and no "still open" line', !(await b.vis('#tkNudge')) && !(await b.vis('#tkSub')), await b.T('#tkSheet'));
    ok('4 a closed week is not stamped ALL IN', !(await b.vis('#tkOpt .gk-stamp')));
    await b.ctx.close();
    const c = await open(base, runsHere({ progress: { tbOpen: false } }));
    ok('4 once the Monday game has kicked off, a missing tiebreaker no longer holds anyone back', (await c.count('in')) === 9 && (await c.count('part')) === 1, J([await c.count('in'), await c.count('part')]));
    await c.ctx.close();
    const short = crew().map((p, i) => i === 5 ? { ...p, picked: 13, openLeft: 0 } : p);
    const d = await open(base, runsHere({ progress: { players: short } }));
    ok('4 a game missed before it locked does not stop someone counting as locked in', (await d.count('in')) === 8, J([await d.count('in')]));

  });

  await block(async () => { // 5. the clock
    const a = await open(base, runsHere({ progress: { firstLockMin: 75 } }));
    const t1 = await a.T('#tkCd');
    await a.page.waitForTimeout(1300);
    const t2 = await a.T('#tkCd');
    ok('5 under a day: hours and minutes, as in the mockup (first lock in 1h 14m)', /^first lock in 1h 1[45]m$/.test(t1), t1);
    ok('5 inside two hours the lock line turns red', await a.page.evaluate(() => document.getElementById('tkCd').classList.contains('urg')));
    /* Just over two hours out: the clock ticks over to 1h 59m on screen,
       with no redraw, and turns red as it crosses two hours. */
    await a.page.evaluate(() => { window.__league.progress.firstLockMin = 120.06; window.TKT_AGE(); });
    await a.page.click('.tab[data-tab="picks"]'); await a.page.waitForTimeout(200); await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(800);
    const t3 = await a.T('#tkCd'), u3 = await a.page.evaluate(() => document.getElementById('tkCd').classList.contains('urg'));
    await a.page.waitForTimeout(4500);
    const t4 = await a.T('#tkCd'), u4 = await a.page.evaluate(() => document.getElementById('tkCd').classList.contains('urg'));
    ok('5 it keeps counting down on screen', /^first lock in 2h \d+m$/.test(t3) && !u3 && t4 === 'first lock in 1h 59m' && u4, J([t3, u3, t4, u4]));
    await a.page.click('.tab[data-tab="picks"]'); await a.page.waitForTimeout(1300);
    ok('5 leaving Settings stops the clock', await a.page.evaluate(() => !TKT_TIMER_ON()), '');
  });

  await block(async () => { // 5b. reaching the first lock
    const a = await open(base, runsHere({ progress: { firstLockMin: 0.05 } }));
    await a.page.evaluate(() => { window.__league.fail = { leagueProgress: 'try_again' }; });
    await a.page.waitForTimeout(7000);
    const asked = await a.calls('leagueProgress:');
    ok('5b at the first lock the counts are asked for once, not every second', asked.length === 2, J(asked));
    ok('5b and the ticket keeps its last counts', (await a.count('in')) === 8, await a.T('#tkOpt'));
    ok('5b and the lock line says the first game is locked, never a stale "1m"', (await a.T('#tkCd')) === 'first game locked', await a.T('#tkCd'));
    await a.ctx.close();
    const b = await open(base, runsHere({ progress: { firstLockMin: 0.05 } }));
    await b.page.evaluate(() => { window.__league.progress.firstLockMin = 90; });
    await b.page.waitForTimeout(5000);
    ok('5b a fresh answer after the lock starts the clock again', /^first lock in 1h 29m$/.test(await b.T('#tkCd') || ''), await b.T('#tkCd'));
    await b.ctx.close();
    // The lock arrives while another ask is still on its way: the reload
    // waits for it and then runs, rather than being dropped.
    // First answer at about 2.5s names a lock 1.8s later; a second ask
    // starts at about 2.7s and is out until about 5.2s, so the lock comes
    // due mid-flight. Every later answer names a lock 90 minutes away, so
    // only the queued reload can make a third ask.
    const c = await open(base, { ...runsHere({ progress: { firstLockMin: 0.03 } }), delay: { leagueProgress: 2500 } });
    await c.page.waitForTimeout(1900);
    await c.page.evaluate(() => { window.__league.progress.firstLockMin = 90; });
    await c.page.click('.tab[data-tab="picks"]'); await c.page.waitForTimeout(100);
    await c.page.evaluate(() => window.TKT_AGE());
    await c.page.click('.tab[data-tab="settings"]');
    await c.page.waitForTimeout(9000);
    ok('5b a reload due while another ask is out still happens', (await c.calls('leagueProgress:')).length === 3, J(await c.calls('leagueProgress:')));
  });

  await block(async () => { // 6. when the desk cannot answer
    const a = await open(base, runsHere({ fail: { leagueProgress: 'try_again' } }));
    ok('6 a failed ask says the counts are not available, not zeros', /Counts are not available right now/.test(await a.T('#tkOpt')) && !(await a.vis('#tkOpt .gk-stats')), await a.T('#tkOpt'));
    ok('6 and nothing breaks', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 7. names are text, never markup
    const bad = crew(); bad[0] = { ...bad[0], name: '<img src=x onerror="window.__xss=1">Tony' };
    const a = await open(base, runsHere({ progress: { players: bad } }));
    await a.page.click('#tkOpt [data-tk="out"]'); await a.page.waitForTimeout(250);
    ok('7 a name with markup in it is shown as text', /<img src=x/.test(await a.T('#tkList')) && !(await a.page.evaluate(() => window.__xss)) && !(await a.page.$('#tkList img')), await a.T('#tkList'));
  });

  await block(async () => { // 8. small phones
    const a = await open(base, runsHere(), { w: 320 });
    const over = await a.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok('8 at 320px wide nothing pushes the page sideways', over <= 0, String(over));
    const fits = await a.page.evaluate(() => [...document.querySelectorAll('#tkOpt .gk-row>.u, #tkOpt .gk-stats .u, #tkOpt .gk-zone .t')].every(e => { const r = e.parentElement.getBoundingClientRect(), x = e.getBoundingClientRect(); return x.width <= r.width + 1.5; }));
    ok('8 and every line on the pass fits its own row', fits);
    const inside = await a.page.evaluate(() => { const k = document.querySelector('#tkOpt .gk-body').getBoundingClientRect(), l = document.querySelector('#tkOpt .gk-inv .u').getBoundingClientRect(); return { card: k.right, line: l.right }; });
    ok('8 the first lock line is not cut off', inside.line <= inside.card - 4, J(inside));
  });

  return { out, notes };
}

/* The clock check needs to see the timer, and nothing else does. */
const withHook = src => src.replace('function tkTick(on){', 'window.TKT_TIMER_ON=()=>!!TKT.timer; window.TKT_AGE=()=>{ TKT.at=0; };\nfunction tkTick(on){');

const MUTATIONS = [
  ['T1', 'shown to anyone with a league anywhere', "  return !!(here&&me&&Array.isArray(me.leagues)&&me.leagues.some(l=>l&&l.id===here));", "  return !!(me&&Array.isArray(me.leagues)&&me.leagues.length);",
    ['3 a commissioner who runs a different league sees no ticket here']],
  ['T2', 'the tiebreaker is ignored', "  if(p.openLeft===0&&!(d.tbOpen&&!p.tb))return 'in';", "  if(p.openLeft===0)return 'in';",
    ['1 three counts: 8 locked in, 2 partly, 2 not yet']],
  ['T3', 'the tiebreaker counts after the Monday game', "  if(p.openLeft===0&&!(d.tbOpen&&!p.tb))return 'in';", "  if(p.openLeft===0&&p.tb)return 'in';",
    ['4 once the Monday game has kicked off, a missing tiebreaker no longer holds anyone back']],
  ['T4', 'locked in means every game, missed ones too', "  if(p.openLeft===0&&!(d.tbOpen&&!p.tb))return 'in';", "  if(p.picked>=d.games&&!(d.tbOpen&&!p.tb))return 'in';",
    ['4 a game missed before it locked does not stop someone counting as locked in']],
  ['T5', 'names are not escaped in the list', "<div class=\"nm\">${esc(p.name)}</div>", "<div class=\"nm\">${p.name}</div>",
    ['7 a name with markup in it is shown as text']],
  ['T6', 'never stamped ALL IN', "      ${allin?`<div class=\"gk-stampw\">", "      ${0?`<div class=\"gk-stampw\">",
    ['4 everyone locked in: the ALL IN stamp, with the week']],
  ['T7', 'a closed week still offers Nudge', "  if(s!=='in'&&open>0&&notDone&&", "  if(s!=='in'&&notDone&&",
    ['4 a closed week has no Nudge and no "still open" line']],
  ['T8', 'a closed week is stamped all in', "closed=!(d.open>0), allin=!closed&&n>0&&by3.in.length===n;", "closed=!(d.open>0), allin=n>0&&(closed||by3.in.length===n);",
    ['4 a closed week is not stamped ALL IN']],
  ['T9', 'the desk is asked twice per visit', "  if(!force&&TKT.d&&TKT.pool===pool&&TKT.wk===wk&&Date.now()-TKT.at<15000)return;", "",
    ['1 coming straight back does not ask again']],
  ['T10', 'a failed ask shows zeros', "    if(!TKT.d)TKT.err=true;", "    if(!TKT.d)TKT.d={week:wk,games:0,open:1,players:[]};",
    ['6 a failed ask says the counts are not available, not zeros']],
  ['T11', 'the clock never moves', "    const a=document.getElementById('tkCd'); if(a){ const t=tkLockLine(ms); if(a.textContent!==t)a.textContent=t;", "    const a=null; if(a){ const t=tkLockLine(ms); if(a.textContent!==t)a.textContent=t;",
    ['5 it keeps counting down on screen']],
  ['T12', 'the clock keeps running off screen', "    if(state.tab!=='settings'||subNow()!=='league'||!TKT.d||!TKT.d.firstLock){ tkTick(false); return; }", "",
    ['5 leaving Settings stops the clock']],
  ['T13', 'the sheet lists everyone', "  const L=d.players.filter(p=>tkStatus(p,d)===s&&(!q||String(p.name).toLowerCase().includes(q)))", "  const L=d.players.filter(p=>(!q||String(p.name).toLowerCase().includes(q)))",
    ['2 Not started opens a list of exactly those players, with what is left']],
  ['T14', 'search does nothing', "  const L=d.players.filter(p=>tkStatus(p,d)===s&&(!q||String(p.name).toLowerCase().includes(q)))", "  const L=d.players.filter(p=>tkStatus(p,d)===s)",
    ['2 search narrows the list']],
  ['T15', 'the lock line loses its week', "<em>Week ${d.week} ·</em> <b id=\"tkCd\"", "<em></em> <b id=\"tkCd\"",
    ['1 the lock line: "Week N · first lock in" for the week the desk was asked for']],
  ['T16', 'the wrong week is asked for', "  return best||state.week||1;", "  return state.week||1;",
    ['1b looking back at week 2 still shows the week of the next kickoff']],
  ['T17', 'the clock restarts on a lock already passed', "  tkTick(!closed&&d.firstLock>Date.now()&&state.tab==='settings'&&subNow()==='league');", "  tkTick(!closed&&!!d.firstLock&&state.tab==='settings'&&subNow()==='league');",
    ['5b at the first lock the counts are asked for once, not every second']],
  ['T18', 'a reload asked for mid-flight is dropped', "  if(TKT.again){ TKT.again=false; tkLoad(true); }", "",
    ['5b a reload due while another ask is out still happens']],
  ['T19', 'Escape does nothing', "    document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&sh.classList.contains('on')&&!(ND.sheet&&ND.sheet.sh.classList.contains('on'))){ e.preventDefault(); close(); } });", "",
    ['2 Escape closes it and the focus goes back to the count that opened it']],
  ['T20', 'the sheet has no name', " sh.setAttribute('aria-labelledby','tkTitle');", "",
    ['2 the sheet is named by its title and takes the focus']],
  ['T21', 'Locked in opens a list too', "const c=by3[s].length, z=!c||s==='in';", "const c=by3[s].length, z=!c;",
    ['1 Partly and Not started open their names; Locked in is a number']],
  ['T22', 'the clock never turns red on screen', " a.classList.toggle('urg',ms<TK_URGENT); }", " }",
    ['5 it keeps counting down on screen']],
  ['T23', 'what the counts mean is not said', "  sub.textContent=s!=='in'&&open>0?", "  sub.textContent=0?",
    ['2 it says what the counts mean']],
  ['T24', 'Nudge counts one list only', "  const notDone=d.players.filter(p=>tkStatus(p,d)!=='in').length;", "  const notDone=d.players.filter(p=>tkStatus(p,d)===s).length;",
    ['2 and Nudge sits at its foot, for everyone not finished']],
  ['T25', 'partly not sorted by games left', "    .sort((a,b)=>s==='part'?((+b.openLeft||0)-(+a.openLeft||0))||String(a.name).localeCompare(String(b.name)):String(a.name).localeCompare(String(b.name)));", "    .sort((a,b)=>String(b.name).localeCompare(String(a.name)));",
    ['2 partly: games left first, then who only needs the tiebreaker']],
  ['T26', 'no code on the stub', "${code?gkCodeZone(code,'CODE')+gkLinkZone(code,lname,by,true):''}", "",
    ['1 the stub: the code, and the invite']],
  ['T28', 'a passed lock still says 1m', "function tkLockLine(ms){ return ms>0?`first lock in ${ndLeft(ms)}`:'first game locked'; }", "function tkLockLine(ms){ return `first lock in ${ndLeft(ms)}`; }",
    ['5b and the lock line says the first game is locked, never a stale "1m"']],
  ['T27', 'no Who\'s playing for the commissioner', "  const who=plReal()?`<div class=\"sl-card gk-who\">", "  const who=0?`<div class=\"sl-card gk-who\">",
    ['1 Who\'s playing under the pass, for the whole roster']],
];

/* ---------- running ---------- */
function serve(file, port) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  const base0 = path.join(TMP, 'index.html'); fs.writeFileSync(base0, withHook(SRC));
  let srv = await serve(base0, 8096);
  console.log('1. The ticket as it is');
  const base = await suite('http://127.0.0.1:8096');
  srv.kill();
  for (const [n, g] of Object.entries(base.out)) say(g, n, base.notes[n] || '');
  if (base.notes.__stopped) say(false, 'every block ran to the end', base.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, withHook(SRC.replace(find, replace)));
      srv = await serve(f, 8096);
      const res = (await suite('http://127.0.0.1:8096')).out;
      srv.kill();
      const missed = expect.filter(x => res[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { await browser.close(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
