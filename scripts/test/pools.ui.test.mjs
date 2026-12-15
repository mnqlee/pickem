/* v1.78.0 PUBLIC POOLS AND THE FIRST OPEN (Lee, Dec 3 2026): "How do you
   want to play?" for a new account with no league (a public pool, a league
   of its own, or a code), "You're in" with the seats filled, the small
   league banner on Picks, Start a league for everyone, and a returning
   account going straight to its league. The real index.html at phone size,
   against the stand-in desk in app-serve.mjs.

     node scripts/test/pools.ui.test.mjs     (NOMUT=1 skips part 2, ONLY=B1,B2 runs those breaks)

   Starts its own app-serve on port 8178. Part 2 breaks index.html on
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-pools-'));
const PORT = 8178;
const DAY = 864e5;
const MID = { startISO: new Date(Date.now() - 9 * 7 * DAY + 2 * DAY).toISOString(), weeks: 12, playerCount: 12 };
const PUBP = { p_pub1: { name: 'Flea Flicker', ownerUid: '', public: true, races: true } };
/* Signed in, no league open on this phone. */
const fresh = (o = {}) => ({ ...MID, noPool: true, follow: true, mine: { leagues: [] }, pools: { ...PUBP, p_new1: { name: 'Joes Crew', ownerUid: 'u_0' } }, ...o });
const small = (o = {}) => ({ ...MID, playerCount: 2, pool: { name: 'Joes Crew', ownerUid: 'u_0', joinCode: 'JOE234' }, mine: { leagues: [{ id: 'p_test', name: 'Joes Crew', players: 2, runs: true }] }, ...o });
const J = JSON.stringify;
const PS_ok = v => String(v || '').replace(/[\s-]/g, '').toUpperCase() === 'ABC234';

const browser = await chromium.launch();
async function open(url, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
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
  const on = id => page.evaluate(i => { const e = document.getElementById(i); return !!e && e.classList.contains('on'); }, id);
  /* Tap through whatever wizard screens are left (alerts, how to play). */
  const finish = async () => { for (let i = 0; i < 10 && await vis('#ob'); i++) {
    const sk = await page.$('#obSkip'); const go = await page.$('#obGo:not([hidden])');
    if (sk && await sk.isVisible()) await sk.click(); else if (go && await go.isVisible()) await go.click(); else break;
    await page.waitForTimeout(700); } await page.waitForTimeout(1200); };
  return { ctx, page, errs, T, vis, log, on, finish };
}

async function suite(url) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 300); };
  let bn = 0;
  const block = async fn => { bn++; try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + 'block ' + bn + ': ' + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  await block(async () => { // 1. first open: a public pool
    const a = await open(url, fresh());
    ok('1 a new account with no league is asked how it wants to play', await a.vis('#ob') && /How do you want to play\?/.test(await a.T('#obBody')), await a.T('#obBody'));
    ok('1 three choices: a public pool, start a league, a code', /Join a public pool Play this week against up to 39 others/.test(await a.T('#ooPub')) && /Start a league Invite your friends\. 3 or 4 is plenty\./.test(await a.T('#ooStart')) && /^Join a private league Got a code from a friend\? Enter it here\. Join$/.test(await a.T('#obJbox')), await a.T('#obBody'));
    ok('1 the code box comes first, then "or", then the public pool', await a.page.evaluate(() => { const y = s => document.querySelector(s).getBoundingClientRect().top; return y('#obCodeIn') < y('.ob-or') && y('.ob-or') < y('#ooPub') && y('#ooPub') < y('#ooStart'); }));
    ok('1 Join waits for 6 characters', await a.page.$eval('#obCodeGo', b => b.disabled));
    ok('1 the screen stands alone: no button under it, no dots', !(await a.vis('#obGo')) && await a.page.evaluate(() => getComputedStyle(document.getElementById('obDots')).visibility === 'hidden'));
    ok('1 nothing is joined before a choice is made', (await a.log('leaguePublic')).length === 0 && (await a.log('joinPool')).length === 0);
    await a.page.click('#ooPub'); await a.page.waitForTimeout(400);
    ok('1 one tap asks the desk for a seat, once', (await a.log('leaguePublic')).length === 1, J(await a.log('league')));
    ok('1 and opens that pool on this phone', (await a.log('leagueOpen:')).join() === 'leagueOpen:p_pub1', J(await a.log('leagueOpen')));
    await a.finish();
    ok('1 after the intro, "You\'re in" names the pool', await a.on('psPub') && (await a.T('#psPubT')) === "You're in" && (await a.T('#psPubN')) === 'Flea Flicker', await a.T('#psPub'));
    const pb = await a.T('#pubBody');
    ok('1 it shows the seats filled out of 40 and the week they start, this week', /^12\/40 Seats filled Week 10 starts now/.test(pb || ''), pb);
    ok('1 the bar is as full as the seats', await a.page.evaluate(() => { const i = document.querySelector('#pubBody .sbar i'), b = i.parentElement; return Math.abs(i.getBoundingClientRect().width / b.getBoundingClientRect().width - 0.3) < 0.01; }));
    ok('1 three short facts', /1 Win the week with the most points 2 Two half-season races and a season race 3 Miss 3 weeks in a row, lose your seat/.test(pb || ''), pb);
    await a.page.click('#pubGo'); await a.page.waitForTimeout(400);
    ok('1 Make my picks closes it, on Picks, in the pool', !(await a.on('psPub')) && await a.page.evaluate(() => document.body.dataset.tab === 'picks') && /FLEA FLICKER/i.test(await a.T('#lgStrip') || ''), await a.T('#lgStrip'));
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 2. first open: start a league, and the code
    const a = await open(url, fresh());
    await a.page.click('#ooStart'); await a.page.waitForTimeout(250);
    ok('2 Start a league asks for the name, with the two facts', await a.vis('#obLgName') && /Up to 40 players/.test(await a.T('#obBody')) && /Run up to 3 leagues/.test(await a.T('#obBody')), await a.T('#obBody'));
    await a.page.click('#obPlayGo'); await a.page.waitForTimeout(200);
    ok('2 an empty name is caught here, and the desk is not asked', /Type a league name first\./.test(await a.T('#obBody')) && (await a.log('leagueCreate')).length === 0, await a.T('#obBody'));
    await a.page.click('#obPlayBack'); await a.page.waitForTimeout(200);
    ok('2 Back goes back to the three choices', await a.vis('#ooPub') && !(await a.T('#obBody')).includes('Type a league name'));
    await a.page.click('#ooStart'); await a.page.waitForTimeout(200);
    await a.page.fill('#obLgName', 'Joes Crew'); await a.page.press('#obLgName', 'Enter'); await a.page.waitForTimeout(500);
    ok('2 Enter creates the league and opens it', (await a.log('leagueCreate:')).join() === 'leagueCreate:Joes Crew' && (await a.log('leagueOpen:')).join() === 'leagueOpen:p_new1', J(await a.log('league')));
    await a.finish();
    ok('2 then the invite link is up: Joes Crew is ready', await a.on('psStart') && /Joes Crew is ready\. Send this link to your players\./.test(await a.T('#psStart')) && /\?join=NEW231$/.test(await a.page.inputValue('#lgMadeLink')), await a.T('#psStart'));
    ok('2 and no Switch, it is the league open', !(await a.page.$('#psStart [data-act="open"]')));
    await a.ctx.close();
    const b = await open(url, fresh());
    await b.page.fill('#obCodeIn', 'abc'); await b.page.press('#obCodeIn', 'Enter'); await b.page.waitForTimeout(200);
    ok('2 a code that is not 6 long is caught here', /A code is 6 letters and numbers\./.test(await b.T('#obBody')) && (await b.log('joinPool:')).length === 0, await b.T('#obBody'));
    await b.page.fill('#obCodeIn', ' abc-234 ');
    ok('2 a tidied 6 lights up Join', await b.page.$eval('#obCodeGo', x => !x.disabled));
    await b.page.click('#obCodeGo'); await b.page.waitForTimeout(600);
    ok('2 a code joins that league, tidied', (await b.log('joinPool:')).join() === 'joinPool:ABC234', J(await b.log('joinPool')));
    await b.finish();
    ok('2 and the app opens in it', !(await b.vis('#ob')) && await b.page.evaluate(() => document.body.dataset.tab === 'picks'));
    await b.ctx.close();
    const c = await open(url, fresh({ pub: { error: 'try_again' } }));
    await c.page.click('#ooPub'); await c.page.waitForTimeout(500);
    ok('2 a refused seat says so and stays on the choices', await c.vis('#ooPub') && /did not go through/i.test(await c.T('#obBody')) && (await c.log('leagueOpen:')).length === 0, await c.T('#obBody'));
    ok('2 and the choices can be tapped again', await c.page.$eval('#ooPub', b => !b.disabled));
  });

  await block(async () => { // 3. a returning account on a new phone
    const a = await open(url, fresh({ mine: { leagues: [{ id: 'p_old', name: 'Old Crew', players: 9 }] }, pools: { p_old: { name: 'Old Crew', ownerUid: 'u_7' } } }), { wait: 2500 });
    ok('3 an account that plays somewhere is never asked how to play', !(await a.vis('#ooPub')));
    ok('3 its league opens', (await a.log('leagueOpen:')).join() === 'leagueOpen:p_old' && /OLD CREW/i.test(await a.T('#lgStrip') || ''), J(await a.log('leagueOpen')) + ' ' + await a.T('#lgStrip'));
    ok('3 nothing is joined', (await a.log('leaguePublic')).length === 0 && (await a.log('joinPool')).length === 0);
    await a.ctx.close();
    const b = await open(url, fresh({ mine: { fail: 'try_again' } }), { wait: 2500 });
    ok('3 when the desk cannot say, the account is asked how to play, never put in the main pool', await b.vis('#ooPub') && (await b.log('joinPool')).length === 0 && (await b.log('leagueMine')).length >= 2, J(await b.log('league')));
  });

  await block(async () => { // 4. the small league banner
    const a = await open(url, small());
    ok('4 a private league with 2 players shows the banner on Picks', await a.vis('#sban .sban') && /^× Your league has 2 players You can play in a public pool while your friends join your league\. Your picks copy over in one tap\. Join a public pool$/.test(await a.T('#sban')), await a.T('#sban'));
    await a.page.click('#sbanX'); await a.page.waitForTimeout(200);
    ok('4 × closes it', !(await a.vis('#sban .sban')));
    await a.page.reload({ waitUntil: 'domcontentloaded' }); await a.page.waitForTimeout(1800);
    ok('4 and it stays closed for that league on this phone', !(await a.vis('#sban .sban')));
    await a.page.evaluate(() => localStorage.removeItem('ps_sban_p_test')); await a.page.reload({ waitUntil: 'domcontentloaded' }); await a.page.waitForTimeout(2200);
    ok('4 opened again, it is asked for and shown, not only after a visit to League', await a.vis('#sban .sban'));
    await a.ctx.close();
    const b = await open(url, small({ playerCount: 4 }));
    ok('4 not at 4 players', !(await b.vis('#sban .sban')));
    await b.ctx.close();
    const c = await open(url, small({ pool: { name: 'Flea Flicker', ownerUid: '', public: true } }));
    ok('4 never in a public pool', !(await c.vis('#sban .sban')));
    await c.ctx.close();
    const d = await open(url, small({ mine: { leagues: [{ id: 'p_test', name: 'Joes Crew', players: 2, runs: true }, { id: 'p_pub1', name: 'Flea Flicker', players: 30, public: true }] } }));
    ok('4 never for someone already in a public pool', !(await d.vis('#sban .sban')));
    await d.ctx.close();
    const e = await open(url, small({ mine: { slowMs: 3500, leagues: [{ id: 'p_test', name: 'Joes Crew', players: 2, runs: true }] } }));
    ok('4 not shown before the list of leagues is known', !(await e.vis('#sban .sban')));
    await e.page.waitForTimeout(2500);
    ok('4 and shown once it is', await e.vis('#sban .sban'));
  });

  await block(async () => { // 5. joining from the banner
    const a = await open(url, small({ follow: true, pools: PUBP }));
    await a.page.click('#sbanGo'); await a.page.waitForTimeout(600);
    ok('5 the banner asks the desk for a seat, once', (await a.log('leaguePublic')).length === 1);
    ok('5 "You\'re in" opens over this league, which stays open', await a.on('psPub') && (await a.T('#psPubN')) === 'Flea Flicker' && (await a.log('leagueOpen:')).length === 0, await a.T('#psPub'));
    ok('5 with Copy my picks there and Switch to the pool', (await a.T('#pubBody .lg-two')) === 'Copy my picks there Switch to Flea Flicker', await a.T('#pubBody .lg-two'));
    ok('5 the pool is in Your leagues now, so the banner is gone', !(await a.vis('#sban .sban')) && await a.page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => /^ps_mine_/.test(k)))).list.some(l => l.id === 'p_pub1' && l.public === true)));
    await a.page.click('#pubCopy'); await a.page.waitForTimeout(600);
    ok('5 Copy my picks there opens the copy sheet with the pool in it', await a.on('psCopy') && /Flea Flicker/.test(await a.T('#psCopy')), await a.T('#psCopy'));
    await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(300);
    await a.page.click('#sban', { trial: true }).catch(() => {});
    await a.page.evaluate(() => { document.querySelector('#psScrim')?.click(); }); await a.page.waitForTimeout(300);
    await a.ctx.close();
    const b = await open(url, small({ follow: true, pools: PUBP }));
    await b.page.click('#sbanGo'); await b.page.waitForTimeout(600);
    await b.page.click('#pubSwitch'); await b.page.waitForTimeout(2600);
    ok('5 Switch opens the pool and lands on Picks with "You\'re in"', (await b.log('leagueOpen:')).length >= 0 && await b.page.evaluate(() => localStorage.getItem('ps_pool')) === 'p_pub1' && await b.on('psPub') && /Make my picks/.test(await b.T('#pubBody')), await b.T('#psPub'));
    ok('5 no page errors', b.errs.length === 0, b.errs.join(' | '));
    await b.ctx.close();
    const c = await open(url, small({ pub: { error: 'try_again' } }));
    await c.page.click('#sbanGo'); await c.page.waitForTimeout(600);
    ok('5 a refused seat says so, and the banner can be tapped again', /did not go through/i.test(await c.T('#toast') || '') && !(await c.on('psPub')) && await c.page.$eval('#sbanGo', x => !x.disabled), await c.T('#toast'));
  });

  await block(async () => { // 6. Start a league is for everyone
    const a = await open(url, { ...MID, pool: { name: 'Sunday Crew', ownerUid: 'u_7', joinCode: 'SUN234' } });
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(700);
    ok('6 a plain player has Start a league beside Join with a code', await a.vis('#myOpt .ytile[data-pl="startopen"]') && await a.vis('#myOpt .ytile[data-pl="joinopen"]'));
    await a.page.click('#myOpt [data-pl="startopen"]'); await a.page.waitForTimeout(300);
    ok('6 the sheet: Start a league, You\'re the commissioner, the name box', await a.on('psStart') && /Start a league You're the commissioner/.test(await a.T('#psStart')) && await a.vis('#lgName'), await a.T('#psStart'));
    await a.page.fill('#lgName', 'My Own'); await a.page.click('#psStart [data-act="create"]'); await a.page.waitForTimeout(600);
    ok('6 and they can create one', (await a.log('leagueCreate:')).join() === 'leagueCreate:My Own' && /My Own is ready/.test(await a.T('#psStart')), await a.T('#psStart'));
  });
  await block(async () => { // 9. v1.79.0 a name that league already has
    const a = await open(url, fresh({ taken: { name: 'Lee', league: 'Joes Crew' } }));
    await a.page.fill('#obCodeIn', 'abc234'); await a.page.click('#obCodeGo'); await a.page.waitForTimeout(600);
    ok('9 a taken name asks for another, naming the league', /One more thing/.test(await a.T('#obBody')) && /Your name in Joes Crew/.test(await a.T('#obBody')) && (await a.page.inputValue('#obPName')) === 'Lee', await a.T('#obBody'));
    ok('9 with the last-initial hint, the box marked, Join off', await a.vis('#obPHint') && /There's already a Lee in Joes Crew\. Add your last initial, like Lee B\./.test(await a.T('#obPHint')) && await a.page.$eval('#obPName', e => e.classList.contains('ob-warn')) && await a.page.$eval('#obPlayGo', b => b.disabled), await a.T('#obPHint'));
    ok('9 the code is kept', PS_ok(await a.page.inputValue('#obCodeIn')));
    await a.page.fill('#obPName', 'lee.');
    ok('9 the same name with a dot is still the same name', await a.vis('#obPHint') && await a.page.$eval('#obPlayGo', b => b.disabled));
    await a.page.fill('#obPName', 'Lee B.');
    ok('9 a new name clears the hint and lights up Join', !(await a.vis('#obPHint')) && await a.page.$eval('#obPlayGo', b => !b.disabled));
    await a.page.press('#obPName', 'Enter'); await a.page.waitForTimeout(700);
    ok('9 Join sends the code with the new name', J(await a.log('joinName:')) === J(['joinName:Lee B.']), J(await a.log('join')));
    ok('9 other leagues keep the sign-up name (the new one is for this league)', await a.page.evaluate(() => localStorage.getItem('ps_name')) !== 'Lee B.');
    await a.finish();
    ok('9 then the app opens in it', !(await a.vis('#ob')));
    ok('9 no page errors', a.errs.length === 0, a.errs.join(' | '));
    await a.ctx.close();
    const b = await open(url, fresh({ joinFail: 'This league is full (40 of 40). Ask your commissioner.' }));
    await b.page.fill('#obCodeIn', 'abc234'); await b.page.click('#obCodeGo'); await b.page.waitForTimeout(600);
    ok('9 any other refusal is said under the code box', /This league is full \(40 of 40\)/.test(await b.T('#obJbox')) && await b.vis('#ooPub'), await b.T('#obBody'));
  });

  await block(async () => { // 9b. a name the filter will not take
    const a = await open(url, fresh({ badName: 'Lee' }));
    await a.page.fill('#obCodeIn', 'abc234'); await a.page.click('#obCodeGo'); await a.page.waitForTimeout(600);
    ok('9b a refused name asks for another, with the reason', await a.vis('#obPName') && /Your name/.test(await a.T('#obBody')) && /The desk said no: bad_name\./.test(await a.T('#obBody')) && !(await a.vis('#obPHint')), await a.T('#obBody'));
    await a.page.fill('#obPName', 'Lee Ross'); await a.page.click('#obPlayGo'); await a.page.waitForTimeout(700);
    ok('9b and a new one joins', J(await a.log('joinName:')) === J(['joinName:Lee Ross']), J(await a.log('join')));
  });

  await block(async () => { // 10. v1.79.0 a commissioner's first open
    const com = { league: { commissioner: true, uid: 'u_0', pools: [] } };
    const a = await open(url, fresh(com), { wait: 2400 });
    ok('10 a commissioner with no league is welcomed as one', /You're a commissioner/i.test(await a.T('#obBody')) && /You're set up to run a league this season\. It takes about a minute\./.test(await a.T('#obBody')) && await a.vis('#obCwGo') && await a.vis('#obCwPlay'), await a.T('#obBody'));
    ok('10 with the headset tile', await a.page.evaluate(() => !!document.querySelector('.ob-cw .gt svg')));
    await a.page.click('#obCwPlay'); await a.page.waitForTimeout(250);
    ok('10 Just play for now gives the three choices', await a.vis('#ooPub') && await a.vis('#obCodeIn'));
    await a.ctx.close();
    const b = await open(url, fresh(com), { wait: 2400 });
    await b.page.click('#obCwGo'); await b.page.waitForTimeout(250);
    ok('10 Set up my league asks to name it', /Name your league/.test(await b.T('#obBody')) && await b.vis('#obLgName'), await b.T('#obBody'));
    await b.page.click('#obPlayBack'); await b.page.waitForTimeout(200);
    ok('10 Back goes to the welcome, not the choices', await b.vis('#obCwGo'));
    await b.page.click('#obCwGo'); await b.page.waitForTimeout(200);
    await b.page.fill('#obLgName', 'Joes Crew'); await b.page.press('#obLgName', 'Enter'); await b.page.waitForTimeout(900);
    ok('10 the league is made and opened', (await b.log('leagueCreate:')).join() === 'leagueCreate:Joes Crew' && (await b.log('leagueOpen:')).join() === 'leagueOpen:p_new1', J(await b.log('league')));
    const seen = [];
    for (let i = 0; i < 4 && await b.vis('#ob'); i++) { seen.push(await b.T('#obBody')); const go = await b.page.$('#obGo:not([hidden])'); if (!go) break; await go.click(); await b.page.waitForTimeout(700); }
    ok('10 walkthrough 1: the invite, with the code on the ticket', /Joes Crew/i.test(seen[0] || '') && /NEW231/.test(seen[0] || '') && /Invite your players/.test(seen[0] || '') && /Copy the invite link and text it to your players\./.test(seen[0] || ''), seen[0]);
    ok('10 walkthrough 2: pools cap out at 40 players', /Pools cap out at 40 players/.test(seen[1] || ''), seen[1]);
    ok('10 walkthrough 3: Who\'s playing first, Nudge second, then Settings', /Who's playing[\s\S]*Nudge[\s\S]*Settings[\s\S]*Control the first and second half season races/.test(seen[2] || ''), seen[2]);
    ok('10 no Hand over in the walkthrough', !seen.join(' ').includes('Hand over'));
    ok('10 no page errors', b.errs.length === 0, b.errs.join(' | '));
    await b.ctx.close();
    const c = await open(url, fresh({ league: { owner: true, commissioner: true, uid: 'u_0', pools: [] } }), { wait: 2400 });
    ok('10 the owner is not given the commissioner welcome', !(await c.vis('#obCwGo')) && await c.vis('#ooPub'));
    await c.ctx.close();
    const d = await open(url, fresh(), { wait: 2400 });
    ok('10 a plain player is not either', !(await d.vis('#obCwGo')) && await d.vis('#ooPub'));
    await d.page.click('#ooStart'); await d.page.waitForTimeout(200);
    await d.page.fill('#obLgName', 'My Own'); await d.page.press('#obLgName', 'Enter'); await d.page.waitForTimeout(900);
    const w = await d.T('#obBody');
    ok('10 anyone who starts a league gets the walkthrough', /NEW231/.test(w || ''), w);
  });

  await block(async () => { // 8. signing in with a code from email, no link code
    const pin = async (plan) => {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await ctx.newPage(); page.setDefaultTimeout(8000);
      await page.route('**/*', r => r.request().url().startsWith(url) ? r.continue() : r.abort());
      await page.request.post(url + '/__plan', { data: plan });
      await page.goto(url + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#obNameIn', { timeout: 15000 });
      await page.fill('#obNameIn', 'New Player'); await page.fill('#obMailIn', 'new@example.com'); await page.click('#obGo');
      await page.waitForSelector('#pin0', { timeout: 15000 });
      for (let i = 0; i < 6; i++) await page.fill('#pin' + i, '123456'[i]);
      await page.waitForTimeout(2500);
      return page;
    };
    const p1 = await pin({ ...fresh(), signedOut: true });
    const s1 = await p1.evaluate(() => ({ play: !!document.querySelector('#ooPub'), joins: window.__ps.log.filter(x => /^joinPool/.test(x)).length }));
    ok('8 a new account signing in with no code in the link is asked how to play, and joins nothing', s1.play && s1.joins === 0, J(s1));
    const p2 = await pin({ ...fresh({ mine: { leagues: [{ id: 'p_old', name: 'Old Crew', players: 9 }] }, pools: { p_old: { name: 'Old Crew', ownerUid: 'u_7' } } }), signedOut: true });
    const s2 = await p2.evaluate(() => ({ play: !!document.querySelector('#ooPub'), opened: window.__ps.log.filter(x => /^leagueOpen:/.test(x)), joins: window.__ps.log.filter(x => /^joinPool/.test(x)).length }));
    ok('8 a returning account signing in on a new phone opens its league, joins nothing', !s2.play && J(s2.opened) === J(['leagueOpen:p_old']) && s2.joins === 0, J(s2));
  });

  await block(async () => { // 7. taken out of a league: never put in the main pool instead
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(() => { if (!sessionStorage.getItem('__seed')) { sessionStorage.setItem('__seed', '1'); localStorage.setItem('ps_pool', 'p_gone'); localStorage.setItem('ps_onboarded', '1'); } });
    const page = await ctx.newPage(); page.setDefaultTimeout(5000);
    await page.route('**/*', r => r.request().url().startsWith(url) ? r.continue() : r.abort());
    await page.request.post(url + '/__plan', { data: fresh({ notAMember: true, pools: { ...PUBP, p_gone: { name: 'Blitz Club', ownerUid: '', public: true } } }) });
    await page.goto(url + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(4000);
    const st = await page.evaluate(() => ({ pool: localStorage.getItem('ps_pool'), play: !!document.querySelector('#ooPub'), joins: window.__ps.log.filter(x => /^joinPool/.test(x)).length }));
    ok('7 a seat given back: this phone forgets that pool, joins nothing, and asks how to play', st.pool === null && st.play && st.joins === 0, J(st));
  });
  return { out, notes };
}

const MUTATIONS = [
  /* v1.79.0 */
  ['N1', 'a taken name is a dead end', "    if(kind==='code'&&err&&(err.code==='player_name_taken'||err.code==='bad_name')){", "    if(0){", ['9 a taken name asks for another, naming the league']],
  ['N2', 'the hint never shows', "<div class=\"ob-hint\" id=\"obPHint\"${same?'':' hidden'}>", "<div class=\"ob-hint\" id=\"obPHint\" hidden>", ['9 with the last-initial hint, the box marked, Join off']],
  ['N3', 'the new name is not sent', "      await PS.joinPool(code,pname||undefined);", "      await PS.joinPool(code);", ['9 Join sends the code with the new name']],
  ['N4', 'names compared exactly', "function obKey(n){ return String(n==null?'':n).normalize('NFKD')", "function obKey(n){ return String(n); return String(n==null?'':n).normalize('NFKD')", ['9 the same name with a dot is still the same name']],
  ['N5', 'no commissioner welcome', "if(me&&me.commissioner===true&&me.owner!==true){", "if(0){", ['10 a commissioner with no league is welcomed as one']],
  ['N6', 'the owner is welcomed as a commissioner', "if(me&&me.commissioner===true&&me.owner!==true){", "if(me&&me.commissioner===true){", ['10 the owner is not given the commissioner welcome']],
  ['N7', 'no walkthrough after starting', "      OB_WALK={name:String(d.name||name),code:String(d.code||'')};", "", ['10 walkthrough 1: the invite, with the code on the ticket', '10 anyone who starts a league gets the walkthrough']],
  ['N8', 'Back from naming skips the welcome', "OB_P.mode=OB_P.commish&&OB_P.mode==='start'?'welcome':'pick';", "OB_P.mode='pick';", ['10 Back goes to the welcome, not the choices']],
  ['N10', 'a refused name is a dead end', "  else if(err&&err.code==='bad_name'){", "  else if(0){", ['9b a refused name asks for another, with the reason']],
  ['N11', 'the sign-up name is overwritten', "      if(pname)obName=pname;   // this league only", "      if(pname){ obName=pname; localStorage.setItem('ps_name',pname); }   //", ['9 other leagues keep the sign-up name (the new one is for this league)']],
  ['N9', 'Join on before 6 characters', "<button type=\"submit\" class=\"ob-jgo\" id=\"obCodeGo\"${dis||(ok?'':' disabled')}>", "<button type=\"submit\" class=\"ob-jgo\" id=\"obCodeGo\"${dis}>", ['1 Join waits for 6 characters']],
  ['B1', 'a new account is put in the default pool', "          if(where==='play'){ OB_PLAY=true; OB_NOPOOL=true; try{ PS.joinWasNew=true; }catch(_){} return true; }", "          if(where==='play')join=DEFAULT_JOIN;", ['8 a new account signing in with no code in the link is asked how to play, and joins nothing']],
  ['B2', 'signed in with no league: no choice', "          if(w==='play'){ OB_PLAY=true;", "          if(0){ OB_PLAY=true;", ['1 a new account with no league is asked how it wants to play']],
  ['B3', 'the pool is not opened', "      if(!PS.leagueOpen(r.poolId))throw new Error('That did not go through. Please try again.');", "", ['1 and opens that pool on this phone']],
  ['B4', 'no "You\'re in" after joining', "function pubArrive(){\n", "function pubArrive(){ return;\n", ['1 after the intro, "You\'re in" names the pool']],
  ['B5', 'the seats are not counted', "<b>${n}<small>/${seats}</small></b>", "<b>${seats}<small>/${seats}</small></b>", ['1 it shows the seats filled out of 40 and the week they start, this week']],
  ['B6', 'the week from before the schedule', ",week:pubWeekNow()},false);   // the week here, now the schedule is in", "},false);", ['1 it shows the seats filled out of 40 and the week they start, this week']],
  ['B7', 'an empty league name goes to the desk', "  if(kind==='start'&&!name){ OB_P.err='Type a league name first.'; return obPlayDraw(); }", "", ['2 an empty name is caught here, and the desk is not asked']],
  ['B8', 'no invite link after starting one', "  if(v.made){ LG.made={name:String(v.name||''),code:String(v.code||''),poolId:v.poolId}; stRender(); psOpen('psStart'); return; }", "  if(v.made)return;", ['2 then the invite link is up: Joes Crew is ready']],
  ['B9', 'the code is not tidied', "  return s.replace(/[\\s-]/g,'').toUpperCase();", "  return s;", ['2 a tidied 6 lights up Join']],
  ['B10', 'a refusal leaves the screen stuck', "  }catch(err){\n    OB_P.busy=false;\n", "  }catch(err){\n", ['2 and the choices can be tapped again']],
  ['B11', 'a returning account is asked how to play', "  if(!d.leagues.length){ await obCommishAsk(); return 'play'; }", "  { await obCommishAsk(); return 'play'; }", ['3 an account that plays somewhere is never asked how to play']],
  ['B23', 'the main pool when the desk cannot say', "  if(!d||!Array.isArray(d.leagues))return 'play';", "  if(!d||!Array.isArray(d.leagues))return 'default';", ['3 when the desk cannot say, the account is asked how to play, never put in the main pool']],
  ['B24', 'the main pool for someone taken out', "  const rejoin=new URLSearchParams(location.search).get('join')||(POOL_DOC&&POOL_DOC.code===DEFAULT_JOIN?DEFAULT_JOIN:'');", "  const rejoin=new URLSearchParams(location.search).get('join')||DEFAULT_JOIN;", ['7 a seat given back: this phone forgets that pool, joins nothing, and asks how to play']],
  ['B25', 'the list is never asked for on a later open', "    try{ if(POOL_DOC&&!POOL_DOC.public&&nowPlayers().length<SBAN_MIN&&!MINE.asked)mineLoad(); }catch(_){}\n", "", ['4 opened again, it is asked for and shown, not only after a visit to League']],
  ['B12', 'the banner at any size', "  const n=nowPlayers().length; if(n>=SBAN_MIN)return false;", "  const n=nowPlayers().length;", ['4 not at 4 players']],
  ['B13', 'the banner in a public pool', "POOL_DOC.id!==PS.poolId||POOL_DOC.public)return false;", "POOL_DOC.id!==PS.poolId)return false;", ['4 never in a public pool']],
  ['B14', 'the banner for someone already in one', "  if(!Array.isArray(known)||known.some(l=>l&&l.public===true))return false;", "  if(!Array.isArray(known))return false;", ['4 never for someone already in a public pool']],
  ['B21', 'the banner before the list is known', "  if(!Array.isArray(known)||known.some(", "  if(known&&known.some(", ['4 not shown before the list of leagues is known']],
  ['B15', '× is not remembered', "if(e.target.closest&&e.target.closest('#sbanX')){ try{ localStorage.setItem('ps_sban_'+PS.poolId,'1'); }catch(_){} sbanRender(); return; }", "if(e.target.closest&&e.target.closest('#sbanX')){ document.getElementById('sban').hidden=true; return; }", ['4 and it stays closed for that league on this phone']],
  ['B16', 'joining from the banner switches at once', "  try{ const r=await pubJoin(); PUB.busy=false; sbanRender(); pubSheet({...r,week:pubWeekNow()},true); }", "  try{ const r=await pubJoin(); PS.leagueOpen(r.poolId); PUB.busy=false; sbanRender(); pubSheet({...r,week:pubWeekNow()},true); }", ['5 "You\'re in" opens over this league, which stays open']],
  ['B17', 'the pool not added to Your leagues', "  list.push({id:r.poolId,name:r.name,players:r.players,runs:false,public:true}); MINE.list=list; try{ mineSet(list); }catch(_){}", "", ['5 the pool is in Your leagues now, so the banner is gone']],
  ['B18', 'Switch does nothing', "  if(t.id==='pubSwitch')pubOpenThere(t.dataset.id,PUB.info,t);", "", ['5 Switch opens the pool and lands on Picks with "You\'re in"']],
  ['B19', 'Start a league only for commissioners', "  else if(b.dataset.pl==='startopen')stOpen();", "  else if(b.dataset.pl==='startopen'&&LG.me&&LG.me.commissioner)stOpen();", ['6 the sheet: Start a league, You\'re the commissioner, the name box']],
  ['B20', 'the banner busy forever after a refusal', "  catch(err){ PUB.busy=false; sbanRender(); toast(", "  catch(err){ sbanRender(); toast(", ['5 a refused seat says so, and the banner can be tapped again']],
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
  console.log('1. Public pools and the first open, as they are');
  const res0 = await suite('http://127.0.0.1:' + PORT); srv.kill();
  for (const [n, g] of Object.entries(res0.out)) say(g, n, res0.notes[n] || '');
  if (res0.notes.__stopped) say(false, 'every block ran to the end', res0.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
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
