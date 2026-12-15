/* THE OWNER SECTION, "WHO TAKES OVER?" AND "START A LEAGUE" (v1.48.0, slice 2c).

   The real index.html at phone size, with the stand-in league desk in
   app-serve.mjs (strict about the same things worker/league.js is).
   The desk is graded by league.test.mjs, the eight calls to it by
   desk.calls.test.mjs. This grades what a person sees and taps.

     node scripts/test/league.ui.test.mjs        (NOMUT=1 skips part 2)

   It starts its own copy of app-serve on port 8097, so nothing else has
   to be running. Part 2 breaks index.html on purpose, in a temp copy,
   and the named checks must go red. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-lgui-'));
const PORT = +(process.env.LGUI_PORT || 8097), BASE = 'http://127.0.0.1:' + PORT;
const U = n => 'u_' + String(n).padStart(24, '0');
const J = JSON.stringify;
const ME = U(0), DEX = U(1), MON = U(2), TWO = U(3);
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString() };

const NAMES = ['Ava', 'Ben', 'Cara', 'Dev', 'Eli', 'Fay', 'Gus', 'Hana', 'Ivy', 'Marcus', 'Priya', 'Tom', 'Mara'];
const crew = (n, withMe = false) => [{ uid: DEX, name: 'Dex' },
  ...NAMES.slice(0, n).map((name, i) => ({ uid: U(100 + i), name })),
  ...(withMe ? [{ uid: ME, name: 'Lee' }] : [])];
/* The owner's usual world: dex runs Sunday Crew, monica has no league. */
const owner = (o = {}) => ({ ...MID, league: { owner: true, uid: ME,
  coms: [{ uid: DEX, email: 'dex@example.com' }, { uid: MON, email: 'monica@example.com' }],
  pools: [{ id: 'P7', name: 'Sunday Crew', code: 'SUN234', ownerUid: DEX, members: crew(12) }], ...o } });
const commish = (o = {}) => ({ ...MID, league: { commissioner: true, uid: ME, coms: [], pools: [], ...o } });

const browser = await chromium.launch();

async function open(base, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.w || 390, height: 844 },
    permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|Failed to load resource|stub failure/.test(m.text())) errs.push('console: ' + m.text()); });
  if (o.share) await page.addInitScript(() => { window.__shared = [];
    navigator.share = async d => { window.__shared.push(d); }; });
  if (o.noShare) await page.addInitScript(() => { try { delete Navigator.prototype.share; } catch (e) {} navigator.share = undefined; });
  if (o.noClip) await page.addInitScript(() => { navigator.clipboard.writeText = async () => { throw new Error('denied'); }; });
  await page.request.post(base + '/__plan', { data: plan });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  const settings = async () => { await page.click('.tab[data-tab="settings"]'); await page.waitForTimeout(350); };
  /* v1.55.0: the League tab has sub tabs. Owner sections live under Owner,
     so a test of the owner opens it; everything else starts on League. */
  const sub = async n => { await page.click(`#subSeg [data-sub="${n}"]`); await page.waitForTimeout(150); };
  if (!o.stay) { await settings(); const want = o.sub || (plan.league && plan.league.owner ? 'owner' : null); if (want) await sub(want); }
  const T = sel => page.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
  const vis = sel => page.evaluate(s => { const e = document.querySelector(s); return !!e && e.offsetParent !== null; }, sel);
  const calls = pre => page.evaluate(p => window.__ps.log.filter(x => x.startsWith(p)), pre);
  /* v1.66.0 a league's tools sit behind its chevron: open them first, as a person would. */
  /* v1.78.0 the leagues someone runs are rows in Your leagues (#myOpt); a tap on the row opens its tools. */
  const expand = async () => { for (let i = 0; i < 6; i++) { const b = await page.$('#myOpt [data-act="more"][aria-expanded="false"]'); if (!b) break; await b.click(); await page.waitForTimeout(120); } };
  const tap = async sel => { if (/^#myOpt |^\[data-act="(hand|copy|open)"\]/.test(sel) && !(await page.isVisible(sel).catch(() => false))) await expand(); await page.click(sel); await page.waitForTimeout(220); };
  /* v1.78.0 Start a league is a sheet, opened from its tile. */
  const startSheet = async () => { if (!(await page.evaluate(() => document.getElementById('psStart').classList.contains('on')))) { await page.click('#myOpt [data-pl="startopen"]'); await page.waitForTimeout(300); } };
  /* the leagues someone runs: "name | the line under it | Viewing" */
  const mgRows = () => page.evaluate(() => [...document.querySelectorAll('#myOpt .yl-row[data-act="more"]')].map(r => [r.querySelector('.lg-who b').innerText, (r.querySelector('.yl-sub') || {}).innerText || '', r.querySelector('.yl-r').innerText.trim()].join(' | ')));
  const act = (a, extra = '') => `[data-act="${a}"]${extra}`;
  const pick = async name => { await page.locator('#lgTake .lg-pick', { hasText: name }).first().click(); await page.waitForTimeout(80); };
  const go = () => T('#lgTakeGo');
  const desk = () => page.evaluate(() => window.__league);
  return { ctx, page, errs, settings, sub, T, vis, calls, tap, expand, act, pick, go, desk, startSheet, mgRows };
}

/* v1.61.0: a plain player is now remembered as {uid, none:1}. What
   matters is that nothing that draws owner or commissioner tools is kept. */
const noTools = v => v === null || (!!v && v.none === 1 && !('me' in v) && !('coms' in v));

async function suite(base) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 400); };
  /* One block of checks. If a broken build makes a tap impossible, that
     block stops there: what it had already judged stands, the rest of it
     is simply not reached, and the other blocks still run. */
  let stopped = 0;
  const block = async fn => { try { await fn(); } catch (e) { stopped++; notes.__stopped = (notes.__stopped || '') + String(e && e.message || e).split('\n')[0].slice(0, 140) + ' @' + [...String(e && e.stack).matchAll(/league.ui.test.mjs:(\d+)/g)].map(m => m[1]).join(',') + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  /* ---------- a player ---------- */
  await block(async () => {
    const s = await open(base, MID);
    ok('player: no Owner section', !(await s.vis('#ownerOpt')) && await s.page.$eval('#ownerOpt', e => e.classList.contains('hide') && e.innerHTML === ''));
    /* v1.78.0 Start a league is a tile under Your leagues, for everyone; no league tools */
    ok('player: no league tools, and Start a league is there for them too', !(await s.vis('#lgOpt')) && !(await s.page.$('#myOpt [data-act="more"]')) && await s.vis('#myOpt .ytile[data-pl="startopen"]'));
    ok('player: the League tab opens on their league, and How to play is a row on Profile (v1.68.0: no Help tab)',
      await s.page.evaluate(() => [...document.querySelectorAll('#v-settings .opt')].find(e => e.offsetParent !== null).id === 'plOpt')
      && (await s.sub('profile'), await s.page.evaluate(() => [...document.querySelectorAll('#v-settings .opt')].find(e => e.offsetParent !== null).id === 'pfOpt' && !!document.querySelector('#pfOpt [data-ps="how"]'))));
    await s.tap('.tab[data-tab="picks"]'); await s.settings();
    ok('player: the desk is asked who they are once, not on every visit to Settings', (await s.calls('leagueMe')).length === 1, String((await s.calls('leagueMe')).length));
    /* v1.56.0: the commissioner note is asked for once per open (a player's own note).
       v1.59.0: and the leagues I play in, once per open, for Your leagues. Nothing else. */
    const asked = (await s.calls('league')).filter(x => !x.startsWith('leagueNote'));
    ok('player: nothing else is asked of the desk', asked.join(' ') === 'leagueMe leagueMine', asked.join(' '));
    ok('player: no errors', s.errs.length === 0, s.errs.join(' | '));
    await s.ctx.close();
  });
  await block(async () => {
    const s = await open(base, { ...MID, fail: { leagueMe: 1 } });
    ok('desk cannot be reached: a player sees no section and no error about one',
      !(await s.vis('#ownerOpt')) && !(await s.vis('#lgOpt')) && !/desk|league desk|could not reach/i.test(await s.T('#v-settings')) && s.errs.length === 0, s.errs.join(' | '));
    await s.ctx.close();
  });
  await block(async () => {
    const s = await open(base, MID, { stay: true });
    /* v1.61.0: who-is-this is now asked once at boot (so the Owner tab is
       ready when League opens). Nothing else is asked before Settings. */
    const c = (await s.calls('league')).filter(x => !x.startsWith('leagueNote'));
    ok('before Settings the desk is only asked who they are, once', c.filter(x => x === 'leagueMe').length === 1 && c.every(x => x === 'leagueMe' || x === 'leagueMine'), c.join(' '));
    await s.ctx.close();
  });

  /* ---------- a commissioner: Start a league ---------- */
  await block(async () => {
    const s = await open(base, commish(), { share: true });
    ok('commissioner: sees Start a league', await s.vis('#myOpt .ytile[data-pl="startopen"]') && /Start a league/.test(await s.T('#myOpt')), await s.T('#myOpt'));
    await s.startSheet();
    ok('commissioner: does not see the Owner section', !(await s.vis('#ownerOpt')) && await s.page.$eval('#ownerOpt', e => e.classList.contains('hide') && e.innerHTML === ''));
    /* v1.78.0 the sheet: "You're the commissioner", Up to 40 players, Run up to 3 leagues */
    ok('start: You\'re the commissioner, up to 40 players, up to 3 leagues',
      /Start a league You're the commissioner/.test(await s.T('#psStart')) && /40 Up to 40 players/.test(await s.T('#psStart')) && /3 Run up to 3 leagues/.test(await s.T('#psStart')), await s.T('#psStart'));
    ok('start: the name box stops at 30 characters', await s.page.getAttribute('#lgName', 'maxlength') === '30');
    await s.tap(s.act('create'));
    ok('start: an empty name is caught here, and the desk is not asked', /Type a league name first\./.test(await s.T('#psStart')) && (await s.calls('leagueCreate:')).length === 0, await s.T('#psStart'));
    await s.page.fill('#lgName', 'ab'); await s.tap(s.act('create'));
    ok('start: a name the desk refuses shows the refusal, and no league is made',
      /The desk said no: bad_name\./.test(await s.T('#psStart .lg-bad')) && (await s.desk()).pools.length === 0 && !(await s.vis('#lgMadeLink')), await s.T('#psStart'));
    ok('start: the refused name is still in the box to fix', await s.page.inputValue('#lgName') === 'ab');
    await s.page.fill('#lgName', 'Sunday Crew'); await s.page.press('#lgName', 'Enter'); await s.page.waitForTimeout(300);
    ok('start: Enter in the name box creates the league', (await s.calls('leagueCreate:')).join() === 'leagueCreate:ab,leagueCreate:Sunday Crew', (await s.calls('leagueCreate:')).join());
    ok('made: says the league is ready', await s.T('#psStart .lg-ok') === 'Sunday Crew is ready. Send this link to your players.', await s.T('#psStart .lg-ok'));
    const link = await s.page.inputValue('#lgMadeLink');
    ok('made: the invite link is this site with the new code', link === base + '/?join=NEW231', link);
    ok('made: the link cannot be typed over', await s.page.getAttribute('#lgMadeLink', 'readonly') !== null);
    ok('made: Copy, Share and Switch to this league are the three buttons',
      await s.T('#psStart .lg-two') === 'Copy Share' && await s.T('#psStart ' + s.act('open', '.lg-go')) === 'Switch to this league', await s.T('#psStart'));
    ok('made: the name box is put away while the link is showing', !(await s.vis('#lgName')));
    await s.tap('#psStart .lg-two ' + s.act('copy'));
    ok('made: Copy puts the link on the clipboard', await s.page.evaluate(() => navigator.clipboard.readText()) === link, await s.page.evaluate(() => navigator.clipboard.readText()));
    ok('made: Copy says so', await s.T('#toast') === 'Link copied', await s.T('#toast'));
    await s.tap('#psStart .lg-two ' + s.act('share'));
    const sh = await s.page.evaluate(() => window.__shared);
    ok('made: Share hands the phone the link and the league name', sh.length === 1 && sh[0].url === link && sh[0].title === 'Sunday Crew' && sh[0].text === 'Join my league, Sunday Crew.', JSON.stringify(sh));
    ok('made: the new league is listed in Your leagues', /^Your leagues/.test(await s.T('#myOpt')) && J(await s.mgRows()) === J(['Sunday Crew | Commissioner · 1 player | ']), J(await s.mgRows()));
    ok('made: creating does not open the league by itself', (await s.calls('leagueOpen:')).length === 0);
    await s.page.evaluate(() => { window.__same = 1; });
    await s.tap('#psStart ' + s.act('open', '.lg-go')); await s.page.waitForTimeout(900);
    ok('open this league: this phone is pointed at the new league', await s.page.evaluate(() => sessionStorage.getItem('__opened')) === 'p_new1');
    ok('open this league: the app reloads into it', await s.page.evaluate(() => window.__same) === undefined);
    ok('commissioner: no errors', s.errs.length === 0, s.errs.join(' | '));
    await s.ctx.close();
  });
  await block(async () => {
    const s = await open(base, commish({ pools: [
      { id: 'p_test', name: 'Home League', code: 'HOM234', ownerUid: ME, members: crew(3, true) },
      { id: 'P8', name: 'Work League', code: 'WRK234', ownerUid: ME, members: crew(1, true) }] }), { noShare: true });
    /* v1.78.0 rows: the name, "Commissioner · N players", Viewing on the open one; the tools open from the row. */
    const rows = await s.mgRows();
    ok('your leagues: each with its player count, the open one marked', /^Home League \| Commissioner · \d+ players? \| Viewing$/.test(rows[0] || '') && rows[1] === 'Work League | Commissioner · 3 players | ', JSON.stringify(rows));
    ok('your leagues: the tools stay folded until the row is tapped', (await s.page.locator('#myOpt .lg-btns2').count()) === 0);
    await s.expand();
    ok('your leagues: every league has Copy invite link and Hand over league, and Switch on the other one', (await s.page.evaluate(() => [...document.querySelectorAll('#myOpt .lg-btns2')].map(r => r.innerText.replace(/\s+/g, ' ').trim()))).join('|') === 'Copy invite link Hand over league|Switch to this league Copy invite link Hand over league', (await s.page.evaluate(() => [...document.querySelectorAll('#myOpt .lg-btns2')].map(r => r.innerText.replace(/\s+/g, ' ').trim()))).join('|'));
    await s.tap('#myOpt ' + s.act('copy', '[data-code="WRK234"]'));
    ok('your leagues: Copy link copies that league\'s link', await s.page.evaluate(() => navigator.clipboard.readText()) === base + '/?join=WRK234');
    await s.startSheet();
    await s.page.fill('#lgName', 'Third One'); await s.tap('#psStart ' + s.act('create'));
    ok('no Share button on a phone that cannot share', await s.T('#psStart .lg-two') === 'Copy', await s.T('#psStart .lg-two'));
    await s.page.click('#psStart .ps-done'); await s.page.waitForTimeout(300);
    await s.tap('.tab[data-tab="picks"]'); await s.settings();
    ok('coming back to Settings: the ready panel is gone and the new league is in Your leagues',
      !(await s.vis('#lgMadeLink')) && (await s.mgRows()).includes('Third One | Commissioner · 1 player | '), J(await s.mgRows()));
    await s.startSheet();
    ok('at three leagues: no name box, and it says why', !(await s.vis('#lgName')) && /You run 3 leagues, the most for one season/.test(await s.T('#psStart')), await s.T('#psStart'));
    ok('commissioner: the desk is asked again on each visit to Settings', (await s.calls('leagueMe')).length >= 3, String((await s.calls('leagueMe')).length));
    await s.ctx.close();
  });
  await block(async () => {
    const s = await open(base, commish(), { noClip: true });
    await s.startSheet(); await s.page.fill('#lgName', 'Sunday Crew'); await s.tap('#psStart ' + s.act('create'));
    await s.tap('#psStart .lg-two ' + s.act('copy'));
    ok('copy refused by the phone: says how to copy it by hand', await s.T('#toast') === 'Could not copy. Press and hold the link to copy it.', await s.T('#toast'));
    await s.ctx.close();
  });
  await block(async () => {
    const s = await open(base, commish({ fail: { leagueCreate: 'too_many' } }));
    await s.startSheet(); await s.page.fill('#lgName', 'Sunday Crew'); await s.tap('#psStart ' + s.act('create'));
    ok('create fails: the reason is shown and no link is', /The desk said no: too_many\./.test(await s.T('#psStart .lg-bad')) && !(await s.vis('#lgMadeLink')), await s.T('#psStart'));
    await s.ctx.close();
  });

  /* ---------- the owner ---------- */
  await block(async () => {
    const s = await open(base, owner());
    ok('owner: the Owner sub tab holds the Owner section and nothing else',
      JSON.stringify(await s.page.evaluate(() => [...document.querySelectorAll('#v-settings .opt')].filter(e => e.offsetParent !== null).map(e => e.id))) === '["ownerOpt"]',
      JSON.stringify(await s.page.evaluate(() => [...document.querySelectorAll('#v-settings .opt')].filter(e => e.offsetParent !== null).map(e => e.id))));
    /* v1.67.0 round 17: two blocks, no paragraph. */
    ok('owner: two blocks, "Add a commissioner" and "Commissioners · N", and no paragraph', JSON.stringify(await s.page.$$eval('#ownerOpt .sl-lab', l => l.map(x => x.innerText.trim()))) === JSON.stringify(['Add a commissioner', 'Commissioners · 2']) && !/Only you see this section/.test(await s.T('#ownerOpt')) && (await s.T('#ownerOpt [data-act="make"]')) === 'Add', await s.T('#ownerOpt'));
    const rows = async () => s.page.evaluate(() => [...document.querySelectorAll('#ownerOpt .lg-row')].map(r => (r.querySelector('.lg-who b').innerText + ' ' + r.querySelector('.lg-who > span').innerText + ' ' + r.querySelector('button[data-act="rm"]').innerText).replace(/\s+/g, ' ').trim()));
    ok('owner: each commissioner with their leagues and players', JSON.stringify(await rows()) === '["dex@example.com 1 league, 13 players Remove","monica@example.com No league yet Remove"]', JSON.stringify(await rows()));
    ok('owner: the list is counted', /Commissioners · 2/.test(await s.T('#ownerOpt .lg-cap')), await s.T('#ownerOpt .lg-cap'));
    /* v1.79.0 Copy invite link: the site and the email they sign in with, nothing else. */
    await s.page.evaluate(() => { navigator.clipboard.writeText = t => { window.__clip = t; return Promise.resolve(); }; });
    ok('owner: every commissioner row has Copy invite link', (await s.page.$$eval('#ownerOpt .lg-row [data-act="cinv"]', b => b.map(x => x.innerText.trim()))).join() === 'Copy invite link,Copy invite link');
    await s.tap('#ownerOpt [data-act="cinv"]');
    ok('owner: it copies who to sign in as and where, for that commissioner', await s.page.evaluate(() => window.__clip) === "You're set up to run a league on Weekly NFL Pick'em. Sign in with dex@example.com here: " + base + '/', String(await s.page.evaluate(() => window.__clip)));
    ok('owner: the button says Copied, the others do not', (await s.page.$$eval('#ownerOpt .lg-row [data-act="cinv"]', b => b.map(x => x.innerText.trim()))).join() === 'Copied,Copy invite link');
    await s.tap(s.act('make'));
    ok('make: an empty box is caught here, and the desk is not asked', /Type an email address first\./.test(await s.T('#ownerOpt .lg-bad')) && (await s.calls('leagueMakeCommissioner:')).length === 0, await s.T('#ownerOpt'));
    await s.page.fill('#ownerEmail', 'not an email'); await s.tap(s.act('make'));
    ok('make: an address the desk refuses shows the refusal and stays in the box', /The desk said no: bad_email\./.test(await s.T('#ownerOpt .lg-bad')) && await s.page.inputValue('#ownerEmail') === 'not an email' && (await s.desk()).coms.length === 2, await s.T('#ownerOpt'));
    await s.page.fill('#ownerEmail', '  Craig@Example.com '); await s.tap(s.act('make'));
    ok('make: the confirmation names the email', await s.T('#ownerOpt .lg-ok') === 'craig@example.com can now start a league.', await s.T('#ownerOpt .lg-ok'));
    ok('make: the box is emptied for the next one', await s.page.inputValue('#ownerEmail') === '');
    ok('make: the new commissioner is in the list, with no league yet', (await rows())[0] === 'craig@example.com No league yet Remove' && /· 3$/.test(await s.T('#ownerOpt .lg-cap')), JSON.stringify(await rows()));
    await s.page.fill('#ownerEmail', 'craig@example.com'); await s.page.press('#ownerEmail', 'Enter'); await s.page.waitForTimeout(300);
    ok('make: the same address again says they already are one', await s.T('#ownerOpt .lg-ok') === 'craig@example.com is already a commissioner.' && (await s.desk()).coms.length === 3, await s.T('#ownerOpt .lg-ok'));

    /* Remove, no league: the plain question. */
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${MON}"]`)}`);
    ok('remove, no league: asks first, by email', await s.T('#lgSure') === 'Remove monica@example.com? Are you sure? They have no league yet. They will not be able to start one. Yes, remove Keep', await s.T('#lgSure'));
    ok('remove, no league: nothing is sent until Yes', (await s.calls('leagueRemoveCommissioner:')).length === 0);
    await s.tap('#lgSure ' + s.act('keep'));
    ok('remove, no league: Keep puts the row back and sends nothing', !(await s.vis('#lgSure')) && (await rows()).length === 3 && (await s.calls('leagueRemoveCommissioner:')).length === 0);
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${MON}"]`)}`); await s.tap('#lgSure ' + s.act('sureyes'));
    ok('remove, no league: Yes removes them and says so', await s.T('#ownerOpt .lg-ok') === 'monica@example.com was removed.' && !(await s.desk()).coms.some(c => c.uid === MON) && (await rows()).length === 2, await s.T('#ownerOpt'));
    ok('owner: no errors', s.errs.length === 0, s.errs.join(' | '));
    await s.ctx.close();
  });

  /* ---------- "Who takes over?" ---------- */
  await block(async () => {
    const s = await open(base, owner());
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    const t = await s.T('#lgTake');
    ok('takeover: a commissioner who runs a league gets "Who takes over?", not the plain question', /^Who takes over Sunday Crew\?/.test(t) && !(await s.vis('#lgSure')), t);
    ok('takeover: says who runs it now and that players and picks stay', /dex@example\.com runs this league\. Pick the player who will run it next\. Its 13 players and their picks stay as they are\./.test(t), t);
    const names = () => s.page.evaluate(() => [...document.querySelectorAll('#lgTake .lg-pick')].filter(e => e.offsetParent !== null).map(e => e.innerText.replace(/\s+/g, ' ').trim()));
    const all = await names();
    ok('takeover: "You, for now" is the first choice', all[0] === 'You, for now Run it yourself until you pick someone', all[0]);
    ok('takeover: then every player of that league, without the commissioner being removed', all.length === 13 && !all.includes('Dex') && all.slice(1).join() === [...NAMES.slice(0, 12)].sort().join(), all.join());
    ok('takeover: "Yes, remove" is grey and cannot be pressed until someone is picked', await s.go() === 'Yes, remove' && await s.page.isDisabled('#lgTakeGo') && !(await s.page.evaluate(() => document.querySelector('#lgTakeGo').classList.contains('red'))));
    ok('takeover: more than ten players, so there is a search box above the list',
      await s.vis('#lgFind') && await s.page.evaluate(() => { const f = document.querySelector('#lgFind'), l = document.querySelector('#lgTake .lg-list'); return f.getBoundingClientRect().bottom <= l.getBoundingClientRect().top; }));
    ok('takeover: the list scrolls inside its own box', await s.page.evaluate(() => { const l = document.querySelector('#lgTake .lg-list'); return l.scrollHeight > l.clientHeight + 40 && getComputedStyle(l).overflowY === 'auto'; }));
    await s.pick('Marcus');
    ok('takeover: once Marcus is picked the button says "Hand to Marcus and remove"', await s.go() === 'Hand to Marcus and remove', await s.go());
    ok('takeover: and the button can now be pressed', !(await s.page.isDisabled('#lgTakeGo')) && await s.page.evaluate(() => document.querySelector('#lgTakeGo').classList.contains('red')));
    ok('takeover: exactly one choice is marked', await s.page.evaluate(() => { const on = [...document.querySelectorAll('#lgTake .lg-pick[aria-checked="true"]')]; return on.length === 1 && /Marcus/.test(on[0].innerText) && on[0].classList.contains('on') && document.querySelectorAll('#lgTake .lg-pick.on').length === 1; }));
    await s.pick('You, for now');
    ok('takeover: picking "You, for now" changes the button to say so', await s.go() === 'Run it yourself and remove', await s.go());
    await s.pick('Marcus');
    /* The box itself must survive the typing: a box that is thrown away
       and rebuilt on every letter drops the keyboard on a real phone even
       if the cursor is put back (v1.49.0 puts it back after a redraw). */
    await s.page.click('#lgFind'); await s.page.evaluate(() => { document.querySelector('#lgFind').__same = true; });
    await s.page.keyboard.type('mar', { delay: 30 });
    ok('search: typing narrows the list, and "You, for now" stays', (await names()).join() === 'You, for now Run it yourself until you pick someone,Marcus', (await names()).join());
    ok('search: the keyboard is not dropped while typing', await s.page.evaluate(() => document.activeElement && document.activeElement.id === 'lgFind' && document.activeElement.__same === true) && await s.page.inputValue('#lgFind') === 'mar');
    await s.page.fill('#lgFind', 'AVA');
    ok('search: capitals do not matter', (await names()).slice(1).join() === 'Ava', (await names()).join());
    ok('search: a picked player who is filtered out stays picked, and the button still names them', await s.go() === 'Hand to Marcus and remove' && !(await s.page.isDisabled('#lgTakeGo')), await s.go());
    await s.page.fill('#lgFind', 'zzz');
    ok('search: nobody matching says so', (await names()).length === 1 && await s.vis('#lgNoMatch') && await s.T('#lgNoMatch') === 'No player matches that.', await s.T('#lgNoMatch'));
    await s.page.fill('#lgFind', '');
    ok('search: clearing the box brings everyone back', (await names()).length === 13 && !(await s.vis('#lgNoMatch')));
    ok('takeover: nothing has been sent while choosing', (await s.calls('leagueHandOver:')).length === 0 && (await s.calls('leagueRemoveCommissioner:')).length === 0);
    await s.tap('#lgTake ' + s.act('keep'));
    ok('takeover: Keep closes it, sends nothing and changes nothing',
      !(await s.vis('#lgTake')) && (await s.calls('leagueHandOver:')).length === 0 && (await s.calls('leagueRemoveCommissioner:')).length === 0 && (await s.desk()).pools[0].ownerUid === DEX && (await s.desk()).coms.length === 2);

    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    ok('takeover: opened again, nobody is picked from last time', await s.go() === 'Yes, remove' && await s.page.isDisabled('#lgTakeGo'));
    await s.pick('Marcus');
    await s.page.dblclick('#lgTakeGo'); await s.page.waitForTimeout(400);
    const marcus = U(100 + NAMES.indexOf('Marcus'));
    const sent = await s.calls('league');
    const order = sent.filter(x => /^league(HandOver|RemoveCommissioner):/.test(x));
    ok('confirm: the league is handed to Marcus, and only then is the commissioner removed', order.join() === `leagueHandOver:P7:${marcus},leagueRemoveCommissioner:${DEX}`, order.join());
    ok('confirm: the desk now has Marcus running Sunday Crew and dex gone', (await s.desk()).pools[0].ownerUid === marcus && !(await s.desk()).coms.some(c => c.uid === DEX));
    ok('confirm: says what happened', await s.T('#ownerOpt .lg-ok') === 'dex@example.com was removed. Marcus now runs Sunday Crew.', await s.T('#ownerOpt .lg-ok'));
    ok('confirm: the list shows one commissioner left', /· 1$/.test(await s.T('#ownerOpt .lg-cap')) && !/dex@example/.test(await s.T('#ownerOpt .lg-row')), await s.T('#ownerOpt'));
    ok('confirm: Marcus was not made a commissioner', !(await s.desk()).coms.some(c => c.uid === marcus));
    ok('takeover: no errors', s.errs.length === 0, s.errs.join(' | '));
    await s.ctx.close();
  });
  await block(async () => {
    /* Ten players besides the commissioner: no search box. Eleven: one. */
    const s = await open(base, owner({ pools: [{ id: 'P7', name: 'Sunday Crew', code: 'SUN234', ownerUid: DEX, members: crew(10) }] }));
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    ok('search: no box for a league of ten to choose from', !(await s.vis('#lgFind')) && (await s.page.locator('#lgTake .lg-pick').count()) === 11);
    await s.ctx.close();
    const s2 = await open(base, owner({ pools: [{ id: 'P7', name: 'Sunday Crew', code: 'SUN234', ownerUid: DEX, members: crew(11) }] }));
    await s2.tap(`#ownerOpt ${s2.act('rm', `[data-uid="${DEX}"]`)}`);
    ok('search: a box for a league of eleven to choose from', await s2.vis('#lgFind'));
    await s2.ctx.close();
  });
  await block(async () => {
    /* "You, for now", then handing it on later from Your leagues. */
    const s = await open(base, owner());
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    await s.pick('You, for now'); await s.tap('#lgTakeGo'); await s.page.waitForTimeout(250);
    ok('you, for now: the league is handed to the owner and the commissioner removed', (await s.desk()).pools[0].ownerUid === ME && !(await s.desk()).coms.some(c => c.uid === DEX));
    ok('you, for now: says so', await s.T('#ownerOpt .lg-ok') === 'dex@example.com was removed. You now run Sunday Crew.', await s.T('#ownerOpt .lg-ok'));
    await s.sub('league');   // v1.78.0: the leagues someone runs are in Your leagues
    const row = (await s.mgRows()).find(r => /^Sunday Crew/.test(r)); await s.expand();
    ok('you, for now: the league is in Your leagues, marked as held, with Hand over league', row === 'Sunday Crew | You run this for now · 13 players | ' && await s.T('#myOpt .lg-btns2') === 'Copy invite link Hand over league', row + ' | ' + await s.T('#myOpt .lg-btns2'));
    ok('you, for now: no Switch button for a league the owner does not play in', (await s.page.locator('#myOpt .mg-acts ' + s.act('open')).count()) === 0);
    await s.tap('#myOpt ' + s.act('hand'));
    const t = await s.T('#lgTake');
    ok('hand over: asks who takes over, and says the owner runs it for now', /^Who takes over Sunday Crew\? You run this league for now\. Pick the player who will run it next\./.test(t), t);
    ok('hand over: "You, for now" is not offered again', !/You, for now/.test(t) && (await s.page.locator('#lgTake .lg-pick').count()) === 13, t);
    ok('hand over: the button is grey until someone is picked', await s.go() === 'Hand over' && await s.page.isDisabled('#lgTakeGo'));
    await s.pick('Ava');
    ok('hand over: the button names who it goes to', await s.go() === 'Hand to Ava', await s.go());
    await s.tap('#lgTakeGo'); await s.page.waitForTimeout(250);
    ok('hand over: Ava runs it now, and it is no longer one they run', (await s.desk()).pools[0].ownerUid === U(100) && await s.T('#myOpt .lg-ok') === 'Ava now runs Sunday Crew.' && !(await s.mgRows()).some(r => /^Sunday Crew/.test(r)), await s.T('#myOpt'));
    ok('hand over: nobody was removed by it', (await s.calls('leagueRemoveCommissioner:')).length === 1);
    await s.ctx.close();
  });
  await block(async () => {
    /* The owner already plays in the league: he is offered once, as "You, for now". */
    const s = await open(base, owner({ pools: [{ id: 'P7', name: 'Sunday Crew', code: 'SUN234', ownerUid: DEX, members: crew(3, true) }] }));
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    const n = await s.page.evaluate(() => [...document.querySelectorAll('#lgTake .lg-pick')].map(e => e.innerText.replace(/\s+/g, ' ').trim()));
    ok('the owner is not listed a second time under his own name', n.length === 4 && n[0].startsWith('You, for now') && !n.includes('Lee'), n.join());
    await s.ctx.close();
  });
  await block(async () => {
    /* Two leagues: asked once per league, nothing sent until the last yes. */
    const s = await open(base, owner({ coms: [{ uid: TWO, email: 'two@example.com' }], pools: [
      { id: 'PA', name: 'Alpha', code: 'ALP234', ownerUid: TWO, members: [{ uid: TWO, name: 'Two' }, { uid: U(201), name: 'Ana' }] },
      { id: 'PB', name: 'Bravo', code: 'BRV234', ownerUid: TWO, members: [{ uid: TWO, name: 'Two' }, { uid: U(202), name: 'Bo' }] }] }));
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${TWO}"]`)}`);
    ok('two leagues: the first is asked about, and says 1 of 2', /^Who takes over Alpha\? League 1 of 2\./.test(await s.T('#lgTake')), await s.T('#lgTake'));
    await s.pick('Ana');
    ok('two leagues: the first button says there is another league to come', await s.go() === 'Hand to Ana, next league', await s.go());
    await s.tap('#lgTakeGo'); await s.page.waitForTimeout(200);
    ok('two leagues: then the second, and still nothing has been sent', /^Who takes over Bravo\? League 2 of 2\./.test(await s.T('#lgTake')) && (await s.calls('leagueHandOver:')).length === 0 && (await s.calls('leagueRemoveCommissioner:')).length === 0, await s.T('#lgTake'));
    ok('two leagues: nobody is picked yet for the second', await s.go() === 'Yes, remove' && await s.page.isDisabled('#lgTakeGo'));
    await s.pick('Bo');
    ok('two leagues: the last button removes', await s.go() === 'Hand to Bo and remove', await s.go());
    await s.tap('#lgTakeGo'); await s.page.waitForTimeout(300);
    const order = (await s.calls('league')).filter(x => /^league(HandOver|RemoveCommissioner):/.test(x));
    ok('two leagues: both are handed over before the removal', order.join() === `leagueHandOver:PA:${U(201)},leagueHandOver:PB:${U(202)},leagueRemoveCommissioner:${TWO}`, order.join());
    ok('two leagues: says who runs each', await s.T('#ownerOpt .lg-ok') === 'two@example.com was removed. Ana now runs Alpha. Bo now runs Bravo.', await s.T('#ownerOpt .lg-ok'));
    await s.ctx.close();
  });
  await block(async () => {
    /* The picked player left the league while the owner was choosing. */
    const s = await open(base, owner());
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    await s.pick('Marcus');
    await s.page.evaluate(() => { const p = window.__league.pools[0]; p.members = p.members.filter(m => m.name !== 'Marcus'); });
    await s.tap('#lgTakeGo'); await s.page.waitForTimeout(300);
    ok('hand over refused: the commissioner is NOT removed', (await s.calls('leagueRemoveCommissioner:')).length === 0 && (await s.desk()).coms.some(c => c.uid === DEX) && (await s.desk()).pools[0].ownerUid === DEX);
    ok('hand over refused: the reason is shown, and the question is still open', /The desk said no: not_a_player\./.test(await s.T('#lgTake .lg-bad')) && /^Who takes over Sunday Crew\?/.test(await s.T('#lgTake')), await s.T('#lgTake'));
    ok('hand over refused: the list is read again, without the player who left, and nobody is picked', !/Marcus/.test(await s.T('#lgTake .lg-list')) && await s.page.isDisabled('#lgTakeGo') && (await s.calls('leaguePlayers:')).length === 2, await s.T('#lgTake .lg-list'));
    await s.ctx.close();
  });
  await block(async () => {
    /* The removal itself fails after the hand over went through. */
    const s = await open(base, owner({ fail: { leagueRemoveCommissioner: 'too_many' } }));
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    await s.pick('Marcus'); await s.tap('#lgTakeGo'); await s.page.waitForTimeout(300);
    ok('removal fails: it does not say they were removed', !(await s.vis('#ownerOpt .lg-ok')) && /The desk said no: too_many\./.test(await s.T('#ownerOpt .lg-bad')), await s.T('#ownerOpt'));
    await s.ctx.close();
  });
  await block(async () => {
    const s = await open(base, owner({ fail: { leaguePlayers: 'no_such_league' } }));
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    ok('players cannot be read: says so, cannot confirm, Keep still works', /The desk said no: no_such_league\./.test(await s.T('#lgTake .lg-bad')) && await s.page.isDisabled('#lgTakeGo'), await s.T('#lgTake'));
    await s.tap('#lgTake ' + s.act('keep'));
    ok('players cannot be read: Keep closes it', !(await s.vis('#lgTake')));
    await s.ctx.close();
  });
  await block(async () => {
    /* A commissioner alone in their league: only "You, for now". */
    const s = await open(base, owner({ pools: [{ id: 'P7', name: 'Sunday Crew', code: 'SUN234', ownerUid: DEX, members: [{ uid: DEX, name: 'Dex' }] }] }));
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    ok('nobody else in the league: "You, for now" is the one choice, and it says why', (await s.page.locator('#lgTake .lg-pick').count()) === 1 && /Nobody else plays in this league yet\./.test(await s.T('#lgTake')) && /Its 1 player and their picks/.test(await s.T('#lgTake')), await s.T('#lgTake'));
    await s.ctx.close();
  });
  await block(async () => {
    /* Slow desk: one tap, one request, buttons held while it is out. */
    const s = await open(base, { ...owner(), delay: { leagueMakeCommissioner: 500 } });
    await s.page.fill('#ownerEmail', 'craig@example.com');
    await s.page.click(s.act('make')); await s.page.waitForTimeout(80);
    const held = await s.page.isDisabled('#ownerOpt ' + s.act('make'));
    await s.page.evaluate(() => document.querySelector('#ownerOpt [data-act="make"]').click());
    await s.page.waitForTimeout(700);
    ok('slow desk: the button is held while the answer is out, and a second tap sends nothing', held && (await s.calls('leagueMakeCommissioner:')).length === 1 && (await s.desk()).coms.length === 3, (await s.calls('leagueMakeCommissioner:')).join());
    await s.ctx.close();
  });

  /* ---------- text other people typed ---------- */
  await block(async () => {
    const EVIL = '<img src=x onerror="window.__pwn=1">', Q = `"'><b id=pwn2>x</b>`;
    const long = 'W'.repeat(40);
    const s = await open(base, owner({ coms: [{ uid: DEX, email: EVIL + '@example.com' }, { uid: MON, email: 'w'.repeat(200) + '@example.com' }],
      pools: [{ id: 'P7', name: EVIL, code: 'SUN234', ownerUid: DEX, members: [{ uid: DEX, name: 'Dex' }, { uid: U(301), name: EVIL }, { uid: U(302), name: Q }, { uid: U(303), name: long }] },
              { id: 'P8', name: Q + long, code: 'QQQ234', ownerUid: ME, members: [{ uid: U(304), name: Q }] }] }));
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    const safe = () => s.page.evaluate(() => ({ pwn: window.__pwn, img: document.querySelectorAll('#v-settings img[src="x"]').length, b: !!document.querySelector('#pwn2') }));
    ok('hostile text: a league name, an email and a player name are shown as text, never run', JSON.stringify(await safe()) === '{"img":0,"b":false}' && (await s.T('#lgTake')).includes(EVIL), JSON.stringify(await safe()));
    await s.pick(EVIL);
    ok('hostile text: the button names them as text too', await s.go() === 'Hand to ' + EVIL + ' and remove' && JSON.stringify(await safe()) === '{"img":0,"b":false}', await s.go());
    await s.pick(Q);
    ok('hostile text: a name full of quotes can still be picked and named', await s.go() === 'Hand to ' + Q + ' and remove', await s.go());
    await s.tap('#lgTakeGo'); await s.page.waitForTimeout(300);
    ok('hostile text: the confirmation line is text as well', (await s.T('#ownerOpt .lg-ok')).includes(Q + ' now runs ' + EVIL) && JSON.stringify(await safe()) === '{"img":0,"b":false}', await s.T('#ownerOpt .lg-ok'));
    await s.sub('league');
    await s.page.setViewportSize({ width: 320, height: 844 }); await s.page.waitForTimeout(150);
    const measure = () => s.page.evaluate(() => { const v = [...document.querySelectorAll('.lg-who b, .lg-who span')].filter(e => e.getBoundingClientRect().height > 0);
      return { n: v.length, long: v.filter(e => e.textContent.length > 30).length, cut: v.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.slice(0, 30)) }; });
    const cut = await measure();
    await s.sub('owner'); await s.page.waitForTimeout(150);   // v1.67.0 the Owner list too
    const cut2 = await measure();
    await s.sub('league'); await s.page.waitForTimeout(150);
    ok('very long names and emails wrap, never cut off, at 320px', cut.long > 0 && cut.cut.length === 0 && cut2.long > 0 && cut2.cut.length === 0, JSON.stringify([cut, cut2]));
    await s.page.setViewportSize({ width: 390, height: 844 }); await s.page.waitForTimeout(120);
    await s.tap('#myOpt ' + s.act('hand'));
    ok('hostile text: the same in Your leagues and its hand over', JSON.stringify(await safe()) === '{"img":0,"b":false}' && (await s.T('#lgTake')).includes(Q));
    for (const w of [390, 320]) {
      await s.page.setViewportSize({ width: w, height: 844 }); await s.page.waitForTimeout(120);
      ok(`very long names and emails do not push the page sideways at ${w}px`, await s.page.evaluate(() => document.scrollingElement.scrollWidth <= window.innerWidth), String(await s.page.evaluate(() => document.scrollingElement.scrollWidth)));
    }
    ok('hostile text: no errors', s.errs.length === 0, s.errs.join(' | '));
    await s.ctx.close();
  });

  /* ---------- copy rules and tap sizes ---------- */
  await block(async () => {
    const s = await open(base, owner({ pools: [{ id: 'P7', name: 'Sunday Crew', code: 'SUN234', ownerUid: DEX, members: crew(12) },
      { id: 'P8', name: 'Held League', code: 'HLD234', ownerUid: ME, members: crew(2) }] }));
    await s.tap(`#ownerOpt ${s.act('rm', `[data-uid="${DEX}"]`)}`);
    const txt0 = await s.T('#ownerOpt');
    const tall = await s.page.evaluate(() => [...document.querySelectorAll('#lgTake .lg-pick')].every(e => e.getBoundingClientRect().height >= 44));
    await s.sub('league'); await s.startSheet();
    const txt = txt0 + ' ' + (await s.T('#myOpt')) + ' ' + (await s.T('#psStart'));
    ok('copy: no em dash, and nothing reads undefined, null or NaN', !/[—–]/.test(txt) && !/(^|[^A-Za-z])(undefined|null|NaN)([^A-Za-z]|$)/.test(txt), txt);
    const small = await s.page.evaluate(() => [...document.querySelectorAll('#myOpt button, #myOpt input, #psStart button, #psStart input')]
      .filter(e => e.offsetParent !== null).map(e => ({ t: (e.innerText || e.placeholder || '').slice(0, 20), h: Math.round(e.getBoundingClientRect().height) })).filter(x => x.h < 34));
    ok('every button and box is at least 34px tall, the choices 44px', small.length === 0 && tall, JSON.stringify(small));
    ok('the text boxes are 16px so an iPhone does not zoom the page', await s.page.evaluate(() => ['#ownerEmail', '#lgFind', '#lgName'].every(q => getComputedStyle(document.querySelector(q)).fontSize === '16px')));
    await s.ctx.close();
  });

  /* ---------- v1.49.0: the last known answer is kept on the phone ---------- */
  const lsLg = s => s.page.evaluate(() => { try { return JSON.parse(localStorage.getItem('ps_lg') || 'null'); } catch (e) { return 'bad'; } });
  /* Tap Settings and watch where "How to play" sits on every frame for
     `ms`. A section that arrives late and pushes it down shows up as more
     than one distinct position. */
  /* v1.55.0: watched on the League sub tab. The first frame the sub tabs
     are on screen records whether the Owner sub tab and Leagues you manage
     are already there; every frame records where Leagues you manage sits. */
  const watchSettings = async (s, ms) => {
    await s.page.evaluate(() => { window.__tops = []; window.__own = null;
      const f = () => { const seg = document.querySelector('#subSeg'), ob = document.querySelector('#subSeg [data-sub="owner"]'), l = document.querySelector('#myOpt [data-act="more"]');
        if (seg && seg.offsetParent !== null) {
          if (l && l.offsetParent !== null) window.__tops.push(Math.round(l.getBoundingClientRect().top + window.scrollY));
          if (window.__own === null) window.__own = { owner: !!ob && !ob.classList.contains('hide'), lg: !!l && l.offsetParent !== null, asked: window.__ps.log.filter(x => x === 'leagueMe').length, at: performance.now() }; }
        window.__raf = requestAnimationFrame(f); };
      window.__raf = requestAnimationFrame(f); });
    await s.page.click('.tab[data-tab="settings"]');
    await s.page.waitForTimeout(ms);
    return s.page.evaluate(() => { cancelAnimationFrame(window.__raf); return { tops: [...new Set(window.__tops)], n: window.__tops.length, first: window.__own }; });
  };
  await block(async () => {
    const plan = { ...owner({ commissioner: true, pools: [{ id: 'P7', name: 'Sunday Crew', code: 'SUN234', ownerUid: DEX, members: crew(12) },
      { id: 'H1', name: 'Home League', code: 'HOM234', ownerUid: ME, members: crew(4, true) }] }), delay: { leagueMe: 1200 } };
    const s = await open(base, plan, { stay: true });
    const first = await watchSettings(s, 1900);
    ok('kept: on the very first visit there is nothing to show until the desk answers', first.first && first.first.owner === false && first.first.lg === false && await s.vis('#subSeg [data-sub="owner"]') && await s.vis('#myOpt [data-act="more"]'), JSON.stringify(first));
    const kept = await lsLg(s);
    ok('kept: the answer is stored on the phone, filed under this person', !!kept && kept.uid === 'u_0' && kept.me && kept.me.owner === true && Array.isArray(kept.coms) && kept.coms.length === 2, JSON.stringify(kept).slice(0, 200));
    await s.page.reload({ waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(900);
    const again = await watchSettings(s, 1900);
    ok('kept: after a refresh the Owner and league sections are there at once, before the desk has answered', !!again.first && again.first.owner === true && again.first.lg === true, JSON.stringify(again.first));
    ok('kept: nothing on the League tab moves when the desk answers (the leagues they run stay where they were)', again.n > 30 && again.tops.length === 1, JSON.stringify(again.tops) + ' frames ' + again.n);
    ok('kept: the desk is still asked on that visit', (await s.calls('leagueMe')).length === 1 && (await s.calls('leagueCommissioners')).length === 1, (await s.calls('league')).join());

    /* The desk's answer changed while the app was closed. */
    await s.page.request.post(base + '/__plan', { data: { ...plan, delay: { leagueMe: 1200, leagueCommissioners: 1500 } } });
    await s.page.reload({ waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(900);
    await s.page.click('.tab[data-tab="settings"]'); await s.page.waitForTimeout(150);
    await s.sub('owner');
    const before = await s.page.locator('#ownerOpt .lg-row').count();
    await s.page.click('#ownerEmail'); await s.page.keyboard.type('cra');
    /* The change lands while they type, so the visit's answer (out for 1.2s)
       redraws the Owner list under the cursor. Since v1.61.0 the boot-time
       ask could carry it first, and then nothing redrew while typing. */
    await s.page.evaluate(() => window.__league.coms.push({ uid: 'u_' + 'd'.repeat(24), email: 'zed@example.com' }));
    await s.page.waitForTimeout(2200);
    /* v1.61.0: the boot-time ask may already have the new answer (3) by the
       time Settings opens; either way it must end at 3, on screen and kept. */
    ok('kept: a changed answer replaces what was kept, on the screen and on the phone', (before === 2 || before === 3) && (await s.page.locator('#ownerOpt .lg-row').count()) === 3 && (await lsLg(s)).coms.length === 3, String(before));
    ok('kept: typing in a box survives the quiet refresh', await s.page.evaluate(() => document.activeElement && document.activeElement.id === 'ownerEmail' && document.activeElement.value === 'cra'), await s.page.evaluate(() => (document.activeElement || {}).id + ':' + (document.querySelector('#ownerEmail') || {}).value));
    await s.page.keyboard.type('ig');
    ok('kept: and the next letters land in the same box', await s.page.inputValue('#ownerEmail') === 'craig', await s.page.inputValue('#ownerEmail'));

    /* The desk cannot be reached: what was kept stays. */
    await s.page.request.post(base + '/__plan', { data: { ...plan, fail: { leagueMe: 1 }, delay: {} } });
    await s.page.reload({ waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(900);
    await s.settings(); await s.page.waitForTimeout(400);
    const ownStays = await s.vis('#ownerOpt') && !(await s.vis('#ownerOpt .lg-bad'));
    await s.sub('league');
    ok('kept: with the desk out of reach the kept sections stay, and no error is shown', ownStays && await s.vis('#myOpt [data-act="more"]') && s.errs.length === 0, s.errs.join(' | '));

    /* No longer the owner or a commissioner. */
    await s.page.request.post(base + '/__plan', { data: MID });
    await s.page.reload({ waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(900);
    await s.settings(); await s.page.waitForTimeout(500);
    ok('kept: when the desk says they are a player now, both sections go', !(await s.vis('#ownerOpt')) && !(await s.page.$('#myOpt [data-act="more"]')));
    ok('kept: and the kept copy is deleted, so they do not come back', noTools(await lsLg(s)), JSON.stringify(await lsLg(s)));
    await s.ctx.close();
  });
  await block(async () => {
    /* Somebody else's kept answer on a shared phone. */
    /* 2500ms: v1.61.0 asks the desk at boot, so a quick answer could
       replace the leaked copy before Settings opens and hide the bug. */
    const s = await open(base, { ...MID, delay: { leagueMe: 2500 } }, { stay: true });
    await s.page.evaluate(() => localStorage.setItem('ps_lg', JSON.stringify({ uid: 'u_9', me: { uid: 'x', owner: true, commissioner: true, leagues: [] }, coms: [{ uid: 'u_' + 'a'.repeat(24), email: 'leak@example.com', leagues: 0 }] })));
    await s.page.reload({ waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(900);
    const w = await watchSettings(s, 1200);
    ok("kept: another person's kept answer is never shown", !!w.first && w.first.owner === false && w.first.lg === false && !(await s.vis('#ownerOpt')) && !/leak@example\.com/.test(await s.T('#v-settings')), JSON.stringify(w.first));
    await s.page.waitForTimeout(2000);   // the slow desk answers, and what it says replaces the other person's copy
    ok('kept: a plain player keeps nothing on the phone', noTools(await lsLg(s)), JSON.stringify(await lsLg(s)));
    await s.ctx.close();
  });
  await block(async () => {
    const s = await open(base, owner());
    await s.page.waitForTimeout(300);
    const had = await lsLg(s);
    s.page.on('dialog', d => d.accept().catch(() => {}));
    /* The stand-in signs the same person straight back in after the
       reload, and v1.61.0 asks the desk at boot; make that ask fail so
       what is left on the phone is only what sign-out left. */
    await s.page.request.post(base + '/__plan', { data: { ...owner(), fail: { leagueMe: 1 } } });
    await s.sub('profile');   // v1.55.0: Sign out is under Profile
    await s.page.click('#logout'); await s.page.waitForTimeout(900);
    ok('kept: signing out deletes the kept answer', !!had && (await lsLg(s)) === null, JSON.stringify(await lsLg(s)));
    await s.ctx.close();
  });

  /* ---------- v1.55.0: Switch on the league's own line, its buttons under it ---------- */
  await block(async () => {
    const pools = [{ id: 'H1', name: 'Home League', code: 'HOM234', ownerUid: ME, members: crew(4, true) },
      { id: 'W1', name: 'The Longest League Name Of 30c', code: 'WRK234', ownerUid: ME, members: crew(2, true) },
      { id: 'X1', name: 'Held', code: 'HLD234', ownerUid: ME, members: crew(2) }];
    const bad = [];
    for (const w of [1920, 1366, 820, 390, 320]) {
      const s = await open(base, owner({ commissioner: true, coms: [], pools }), { w, sub: 'league' });
      await s.expand();
      const rows = await s.page.evaluate(() => [...document.querySelectorAll('#myOpt .yl-row[data-act="more"]')].map(r => {
        const box = document.querySelector('#myOpt .yl-card').getBoundingClientRect();
        const n = r.querySelector('.lg-who').getBoundingClientRect(), mv = r.querySelector('.yl-r .chev').getBoundingClientRect();
        const btns = r.nextElementSibling, bs = [...btns.querySelectorAll('button')].map(x => x.getBoundingClientRect());
        return { sameLine: mv.top < n.bottom && mv.bottom > n.top && mv.left >= n.right - 1,
          under: bs.every(x => x.top >= n.bottom - 1), inside: bs.concat([mv]).every(x => x.right <= box.right + 1),
          btns: bs.length, nameW: Math.round(n.width) }; }));
      if (rows.length !== 3 || rows.some(r => !r.sameLine || !r.under || !r.inside || r.nameW < 60) || rows.map(r => r.btns).sort().join() !== '2,3,3') bad.push(w + ': ' + JSON.stringify(rows));
      await s.ctx.close();
    }
    ok('your leagues: the chevron sits on the league\'s row, the tools open under it inside the card, from 1920 down to 320 wide', bad.length === 0, bad.join(' || '));
  });

  /* ---------- v1.49.0 (slice 2d): a commissioner hands over their own league ---------- */
  await block(async () => {
    const s = await open(base, commish({ pools: [{ id: 'H1', name: 'Home League', code: 'HOM234', ownerUid: ME, members: crew(4, true) }] }));
    const row = (await s.mgRows())[0]; await s.expand();
    ok('2d: a commissioner sees Hand over league on a league they started themselves', row === 'Home League | Commissioner · 6 players | ' && await s.T('#myOpt .lg-btns2') === 'Switch to this league Copy invite link Hand over league', row + ' | ' + await s.T('#myOpt .lg-btns2'));
    await s.tap('#myOpt ' + s.act('hand'));
    const t = await s.T('#lgTake');
    ok('2d: asks who takes over, says they run it and that they stay in it as a player', /^Who takes over Home League\? You run this league\. Pick the player who will run it next\. Its 6 players and their picks stay as they are\. You stay in it as a player\./.test(t), t);
    ok('2d: offers the other players only: not "You, for now", not themselves', !/You, for now/.test(t) && (await s.page.locator('#lgTake .lg-pick').count()) === 5 && !(await s.page.locator('#lgTake .lg-pick', { hasText: 'Lee' }).count()), t);
    ok('2d: the button is grey until someone is picked', await s.go() === 'Hand over' && await s.page.isDisabled('#lgTakeGo'));
    await s.tap('#lgTake ' + s.act('keep'));
    ok('2d: Keep closes it and nothing is sent', !(await s.vis('#lgTake')) && (await s.calls('leagueHandOver:')).length === 0 && (await s.desk()).pools[0].ownerUid === ME);
    await s.tap('#myOpt ' + s.act('hand')); await s.pick('Ava');
    ok('2d: the button names who it goes to', await s.go() === 'Hand to Ava', await s.go());
    await s.tap('#lgTakeGo'); await s.page.waitForTimeout(300);
    ok('2d: the league goes to that player, with one request', (await s.desk()).pools[0].ownerUid === U(100) && J(await s.calls('leagueHandOver:')) === J(['leagueHandOver:H1:' + U(100)]), J(await s.calls('leagueHandOver:')));
    ok('2d: says who runs it now and that they still play in it', await s.T('#myOpt .lg-ok') === 'Ava now runs Home League. You are still a player in it.', await s.T('#myOpt .lg-ok'));
    ok('2d: it is no longer one they run, and they can still start one (they stay a commissioner)', !(await s.mgRows()).some(r => /^Home League/.test(r)) && await s.vis('#myOpt .ytile[data-pl="startopen"]') && (await s.calls('leagueRemoveCommissioner')).length === 0);
    ok('2d: no errors', s.errs.length === 0, s.errs.join(' | '));
    await s.ctx.close();
  });
  await block(async () => {
    const s = await open(base, commish({ fail: { leagueHandOver: 'not_a_player' }, pools: [{ id: 'H1', name: 'Home League', code: 'HOM234', ownerUid: ME, members: crew(4, true) }] }));
    await s.tap('#myOpt ' + s.act('hand')); await s.pick('Ava'); await s.tap('#lgTakeGo'); await s.page.waitForTimeout(300);
    ok('2d: a refused hand over says so, changes nothing and does not claim it worked', /The desk said no: not_a_player\./.test(await s.T('#lgTake .lg-bad')) && !(await s.vis('#myOpt .lg-ok')) && (await s.desk()).pools[0].ownerUid === ME, await s.T('#myOpt'));
    await s.ctx.close();
  });
  /* A player who was handed a league: runs it, is not a commissioner. */
  const runner = (o = {}) => ({ ...MID, league: { uid: ME, coms: [], pools: [{ id: 'R1', name: 'Sunday Crew', code: 'SUN234', ownerUid: ME, members: crew(3, true) }], ...o } });
  await block(async () => {
    const s = await open(base, runner());
    ok('2d runner: sees the league in Your leagues, marked Commissioner', await s.T('#myOpt .sl-lab') === 'Your leagues' && J(await s.mgRows()) === J(['Sunday Crew | Commissioner · 5 players | ']), J(await s.mgRows()));
    /* v1.78.0 (Lee, Dec 3 2026): anyone can start a league now. */
    ok('2d runner: can start a league too, like everyone', await s.vis('#myOpt .ytile[data-pl="startopen"]'), await s.T('#myOpt'));
    ok('2d runner: no Owner section', !(await s.vis('#ownerOpt')));
    await s.expand();
    ok('2d runner: one tap on the row shows what they can do: Switch, Copy invite link, Hand over league', (await s.page.evaluate(() => [...document.querySelectorAll('#myOpt .lg-btns2')].map(r => r.innerText.replace(/\s+/g, ' ').trim()))).join('|') === 'Switch to this league Copy invite link Hand over league' && !/Send the invite link to bring in/.test(await s.T('#myOpt')), await s.T('#myOpt'));
    await s.tap('#myOpt ' + s.act('copy'));
    ok('2d runner: Copy link copies the invite link', await s.page.evaluate(() => navigator.clipboard.readText()) === base + '/?join=SUN234');
    await s.tap('.tab[data-tab="picks"]'); await s.settings();
    ok('2d runner: the desk is asked again on every visit, as for a commissioner', (await s.calls('leagueMe')).length === 3, String((await s.calls('leagueMe')).length) + ' (once at boot, then each visit)');
    ok('2d runner: their answer is kept on the phone too', ((await lsLg(s)) || {}).uid === 'u_0' && (await lsLg(s)).me.leagues.length === 1);
    await s.tap('#myOpt ' + s.act('hand')); await s.pick('Ben'); await s.tap('#lgTakeGo'); await s.page.waitForTimeout(300);
    ok('2d runner: can hand it on in turn', (await s.desk()).pools[0].ownerUid === U(101), (await s.desk()).pools[0].ownerUid);
    ok('2d runner: the line saying so stays on screen though it was their only league', await s.T('#myOpt .lg-ok') === 'Ben now runs Sunday Crew. You are still a player in it.' && (await s.mgRows()).length === 0, await s.T('#myOpt'));
    await s.tap('.tab[data-tab="picks"]'); await s.settings(); await s.page.waitForTimeout(200);
    ok('2d runner: on the next visit the section is gone and nothing is kept', !(await s.page.$('#myOpt [data-act="more"]')) && !(await s.vis('#myOpt .lg-ok')) && noTools(await lsLg(s)), JSON.stringify(await lsLg(s)));
    ok('2d runner: no errors', s.errs.length === 0, s.errs.join(' | '));
    await s.ctx.close();
  });
  await block(async () => {
    const s = await open(base, runner({ pools: [{ id: 'R1', name: 'Sunday Crew', code: 'SUN234', ownerUid: ME, members: crew(3, true) }, { id: 'R2', name: 'Work League', code: 'WRK234', ownerUid: ME, members: crew(1, true) }] }));
    ok('2d runner: with two leagues it lists both as Commissioner', (await s.mgRows()).length === 2 && (await s.mgRows()).every(r => / \| Commissioner · /.test(r)), J(await s.mgRows()));
    await s.ctx.close();
  });

  /* ---------- v1.49.0 (slice 2d): "You now run Sunday Crew." ---------- */
  const SAYS = 'The owner handed you Sunday Crew. Your league tools are in the League tab.';
  const handed = (o = {}) => ({ ...MID, pool: { name: 'Sunday Crew', ownerUid: 'u_0', handedAt: { seconds: 1794400000, nanoseconds: 0 }, handedBy: 'u_someone', ...o } });
  const bar = async s => (await s.vis('#lgbar')) ? await s.T('#lgbarGo') : null;
  await block(async () => {
    const s = await open(base, handed(), { stay: true });
    ok('banner: the new person is told, in Lee\'s words, when the app opens', await bar(s) === SAYS, String(await bar(s)));
    const box = await s.page.evaluate(() => { const b = document.querySelector('#lgbar').getBoundingClientRect(), x = document.querySelector('#lgbarX').getBoundingClientRect();
      return { h: b.height, w: b.width, xh: x.height, xw: x.width, side: document.documentElement.scrollWidth - innerWidth }; });
    ok('banner: slim (two lines at most on a phone) with an x big enough to tap, and the page is not pushed sideways', box.h <= 58 && box.h >= 36 && box.xh >= 36 && box.xw >= 36 && box.side <= 0, JSON.stringify(box));
    await s.tap('.tab[data-tab="grid"]');
    ok('banner: it is there on the other tabs too', await bar(s) === SAYS);
    await s.tap('#lgbarX');
    ok('banner: the x closes it', await bar(s) === null);
    await s.page.reload({ waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(900);
    ok('banner: once closed it does not come back on the next open', await bar(s) === null);
    await s.page.request.post(base + '/__plan', { data: handed({ handedAt: { seconds: 1794500000, nanoseconds: 0 } }) });
    await s.page.reload({ waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(900);
    ok('banner: a later hand over of the same league brings it back', await bar(s) === SAYS, String(await bar(s)));
    await s.tap('#lgbarGo');
    ok('banner: tapping the line opens Settings and closes it', await s.page.evaluate(() => document.querySelector('.tab[data-tab="settings"]').classList.contains('on')) && await bar(s) === null);
    await s.page.reload({ waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(900);
    ok('banner: and that is remembered as well', await bar(s) === null);
    ok('banner: no errors', s.errs.length === 0, s.errs.join(' | '));
    await s.ctx.close();
  });
  await block(async () => {
    let s = await open(base, handed({ handedBy: 'u_0' }), { stay: true });
    ok('banner: not shown to the person who did the handing themselves ("You, for now")', await bar(s) === null, String(await bar(s)));
    await s.ctx.close();
    s = await open(base, handed({ ownerUid: 'u_5' }), { stay: true });
    ok('banner: not shown when somebody else runs the league', await bar(s) === null, String(await bar(s)));
    await s.ctx.close();
    s = await open(base, handed({ handedBy: undefined }), { stay: true });
    ok('banner: not shown for an old hand over that does not say who did it', await bar(s) === null, String(await bar(s)));
    await s.ctx.close();
    s = await open(base, handed({ handedAt: undefined }), { stay: true });
    const s2 = await open(base, MID, { stay: true });
    ok('banner: not shown for a league that was never handed over', await bar(s) === null && await bar(s2) === null);
    await s.ctx.close(); await s2.ctx.close();
    s = await open(base, handed({ handedAt: 1794400000000 }), { stay: true });
    ok('banner: reads the time of the hand over whether it arrives as a number or a timestamp', await bar(s) === SAYS, String(await bar(s)));
    await s.ctx.close();
    s = await open(base, handed({ name: '<img src=x onerror="window.__x=1"><b>Crew</b>' }), { stay: true });
    ok('banner: a hostile league name is shown as text, never run', /handed you <img src=x/.test(String(await bar(s))) && await s.page.evaluate(() => window.__x === undefined && !document.querySelector('#lgbar img, #lgbar b')), String(await bar(s)));
    await s.ctx.close();
    s = await open(base, handed({ handedBy: 'u_3' }), { stay: true });
    /* u_3 is the stand-in roster's fourth player, Uncle Ray. */
    ok('banner: a player who handed it over is named, once the names are in', await bar(s) === 'Uncle Ray handed you Sunday Crew. Your league tools are in the League tab.', String(await bar(s)));
    await s.ctx.close();
    s = await open(base, handed({ name: 'L'.repeat(30) }), { stay: true, w: 320 });
    ok('banner: a 30 character league name wraps inside the phone at 320px', await s.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#lgbar').getBoundingClientRect().right <= innerWidth));
    await s.ctx.close();
  });

  /* ---------- v1.50.0: Lee's testing fixes ---------- */
  await block(async () => {
    /* One league, the one this phone is in: what Lee has on his laptop. */
    const bad = [];
    for (const w of [1920, 1536, 1366]) {
      const s = await open(base, owner({ commissioner: true, coms: [], pools: [{ id: 'p_test', name: 'TEST Pool', code: 'C3G234', ownerUid: ME, members: crew(1, true) }] }), { w });
      /* v1.55.0: under "League you manage", the name, then its two buttons
         on the line below, inside the card. */
      await s.sub('league'); await s.expand();
      const g = await s.page.evaluate(() => { const q = x => document.querySelector(x).getBoundingClientRect();
        const head = q('#myOpt .sl-lab'), name = q('#myOpt .yl-row[data-act="more"] .lg-who b'), box = q('#myOpt .yl-card'),
          btns = [...document.querySelectorAll('#myOpt .lg-btns2 button')].map(b => b.getBoundingClientRect());
        return { n: btns.length, underHead: name.top >= head.bottom, under: btns.every(b => b.top >= name.bottom - 1 && b.height > 0),
          inside: btns.every(b => b.right <= box.right + 1), oneLine: new Set(btns.map(b => Math.round(b.top))).size === 1 }; });
      if (g.n !== 2 || !g.underHead || !g.under || !g.inside || !g.oneLine) bad.push(w + ': ' + JSON.stringify(g));
      await s.ctx.close();
    }
    ok('your leagues on a laptop: Copy invite link and Hand over league sit together under the league name, inside the card', bad.length === 0, bad.join(' || '));
  });
  await block(async () => {
    const s = await open(base, owner({ ownerEmail: 'lee.owner@gmail.com' }));
    await s.page.fill('#ownerEmail', 'leeowner@gmail.com'); await s.tap(s.act('make'));
    ok('owner: typing the owner address into Make commissioner says "That is the owner account."', await s.T('#ownerOpt .lg-bad') === 'That is the owner account.', String(await s.T('#ownerOpt .lg-bad')));
    ok('owner: and nobody was added', (await s.desk()).coms.length === 2 && /Commissioners · 2/.test(await s.T('#ownerOpt')));
    await s.ctx.close();
    const t = await open(base, owner({ ownerEmail: 'lee.owner@gmail.com', coms: [{ uid: U(9), email: 'lee.owner@gmail.com' }, { uid: MON, email: 'monica@example.com' }] }));
    ok('owner: the owner is not in the commissioner list, even when an old record for him exists', /Commissioners · 1/.test(await t.T('#ownerOpt')) && !/lee\.owner@gmail\.com/.test(await t.T('#ownerOpt')), await t.T('#ownerOpt'));
    await t.page.fill('#ownerEmail', 'Dot.Ted.Name@gmail.com'); await t.tap(t.act('make'));
    ok('email: the confirmation and the list show the address as it was typed, dots and all', await t.T('#ownerOpt .lg-ok') === 'dot.ted.name@gmail.com can now start a league.' && /dot\.ted\.name@gmail\.com/.test(await t.T('#ownerOpt .lg-row')), await t.T('#ownerOpt'));
    await t.ctx.close();
  });
  {
    /* "(name) joined (league)": every line the note at the foot of the
       screen was given, in order, with when. */
    const AT = n => ({ seconds: 1794400000 + n, nanoseconds: 0 });
    const joined = (joins, o = {}) => ({ ...MID, autopop: true, pool: { name: 'Sunday Crew', ownerUid: 'u_0', joins, ...o } });
    const watch = async (plan, o = {}) => {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await ctx.newPage(); page.setDefaultTimeout(5000);
      await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
      await page.addInitScript(([ls]) => { window.__toasts = [];
        try { for (const [k, v] of Object.entries(ls || {})) localStorage.setItem(k, v); } catch (e) {}
        const hook = () => { const el = document.getElementById('toast'); if (!el) return setTimeout(hook, 20);
          new MutationObserver(() => { const t = el.textContent; if (el.classList.contains('on') && t && window.__toasts[window.__toasts.length - 1] !== t) window.__toasts.push(t); })
            .observe(el, { childList: true, characterData: true, subtree: true, attributes: true }); };
        hook(); }, [o.ls || null]);
      await page.request.post(base + '/__plan', { data: plan });
      await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(o.wait || 2600);
      const said = () => page.evaluate(() => window.__toasts.filter(t => /joined/.test(t)));
      return { ctx, page, said };
    };
    await block(async () => {
      const s = await watch(joined([{ uid: 'u_9', name: 'Ana', at: AT(1) }]));
      ok('join note: whoever runs the league is told "(name) joined (league)." on their next open', JSON.stringify(await s.said()) === JSON.stringify(['Ana joined Sunday Crew.']), JSON.stringify(await s.page.evaluate(() => window.__toasts)));
      ok('join note: it is the same note the hunting notice uses', await s.page.evaluate(() => { const t = document.getElementById('toast'); return /joined/.test(t.textContent) && t.classList.contains('toast'); }));
      await s.page.evaluate(() => { window.__toasts = []; });
      await s.page.reload({ waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(2600);
      ok('join note: once shown it is not shown again on the next open', (await s.said()).length === 0, JSON.stringify(await s.said()));
      await s.page.request.post(base + '/__plan', { data: joined([{ uid: 'u_9', name: 'Ana', at: AT(1) }, { uid: 'u_8', name: 'Ben', at: AT(50) }]) });
      await s.page.evaluate(() => { window.__toasts = []; });
      await s.page.reload({ waitUntil: 'domcontentloaded' }); await s.page.waitForTimeout(2600);
      ok('join note: a later join is told, and only the new one', JSON.stringify(await s.said()) === JSON.stringify(['Ben joined Sunday Crew.']), JSON.stringify(await s.said()));
      await s.ctx.close();
    });
    await block(async () => {
      const two = await watch(joined([{ uid: 'u_8', name: 'Ben', at: AT(5) }, { uid: 'u_9', name: 'Ana', at: AT(1) }]));
      ok('join note: two at once read "Ana and Ben joined", oldest first', JSON.stringify(await two.said()) === JSON.stringify(['Ana and Ben joined Sunday Crew.']), JSON.stringify(await two.said()));
      await two.ctx.close();
      const four = await watch(joined([1, 2, 3, 4].map(i => ({ uid: 'u_9' + i, name: ['Ana', 'Ben', 'Cy', 'Dee'][i - 1], at: AT(i) }))));
      ok('join note: more than two read "Ana, Ben and 2 more joined"', JSON.stringify(await four.said()) === JSON.stringify(['Ana, Ben and 2 more joined Sunday Crew.']), JSON.stringify(await four.said()));
      await four.ctx.close();
      const html = await watch(joined([{ uid: 'u_9', name: '<img src=x onerror=window.__x=1>', at: AT(1) }]));
      ok('join note: a name is shown as text, never run as markup', (await html.said()).length === 1 && await html.page.evaluate(() => !window.__x && !document.querySelector('#toast img')));
      await html.ctx.close();
    });
    await block(async () => {
      const player = await watch(joined([{ uid: 'u_9', name: 'Ana', at: AT(1) }], { ownerUid: 'u_someone_else' }));
      ok('join note: commissioner only, a player in the league is told nothing', (await player.said()).length === 0, JSON.stringify(await player.said()));
      await player.ctx.close();
      const self = await watch(joined([{ uid: 'u_0', name: 'Lee', at: AT(1) }]));
      ok('join note: nobody is told about their own joining', (await self.said()).length === 0, JSON.stringify(await self.said()));
      await self.ctx.close();
      const none = await watch(joined(undefined));
      ok('join note: a league record with no joins on it says nothing and breaks nothing', (await none.said()).length === 0 && await none.page.evaluate(() => document.querySelectorAll('#slate .card').length > 0));
      await none.ctx.close();
      const off = await watch({ ...joined([{ uid: 'u_9', name: 'Ana', at: AT(1) }]), autopop: false });
      ok('join note: it obeys the same off switch as the other automatic notes', (await off.said()).length === 0);
      await off.ctx.close();
    });
    await block(async () => {
      const s = await open(base, handed(), { stay: true });
      const edge = await s.page.evaluate(() => { const c = getComputedStyle(document.querySelector('#lgbar'));
        return { left: c.borderLeftColor, w: c.borderLeftWidth, top: c.borderTopColor, tw: c.borderTopWidth }; });
      ok('banner: it has a gold edge on the left, so it reads as news', edge.left === 'rgb(232, 184, 75)' && edge.w === '3px' && edge.top !== edge.left && edge.tw === '1px', JSON.stringify(edge));
      await s.ctx.close();
    });
  }
  ok('every block of checks ran to its end', stopped === 0, notes.__stopped || '');
  return { out, notes };
}

/* [id, what is broken, find, replace, the checks that must go red] */
const MUTATIONS = [
  ['U90', 'no Copy invite link', "  if(act==='cinv')return lgComInvite(uid);", "",
    ['owner: it copies who to sign in as and where, for that commissioner']],
  ['U92', 'the banner is not redrawn when the names come in', "  try{ if(handedMark&&handedPool)handedNote(handedPool); }catch(_){}\n", "",
    ['banner: a player who handed it over is named, once the names are in']],
  ['U91', 'the banner never says who', "const by=show?(((typeof NAMES==='object'&&NAMES&&NAMES[pool.handedBy])||'').trim()||'The owner'):'';", "const by='The owner';",
    ['banner: a player who handed it over is named, once the names are in']],
  /* v1.50.0 */
  ['U60', 'the owner refusal is shown as a generic failure', "LG.note={ok:false,text:err&&err.message||'That did not go through. Please try again.'}; }\n    LG.busy=false; lgRender(); return lgLoad(true);\n  }\n  if(act==='more'){", "LG.note={ok:false,text:'That did not go through. Please try again.'}; }\n    LG.busy=false; lgRender(); return lgLoad(true);\n  }\n  if(act==='more'){",
    ['owner: typing the owner address into Make commissioner says "That is the owner account."']],
  ['U61', 'the confirmation shows what the box held, not what the desk stored', "const shown=String(d&&d.email||email);", "const shown=String(email).replace(/\\./g,'');",
    ['email: the confirmation and the list show the address as it was typed, dots and all']],
  ['U62', 'the join note is never checked', "setTimeout(()=>{ try{ checkJoined(); }catch(e){} },h?2100:0); },300);", "},300);",
    ['join note: whoever runs the league is told "(name) joined (league)." on their next open']],
  ['U63', 'the join note is shown to every player', "if(!p||!p.id||!me||p.ownerUid!==me||!Array.isArray(p.joins))return false;", "if(!p||!p.id||!me||!Array.isArray(p.joins))return false;",
    ['join note: commissioner only, a player in the league is told nothing']],
  ['U64', 'the join note is not remembered', "  lsSet(k,String(joinedMs(fresh[fresh.length-1].at)));\n", "",
    ['join note: once shown it is not shown again on the next open', 'join note: a later join is told, and only the new one']],
  ['U65', 'the join note tells people about themselves', "j.uid!==me&&joinedMs(j.at)>seen)", "joinedMs(j.at)>seen)",
    ['join note: nobody is told about their own joining']],
  ['U66', 'the join note ignores the off switch', "function checkJoined(){\n  if(DEMO||!autoPopOK())return false;", "function checkJoined(){\n  if(DEMO)return false;",
    ['join note: it obeys the same off switch as the other automatic notes']],
  ['U67', 'the join note lists every name', "`${n[0]}, ${n[1]} and ${n.length-2} more`", "n.join(', ')",
    ['join note: more than two read "Ana, Ben and 2 more joined"']],
  ['U68', 'joins are read newest first', ".sort((a,b)=>joinedMs(a.at)-joinedMs(b.at));", ".sort((a,b)=>joinedMs(b.at)-joinedMs(a.at));",
    ['join note: two at once read "Ana and Ben joined", oldest first']],
  ['U69', 'a database time on a join is not understood', "typeof t.toMillis==='function'?t.toMillis():t.seconds!=null?t.seconds*1000:new Date(t).getTime(); }catch(e){}\n  return Number.isFinite(ms)?ms:0;", "new Date(t).getTime(); }catch(e){}\n  return Number.isFinite(ms)?ms:0;",
    ['join note: whoever runs the league is told "(name) joined (league)." on their next open']],
  ['U70', 'the banner loses its gold edge', "  border-left:3px solid #E8B84B}\n.lgbar-t{", "}\n.lgbar-t{",
    ['banner: it has a gold edge on the left, so it reads as news']],
  ['U71', 'the league buttons vanish on a laptop', '<div class="lg-btns lg-btns2">', '<div class="lg-btns lg-btns2" style="display:none">',
    ['your leagues on a laptop: Copy invite link and Hand over league sit together under the league name, inside the card']],
  ['U36', 'the kept answer is not drawn on arrival', "      return {me:c.me,coms:Array.isArray(c.coms)?c.coms:[]};", "      return null;",
    ['kept: after a refresh the Owner and league sections are there at once, before the desk has answered', 'kept: with the desk out of reach the kept sections stay, and no error is shown']],
  ['U37', "a kept answer is drawn for whoever is signed in", "if(c&&u&&c.uid===u&&c.me&&typeof c.me==='object'&&lgShown(c.me))", "if(c&&c.me&&typeof c.me==='object'&&lgShown(c.me))",
    ["kept: another person's kept answer is never shown"]],
  ['U38', 'the answer is never stored', "if(lgShown(LG.me))localStorage.setItem(LG_KEY,JSON.stringify({uid:u,me:LG.me,coms:LG.coms}));", "if(false);",
    ['kept: the answer is stored on the phone, filed under this person', 'kept: after a refresh the Owner and league sections are there at once, before the desk has answered']],
  ['U39', 'a player who lost the role keeps the kept copy', "    else localStorage.setItem(LG_KEY,JSON.stringify({uid:u,none:1}));", "",
    ['kept: and the kept copy is deleted, so they do not come back']],
  ['U72', 'the old paragraph comes back', "  el.innerHTML=`<div class=\"sl-lab\">Add a commissioner</div>", "  el.innerHTML=`<p>Only you see this section.</p><div class=\"sl-lab\">Add a commissioner</div>", ['owner: two blocks, "Add a commissioner" and "Commissioners · N", and no paragraph']],
  ['U73', 'the count is lost', "<div class=\"sl-lab lg-cap\">Commissioners · ${LG.coms.length}</div>", "<div class=\"sl-lab lg-cap\">Commissioners</div>", ['owner: the list is counted']],
  ['U40', 'the quiet refresh drops the keyboard', "      try{ n.focus({preventScroll:true}); }catch(e){}\n", "",
    ['kept: typing in a box survives the quiet refresh', 'kept: and the next letters land in the same box']],
  ['U41', 'a failed ask wipes what was kept', "if(!LG.asked&&!LG.kept){ LG.me=null; LG.coms=[]; }", "if(!LG.asked){ LG.me=null; LG.coms=[]; }",
    ['kept: with the desk out of reach the kept sections stay, and no error is shown']],
  ['U42', 'signing out leaves the kept answer behind', "['ps_onboarded','ps_name','ps_pool','ps_prefs','ps_locked','ps_lg','ps_snap','ps_email']\n    .forEach(k=>localStorage.removeItem(k));", "['ps_onboarded','ps_name','ps_pool','ps_prefs','ps_locked','ps_snap','ps_email']\n    .forEach(k=>localStorage.removeItem(k));",
    ['kept: signing out deletes the kept answer']],
  ['U43', 'the open league is not marked', "aria-expanded=\"${open}\"${taking?' disabled':''}>${who}<span class=\"yl-r\">${isHere?'Viewing':''}", "aria-expanded=\"${open}\"${taking?' disabled':''}>${who}<span class=\"yl-r\">${''}",
    ['your leagues: each with its player count, the open one marked']],
  ['U44', 'the tools spill out of the card', ".mg-acts{padding:2px 14px 12px 54px}", ".mg-acts{position:absolute;left:400px;width:600px}",
    ['your leagues: the chevron sits on the league\'s row, the tools open under it inside the card, from 1920 down to 320 wide']],
  ['U45', 'Hand over league only on a league held "for now", as before', "<button type=\"button\" class=\"lg-sm\" data-act=\"hand\" data-id=\"${esc(l.id)}\"${dis}>Hand over league</button>", "${held&&me.owner?`<button type=\"button\" class=\"lg-sm\" data-act=\"hand\" data-id=\"${esc(l.id)}\"${dis}>Hand over league</button>`:''}",
    ['2d: a commissioner sees Hand over league on a league they started themselves']],
  ['U46', 'a league someone runs is listed as an ordinary one', "    o.runs=true; o.managed=true; o.code=l.code||'';", "    o.code=l.code||'';",
    ['2d runner: sees the league in Your leagues, marked Commissioner']],
  ['U47', 'Start a league only for commissioners', '    <button type="button" class="ytile" data-pl="startopen"', '    <button type="button" class="ytile"${LG.me&&LG.me.commissioner?\'\':\' style="display:none"\'} data-pl="startopen"',
    ['2d runner: can start a league too, like everyone', 'player: no league tools, and Start a league is there for them too']],
  ['U48', 'the hand over line goes when the last league does', "<div class=\"sl-card my-card yl-card\">${rows}</div>${lgNote(LG.hnote)}", "<div class=\"sl-card my-card yl-card\">${rows}</div>${(LG.me&&LG.me.leagues||[]).length?lgNote(LG.hnote):''}",
    ['2d runner: the line saying so stays on screen though it was their only league']],
  ['U49', 'a held league is said to be simply theirs', "lg.held?'You run this league for now.':'You run this league.'", "'You run this league.'",
    ['hand over: asks who takes over, and says the owner runs it for now']],
  ['U50', 'handing over your own league does not say you stay in it', "+`${!rm&&!lg.held?' You stay in it as a player.':''}</span>`;", "+`</span>`;",
    ['2d: asks who takes over, says they run it and that they stay in it as a player']],
  ['U51', 'the banner is shown to the person who did the handing', "\n    &&pool.handedBy!==me&&!handedSeen().includes(mark));", "\n    &&!handedSeen().includes(mark));",
    ['banner: not shown to the person who did the handing themselves ("You, for now")']],
  ['U52', 'the banner is shown whoever runs the league', "const show=!!(mark&&me&&pool.ownerUid===me&&typeof", "const show=!!(mark&&me&&typeof",
    ['banner: not shown when somebody else runs the league']],
  ['U53', 'the banner is shown for old hand overs', "typeof pool.handedBy==='string'&&pool.handedBy\n    &&pool.handedBy!==me", "pool.handedBy!==me",
    ['banner: not shown for an old hand over that does not say who did it']],
  ['U54', 'closing the banner is not remembered', "localStorage.setItem(HANDED_KEY,JSON.stringify(", "localStorage.setItem(HANDED_KEY+'x',JSON.stringify(",
    ['banner: once closed it does not come back on the next open', 'banner: and that is remembered as well']],
  ['U55', 'a later hand over does not bring the banner back', "const mark=pool&&pool.id&&st?`${me}|${pool.id}|${st}`:'';", "const mark=pool&&pool.id&&st?`${me}|${pool.id}`:'';",
    ['banner: a later hand over of the same league brings it back']],
  ['U56', 'the league name goes into the banner as markup', "$('#lgbarGo').textContent=`${by} handed you", "$('#lgbarGo').innerHTML=`${by} handed you",
    ['banner: a hostile league name is shown as text, never run']],
  ['U57', 'tapping the banner does not open Settings', "const t=document.querySelector('.tab[data-tab=\"settings\"]'); if(t)t.click(); });", "});",
    ['banner: tapping the line opens Settings and closes it']],
  ['U58', 'the banner is never drawn', "    try{ handedNote(pool); }catch(_){}\n", "",
    ["banner: the new person is told, in Lee's words, when the app opens", 'banner: it is there on the other tabs too']],
  ['U59', 'a timestamp from the database is not understood', "h.seconds!=null?h.seconds*1000:", "",
    ["banner: the new person is told, in Lee's words, when the app opens"]],
  ['U1', 'a player is shown the Owner section', "const on=!!(LG.me&&LG.me.owner);\n  el.classList.toggle('hide',!on);", "const on=true;\n  el.classList.toggle('hide',!on);",
    ['player: no Owner section', 'commissioner: does not see the Owner section']],
  ['U2', 'a player is shown league tools', "    if(l.managed){\n      const taking", "    if(true){\n      const taking",
    ['player: no league tools, and Start a league is there for them too']],
  ['U3', 'more than who-is-this is asked at boot', "try{ if(state.tab!=='settings'&&!LG.asked&&!lgKnownNone())lgLoad(); }catch(_){}", "try{ if(state.tab!=='settings'){ lgLoad(); PS.leagueCommissioners().catch(()=>{}); } }catch(_){}",
    ['before Settings the desk is only asked who they are, once']],
  ['U4', 'a player is asked about on every visit', "if(LG.asked&&!force&&!lgShown(LG.me))return;", "",
    ['player: the desk is asked who they are once, not on every visit to Settings']],
  ['U5', 'Remove does not ask first', "LG.sure=c.uid; return lgRender();", "LG.sure=c.uid; lgRender(); return $('#lgSure [data-act=\"sureyes\"]').click();",
    ['remove, no league: nothing is sent until Yes']],
  ['U6', 'a commissioner with a league gets the plain question', "if(c.leagues>0&&Array.isArray(c.leagueList)&&c.leagueList.length)", "if(false)",
    ['takeover: a commissioner who runs a league gets "Who takes over?", not the plain question']],
  ['U7', '"Yes, remove" can be pressed with nobody picked', "data-act=\"takego\"${t.sel==null||LG.busy?' disabled':''}", "data-act=\"takego\"${LG.busy?' disabled':''}",
    ['takeover: "Yes, remove" is grey and cannot be pressed until someone is picked']],
  ['U8', 'the button never names the person', "if(go){ go.disabled=false; go.classList.add('red'); go.textContent=lgTakeLabel(); }", "if(go){ go.disabled=false; go.classList.add('red'); }",
    ['takeover: once Marcus is picked the button says "Hand to Marcus and remove"']],
  ['U9', '"You, for now" is not offered', "${self?row(LG_SELF,'You, for now','Run it yourself until you pick someone'):''}", "",
    ['takeover: "You, for now" is the first choice']],
  ['U10', '"You, for now" is listed last', "${self?row(LG_SELF,'You, for now','Run it yourself until you pick someone'):''}\n      ${list.map(p=>row(p.uid,p.name,'')).join('')}${none}", "${list.map(p=>row(p.uid,p.name,'')).join('')}${none}\n      ${self?row(LG_SELF,'You, for now','Run it yourself until you pick someone'):''}",
    ['takeover: "You, for now" is the first choice']],
  ['U11', 'the search box never appears', "LG_FIND_OVER=10;", "LG_FIND_OVER=1000;",
    ['takeover: more than ten players, so there is a search box above the list', 'search: a box for a league of eleven to choose from']],
  ['U12', 'the search box appears for small leagues too', "LG_FIND_OVER=10;", "LG_FIND_OVER=9;",
    ['search: no box for a league of ten to choose from']],
  ['U13', 'typing in search redraws the list', "else if(t.id==='lgFind'&&LG.take){ LG.take.q=t.value; lgFilter(); }", "else if(t.id==='lgFind'&&LG.take){ LG.take.q=t.value; lgRender(); }",
    ['search: the keyboard is not dropped while typing']],
  ['U14', 'search matches capitals only as typed', "const q=t.q.trim().toLowerCase(); let shown=0;", "const q=t.q.trim(); let shown=0;",
    ['search: capitals do not matter']],
  ['U15', 'search hides "You, for now"', "const keep=b.dataset.uid===LG_SELF||!q||b.dataset.n.includes(q);", "const keep=!q||b.dataset.n.includes(q);",
    ['search: typing narrows the list, and "You, for now" stays']],
  ['U16', 'the commissioner is removed before the league is handed over', "for(;at<t.leagues.length;at++)await PS.leagueHandOver(t.leagues[at].id,t.chosen[at].uid);\n    if(t.mode==='remove')await PS.leagueRemoveCommissioner(t.who.uid);", "if(t.mode==='remove')await PS.leagueRemoveCommissioner(t.who.uid).catch(()=>{});\n    for(;at<t.leagues.length;at++)await PS.leagueHandOver(t.leagues[at].id,t.chosen[at].uid);",
    ['confirm: the league is handed to Marcus, and only then is the commissioner removed', 'two leagues: both are handed over before the removal']],
  ['U17', 'a refused hand over still removes the commissioner', "    if(at<t.leagues.length){ t.i=at; t.chosen.length=at; return lgTakePlayers(); }\n    return lgRender();", "    if(t.mode==='remove')await PS.leagueRemoveCommissioner(t.who.uid).catch(()=>{});\n    if(at<t.leagues.length){ t.i=at; t.chosen.length=at; return lgTakePlayers(); }\n    return lgRender();",
    ['hand over refused: the commissioner is NOT removed']],
  ['U18', 'the first league is handed over before the second is asked about', "if(t.i<t.leagues.length-1){ t.i++; return lgTakePlayers(); }", "if(t.i<t.leagues.length-1){ await PS.leagueHandOver(t.leagues[t.i].id,p.uid); t.i++; return lgTakePlayers(); }",
    ['two leagues: then the second, and still nothing has been sent']],
  ['U20', 'Keep in the takeover confirms instead', "if(act==='keep'){ if(LG.busy)return; LG.sure=null; LG.take=null; return lgRender(); }", "if(act==='keep'){ if(LG.take&&LG.take.sel!=null)return lgTakeGo(); LG.sure=null; LG.take=null; return lgRender(); }",
    ['takeover: Keep closes it, sends nothing and changes nothing']],
  ['U21', 'last time\'s pick is remembered', "t.loading=true; t.sel=null; t.q=''; t.players=[]; lgRender();", "t.loading=true; t.q=''; t.players=[]; lgRender();",
    ['two leagues: nobody is picked yet for the second']],
  ['U22', 'the owner is listed twice', "return t.players.filter(p=>!(t.mode==='remove'&&LG.me&&p.uid===LG.me.uid));", "return t.players;",
    ['the owner is not listed a second time under his own name']],
  ['U23', 'a league name goes into the page as markup', "const head=`<b>Who takes over ${esc(lg.name||'this league')}?</b>`", "const head=`<b>Who takes over ${lg.name||'this league'}?</b>`",
    ['hostile text: a league name, an email and a player name are shown as text, never run']],
  ['U24', 'a player name goes into the page as markup', "<span class=\"lg-dot\"></span><span class=\"lg-who\"><b>${esc(name)}</b>", "<span class=\"lg-dot\"></span><span class=\"lg-who\"><b>${name}</b>",
    ['hostile text: a league name, an email and a player name are shown as text, never run']],
  ['U25', 'an email goes into the page as markup', "<div class=\"lg-who\"><b>${esc(c.email)}</b><span>${esc(lgSub(c))}</span>\n", "<div class=\"lg-who\"><b>${c.email}</b><span>${esc(lgSub(c))}</span>\n",
    ['hostile text: the confirmation line is text as well']],
  ['U26', 'the invite link carries no code', "const lgLink=code=>location.origin+'/?join='+encodeURIComponent(code);", "const lgLink=code=>location.origin+'/';",
    ['made: the invite link is this site with the new code', 'your leagues: Copy link copies that league\'s link']],
  ['U27', 'creating a league opens it without being asked', "LG.made={name:String(d.name||name),code:String(d.code),poolId:String(d.poolId)};", "LG.made={name:String(d.name||name),code:String(d.code),poolId:String(d.poolId)}; PS.leagueOpen(LG.made.poolId);",
    ['made: creating does not open the league by itself']],
  ['U28', 'Open this league does not reload', "  try{ sessionStorage.setItem('ps_go','settings'); localStorage.setItem(SUB_KEY,'league'); }catch(e){}\n  location.reload();", "  try{ sessionStorage.setItem('ps_go','settings'); localStorage.setItem(SUB_KEY,'league'); }catch(e){}\n  SW_BUSY=false;",
    ['open this league: the app reloads into it']],
  ['U29', 'Open is offered for a league the owner only holds', "${l.lmember===true&&!isHere?`<button", "${!isHere?`<button",
    ['you, for now: no Switch button for a league the owner does not play in']],
  ['U30', 'the name box stays at the league limit', "  }else if(runs>=lim){", "  }else if(false){",
    ['at three leagues: no name box, and it says why']],
  ['U31', 'Share shows on a phone that cannot share', "const canShare=typeof navigator.share==='function';", "const canShare=true;",
    ['no Share button on a phone that cannot share']],
  ['U32', 'a failed copy says it copied', "toast('Could not copy. Press and hold the link to copy it.','fail');", "toast('Link copied','ok');",
    ['copy refused by the phone: says how to copy it by hand']],
  ['U33', 'the hand over from Your leagues offers "You, for now"', "const self=rm&&LG.me&&t.who.uid!==LG.me.uid;", "const self=true;",
    ['hand over: "You, for now" is not offered again']],
  ['U34', 'an empty email is sent to the desk', "if(!email){ LG.note={ok:false,text:'Type an email address first.'}; return lgRender(); }", "",
    ['make: an empty box is caught here, and the desk is not asked']],
  /* A second tap is stopped twice over: the button is disabled while the
     answer is out, and the handler also refuses while busy. Taking away
     either one alone changes nothing a person could see, so only the
     visible half (the held button) is broken here. The same is true of a
     double tap on the confirming button, which is why no break names it. */
  ['U35', 'the button is not held while the answer is out', "<button type=\"button\" class=\"lg-go\" data-act=\"make\"${dis}>Add</button>", "<button type=\"button\" class=\"lg-go\" data-act=\"make\">Add</button>",
    ['slow desk: the button is held while the answer is out, and a second tap sends nothing']],
  ['U36', 'the text boxes are small enough to make an iPhone zoom', "font-family:inherit;font-size:16px;min-height:44px;-webkit-appearance:none;appearance:none}\n.lg-in::placeholder", "font-family:inherit;font-size:14px;min-height:44px;-webkit-appearance:none;appearance:none}\n.lg-in::placeholder",
    ['the text boxes are 16px so an iPhone does not zoom the page']],
  /* v1.67.0 the Owner and manage rows carry their own wrap rules now. */
  ['U37', 'long emails are not allowed to wrap', ".ow-card .lg-who b{white-space:normal;overflow-wrap:anywhere}", ".ow-card .lg-who b{white-space:nowrap;overflow:hidden}",
    ['very long names and emails wrap, never cut off, at 320px']],
  ['U74', 'long league names are cut off', ".yl-card .lg-who b{white-space:normal;overflow-wrap:anywhere}", ".yl-card .lg-who b{}",
    ['very long names and emails wrap, never cut off, at 320px']],
  ['U38', 'a failed removal still says removed', "    if(at<t.leagues.length){ t.i=at; t.chosen.length=at; return lgTakePlayers(); }\n    return lgRender();\n  }", "    if(at<t.leagues.length){ t.i=at; t.chosen.length=at; return lgTakePlayers(); }\n  }",
    ['removal fails: it does not say they were removed']],
];

function serve(file) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, PORT: String(PORT), ...(file ? { APP_FILE: file } : {}) }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', d => { if (String(d).includes('ready')) resolve(p); });
    p.on('exit', c => reject(new Error('app-serve stopped, code ' + c + '. Is port ' + PORT + ' already in use?')));
  });
}
const stop = p => new Promise(r => { p.removeAllListeners('exit'); p.on('exit', r); p.kill(); });

let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  console.log('1. The Owner section, "Who takes over?" and "Start a league", at 390px');
  let srv = await serve(null);
  const base = await suite(BASE);
  await stop(srv);
  for (const [name, good] of Object.entries(base.out)) say(good, name, base.notes[name] || '');
  if (!process.env.NOMUT && !fail) {
    console.log('\n2. index.html broken on purpose: the named checks must go red');
    const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
    const named = new Set();
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      expect.forEach(x => named.add(x));
      if (only && !only.includes(id)) continue;
      const unknown = expect.filter(x => !(x in base.out));
      if (unknown.length) { say(false, `${id} ${what}`, 'names a check that does not exist: ' + unknown.join(' | ')); continue; }
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, SRC.replace(find, replace));
      srv = await serve(f);
      const res = (await suite(BASE)).out;
      await stop(srv);
      /* Caught means the named check was reached AND went red. One that
         was never reached, because the break stopped its block first, has
         shown nothing and does not count. */
      const missed = expect.filter(x => res[x] !== false).map(x => x + (x in res ? '' : ' (not reached)'));
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
    const unnamed = Object.keys(base.out).filter(n => !named.has(n));
    console.log(`\nChecks no break above names (${unnamed.length} of ${Object.keys(base.out).length}). They state what works, and nothing here has shown they can fail:`);
    unnamed.forEach(n => console.log('  - ' + n));
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} await browser.close(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
