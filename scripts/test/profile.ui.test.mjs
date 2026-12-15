/* v1.64.0 THE SLIM PROFILE (Lee's round 17).

   The player card (cream, slanted, the Picks cards' red rank circle), the
   Preferences and Help rows, and the sheets they open: Reminders, Time
   zone, How to play with its answers, Edit profile.

     node scripts/test/profile.ui.test.mjs      (NOMUT=1 skips part 2, ONLY=P6,P7 runs just those breaks)

   Starts its own app-serve on port 8085. Part 2 breaks index.html on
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-profile-'));
const PORT = 8085, BASE = 'http://127.0.0.1:' + PORT;
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString() };
const player = (o = {}) => ({ ...MID, pool: { name: 'Old Crew', ownerUid: 'u_7', joinCode: 'OLD234' }, ...o });

const browser = await chromium.launch();
async function open(plan, email = 'lee@example.com', w = 390) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 844 } });
  const page = await ctx.newPage(); page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  if (email) await page.addInitScript(m => { localStorage.setItem('ps_email', m); }, email);
  await page.request.post(BASE + '/__plan', { data: plan });
  await page.goto(BASE + '/'); await page.waitForTimeout(1400);
  await page.click('.tab[data-tab="settings"]'); await page.waitForTimeout(300);
  await page.click('#subSeg [data-sub="profile"]'); await page.waitForTimeout(300);
  const T = s => page.evaluate(x => { const e = document.querySelector(x); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, s);
  const vis = s => page.evaluate(x => { const e = document.querySelector(x); if (!e) return false; const r = e.getBoundingClientRect(); return r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none'; }, s);
  const onIds = () => page.evaluate(() => [...document.querySelectorAll('.psheet.on')].map(x => x.id));
  return { ctx, page, errs, T, vis, onIds };
}

async function suite() {
  const out = {}, notes = {};
  const ok = (n, c, x = '') => { out[n] = !!c; if (!c) notes[n] = String(x).slice(0, 240); };
  const guard = async fn => { try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + String(e.message).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  await guard(async () => {
    const s = await open(player());
    const card = await s.T('#pcard');
    /* v1.82.0 the player pass: the ticket, with the seat on its edge */
    ok('the player pass shows the seat and season, the picture, the name, the league and the email', /^SEAT \d+ · 2026$/.test(await s.T('#pcard .gk-admit') || '') && !!(await s.page.$('#pcard .pp-av')) && (await s.T('#pcard .pp-nm')) === 'Lee' && /^OLD CREW$/i.test(await s.T('#pcard .pp-lg') || '') && (await s.T('#pcard .pp-ml')) === 'lee@example.com', card);
    ok('the stub has the place, "of" the head count, and Edit', await s.page.evaluate(() => { const z = document.querySelector('#pcard .pp-place'); return !!z && /^PLACE \d+ OF \d+$/.test(z.innerText.replace(/\s+/g, ' ').trim()) && /^EDIT$/i.test(document.querySelector('#pcard [data-ps="edit"]').innerText.trim()); }));
    ok('and three figures: season points, weeks won, points this week', /SEASON POINTS/i.test(card) && /WEEKS WON/i.test(card) && /THIS WEEK POINTS/i.test(card), card);
    const f = await s.page.evaluate(() => { const b = [...document.querySelectorAll('#pcard .pp-st .gk-v')].map(x => +x.textContent); return b; });
    ok('the season points are the same figure Standings shows', await (async () => {
      await s.page.click('.tab[data-tab="standings"]'); await s.page.waitForTimeout(300);
      await s.page.click('#standTabs [data-stand="season"]').catch(() => {}); await s.page.waitForTimeout(300);
      const t = await s.page.evaluate(() => { const r = document.querySelector('#v-standings .row.me'); return r ? r.innerText.replace(/\s+/g, ' ') : ''; });
      await s.page.click('.tab[data-tab="settings"]'); await s.page.waitForTimeout(250);
      return new RegExp('\\b' + f[0] + ' PTS').test(t);
    })(), JSON.stringify(f));
    ok('the pass is slanted like the week chips', await s.page.evaluate(() => /matrix\(1, 0, -0\.2/.test(getComputedStyle(document.querySelector('#pcard .gk')).transform)));
    const rows = await s.page.$$eval('#pfOpt .sl-row:not(.hide)', r => r.map(x => x.innerText.replace(/\s+/g, ' ').trim()));
    ok('rows: Reminders, Time zone, Rivals, How to play, Show the welcome screens again, Report, Privacy and terms, Leave, Delete my account, Sign out (Past seasons only with an archive)', rows.length === 10 && /^Reminders (On|Off)$/.test(rows[0]) && /^Time zone Automatic$/.test(rows[1]) && /^Rivals \d$/.test(rows[2]) && rows[3] === 'How to play' && rows[4] === 'Show the welcome screens again' && rows[5] === 'Report a problem or a name' && rows[6] === 'Privacy and terms' && /^Leave \S.*$/.test(rows[7]) && rows[8] === 'Delete my account' && rows[9] === 'Sign out', JSON.stringify(rows));
    ok('with no archive there is no Past seasons row', !(await s.vis('#pfArchRow')));
    ok('Show the welcome screens again opens the walkthrough', await (async () => { await s.page.click('#obReplay'); await s.page.waitForTimeout(500); const on = await s.page.evaluate(() => { const ob = document.getElementById('ob'); return !!ob && !ob.classList.contains('hide'); }); await s.page.evaluate(() => { document.getElementById('ob').classList.add('hide'); }); return on; })());
    // Reminders
    await s.page.click('#pfOpt [data-ps="rem"]'); await s.page.waitForTimeout(350);
    ok('Reminders opens a sheet with the alert switches', JSON.stringify(await s.onIds()) === '["psRem"]' && (await s.page.locator('#psRem #prefs [data-pref]').count()) === 5);
    ok('its Done pill sits top right, 58 by 26 inside a thumb-sized button, and the switches are the same size', await s.page.evaluate(() => {
      const btn = document.querySelector('#psRem .ps-done'), d = btn.getBoundingClientRect(), pill = getComputedStyle(btn, '::before'), sh = document.getElementById('psRem').getBoundingClientRect(), w = document.querySelector('#psRem .sw').getBoundingClientRect();
      return pill.width === '58px' && pill.height === '26px' && d.height >= 36 && Math.round(w.width) === 58 && Math.round(w.height) === 26 && sh.right - d.right < 24 && d.top - sh.top < 24; }));
    await s.page.click('#psRem .ps-done'); await s.page.waitForTimeout(350);
    ok('Done closes it', JSON.stringify(await s.onIds()) === '[]');
    // Time zone
    await s.page.click('#pfOpt [data-ps="tz"]'); await s.page.waitForTimeout(350);
    await s.page.selectOption('#tzsel', 'America/Chicago').catch(async () => { const v = await s.page.$$eval('#tzsel option', o => o.map(x => x.value).find(v => v !== 'auto')); await s.page.selectOption('#tzsel', v); });
    await s.page.keyboard.press('Escape'); await s.page.waitForTimeout(350);
    ok('Time zone: a choice is shown on the row, and Escape closes the sheet', !/Automatic/.test(await s.T('#pfOpt [data-ps="tz"]')) && JSON.stringify(await s.onIds()) === '[]', await s.T('#pfOpt [data-ps="tz"]'));
    // How to play and an answer
    await s.page.click('#pfOpt [data-ps="how"]'); await s.page.waitForTimeout(350);
    const steps = await s.page.$$eval('#psSteps .sl-row b', b => b.map(x => x.textContent));
    ok('How to play lists the five steps', steps.join('|') === 'Pick a winner|Rank it 1 to 16|Beat the kickoff|Call the tiebreaker|Watch the Grid', steps.join('|'));
    const faq = await s.page.$$eval('#psFaq .sl-row b', b => b.map(x => x.textContent));
    ok('then the questions, under "Helpful frequently asked questions"', faq[0] === 'What each confidence rank pays' && faq.includes('The spread') && faq.includes('Weekly ties') && /Helpful frequently asked questions/.test(await s.T('#psHow')), faq.join('|'));
    await s.page.click('#psFaq [data-psa="7"]'); await s.page.waitForTimeout(350);   // v1.77.0 Signing in moved down one
    ok('an answer opens on top', JSON.stringify(await s.onIds()) === '["psHow","psAns"]' && /No password to forget\./.test(await s.T('#psAns')), JSON.stringify(await s.onIds()));
    await s.page.click('#psAns .ps-done'); await s.page.waitForTimeout(350);
    ok('Done on an answer steps back to the list, not all the way out', JSON.stringify(await s.onIds()) === '["psHow"]', JSON.stringify(await s.onIds()));
    await s.page.click('#psScrim', { position: { x: 20, y: 20 } }); await s.page.waitForTimeout(350);
    ok('tapping outside closes it', JSON.stringify(await s.onIds()) === '[]', JSON.stringify(await s.onIds()));
    // Rivals
    await s.page.click('#pfOpt [data-ps="riv"]'); await s.page.waitForTimeout(500);
    /* v1.77.0 Lee: Your rivals opens in place, on top of Profile. */
    ok('Rivals opens Your rivals in place, without leaving Profile', await s.page.evaluate(() => document.querySelector('.tab.on') && document.querySelector('.tab.on').dataset.tab === 'settings') && await s.vis('#infoSheet'));
    ok('no page errors', s.errs.length === 0, s.errs.join(' | '));
  });
  await guard(async () => {
    const s = await open(player());
    await s.page.click('#pcard [data-ps="edit"]'); await s.page.waitForTimeout(350);
    ok('Edit profile opens with the name filled in and the email read-only', await s.page.inputValue('#psName') === 'Lee' && await s.page.inputValue('#psMail') === 'lee@example.com' && await s.page.$eval('#psMail', e => e.readOnly));
    await s.page.fill('#psName', '   '); await s.page.click('#psSave'); await s.page.waitForTimeout(250);
    ok('an empty name is refused, saying why, and nothing is written', /1 to 20 characters/.test(await s.T('#psEditNote')) && !(await s.page.evaluate(() => window.__nameWrites || window.__ps.log.includes('setMyName'))));
    await s.page.fill('#psName', '  Leroy  Jenkins '); await s.page.click('#psSave'); await s.page.waitForTimeout(700);
    ok('a new name is saved tidied, and the sheet closes', JSON.stringify(await s.page.evaluate(() => window.__nameWrites)) === '["Leroy Jenkins"]' && JSON.stringify(await s.onIds()) === '[]');
    ok('the card shows it straight away', /Leroy Jenkins/.test(await s.T('#pcard')), await s.T('#pcard'));
    /* v1.79.0 one name per league */
    await s.page.click('#pcard [data-ps="edit"]'); await s.page.waitForTimeout(300);
    await s.page.fill('#psName', 'uncle ray.'); await s.page.click('#psSave'); await s.page.waitForTimeout(400);
    ok('a name another player here has is refused, naming them and the league', /There's already a Uncle Ray in Old Crew\. Add your last initial\./.test(await s.T('#psEditNote')) && JSON.stringify(await s.page.evaluate(() => window.__nameWrites)) === '["Leroy Jenkins"]', await s.T('#psEditNote'));
    await s.page.keyboard.press('Escape'); await s.page.waitForTimeout(300);
    await s.page.click('#pcard [data-ps="edit"]'); await s.page.waitForTimeout(300);
    await s.page.fill('#psName', '<i>x</i><img src=x>'); await s.page.click('#psSave'); await s.page.waitForTimeout(700);
    ok('a name is shown as text, never run as markup', await s.page.evaluate(() => (window.__nameWrites || []).includes('<i>x</i><img src=x>') && !document.querySelector('#pcard .pp-nm img, #pcard .pp-nm i') && document.querySelector('#pcard .pp-nm .u').textContent === '<i>x</i><img src=x>'));
    await s.page.click('#pcard [data-ps="edit"]'); await s.page.waitForTimeout(300);
    await s.page.fill('#psName', 'Shit Head'); await s.page.click('#psSave'); await s.page.waitForTimeout(500);
    ok('a name the word filter refuses says so and keeps the sheet open', /Please choose a different name/.test(await s.T('#psEditNote')) && JSON.stringify(await s.onIds()) === '["psEdit"]');
    await s.page.keyboard.press('Escape'); await s.page.waitForTimeout(300);
    ok('no page errors (edit)', s.errs.length === 0, s.errs.join(' | '));
  });
  await guard(async () => {
    /* the reviewer's finds: a name over 20 from the desk, the keyboard, a tab change */
    const s = await open(player({ members: ['Alexander Hamilton Junior', 'Monse', 'Dad', 'Uncle Ray', 'Coach K', 'Sam', 'Priya', 'Marcus'] }));
    await s.page.click('#pcard [data-ps="edit"]'); await s.page.waitForTimeout(300);
    const nm = await s.page.inputValue('#psName');
    await s.page.click('#psSave'); await s.page.waitForTimeout(400);
    ok('an unchanged name longer than 20 just closes, no error', nm === 'Alexander Hamilton Junior' && JSON.stringify(await s.onIds()) === '[]' && !(await s.page.evaluate(() => window.__nameWrites)), nm);
    await s.page.focus('#pfOpt [data-ps="rem"]'); await s.page.keyboard.press('Enter'); await s.page.waitForTimeout(300);
    await s.page.evaluate(() => document.querySelector('#pfOpt [data-ps="rem"]').click()); await s.page.waitForTimeout(200);
    ok('while a sheet is open the page behind it cannot be reached', await s.page.evaluate(() => document.getElementById('settingsBox').inert && document.querySelector('.gdock').inert));
    await s.page.click('#psRem .ps-done'); await s.page.waitForTimeout(300);
    ok('opening a sheet that is already open does not stack it twice (one Done clears it)', JSON.stringify(await s.onIds()) === '[]' && await s.page.evaluate(() => !document.getElementById('psScrim').classList.contains('on')));
    ok('closing hands the focus back to the row that opened it, and the page wakes', await s.page.evaluate(() => document.activeElement === document.querySelector('#pfOpt [data-ps="rem"]') && !document.getElementById('settingsBox').inert && !document.querySelector('.gdock').inert));
    await s.page.click('#pfOpt [data-ps="how"]'); await s.page.waitForTimeout(300);
    await s.page.evaluate(() => document.querySelector('.tab[data-tab="picks"]').click()); await s.page.waitForTimeout(300);
    const pk = await s.page.evaluate(() => !document.querySelector('.gdock').inert);
    await s.page.evaluate(() => document.querySelector('.tab[data-tab="settings"]').click()); await s.page.waitForTimeout(300);
    ok('changing tab closes the sheets, they do not come back', pk && JSON.stringify(await s.onIds()) === '[]' && await s.page.evaluate(() => !document.getElementById('psScrim').classList.contains('on')));
    const card = await s.page.$$eval('#pcard .pp-st .gk-v', b => b.map(x => +x.textContent));
    await s.page.evaluate(() => document.querySelector('.tab[data-tab="standings"]').click()); await s.page.waitForTimeout(300);
    await s.page.click('#standTabs [data-stand="season"]'); await s.page.waitForTimeout(300);
    const seasonRow = await s.page.evaluate(() => { const r = document.querySelector('#v-standings .row.me'); return r ? r.innerText.replace(/\s+/g, ' ') : ''; });
    await s.page.click('#standTabs [data-stand="week"]'); await s.page.waitForTimeout(300);
    const weekRow = await s.page.evaluate(() => { const r = document.querySelector('#v-standings .row.me'); return r ? r.innerText.replace(/\s+/g, ' ') : ''; });
    const firsts = +((seasonRow.match(/(\d+) first/) || [0, 0])[1]);
    ok('the week wins on the card are the ones Standings counts', card[1] === firsts, JSON.stringify({ card, seasonRow }));
    await s.page.evaluate(() => document.querySelector('.tab[data-tab="settings"]').click()); await s.page.waitForTimeout(300);
    await s.page.evaluate(() => { document.querySelectorAll('#prefs [data-pref]').forEach(x => x.classList.remove('on')); });
    await s.page.waitForTimeout(200);
    ok('Reminders reads Off when every switch is off', (await s.T('#pfRemV')) === 'Off', await s.T('#pfRemV'));
  });
  await guard(async () => {
    /* a live week: Sunday final, Monday night still to come */
    const s = await open(player({ startISO: new Date(Date.now() - 39.2 * 864e5).toISOString() }));
    const card = await s.page.$$eval('#pcard .pp-st .gk-v', b => b.map(x => +x.textContent));
    await s.page.evaluate(() => document.querySelector('.tab[data-tab="standings"]').click()); await s.page.waitForTimeout(300);
    await s.page.click('#standTabs [data-stand="week"]'); await s.page.waitForTimeout(300);
    const weekRow = await s.page.evaluate(() => { const r = document.querySelector('#v-standings .row.me'); return r ? r.innerText.replace(/\s+/g, ' ') : ''; });
    const wpts = +((weekRow.match(/(\d+) PTS/) || [0, -1])[1]);
    ok('the points this week are the ones Standings shows for the week', wpts > 0 && card[2] === wpts, JSON.stringify({ card, weekRow }));
  });
  await guard(async () => {
    const s = await open(player({ failName: 1 }));
    await s.page.click('#pcard [data-ps="edit"]'); await s.page.waitForTimeout(300);
    await s.page.fill('#psName', 'Leroy'); await s.page.click('#psSave'); await s.page.waitForTimeout(600);
    ok('a refused save says so, keeps the sheet open, and the card keeps the old name', /did not go through/.test(await s.T('#psEditNote')) && JSON.stringify(await s.onIds()) === '["psEdit"]' && /\bLee\b/.test(await s.T('#pcard')) && await s.page.isEnabled('#psSave'));
  });
  await guard(async () => {
    const s = await open(player(), '');
    ok('with no email kept on this phone, the card and Edit profile leave it out', !/@/.test(await s.T('#pcard')) && (await (async () => { await s.page.click('#pcard [data-ps="edit"]'); await s.page.waitForTimeout(300); return !(await s.vis('#psMailBox')); })()));
  });
  await guard(async () => {
    const s = await open(player(), 'a.very.long.address.for.testing@example-domain.com', 320);
    ok('at 320px nothing on the card or rows spills sideways', await s.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  });
  return { out, notes };
}

function serve(file) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, PORT: String(PORT), ...(file ? { APP_FILE: file } : {}) }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', d => { if (String(d).includes('ready')) resolve(p); });
    p.on('exit', c => reject(new Error('app-serve stopped, code ' + c)));
  });
}
const stop = p => new Promise(r => { p.removeAllListeners('exit'); p.on('exit', r); p.kill(); });

const MUTATIONS = [
  ['PF30', 'a rename takes a name already here', "  if(clash){ nt.innerHTML=", "  if(0){ nt.innerHTML=", ['a name another player here has is refused, naming them and the league']],
  ['P1', 'the card is never drawn', "  card.classList.toggle('hide',!on);\n  if(on){", "  card.classList.toggle('hide',true);\n  if(0){", ['the player pass shows the seat and season, the picture, the name, the league and the email']],
  ['P2', 'the season points miss a week', "  const tot=p=>{ let s=0; for(const w in WEEKS){", "  const tot=p=>{ let s=0; for(const w in WEEKS){ if(+w===1)continue;", ['the season points are the same figure Standings shows']],
  ['P3', 'the place drops the "of"', "gkT('gk-l','OF '+f.of)", "gkT('gk-l',f.of)", ['the stub has the place, "of" the head count, and Edit']],
  ['P4', 'Done on an answer closes everything', "  if(e.target.closest&&e.target.closest('.psheet .ps-done')){ if(psHeld())return; if(ppSaveOnClose())return; psClose(); return; }", "  if(e.target.closest&&e.target.closest('.psheet .ps-done')){ if(psHeld())return; if(ppSaveOnClose())return; psClose(); psClose(); return; }", ['Done on an answer steps back to the list, not all the way out']],
  ['P5', 'Escape does nothing', "document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&PS_STACK.length){ e.preventDefault(); if(psHeld())return; psClose(); } });", "", ['Time zone: a choice is shown on the row, and Escape closes the sheet']],
  ['P6', 'an empty name is sent', "  if(!v||v.length>20){ nt.innerHTML=", "  if(0){ nt.innerHTML=", ['an empty name is refused, saying why, and nothing is written']],
  ['P7', 'the new name is not shown', "    if(ME)NAMES[ME]=saved;\n", "", ['the card shows it straight away']],
  ['P8', 'names go in as markup', '<span class="u">${esc(nm)}</span></div>', '<span class="u">${nm}</span></div>', ['a name is shown as text, never run as markup']],
  ['P9', 'a refused save closes anyway', "    b.disabled=false; b.textContent='Save';\n    const why=", "    psClose(); b.disabled=false; b.textContent='Save';\n    const why=", ['a refused save says so, keeps the sheet open, and the card keeps the old name']],
  ['P10', 'the switches stay small', ".sw{flex:0 0 58px;width:58px;height:26px;border-radius:99px}", ".sw{}", ['its Done pill sits top right, 58 by 26 inside a thumb-sized button, and the switches are the same size']],
  ['P11', 'the email shows with none kept', "if(mb)mb.classList.toggle('hide',!mail);", "if(mb)mb.classList.toggle('hide',false);", ['with no email kept on this phone, the card and Edit profile leave it out']],
  ['P12', 'Rivals goes nowhere', "    else if(k==='riv'){", "    else if(0){", ['Rivals opens Your rivals in place, without leaving Profile']],
  ['P13', 'an unchanged long name is refused', "  const named=v!==(PP.name0||'')&&v!==(NAMES[ME]||'');", "  const named=true;", ['an unchanged name longer than 20 just closes, no error']],
  ['P14', 'a sheet can stack twice', "if(!sh||PS_STACK.includes(id))return;", "if(!sh)return;", ['opening a sheet that is already open does not stack it twice (one Done clears it)']],
  ['P15', 'the page behind stays live', "el.inert=on;", "el.inert=false;", ['while a sheet is open the page behind it cannot be reached']],
  ['P16', 'the focus is not handed back', "if(back&&back.focus&&document.contains(back))back.focus({preventScroll:true});", "", ['closing hands the focus back to the row that opened it, and the page wakes']],
  ['P17', 'sheets survive a tab change', "  try{ psCloseAll(); }catch(_){}\n", "", ['changing tab closes the sheets, they do not come back']],
  ['P18', 'week wins from the lagging field', "let wins=0; try{ wins=+((DEMO?{}:seasonHonours().win)[ME]||0); }catch(_){}", "let wins=+((STANDINGS[ME]||{}).weekWins||0)+1;", ['the week wins on the card are the ones Standings counts']],
  ['P19', 'points this week from last week', "wk=weekSum(ME,state.week).pts;", "wk=weekSum(ME,state.week-1).pts;", ['the points this week are the ones Standings shows for the week']],
  ['P20', 'Reminders ignores the switches', "||(sws.length>0&&!sws.some(x=>x.classList.contains('on')))", "", ['Reminders reads Off when every switch is off']],
  ['P21', 'a hidden row still shows', ".sl-row.hide{display:none}", ".sl-row.hide{}", ['with no archive there is no Past seasons row']],
  ['P22', 'the welcome row does nothing', "$('#obReplay').addEventListener('click',()=>replayOnboarding(false));", "", ['Show the welcome screens again opens the walkthrough']],
];

let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  console.log('1. The slim Profile, as built');
  let srv = await serve(null);
  const base = await suite();
  for (const [n, v] of Object.entries(base.out)) say(v, n, base.notes[n]);
  if (base.notes.__stopped) say(false, 'a block stopped early', base.notes.__stopped);
  await stop(srv);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, rep, checks] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      if (SRC.split(find).length !== 2) { say(false, `${id} ${what}: find string must match exactly once`); continue; }
      const f = path.join(TMP, 'index.html'); fs.writeFileSync(f, SRC.replace(find, rep));
      srv = await serve(f); const r = await suite(); await stop(srv);
      const missed = checks.filter(c => r.out[c] !== false);
      say(!missed.length, `${id} ${what}: caught`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} finally { await browser.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
