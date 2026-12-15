/* NUDGE ON SCREEN (v1.56.0): the commissioner's button in the red card,
   the check before sending, the "Nudged at" line and the once-a-day hold;
   and a player's "Commissioner note:" bar. The real index.html at phone
   size, against the stand-in desk in app-serve.mjs. The desk's own rules
   (who is nudged, alerts, email, 7 AM) are graded in league.test.mjs.

     node scripts/test/nudge.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8084 (NUDGE_PORT to change). Part 2
   breaks index.html on purpose, in a temp copy, and the named checks must
   go red. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-nudge-'));
const PORT = +(process.env.NUDGE_PORT || 8084);
const U = n => 'u_' + String(n).padStart(24, '0');
const ME = 'u_0', H = 3600e3;
const names = ['Lee', 'Charles', 'Chris', 'Craig', 'Jeremy', 'Mario', 'Monse', 'Ron', 'Steve', 'Dave', 'Kim', 'Joe'];
// 5 locked in, 3 partly, 4 not started: 7 to nudge.
const players = names.map((n, i) => ({ uid: i ? U(i) : ME, name: n, picked: i < 5 ? 14 : i < 8 ? 6 : 0, openLeft: i < 5 ? 0 : i < 8 ? 8 : 14, tb: i < 5 }));
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString() };
const runs = (o = {}) => ({ ...MID, playerCount: 12, pool: { ownerUid: ME, name: 'Old Crew' }, league: { owner: true, commissioner: true, uid: ME, coms: [],
  pools: [{ id: 'p_test', name: 'Old Crew', code: 'OLD234', ownerUid: ME, members: players.map(p => ({ uid: p.uid, name: p.name })) }],
  progress: { games: 14, open: 14, tbOpen: true, players: o.players || players }, ...(o.league || {}) }, ...(o.top || {}) });
const player = (o = {}) => ({ ...MID, pool: { name: 'Old Crew', ownerUid: U(7) }, myPickCount: 2, ...o });
const note = (o = {}) => ({ wk: 7, at: Date.now() - 60e3, lockAt: Date.now() + 2 * 864e5, game: 'TB @ HOU', left: 14, ...o });

const browser = await chromium.launch();
async function open(base, plan, o = {}) {
  const ctx = o.ctx || await browser.newContext({ viewport: { width: 390, height: 844 } });
  if (!o.ctx) await ctx.addInitScript(() => { try { if (!sessionStorage.getItem('__s')) { sessionStorage.setItem('__s', '1'); localStorage.setItem('ps_sub', 'league'); } } catch (e) {} });
  const page = await ctx.newPage(); page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(base + '/__plan', { data: plan });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(o.wait ?? 1300);
  const T = sel => page.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
  const vis = sel => page.evaluate(s => { const e = document.querySelector(s); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }, sel);
  const calls = pre => page.evaluate(p => window.__ps.log.filter(x => x.startsWith(p)), pre);
  const league = async () => { await page.click('.tab[data-tab="settings"]'); await page.waitForTimeout(800); };
  /* v1.80.0 Nudge lives at the foot of the Partly and Not started lists. */
  const list = async (s = 'out') => { if (!(await vis('#tkSheet.on'))) { await page.click('#tkOpt [data-tk="' + s + '"]'); await page.waitForTimeout(250); } };
  const nudge = async () => { await list(); await page.click('#tkNudge'); await page.waitForTimeout(250); };
  return { ctx, page, errs, T, vis, calls, league, list, nudge };
}

async function suite(base) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 300); };
  const block = async fn => { try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  await block(async () => { // 1. the red card and the check before sending
    const a = await open(base, runs()); await a.league();
    /* v1.65.0 round 17: one line on the ticket, Nudge beside it. */
    /* v1.80.0 the pass has no Nudge line; the lists behind its counts do. */
    ok('1 the pass itself has no Nudge, the Not started list does', !(await a.page.$('#tkOpt #tkNudge')) && (await (async () => { await a.list(); return !!(await a.page.$('#tkFoot #tkNudge')); })()), await a.T('#tkOpt'));
    ok('1 no "Counts only" line anywhere on the League tab', !/Counts only|Nobody's teams or ranks/.test(await a.T('#v-settings')));
    ok('1 the button counts everyone not finished, from either list', (await a.T('#tkNudge')) === 'Nudge 7 players' && (await a.page.getAttribute('#tkNudge', 'aria-label')) === 'Nudge 7 players', await a.T('#tkNudge'));
    await a.page.click('#tkNudge'); await a.page.waitForTimeout(250);
    ok('1 a tap opens a check first and sends nothing yet', await a.vis('#ndSheet') && (await a.calls('leagueNudge:')).length === 0);
    const sh = await a.T('#ndSheet');
    ok('1 the check: "Nudge 7 players?", the week and the next lock', /^Nudge 7 players\? Week 7 picks\. TB @ HOU locks in \d+d \d+h\./.test(sh), sh);
    ok('1 it shows what they get, in the words they get', /Old Crew now Commissioner note: Week 7 picks are still open\. You have 14 games left\. TB @ HOU locks in \d+d \d+h\./.test(sh), sh);
    ok('1 no "How it reaches them" counts (Lee, Nov 19 2026)', !/How it reaches|Phone alert|alerts off/.test(sh), sh);
    ok('1 "Once a day. Anyone asleep gets it at 7 AM their time." sits at the bottom, under the buttons', await a.page.evaluate(() => {
      const f = document.querySelector('#ndSheet .nd-fine'), b = document.querySelector('#ndSheet .nd-btns');
      return f && b && f.innerText === 'Once a day. Anyone asleep gets it at 7 AM their time.' && f.getBoundingClientRect().top >= b.getBoundingClientRect().bottom; }));
    ok('1 the card itself has no small print', !/Once a day/.test(await a.T('#tkOpt')));
    ok('1 no em dash in any of it', !/—/.test(sh + (await a.T('#tkOpt'))));
    await a.page.click('#ndNo'); await a.page.waitForTimeout(200);
    ok('1 Not now closes it and sends nothing', !(await a.vis('#ndSheet')) && (await a.calls('leagueNudge:')).length === 0);
    await a.page.click('#tkNudge'); await a.page.waitForTimeout(200); await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(150);
    ok('1 Escape closes it too, and sends nothing', !(await a.vis('#ndSheet')) && (await a.calls('leagueNudge:')).length === 0);
    ok('1 Escape closes only the check: the list under it stays open', await a.vis('#tkSheet.on'));
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 2. sending
    const a = await open(base, runs({ top: { delay: { leagueNudge: 400 } } })); await a.league();
    const before = (await a.calls('leagueProgress')).length;
    await a.nudge();
    await a.page.evaluate(() => { const b = document.getElementById('ndSend'); b.click(); b.click(); b.click(); });
    await a.page.waitForTimeout(1200);
    const sent = await a.calls('leagueNudge:');
    ok('2 Send nudge sends once, for this league and this week, however many taps', sent.length === 1 && sent[0] === 'leagueNudge:p_test:7', JSON.stringify(sent));
    ok('2 the check closes', !(await a.vis('#ndSheet')));
    const d = await a.T('#tkNudged');
    ok('2 the card says who was nudged and when, and that the next one is tomorrow', /^Nudged 7 players at \d{1,2}:\d\d [AP]M\. You can nudge again tomorrow\.$/.test(d || ''), d);
    ok('2 the button is gone until then', !(await a.vis('#tkNudge')));
    ok('2 the counts are asked for again so they update as people pick', (await a.calls('leagueProgress')).length > before, JSON.stringify(await a.calls('leagueProgress')));
  });

  await block(async () => { // 3. the hold, as the desk reports it
    const now = Date.now();
    const a = await open(base, runs({ league: { nudge: { at: now - 2 * H, wk: 7, n: 6, next: now + 18 * H } } })); await a.league();
    await a.list();
    ok('3 nudged earlier today: the line, not the button, on every visit', /^Nudged 6 players at .+\. You can nudge again tomorrow\.$/.test((await a.T('#tkNudged')) || '') && !(await a.vis('#tkNudge')), await a.T('#tkFoot'));
    const b = await open(base, runs({ league: { nudge: { at: now - 5 * H, wk: 6, n: 3, next: now + 15 * H } } })); await b.league();
    await b.list();
    ok('3 a nudge for last week inside the day still holds the button', /^You nudged this league recently\. You can nudge again tomorrow\.$/.test((await b.T('#tkNudged')) || '') && !(await b.vis('#tkNudge')), await b.T('#tkFoot'));
    const c = await open(base, runs({ league: { nudge: { at: now - 30 * H, wk: 7, n: 6, next: now - 10 * H } } })); await c.league();
    await c.list();
    ok('3 a day later the button is back', (await c.T('#tkNudge')) === 'Nudge 7 players' && !(await c.vis('#tkNudged')));
  });

  await block(async () => { // 4. when the desk says no
    const a = await open(base, runs({ league: { fail: { leagueNudge: 'try_again' } } })); await a.league();
    await a.nudge(); await a.page.click('#ndSend'); await a.page.waitForTimeout(500);
    ok('4 a failed send keeps the check open, says so, and lets them try again', await a.vis('#ndSheet') && /did not go through/i.test(await a.T('#ndErr'))
      && await a.page.evaluate(() => { const b = document.getElementById('ndSend'); return !b.disabled && b.innerText === 'Send nudge'; }), await a.T('#ndSheet'));
    const b = await open(base, runs({ league: { nudge: { at: Date.now() - 2 * H, wk: 7, n: 6, next: Date.now() - 1 } } }));
    await b.league();
    await b.page.evaluate(() => { window.__league.nudge = { at: Date.now() - 60e3, wk: 7, n: 7, next: Date.now() + 20 * 3600e3 }; });
    await b.nudge(); await b.page.click('#ndSend'); await b.page.waitForTimeout(500);
    ok('4 "already nudged today" from the desk closes the check and holds the button', !(await b.vis('#ndSheet')) && !(await b.vis('#tkNudge')) && /again tomorrow/.test(await b.T('#tkFoot')), await b.T('#tkFoot'));
    const c = await open(base, runs({ players: players.map(p => ({ ...p, picked: 14, openLeft: 0, tb: true })) })); await c.league();
    ok('4 everyone locked in: no list to open and nothing to nudge', !(await c.page.$('#tkOpt [data-tk]')) && !(await c.vis('#tkNudge')));
  });

  await block(async () => { // 9. v1.86.0 send this to me first
    const a = await open(base, runs({ top: { delay: { leagueNudgeTest: 400 } } })); await a.league();
    await a.nudge();
    const geo = await a.page.evaluate(() => { const r = s => { const e = document.querySelector(s); return e && e.getBoundingClientRect(); };
      const t = r('#ndTest'), p = r('#ndSheet .nd-push'), b = r('#ndSheet .nd-btns'), sh = r('#ndSheet');
      return t && p && b && sh ? { below: t.top >= p.bottom, above: t.bottom <= b.top, h: t.height, inSheet: t.left >= sh.left && t.right <= sh.right,
        mid: Math.abs((t.left + t.right) / 2 - (sh.left + sh.right) / 2) < 2 } : null; });
    ok('9 "Send this to me first" sits under the message it sends, above the buttons, centred', (await a.T('#ndTest')) === 'Send this to me first'
      && geo && geo.below && geo.above && geo.inSheet && geo.mid, JSON.stringify(geo));
    ok('9 it is a full-size tap target', geo && geo.h >= 44, JSON.stringify(geo));
    await a.page.evaluate(() => { const b = document.getElementById('ndTest'); b.click(); b.click(); b.click(); });
    await a.page.waitForTimeout(120);
    ok('9 while it sends it says so and cannot be tapped again', (await a.T('#ndTest')) === 'Sending test' && await a.page.evaluate(() => document.getElementById('ndTest').disabled));
    await a.page.click('#ndSend', { force: true }).catch(() => {}); await a.page.waitForTimeout(900);
    const tests = await a.calls('leagueNudgeTest:');
    ok('9 one test, for this league and this week, however many taps', tests.length === 1 && tests[0] === 'leagueNudgeTest:p_test:7', JSON.stringify(tests));
    ok('9 Send nudge does not go while a test is sending', (await a.calls('leagueNudge:')).length === 0, JSON.stringify(await a.calls('leagueNudge')));
    ok('9 it says where it went, and the check stays open to send the real one', (await a.T('#ndTmsg')) === 'Sent to your phone. It can take a minute to show up.'
      && await a.vis('#ndSheet') && await a.vis('#ndSend') && (await a.T('#ndTest')) === 'Send me another test', await a.T('#ndSheet'));
    ok('9 no em dash, no page errors', !/—/.test(await a.T('#ndSheet')) && a.errs.length === 0, a.errs.join(' | '));
    await a.page.click('#ndSend'); await a.page.waitForTimeout(600);
    ok('9 then Send nudge sends the real one', (await a.calls('leagueNudge:')).length === 1 && !(await a.vis('#ndSheet')));

    const b = await open(base, runs({ league: { testReply: { ok: true, by: 'email' } } })); await b.league();
    await b.nudge(); await b.page.click('#ndTest'); await b.page.waitForTimeout(400);
    ok('9 alerts off: it says it was emailed', (await b.T('#ndTmsg')) === 'Emailed to you, since alerts are off on your phone. Check your inbox.', await b.T('#ndTmsg'));
    const c = await open(base, runs({ league: { testReply: { ok: true, by: 'push', pushed: 1, devices: 2 } } })); await c.league();
    await c.nudge(); await c.page.click('#ndTest'); await c.page.waitForTimeout(400);
    ok('9 two devices, one took it: it says so', (await c.T('#ndTmsg')) === 'Sent to 1 of your 2 devices. It can take a minute to show up.', await c.T('#ndTmsg'));
    const d = await open(base, runs({ league: { fail: { leagueNudgeTest: 'no_way_to_reach' } } })); await d.league();
    await d.nudge(); await d.page.click('#ndTest'); await d.page.waitForTimeout(400);
    ok('9 a refusal is shown in red with the desk\'s words, and the button is back as it was', (await d.T('#ndTmsg')) === 'Alerts are off on your phone and there is no email for you yet. Turn on alerts in Profile, then try again.'
      && await d.page.evaluate(() => document.getElementById('ndTmsg').classList.contains('bad') && !document.getElementById('ndTest').disabled) && (await d.T('#ndTest')) === 'Send this to me first', await d.T('#ndSheet'));
    await d.page.click('#ndNo'); await d.page.waitForTimeout(200); await d.page.click('#tkNudge'); await d.page.waitForTimeout(250);
    ok('9 opened again, the check starts clean', !(await d.vis('#ndTmsg')) && (await d.T('#ndTest')) === 'Send this to me first');
  });

  await block(async () => { // 5. a player's note
    const n1 = note();
    const a = await open(base, player({ note: n1 }));
    const t = await a.T('#ndBar');
    ok('5 a player not finished sees the commissioner note under the league strip', await a.vis('#ndBar') && /^Commissioner note: Week 7 picks are still open\. You have 14 games left\. TB @ HOU locks in \d+d \d+h\./.test(t || ''), t);
    ok('5 it sits between the header and the picks', await a.page.evaluate(() => { const b = document.getElementById('ndBar').getBoundingClientRect(), w = document.getElementById('weeks').getBoundingClientRect();
      const c = document.querySelector('#v-picks').getBoundingClientRect(); return b.top >= w.bottom - 1 && b.bottom <= c.top + 1; }));
    ok('5 the count is their own, from their picks on this phone', /You have 14 games left/.test(t || ''));
    await a.page.evaluate(() => window.scrollTo(0, 0));
    await a.page.click('#ndGo'); await a.page.waitForTimeout(900);
    ok('5 tapping it goes to their first unpicked game', await a.page.evaluate(() => { const c = document.querySelector('.card.jumped'); if (!c) return false;
      const r = c.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
    await a.page.click('#ndX'); await a.page.waitForTimeout(150);
    ok('5 the x closes it', !(await a.vis('#ndBar')));
    const again = await open(base, player({ note: n1 }), { ctx: a.ctx });
    ok('5 a closed note stays closed on the next open', !(await again.vis('#ndBar')) && await again.page.evaluate(() => !!Object.keys(localStorage).find(k => k.startsWith('ps_ndis_'))));
  });

  await block(async () => { // 6. when it is not shown
    const done = await open(base, player({ note: note(), myPickCount: 16 }));
    ok('6 not to a player who has picked every open game', !(await done.vis('#ndBar')));
    const other = await open(base, player({ note: note({ wk: 8 }) }));
    ok('6 not for another week, even one still open', !(await other.vis('#ndBar')));
    const none = await open(base, player({}));
    ok('6 not when there is no note', !(await none.vis('#ndBar')));
    const comm = await open(base, runs({ top: { note: null } }));
    ok('6 the commissioner sees no note of their own when there is none', !(await comm.vis('#ndBar')));
    const bad = await open(base, player({ note: note({ game: '<img src=x onerror="window.__x=1">' }) }));
    ok('6 the words are shown as text, never run as markup', await bad.page.evaluate(() => !document.querySelector('#ndBar img') && !window.__x));
  });

  await block(async () => { // 7. drawn with the first frame next time
    const a = await open(base, player({ note: note() }));
    const b = await open(base, player({ note: note(), delay: { leagueNote: 4000 } }), { ctx: a.ctx, wait: 250 });
    ok('7 the next open draws the kept note at once, before the desk answers', await b.vis('#ndBar') && /Commissioner note/.test(await b.T('#ndBar')));
  });

  await block(async () => { // 8. a newer note shows again after an older one was closed
    const a = await open(base, player({ note: note({ at: 1000 }) }));
    await a.page.click('#ndX'); await a.page.waitForTimeout(100);
    const b = await open(base, player({ note: note({ at: 2000 }) }), { ctx: a.ctx });
    ok('8 a new nudge shows again after an older one was closed', await b.vis('#ndBar'));
  });
  return { out, notes };
}

const MUTATIONS = [
  ['Z1', 'the button never holds', "    f=nd&&nd.next>now\n", "    f=false\n", ['3 nudged earlier today: the line, not the button, on every visit', '2 the button is gone until then']],
  ['Z2', 'no check: a tap sends', "if(e.target.closest&&e.target.closest('#tkNudge'))ndOpen();", "if(e.target.closest&&e.target.closest('#tkNudge'))ndSend();", ['1 a tap opens a check first and sends nothing yet']],
  ['Z3', 'Send can fire twice', "  ND.busy=true; if(btn){ btn.disabled=true; btn.textContent='Sending'; }", "  if(btn){ btn.textContent='Sending'; }", ['2 Send nudge sends once, for this league and this week, however many taps']],
  ['Z4', 'a failure says nothing', "btn.textContent='Send nudge'; }\n    if(err){ err.textContent=(e&&e.message)||'That did not go through. Please try again.'; err.hidden=false; }", "btn.textContent='Send nudge'; }\n", ['4 a failed send keeps the check open, says so, and lets them try again']],
  ['Z5', 'closing the note is not remembered', "&&!noteDismissed(n)&&", "&&", ['5 the x closes it']],
  ['Z6', 'the note shows for any week', "haveW?+n.wk===tkWeek()&&", "haveW?", ['6 not for another week, even one still open']],
  ['Z7', 'the count is the old one from the nudge', "    left=mine?games.filter(g=>!(mine[g.id]&&mine[g.id].winner!=null)).length:null;", "    left=+n.left||0;", ['6 not to a player who has picked every open game']],
  ['Z16', 'a closed note comes back on the next open', "function noteDismissed(n){ try{ return localStorage.getItem(", "function noteDismissed(n){ try{ return false&&localStorage.getItem(", ['5 a closed note stays closed on the next open']],
  ['Z8', 'the note is not kept', "try{ if(n)localStorage.setItem(noteKey(),JSON.stringify(n)); else localStorage.removeItem(noteKey()); }catch(e){}", "", ['7 the next open draws the kept note at once, before the desk answers']],
  ['Z9', 'the note is markup', "const html=`<b>Commissioner note:</b> ${esc(txt)}`;", "const html=`<b>Commissioner note:</b> ${txt}`;", ['6 the words are shown as text, never run as markup']],
  ['Z10', 'tapping the note goes nowhere', "    setTimeout(()=>{ try{ finishJump(); }catch(_){} },60);", "", ['5 tapping it goes to their first unpicked game']],
  ['Z11', 'the small print stays on the card', "${TKT.old?`<div class=\"tk-quiet\" id=\"tkOld\">", "<div>Once a day. Anyone asleep gets it at 7 AM their time.</div>${TKT.old?`<div class=\"tk-quiet\" id=\"tkOld\">", ['1 the card itself has no small print']],
  ['Z12', 'the counts are not asked for again', "    tkLoad(true);                       // the counts again, as they pick", "", ['2 the counts are asked for again so they update as people pick']],
  ['Z13', 'Nudge back on the pass', "${TKT.old?`<div class=\"tk-quiet\" id=\"tkOld\">", "<button type=\"button\" id=\"tkNudge\">Nudge</button>${TKT.old?`<div class=\"tk-quiet\" id=\"tkOld\">", ['1 the pass itself has no Nudge, the Not started list does']],
  ['Z18', 'Escape closes both sheets', "&&sh.classList.contains('on')&&!(ND.sheet&&ND.sheet.sh.classList.contains('on'))){ e.preventDefault(); close(); } });", "&&sh.classList.contains('on')){ e.preventDefault(); close(); } });", ['1 Escape closes only the check: the list under it stays open']],
  ['Z17', 'the button names nobody for a screen reader', " id=\"tkNudge\" aria-label=\"Nudge ${ndPl(notDone)}\">", " id=\"tkNudge\">", ['1 the button counts everyone not finished, from either list']],
  ['Z14', 'the delivery counts come back', "    <div class=\"nd-err\" id=\"ndErr\" hidden></div>", "    <div>How it reaches them</div><div class=\"nd-err\" id=\"ndErr\" hidden></div>", ['1 no "How it reaches them" counts (Lee, Nov 19 2026)']],
  ['Z15', 'a newer note stays hidden', "localStorage.getItem('ps_ndis_'+((window.PS&&PS.poolId)||''))===String(n.at)", "!!localStorage.getItem('ps_ndis_'+((window.PS&&PS.poolId)||''))", ['8 a new nudge shows again after an older one was closed']],
  ['Z19', 'no test button', "${window.PS&&PS.leagueNudgeTest?'<div class=\"nd-trow\">", "${false?'<div class=\"nd-trow\">", ['9 "Send this to me first" sits under the message it sends, above the buttons, centred']],
  ['Z20', 'a test can go twice', "  ND.tbusy=true; if(btn){ btn.disabled=true; btn.textContent='Sending test'; }", "  if(btn){ btn.textContent='Sending test'; }", ['9 one test, for this league and this week, however many taps']],
  ['Z21', 'the test sends the real nudge', "      if(e.target.closest('#ndTest'))ndTest();", "      if(e.target.closest('#ndTest'))ndSend();", ['9 one test, for this league and this week, however many taps']],
  ['Z22', 'Send nudge goes during a test', "  const d=TKT.d; if(ND.busy||ND.tbusy||!d||!(window.PS&&PS.leagueNudge))return;", "  const d=TKT.d; if(ND.busy||!d||!(window.PS&&PS.leagueNudge))return;", ['9 Send nudge does not go while a test is sending']],
  ['Z23', 'email reported as a phone alert', "    txt=r.by==='email'?", "    txt=false?", ['9 alerts off: it says it was emailed']],
  ['Z24', 'a partial send reported as all', ":all>1&&n<all?", ":false?", ['9 two devices, one took it: it says so']],
  ['Z25', 'a refusal is not red', "msg.classList.toggle('bad',bad);", "", ['9 a refusal is shown in red with the desk\'s words, and the button is back as it was']],
  ['Z26', 'the test closes the check', "  if(msg){ msg.textContent=txt; msg.classList.toggle('bad',bad); msg.hidden=false; }", "  if(msg){ msg.textContent=txt; msg.classList.toggle('bad',bad); msg.hidden=false; } ndClose();", ['9 it says where it went, and the check stays open to send the real one']],
  ['Z27', 'a small tap target', ".nd-test{background:none;border:0;color:#E8B84B;font:inherit;font-size:13.5px;font-weight:700;min-height:44px;", ".nd-test{background:none;border:0;color:#E8B84B;font:inherit;font-size:13.5px;font-weight:700;min-height:20px;", ['9 it is a full-size tap target']],
].filter(m => m[4].length);

function serve(file, port) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC);
  let srv = await serve(f0, PORT);
  console.log('1. Nudge as it is');
  const base = await suite('http://127.0.0.1:' + PORT); srv.kill();
  for (const [n, g] of Object.entries(base.out)) say(g, n, base.notes[n] || '');
  if (base.notes.__stopped) say(false, 'every block ran to the end', base.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (only && !only.includes(id)) continue;
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, SRC.replace(find, () => replace));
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
