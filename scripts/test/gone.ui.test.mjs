/* v1.72.0 LEAVE A LEAGUE, DELETE MY ACCOUNT, AND THE ASTERISK (Fable's list n19, slice 3).

   Profile, Account:
     "Leave {league}" (hidden for whoever runs that league) asks once,
       then the desk takes them off it; the phone forgets it and opens
       another league they play in, or the join screen.
     "Delete my account" needs the sign-in email typed, then the desk
       removes them everywhere and this phone signs out.
   Standings and the Grid: a player who left keeps their past weeks, with
   an asterisk and "* No longer in this league" under the table. A deleted
   account reads "Former player*". A player who left with nothing played
   is not shown at all, and nobody who left is offered as a player to
   pick (Report, rivals, the Who list).

   The desk's half (who may leave, the email check, the former record,
   names wiped everywhere) is graded in league.test.mjs, "leave/delete:".

     node scripts/test/gone.ui.test.mjs      (NOMUT=1 skips part 2, ONLY=G1,G2 runs chosen breaks)

   Starts its own app-serve on port 8089. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = { 'index.html': fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8') };
const ENV = { 'index.html': 'APP_FILE' };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-gone-'));
const PORT = 8089, BASE = 'http://127.0.0.1:' + PORT;
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString() };
const FORMER = { u_3: { name: 'Gone Guy', at: 1, del: false }, u_4: { name: 'Dee', at: 1, del: true }, u_9: { name: 'Never Played', at: 1, del: false } };
const PLAN = { ...MID, members: ['Lee', 'Zoe', 'Ana', 'Gone Guy', 'Dee', 'Ghost'], formerIdx: [3, 4],
  pool: { name: 'Old Crew', ownerUid: 'u_1', joinCode: 'OLD234', former: FORMER },
  mine: { leagues: [{ id: 'p_test', name: 'Old Crew', players: 4 }, { id: 'p_two', name: 'Two Crew', players: 3 }] } };

const browser = await chromium.launch();
async function open(plan, url = '/') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  /* Both flows end in a reload: note what was left on the phone just before it. */
  /* v1.84.0 two keys the old sign-out missed, and one it must keep */
  await ctx.addInitScript(() => { try { if (!sessionStorage.getItem('__seeded')) { localStorage.setItem('ps_sban_p_test', '1'); localStorage.setItem('ps_autopop', '1'); localStorage.setItem('ps_tz', 'America/Chicago'); sessionStorage.setItem('__seeded', '1'); } } catch (e) {} });
  await ctx.addInitScript(() => addEventListener('beforeunload', () => { try {
    const k = ['ps_pool', 'ps_onboarded', 'ps_email', 'ps_name', 'ps_snap', 'ps_pname_p_test', 'ps_sban_p_test', 'ps_autopop', 'ps_tz'];
    sessionStorage.setItem('__atUnload', JSON.stringify(Object.fromEntries(k.map(x => [x, localStorage.getItem(x)]))));
    sessionStorage.setItem('__unloads', String(1 + Number(sessionStorage.getItem('__unloads') || 0))); } catch (e) {} }));
  const page = await ctx.newPage(); page.setDefaultTimeout(5000);
  const reqs = []; page.on('request', r => reqs.push(r.method() + ' ' + new URL(r.url()).pathname));
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(BASE + '/__plan', { data: plan });
  await page.goto(BASE + url); await page.waitForTimeout(1300);
  const T = s => page.evaluate(x => { const e = document.querySelector(x); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; }, s);
  const shown = s => page.evaluate(x => { const e = document.querySelector(x); if (!e) return false;
    const c = getComputedStyle(e); return c.display !== 'none' && c.visibility !== 'hidden' && !!e.getClientRects().length; }, s);
  const unload = () => page.evaluate(() => ({ n: Number(sessionStorage.getItem('__unloads') || 0), at: JSON.parse(sessionStorage.getItem('__atUnload') || 'null'), gone: JSON.parse(sessionStorage.getItem('__gone') || '[]'), opened: sessionStorage.getItem('__opened') }));
  return { ctx, page, errs, reqs, T, shown, unload };
}

async function suite() {
  const out = {}, notes = {};
  const ok = (n, c, x = '') => { out[n] = !!c; if (!c) notes[n] = String(x).slice(0, 240); };
  const guard = async fn => { try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + String(e.stack || e.message).split('\n').filter(l => /gone\.ui/.test(l)).join(' <') + ' ' + String(e.message).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };
  const prof = async s => { await s.page.click('.tab[data-tab="settings"]'); await s.page.waitForTimeout(300);
    await s.page.click('#subSeg [data-sub="profile"]'); await s.page.waitForTimeout(350); };
  const sheet = (s, id) => s.page.evaluate(x => document.getElementById(x).classList.contains('on'), id);
  const stand = async (s, v) => { await s.page.click('.tab[data-tab="standings"]'); await s.page.waitForTimeout(300);
    if (v) { await s.page.click(`#standTabs [data-stand="${v}"]`); await s.page.waitForTimeout(250); } };

  /* THE ASTERISK */
  await guard(async () => {
    const s = await open(PLAN);
    await stand(s, 'season');
    const b = await s.T('#board');
    ok('1 season standings: a player who left keeps their row, with an asterisk', /Gone Guy\*/.test(b), b);
    ok('1 a deleted account reads "Former player*", never its old name', /Former player\*/.test(b) && !/\bDee\b/.test(b), b);
    ok('1 a player who left with nothing played is not shown', !/Never Played/.test(b), b);
    ok('1 players still here have no asterisk', /Zoe/.test(b) && !/Zoe\*/.test(b) && !/Ghost\*/.test(b), b);
    ok('1 "* No longer in this league" sits under the table', await s.shown('#fmNoteS') && (await s.T('#fmNoteS')) === '* No longer in this league');
    /* week 7 has not kicked off: look at week 6, which they played */
    await stand(s); await s.page.click('.wk[data-wk="6"]'); await s.page.waitForTimeout(300);
    await stand(s, 'week');
    const w = await s.T('#board');
    ok('2 this week too, while they have picks in it', /Gone Guy\*/.test(w) && /Former player\*/.test(w) && !/\bDee\b/.test(w) && await s.shown('#fmNoteS'), w);
    await s.page.click('.tab[data-tab="grid"]'); await s.page.waitForTimeout(400);
    const g = await s.T('#gridBody');
    ok('3 the Grid shows them with the asterisk, and the note under it', /Gone Guy\*/.test(g) && /Former player\*/.test(g) && !/Never Played/.test(g) && await s.shown('#fmNoteG'), g);
    ok('3 names stay text, never markup', await s.page.evaluate(() => !document.querySelector('#board b.x, #gridBody script')));
    await prof(s);
    await s.page.click('#pfOpt [data-ps="report"]'); await s.page.waitForTimeout(300);
    await s.page.click('#psReport [data-rk="player"]'); await s.page.waitForTimeout(150);
    const opts = await s.page.$$eval('#rpWho option', o => o.map(x => x.textContent));
    ok('4 nobody who left is offered as a player to report', JSON.stringify(opts) === JSON.stringify(['Ana', 'Ghost', 'Zoe']), JSON.stringify(opts));
    ok('4 no page errors', s.errs.length === 0, s.errs.join(' | '));
  });
  await guard(async () => {
    /* Zoe leaves while this phone is open. */
    const s = await open(PLAN);
    await stand(s, 'season');
    await s.page.evaluate(F => { window.__poolNow = { former: { ...F, u_1: { name: 'Zoe', at: 2, del: false } } };
      window.__pushMembers(window.__test_members = [{ uid: 'u_0', name: 'Lee' }, { uid: 'u_2', name: 'Ana' }, { uid: 'u_5', name: 'Ghost' }]); }, FORMER);
    await s.page.waitForTimeout(500);
    const b = await s.T('#board');
    ok('6b someone leaving while the app is open keeps their row, with the asterisk', /Zoe\*/.test(b) && /Gone Guy\*/.test(b), b);
  });
  await guard(async () => {
    const s = await open({ ...PLAN, formerIdx: [], pool: { ...PLAN.pool, former: {} } });
    await stand(s, 'season');
    ok('5 a league nobody left: no asterisk, no note', !/\*/.test(await s.T('#board')) && !(await s.shown('#fmNoteS')));
    await s.page.click('.tab[data-tab="grid"]'); await s.page.waitForTimeout(400);
    ok('5 and none on the Grid', !(await s.shown('#fmNoteG')) && !/\*/.test(await s.T('#gridBody')));
  });
  await guard(async () => {
    /* The second open draws from the snapshot kept on the phone first. */
    const s = await open(PLAN);
    await s.page.evaluate(() => { localStorage.setItem('ps_pool', 'p_test'); localStorage.setItem('ps_onboarded', '1'); });   // as the real app keeps them
    await stand(s, 'season'); await s.page.waitForTimeout(600);
    /* hold the live reads back, so what shows is the phone's own copy */
    await s.page.request.post(BASE + '/__plan', { data: { ...PLAN, delay: { getAllWeeks: 6000, getMembers: 6000, getStandings: 6000, ensureCurrentPool: 6000 } } });
    await s.page.reload(); await s.page.waitForTimeout(900);
    const early = await s.T('#board');
    ok('6 the instant open from the phone still knows who left', /Gone Guy\*/.test(early || '') && !/Never Played/.test(early || '') && await s.shown('#fmNoteS'), early);
  });

  {
    /* The Weekly Wrap, the Tuesday after a week, with two players who left
       (both played). The same week with one more who left with nothing
       played, whose name sorts first, must read exactly the same. */
    const tue = new Date(Date.now() - (5 * 864e5 + 6 * 3600e3)).toISOString();
    const wrapOf = async former => { let w = null; await guard(async () => {
      const s = await open({ ...PLAN, startISO: tue, weeks: 3, gamesPerWeek: 16, autopop: true, pool: { ...PLAN.pool, former } });
      await s.page.waitForFunction(() => !document.getElementById('wrapOv').hidden, null, { timeout: 9000 }); await s.page.waitForTimeout(400);
      w = await s.page.evaluate(() => { const c = document.getElementById('wrapCard'); return {
        seal: c.querySelector('.seal').textContent.replace(/\s+/g, ' ').trim(), box: [...c.querySelectorAll('.box b')].map(b => b.textContent),
        dl: c.querySelector('.dl').textContent, all: c.textContent }; }); }); return w; };
    const a = await wrapOf(FORMER), b = await wrapOf({ ...FORMER, u_9: { name: 'Aaron Gone', at: 1, del: false } });
    ok('8w the Weekly Wrap counts only who played, and someone who left with nothing played changes nothing', !!a && !!b && /(^|\D)6 players$/i.test(a.dl.trim()) && /(^|\D)6 players$/i.test(b.dl.trim())
      && a.seal === b.seal && JSON.stringify(a.box) === JSON.stringify(b.box) && !/Aaron/.test(b.all), JSON.stringify({ a: a && [a.seal, a.box, a.dl], b: b && [b.seal, b.box, b.dl], aaron: b && (b.all.match(/.{0,80}Aaron.{0,40}/) || [''])[0] }));
  }

  /* LEAVE */
  await guard(async () => {
    const s = await open(PLAN);
    await prof(s);
    ok('7 Account shows "Leave Old Crew" to a player who does not run it', await s.shown('#pfLeaveRow') && (await s.T('#pfLeaveRow')) === 'Leave Old Crew', await s.T('#pfLeaveRow'));
    await s.page.click('#pfLeaveRow'); await s.page.waitForTimeout(350);
    ok('7 it asks first, naming the league', await sheet(s, 'psLeave') && (await s.T('#psLeaveT')) === 'Leave Old Crew?' && (await s.T('#lvGo')) === 'Leave Old Crew');
    await s.page.click('#lvNo'); await s.page.waitForTimeout(350);
    ok('8 Stay closes it and nothing is sent', !(await sheet(s, 'psLeave')) && (await s.unload()).gone.length === 0);
    await s.page.click('#pfLeaveRow'); await s.page.waitForTimeout(350);
    /* as the real leagueOpen does: it writes the league to open next */
    await s.page.evaluate(() => { const o = PS.leagueOpen; PS.leagueOpen = id => { const r = o.call(PS, id); localStorage.setItem('ps_pool', id); return r !== false; }; });
    await Promise.all([s.page.waitForEvent('load', { timeout: 6000 }), s.page.click('#lvGo')]); await s.page.waitForTimeout(400);
    const u = await s.unload();
    ok('9 Leave asks the desk to take them off this league', JSON.stringify(u.gone) === JSON.stringify([{ leave: 'p_test' }]), JSON.stringify(u.gone));
    ok('9 then opens another league they play in', u.n === 1 && u.opened === 'p_two' && u.at && u.at.ps_pool === 'p_two', JSON.stringify(u));
    ok('9 and forgets the one they left', u.at && u.at.ps_pname_p_test === null && u.at.ps_snap === null, JSON.stringify(u.at));
    ok('9 still signed in', u.at && u.at.ps_onboarded !== null, JSON.stringify(u.at));
  });
  await guard(async () => {
    const s = await open({ ...PLAN, mine: { leagues: [{ id: 'p_test', name: 'Old Crew', players: 4 }] } });
    await prof(s);
    await s.page.click('#pfLeaveRow'); await s.page.waitForTimeout(350);
    await Promise.all([s.page.waitForEvent('load', { timeout: 6000 }), s.page.click('#lvGo')]); await s.page.waitForTimeout(400);
    const u = await s.unload();
    ok('10 with no other league, it goes to the join screen', u.at && u.at.ps_pool === null && u.opened === null && u.at.ps_onboarded !== null, JSON.stringify(u));
  });
  await guard(async () => {
    const s = await open({ ...PLAN, failLeave: 'not_member' });
    await prof(s);
    await s.page.click('#pfLeaveRow'); await s.page.waitForTimeout(350);
    await s.page.click('#lvGo'); await s.page.waitForTimeout(600);
    ok('11 a refusal says so, keeps the sheet, and the button is ready again', await sheet(s, 'psLeave') && /not in that league any more/.test(await s.T('#lvMsg')) && await s.page.isEnabled('#lvGo') && (await s.T('#lvGo')) === 'Leave Old Crew', await s.T('#lvMsg'));
    ok('11 and nothing reloads', (await s.unload()).n === 0);
  });
  await guard(async () => {
    const s = await open({ ...PLAN, pool: { ...PLAN.pool, ownerUid: 'u_0' } });
    await prof(s);
    ok('12 whoever runs the league is not offered Leave', !(await s.shown('#pfLeaveRow')));
    ok('12 Delete my account is there for everyone', await s.shown('#pfOpt [data-ps="delete"]'));
  });

  /* DELETE: three steps (v1.73.0) */
  const P2 = { ...PLAN };
  const step = s => s.page.evaluate(() => ['dl1', 'dl2', 'dl3'].map(id => !document.getElementById(id).hidden));
  const openDel = async s => { await s.page.click('#pfOpt [data-ps="delete"]'); await s.page.waitForTimeout(500); };
  const rows = s => s.page.$$eval('#dlList .dl-lg', r => r.map(x => x.textContent.replace(/\s+/g, ' ').trim()));
  await guard(async () => {
    const s = await open(P2);
    await prof(s);
    const acct = await s.page.evaluate(() => { const l = [...document.querySelectorAll('#pfOpt .sl-lab')].find(x => x.textContent === 'Account');
      return l ? [...l.nextElementSibling.querySelectorAll('.sl-row:not(.hide)')].map(r => r.textContent.replace(/\s+/g, ' ').trim()) : []; });
    ok('13 Account: Privacy and terms, Leave, Delete, and Sign out last', JSON.stringify(acct) === JSON.stringify(['Privacy and terms', 'Leave Old Crew', 'Delete my account', 'Sign out']), JSON.stringify(acct));
    await openDel(s);
    ok('13 step 1 asks: leave a league, or delete your account?', await sheet(s, 'psDelete') && JSON.stringify(await step(s)) === '[true,false,false]' && (await s.T('#psDeleteT')) === 'Leave a league, or delete your account?');
    const r = await rows(s);
    ok('13 every league they play in is listed, each with its own Leave', r.length === 2 && /^O Old Crew ?4 players Leave$/.test(r[0]) && /^T Two Crew ?3 players Leave$/.test(r[1]), JSON.stringify(r));
    ok('13 the bottom says deleting removes them from all of them', (await s.T('#dlFoot')) === 'Deleting your account permanently removes you from all 2 leagues you are in.', await s.T('#dlFoot'));
    await s.page.click('#dl1 [data-dlno]'); await s.page.waitForTimeout(350);
    ok('14 Keep my account closes it and nothing is sent', !(await sheet(s, 'psDelete')) && (await s.unload()).gone.length === 0);
    await openDel(s);
    await s.page.click('#dlNext'); await s.page.waitForTimeout(250);
    ok('15 Delete my account goes to "are you sure", still nothing sent', JSON.stringify(await step(s)) === '[false,true,false]' && /Delete your account\?/.test(await s.T('#dl2')) && (await s.unload()).gone.length === 0
      && /all 2 leagues/.test(await s.T('#dlFoot')) && await s.shown('#dlFoot'));
    await s.page.click('#dlSend'); await s.page.waitForTimeout(500);
    ok('16 Email me a code: the code is sent, and the code screen says where', JSON.stringify(await step(s)) === '[false,false,true]' && (await s.T('#dlSent')) === 'Sent to m•••@example.com · good for 10 minutes'
      && JSON.stringify((await s.unload()).gone) === JSON.stringify([{ code: true }]), await s.T('#dlSent'));
    ok('16 the delete button is off until six digits are in', !(await s.page.isEnabled('#dlGo')));
    await s.page.fill('#dlCode', '12a345'); await s.page.waitForTimeout(80);
    ok('16 only digits go in, and five are not enough', (await s.page.inputValue('#dlCode')) === '12345' && !(await s.page.isEnabled('#dlGo')));
    await s.page.fill('#dlCode', '000000'); await s.page.waitForTimeout(80);
    ok('16 six digits turn it on', await s.page.isEnabled('#dlGo'));
    await s.page.click('#dlGo'); await s.page.waitForTimeout(600);
    ok('17 a wrong code says so with the tries left, the sheet stays, the button is back', await sheet(s, 'psDelete') && (await s.T('#dlMsg')) === 'That code is not right. 4 tries left.' && await s.page.isEnabled('#dlGo') && (await s.T('#dlGo')) === 'Delete my account', await s.T('#dlMsg'));
    ok('17 and nothing reloads', (await s.unload()).n === 0);
    await s.page.click('#dlResend'); await s.page.waitForTimeout(500);
    ok('18 send a new code: on its way', (await s.T('#dlMsg')) === 'A new code is on its way.' && (await s.unload()).gone.filter(x => x.code).length === 2, await s.T('#dlMsg'));
    await s.page.click('#dl3 [data-dlno]'); await s.page.waitForTimeout(350);
    await openDel(s);
    ok('19 opening it again starts fresh, at step 1', JSON.stringify(await step(s)) === '[true,false,false]' && (await s.page.inputValue('#dlCode')) === '' && (await s.T('#dlMsg')) === '');
    await s.page.click('#dlNext'); await s.page.waitForTimeout(200); await s.page.click('#dlSend'); await s.page.waitForTimeout(500);
    await s.page.fill('#dlCode', '123456');
    await Promise.all([s.page.waitForEvent('load', { timeout: 6000 }), s.page.click('#dlGo')]); await s.page.waitForTimeout(400);
    const u = await s.unload();
    ok('20 the right code goes to the desk with this league', JSON.stringify(u.gone.slice(-1)) === JSON.stringify([{ del: '123456', pool: 'p_test' }]), JSON.stringify(u.gone));
    ok('20 then this phone signs out: the session is ended and nothing of theirs is left', s.reqs.includes('POST /api/logout') && u.at && u.at.ps_onboarded === null && u.at.ps_pool === null && u.at.ps_email === null && u.at.ps_name === null && u.at.ps_snap === null, JSON.stringify(u.at));
    ok('20 and every other thing kept about them goes too, only the phone\'s own time zone choice stays', u.at && u.at.ps_sban_p_test === null && u.at.ps_autopop === null && u.at.ps_tz === 'America/Chicago', JSON.stringify(u.at));
    ok('20 no page errors', s.errs.length === 0 && u.n === 1, s.errs.join(' | '));
  });
  await guard(async () => {
    /* Leave a league straight from the list: only that one, and this phone stays put. */
    const s = await open(P2);
    await prof(s); await openDel(s);
    await s.page.click('[data-dlleave="p_two"]'); await s.page.waitForTimeout(350);
    ok('21 Leave on the list asks first, naming that league', await sheet(s, 'psLeave') && (await s.T('#psLeaveT')) === 'Leave Two Crew?' && (await s.T('#lvGo')) === 'Leave Two Crew');
    await s.page.click('#lvGo'); await s.page.waitForTimeout(700);
    const u = await s.unload();
    ok('21 only that league is left', JSON.stringify(u.gone) === JSON.stringify([{ leave: 'p_two' }]), JSON.stringify(u.gone));
    ok('21 nothing reloads: back on the list, which no longer has it', u.n === 0 && !(await sheet(s, 'psLeave')) && await sheet(s, 'psDelete') && JSON.stringify(await step(s)) === '[true,false,false]'
      && (await rows(s)).length === 1 && /You left Two Crew\./.test(await s.T('#toast')), JSON.stringify(await rows(s)));
    ok('21 the bottom line counts what is left', (await s.T('#dlFoot')) === 'Deleting your account permanently removes you from Old Crew, the one league you are in.', await s.T('#dlFoot'));
  });
  await guard(async () => {
    /* Leave the league open here, from the list: like the Profile row. */
    const s = await open(P2);
    await prof(s); await openDel(s);
    await s.page.evaluate(() => { const o = PS.leagueOpen; PS.leagueOpen = id => { const r = o.call(PS, id); localStorage.setItem('ps_pool', id); return r !== false; }; });
    await s.page.click('[data-dlleave="p_test"]'); await s.page.waitForTimeout(350);
    await Promise.all([s.page.waitForEvent('load', { timeout: 6000 }), s.page.click('#lvGo')]); await s.page.waitForTimeout(400);
    const u = await s.unload();
    ok('22 leaving the open league from the list opens another, still signed in', JSON.stringify(u.gone) === JSON.stringify([{ leave: 'p_test' }]) && u.opened === 'p_two' && u.at && u.at.ps_pool === 'p_two' && u.at.ps_onboarded !== null, JSON.stringify(u));
  });
  await guard(async () => {
    const s = await open({ ...P2, mine: { leagues: [...P2.mine.leagues, { id: 'R1', name: 'Sunday Crew', players: 1, runs: true }] },
      league: { commissioner: true, uid: 'u_0', coms: [], pools: [{ id: 'R1', name: 'Sunday Crew', code: 'SUN234', ownerUid: 'u_0', members: [{ uid: 'u_0', name: 'Lee' }] }] } });
    await prof(s); await s.page.waitForTimeout(300); await openDel(s);
    const r = await rows(s);
    ok('23 a league they run says hand it over first, with no Leave', r.some(x => /^S Sunday Crew ?You run it Hand it over first to leave$/.test(x)) && !(await s.page.$('[data-dlleave="R1"]')), JSON.stringify(r));
    ok('23 and Delete is off, saying why, by name', await s.shown('#dlRuns') && (await s.T('#dlRuns')) === 'You run Sunday Crew. Hand it over first, then you can delete your account.' && !(await s.page.isEnabled('#dlNext')), await s.T('#dlRuns'));
    await s.page.click('#dlNext', { force: true }); await s.page.waitForTimeout(200);
    ok('23 tapping it anyway goes nowhere', JSON.stringify(await step(s)) === '[true,false,false]');
  });
  await guard(async () => {
    /* Two Crew was left on another phone since this page loaded: the sheet asks the desk again. */
    const s = await open(P2);
    await prof(s); await s.page.waitForTimeout(300);
    await s.page.evaluate(() => { PS.leagueMine = async () => ({ leagues: [{ id: 'p_test', name: 'Old Crew', players: 4, runs: false }], more: false }); });
    await openDel(s); await s.page.waitForTimeout(300);
    const r = await rows(s);
    ok('13 the list is asked fresh when the sheet opens, so a league left on another phone is not offered', r.length === 1 && /Old Crew/.test(r[0]), JSON.stringify(r));
  });
  await guard(async () => {
    /* A send on its way holds the sheet: Done, the background and Escape wait for it. */
    const s = await open({ ...P2, delay: { leagueDeleteCode: 1500 } });
    await prof(s); await openDel(s); await s.page.click('#dlNext'); await s.page.waitForTimeout(200);
    await s.page.click('#dlSend'); await s.page.waitForTimeout(150);
    await s.page.click('#psDelete .ps-done'); await s.page.keyboard.press('Escape'); await s.page.waitForTimeout(150);
    ok('26 while the code is being sent the sheet stays open', await sheet(s, 'psDelete'));
    await s.page.waitForTimeout(1700);
    ok('26 and then moves on to the code', JSON.stringify(await step(s)) === '[false,false,true]');
  });
  await guard(async () => {
    /* The list read that started when the sheet opened answers late, after a league was left. */
    const s = await open({ ...P2, mine: { ...P2.mine, againSlowMs: 1500 } });
    await prof(s); await s.page.waitForTimeout(300);
    await s.page.click('#pfOpt [data-ps="delete"]'); await s.page.waitForTimeout(200);
    await s.page.click('[data-dlleave="p_two"]'); await s.page.waitForTimeout(250); await s.page.click('#lvGo'); await s.page.waitForTimeout(2200);
    ok('27 a league just left never comes back on the list, even from a late read', !(await rows(s)).some(x => /Two Crew/.test(x)) && (await rows(s)).length === 1, JSON.stringify(await rows(s)));
  });
  await guard(async () => {
    const s = await open({ ...P2, failDeleteCode: 'send_failed' });
    await prof(s); await openDel(s); await s.page.click('#dlNext'); await s.page.waitForTimeout(200);
    await s.page.click('#dlSend'); await s.page.waitForTimeout(500);
    ok('24 if the email cannot be sent it says so, and stays on "are you sure"', JSON.stringify(await step(s)) === '[false,true,false]' && (await s.T('#dlMsg2')) === 'The email did not send. Please try again.' && await s.page.isEnabled('#dlSend') && (await s.T('#dlSend')) === 'Email me a code', await s.T('#dlMsg2'));
  });
  await guard(async () => {
    const s = await open({ ...P2, codeThrottled: true });
    await prof(s); await openDel(s); await s.page.click('#dlNext'); await s.page.waitForTimeout(200);
    await s.page.click('#dlSend'); await s.page.waitForTimeout(500);
    ok('25 a code sent a moment ago: it says to check the email', JSON.stringify(await step(s)) === '[false,false,true]' && (await s.T('#dlMsg')) === 'A code was sent a moment ago. Check your email.', await s.T('#dlMsg'));
    for (let i = 0; i < 5; i++) { await s.page.fill('#dlCode', '000000'); await s.page.click('#dlGo'); await s.page.waitForTimeout(350); }
    ok('25 five wrong codes and the code is dead: it says to send a new one, and clears the box', (await s.T('#dlMsg')) === 'That code has expired or was used up. Send a new code.' && (await s.page.inputValue('#dlCode')) === '' && !(await s.page.isEnabled('#dlGo')), await s.T('#dlMsg'));
  });
  await guard(async () => { // 21. v1.84.0 the account was deleted on another phone
    const s = await open({ ...PLAN, sessionCut: true });
    const st = await s.page.evaluate(() => ({ log: (window.__ps && window.__ps.log || []).filter(x => x === 'signOut').length, name: localStorage.getItem('ps_name'), pool: localStorage.getItem('ps_pool'), tz: localStorage.getItem('ps_tz') }));
    ok('21 a phone whose sign-in was ended elsewhere signs out of the database too, forgets the person, and shows the welcome screens', st.log >= 1 && st.name === null && st.pool === null && await s.shown('#ob'), JSON.stringify(st));
    ok('21 no page errors', s.errs.length === 0, s.errs.join(' | '));
  });
  return { out, notes };
}
function serve(env = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, PORT: String(PORT), ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', d => { if (String(d).includes('ready')) resolve(p); });
    p.on('exit', c => reject(new Error('app-serve stopped, code ' + c)));
  });
}
const stop = p => new Promise(r => { p.removeAllListeners('exit'); p.on('exit', r); p.kill(); });

const MUTATIONS = [
  ['G41', 'a phone signed out elsewhere keeps its database sign-in', "      if(j&&j.error==='signed_out'){ try{ await PS.signOut(); }catch(_){} try{ keptClear(); psForget(); }catch(_){} } }", "      } }", ['21 a phone whose sign-in was ended elsewhere signs out of the database too, forgets the person, and shows the welcome screens'], 'index.html'],
  ['G40', 'sign out leaves the banners and odd keys behind', "function psForget(){ try{", "function psForget(){ return; try{", ['20 and every other thing kept about them goes too, only the phone\'s own time zone choice stays'], 'index.html'],
  ['G11', 'a refusal leaves the button stuck', "    GN.busy=false; t.disabled=false; t.textContent=was;", "    GN.busy=false;",
    ['11 a refusal says so, keeps the sheet, and the button is ready again', '17 a wrong code says so with the tries left, the sheet stays, the button is back']],
  ['G12', 'delete keeps this phone signed in', "      await gnSignOutHere();", "      location.reload();",
    ['20 then this phone signs out: the session is ended and nothing of theirs is left']],
  ['G13', 'five digits are enough', "$('#dlGo').disabled=GN.busy||v.length!==6;", "$('#dlGo').disabled=GN.busy||v.length<5;",
    ['16 only digits go in, and five are not enough']],
  ['G14', 'the sheet keeps the last try', " else if(k==='delete'){ gnDeleteReset(); psOpen('psDelete'); }", " else if(k==='delete'){ psOpen('psDelete'); }",
    ['19 opening it again starts fresh, at step 1']],
  ['G15', 'no warning for a league they run', "  if(w){ w.classList.toggle('hide',!runs.length);", "  if(w){ w.classList.toggle('hide',true);",
    ['23 and Delete is off, saying why, by name']],
  ['G19', 'Delete skips "are you sure"', "  if(c.id==='dlNext'){ if(!c.disabled){ gnStep(2); } return; }", "  if(c.id==='dlNext'){ if(!c.disabled){ gnStep(3); } return; }",
    ['15 Delete my account goes to "are you sure", still nothing sent']],
  ['G23', 'the bottom line does not say how many', "Deleting your account <b>permanently removes you from all ${n} leagues</b> you are in.", "Deleting your account <b>removes you</b>.",
    ['13 the bottom says deleting removes them from all of them']],
  ['G24', 'leaving another league reloads the app', "      if(pid!==here){", "      if(false){",
    ['21 nothing reloads: back on the list, which no longer has it']],
  ['G25', 'Leave on the list leaves the league open here instead', "const here=(window.PS&&PS.poolId)||'', pid=(GN.lv&&GN.lv.pid)||here,", "const here=(window.PS&&PS.poolId)||'', pid=here,",
    ['21 only that league is left']],
  ['G26', 'someone who runs a league can go on to delete', "  const nx=$('#dlNext'); if(nx)nx.disabled=!!runs.length;", "",
    ['23 and Delete is off, saying why, by name', '23 tapping it anyway goes nowhere']],
  ['G27', 'Keep my account does nothing', "  if(c.hasAttribute('data-dlno')){ if(!GN.busy)psClose(); return; }", "  if(c.hasAttribute('data-dlno')){ return; }",
    ['14 Keep my account closes it and nothing is sent']],
  ['G28', 'letters go into the code box', "  const v=e.target.value.replace(/\\D/g,'').slice(0,6); if(v!==e.target.value)e.target.value=v;", "  const v=e.target.value;",
    ['16 only digits go in, and five are not enough']],
  ['G29', 'a dead code leaves the old digits in', "    if(t.id==='dlGo'&&err&&err.code==='code_dead'){ $('#dlCode').value=''; t.disabled=true; }", "",
    ['25 five wrong codes and the code is dead: it says to send a new one, and clears the box']],
  ['G30', 'a code that will not send moves on anyway', "  }catch(err){ gnSay(btn.id==='dlSend'?'dlMsg2':'dlMsg',err&&err.message||'The email did not send. Please try again.'); }", "  }catch(err){ gnStep(3); }",
    ['24 if the email cannot be sent it says so, and stays on "are you sure"']],
  ['G32', 'a send on its way can be closed under itself', "function psHeld(){ const top=PS_STACK[PS_STACK.length-1]; return", "function psHeld(){ return false; const top=PS_STACK[PS_STACK.length-1]; return",
    ['26 while the code is being sent the sheet stays open']],
  ['G33', 'a late list read brings back a league just left', ".filter(l=>l&&l.id&&!GN.left.has(l.id)).map(", ".filter(l=>l&&l.id).map(",
    ['27 a league just left never comes back on the list, even from a late read']],
  ['G31', 'the list is the one kept from an earlier visit', "  mineLoad(true).then(()=>{ if(GN.step===1&&PS_STACK.includes('psDelete'))gnDeleteDraw(); }).catch(()=>{});", "",
    ['13 the list is asked fresh when the sheet opens, so a league left on another phone is not offered']],
  ['G1', 'no asterisk on a former name', "NAMES[u]=((f.del?'':f.name)||'Former player')+'*';", "NAMES[u]=((f.del?'':f.name)||'Former player');",
    ['1 season standings: a player who left keeps their row, with an asterisk', '3 the Grid shows them with the asterisk, and the note under it']],
  ['G2', 'a deleted account keeps its name', "NAMES[u]=((f.del?'':f.name)||'Former player')+'*';", "NAMES[u]=((f.name)||'Former player')+'*';",
    ['1 a deleted account reads "Former player*", never its old name']],
  ['G3', 'former players with nothing played are shown', "}).filter(r=>inTable(r.p,view==='week'?wk:null)).sort(", "}).sort(",
    ['1 a player who left with nothing played is not shown']],
  ['G4', 'no note under the standings', "  fmNote('fmNoteS',rows.some(r=>FORMER[r.p]));", "",
    ['1 "* No longer in this league" sits under the table']],
  ['G5', 'former players offered to report', "const nowPlayers=()=>(Array.isArray(PLAYERS)?PLAYERS:[]).filter(p=>!FORMER[p]);", "const nowPlayers=()=>(Array.isArray(PLAYERS)?PLAYERS:[]);",
    ['4 nobody who left is offered as a player to report']],
  ['G6', 'the snapshot forgets who left', "    FORMER=(d.former&&typeof d.former==='object')?d.former:{};", "    FORMER={};",
    ['6 the instant open from the phone still knows who left']],
  ['G7', 'whoever runs it is offered Leave', "r.classList.toggle('hide',DEMO||!LEAGUES_OPEN||!name||runs||!(appBooted||SNAP_SHOWN));", "r.classList.toggle('hide',DEMO||!LEAGUES_OPEN||!name||!(appBooted||SNAP_SHOWN));",
    ['12 whoever runs the league is not offered Leave']],
  ['G8', 'Stay leaves anyway', "  if(t.id==='lvNo'){ if(!GN.busy)psClose(); return; }", "",
    ['8 Stay closes it and nothing is sent']],
  ['G9', 'leaving clears ps_pool even with another league', "      if(!moved){ try{ localStorage.removeItem('ps_pool'); }catch(_){} }", "      try{ localStorage.removeItem('ps_pool'); }catch(_){}",
    ['9 then opens another league they play in']],
  ['G10', 'the left league is remembered', "      const next=left[0];\n      try{ localStorage.removeItem('ps_pname_'+pid); }catch(_){}", "      const next=left[0];",
    ['9 and forgets the one they left']],
  ['G17', 'the live pick feed renames a player who left', "      if(FORMER[p.uid]){}\n      else if(p.uid", "      if(p.uid",
    ['2 this week too, while they have picks in it']],
  ['G18', 'nobody re-reads the league when someone leaves', " formerRecheck(was,members); }); }", " }); }",
    ['6b someone leaving while the app is open keeps their row, with the asterisk']],
  ['G20', 'the Wrap ranks only some players', "  const wkPts={}; PLAYERS.forEach(u=>wkPts[u]=ptsOf(u));", "  const wkPts={}; WPL.forEach(u=>wkPts[u]=ptsOf(u));",
    ['8w the Weekly Wrap counts only who played, and someone who left with nothing played changes nothing']],
  ['G21', 'the Wrap season rank counts players who left with nothing played', "  const sortBy=f=>[...SPL].sort(", "  const sortBy=f=>[...PLAYERS].sort(",
    ['8w the Weekly Wrap counts only who played, and someone who left with nothing played changes nothing']],
  ['G22', 'the Wrap counts players who left with nothing played', "  const players=WPL.length;", "  const players=PLAYERS.length;",
    ['8w the Weekly Wrap counts only who played, and someone who left with nothing played changes nothing']],
  /* G16 retired in v1.84.0: a former player with nothing played never reaches
     PLAYERS (the roster leaves them out first), so breaking the Grid's own
     filter changed nothing a test, or a player, could see. It had been
     failing that way since before v1.83.1. */
];

let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  console.log('1. Leave, delete and the asterisk, as built');
  let srv = await serve();
  const base = await suite();
  for (const [n, v] of Object.entries(base.out)) say(v, n, base.notes[n]);
  if (base.notes.__stopped) say(false, 'a block stopped early', base.notes.__stopped);
  await stop(srv);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, rep, checks, file = 'index.html', find2, rep2] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      if (SRC[file].split(find).length !== 2 || (find2 && SRC[file].split(find2).length !== 2)) { say(false, `${id} ${what}: find string must match exactly once`); continue; }
      let t = SRC[file].replace(find, rep); if (find2) t = t.replace(find2, rep2);
      const f = path.join(TMP, file); fs.writeFileSync(f, t);
      srv = await serve({ [ENV[file]]: f }); const r = await suite(); await stop(srv);
      const missed = checks.filter(c => r.out[c] !== false);
      say(!missed.length, `${id} ${what}: caught`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} finally { await browser.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
