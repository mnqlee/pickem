/* THE LEAGUE TAB (v1.55.0): the fourth tab renamed from Settings, its
   sub tabs (League, Profile, Help, Owner), the league strip on every tab,
   a player's league card, and "Leagues you manage" with Switch to this league
   and Hand over league. The real index.html at phone size, against the
   stand-in desk in app-serve.mjs.

     node scripts/test/leaguetab.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8095. Part 2 breaks index.html on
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-lgtab-'));
const U = n => 'u_' + String(n).padStart(24, '0');
const J = JSON.stringify;
const ME = 'u_0';                      // app-serve signs in as u_0
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString() };
const prog = { games: 14, open: 14, tbOpen: true, players: [{ uid: ME, name: 'Lee', picked: 0, openLeft: 14, tb: false }] };

/* Lee: the owner, a commissioner, running Old Crew (open on this phone)
   and Joes Crew, playing in both. */
const lee = (o = {}) => ({ ...MID, pool: { ownerUid: ME, name: 'Old Crew' }, league: { owner: true, commissioner: true, uid: ME,
  coms: [{ uid: U(9), email: 'kim@example.com' }],
  pools: [{ id: 'p_test', name: 'Old Crew', code: 'OLD234', ownerUid: ME, members: [{ uid: ME, name: 'Lee' }] },
          { id: 'P9', name: 'Joes Crew', code: 'JOE234', ownerUid: ME, members: [{ uid: ME, name: 'Lee' }, { uid: U(5), name: 'Joe' }] }],
  progress: prog, ...o } });
const player = (o = {}) => ({ ...MID, pool: { name: 'Old Crew', ownerUid: U(7) }, ...o });

const browser = await chromium.launch();
async function open(base, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.w || 390, height: 844 } });
  if (o.sub) await ctx.addInitScript(s => { try { localStorage.setItem('ps_sub', s); } catch (e) {} }, o.sub);
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(base + '/__plan', { data: plan });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);
  const T = sel => page.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
  const vis = sel => page.evaluate(s => { const e = document.querySelector(s); if (!e) return false;
    const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);   // v1.68.0 a closed sheet is not on screen
  const league = async () => { await page.click('.tab[data-tab="settings"]'); await page.waitForTimeout(700); };
  const sub = async n => { await page.click(`#subSeg [data-sub="${n}"]`); await page.waitForTimeout(250); };
  return { ctx, page, errs, T, vis, league, sub };
}

async function suite(base) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 300); };
  const block = async fn => { try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  await block(async () => { // 1. the tab and the strip
    const a = await open(base, lee());
    ok('1 the fourth tab reads League', (await a.page.textContent('.tab[data-tab="settings"]')).trim() === 'League', await a.page.textContent('.tab[data-tab="settings"]'));
    /* v1.86.5 (Fable's B3) the count left the strip; the spoken label keeps it */
    ok('1 the strip names the league on the Picks tab', await a.vis('#lgStrip') && /^Old Crew Commish$/i.test(await a.T('#lgStrip'))
      && /^Old Crew, \d+ players?, you run this league\. Open the League tab\.$/.test(await a.page.getAttribute('#lgStrip', 'aria-label')), await a.T('#lgStrip'));
    /* v1.74.0 it sits under PICK'EM, the name in its own white box, the count and arrow outside it */
    /* v1.75.0 the tab row moved to the glass bar at the bottom, so the strip now sits above the week numbers */
    ok('1 v1.74.0 it sits under PICK\'EM, above the week numbers', await a.page.evaluate(() => { const s = document.querySelector('#lgStrip b').getBoundingClientRect(),
      b = document.querySelector('.brand .b2').getBoundingClientRect(), t = document.querySelector('#weeks').getBoundingClientRect(); return s.top >= b.bottom - 1 && s.bottom <= t.top; }));
    ok('1 v1.86.5 the name sits dead center on its own row', await a.page.evaluate(() => { const s = document.getElementById('lgStrip').getBoundingClientRect(), b = document.querySelector('#lgStrip b').getBoundingClientRect();
      return Math.abs((b.left + b.right) / 2 - (s.left + s.right) / 2) <= 1 && !document.getElementById('lgStrip').classList.contains('fit'); }));
    ok('1 v1.74.0 only the name is boxed; the count and the arrow are outside the box', await a.page.evaluate(() => { const st = document.getElementById('lgStrip'), b = st.querySelector('b'), cs = getComputedStyle(b);
      return b.textContent === 'Old Crew' && parseFloat(cs.borderTopWidth) >= 1 && getComputedStyle(st).borderTopWidth === '0px' && !!st.querySelector('svg.chev') && !b.querySelector('svg') && !/players?/.test(st.innerText); }));
    for (const t of ['grid', 'standings']) { await a.page.click(`.tab[data-tab="${t}"]`); await a.page.waitForTimeout(200); }
    ok('1 and stays on every tab', await a.vis('#lgStrip'));
    await a.page.click('#lgStrip'); await a.page.waitForTimeout(700);
    ok('1 tapping the strip opens the League tab on its League section', await a.page.evaluate(() => document.querySelector('.tab[data-tab="settings"]').getAttribute('aria-selected') === 'true')
      && (await a.page.evaluate(() => document.getElementById('settingsBox').dataset.sub)) === 'league');
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 1b. Fable's review of B3, items 4 and 7: the header's hidden words, and the longest name on the smallest phone
    const a = await open(base, lee());
    const hid = await a.page.evaluate(() => [...document.querySelectorAll('.b1, .wklab')].map(e => ({ t: e.textContent.trim(), h: e.getBoundingClientRect().height })));
    ok('1b "Weekly NFL" and "NFL Week" are gone from the header', hid.length >= 2 && hid.every(x => x.h === 0), JSON.stringify(hid));
    const L = "Joe's Crew Family Football League";
    const pl = lee(); pl.pool = { ...pl.pool, name: L }; pl.league.pools[0].name = L;
    const b = await open(base, pl, { w: 320 });
    const g = await b.page.evaluate(() => { const st = document.getElementById('lgStrip'), n = st.querySelector('b'), r = st.getBoundingClientRect(), nb = n.getBoundingClientRect(), af = st.querySelector('.after').getBoundingClientRect();
      return { fit: st.classList.contains('fit'), name: n.textContent, cut: n.scrollWidth > n.clientWidth, ell: getComputedStyle(n).textOverflow, left: nb.left, right: af.right, rl: r.left, rr: r.right, role: !!st.querySelector('.role'), sw: document.documentElement.scrollWidth - innerWidth }; });
    ok('1b at 320px a 33 letter name and COMMISH sit together, centered, inside the row, ending in "..." at worst', g.fit && g.role && g.left >= g.rl - .5 && g.right <= g.rr + .5 && g.sw <= 0 && (!g.cut || g.ell === 'ellipsis'), JSON.stringify(g));
    ok('1b no page errors', a.errs.length + b.errs.length === 0, a.errs.concat(b.errs).join(' | '));
  });

  await block(async () => { // 2. the sub tabs
    const a = await open(base, lee());
    await a.league();
    /* v1.68.0 the Help tab is gone: How to play, the guide and the rest live on Profile. */
    ok('2 League, Profile and Owner for the owner, no Help', (await a.T('#subSeg')) === 'League Profile Owner', await a.T('#subSeg'));
    /* v1.78.0 one list, "Your leagues", with the leagues someone runs in it */
    ok('2 League opens first: the ticket and Your leagues', await a.vis('#tkOpt .gk') && await a.vis('#myOpt .yl-card') && /^Your leagues/.test(await a.T('#myOpt') || '') && !(await a.vis('#howTo')) && !(await a.vis('#verOpt')));
    await a.sub('profile');
    ok('2 Profile: reminders, time zone, sign out and version, no league tools', await a.vis('#verOpt') && !(await a.vis('#tkOpt')) && !(await a.vis('#myOpt')) && !(await a.vis('#howTo'))
      && /Reminders/.test(await a.T('#pfOpt')) && /Time zone/.test(await a.T('#pfOpt')) && /Sign out/.test(await a.T('#pfOpt')), await a.T('#v-settings'));
    ok('2 Profile has no second list of leagues', !/Leagues you manage|Your leagues/.test(await a.T('#v-settings')), '');
    ok('2 Profile holds How to play, Past seasons (only with an archive) and Show the welcome screens again', /How to play/.test(await a.T('#pfOpt')) && /Show the welcome screens again/.test(await a.T('#pfOpt')) && !(await a.vis('#pfArchRow')), await a.T('#pfOpt'));
    await a.page.click('#pfOpt [data-ps="how"]'); await a.page.waitForTimeout(350);
    ok('2 v1.74.0 How to play has the questions, the walkthrough row last, and no old full guide', /Pick visibility/.test(await a.T('#psFaq')) && !/Kickoff lock/.test(await a.T('#psFaq')) && await a.page.evaluate(() => !document.querySelector('#howTo') && document.querySelector('#psFaq').lastElementChild.id === 'hpReplay'), await a.T('#psFaq'));
    await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(300);
    await a.page.evaluate(() => { try { localStorage.setItem('ps_sub', 'help'); } catch (e) {} });
    await a.sub('owner');
    ok('2 Owner: making commissioners, nothing else', await a.vis('#ownerOpt') && /Add a commissioner/.test(await a.T('#ownerOpt')) && !(await a.vis('#myOpt')) && !(await a.vis('#howTo')));
    const sel = await a.page.evaluate(() => [...document.querySelectorAll('#subSeg [data-sub]')].filter(b => b.getAttribute('aria-selected') === 'true').map(b => b.dataset.sub));
    ok('2 exactly one sub tab is marked selected', J(sel) === J(['owner']), J(sel));
    await a.page.reload({ waitUntil: 'domcontentloaded' }); await a.page.waitForTimeout(1000); await a.league();
    ok('2 the last sub tab used is remembered', (await a.page.evaluate(() => document.getElementById('settingsBox').dataset.sub)) === 'owner');
  });

  await block(async () => { // 3. a player
    const a = await open(base, player());
    await a.league();
    ok('3 a player gets League and Profile, no Owner, no Help', (await a.T('#subSeg')) === 'League Profile', await a.T('#subSeg'));
    await a.page.evaluate(() => { try { localStorage.setItem('ps_sub', 'help'); } catch (e) {} });
    await a.page.reload({ waitUntil: 'domcontentloaded' }); await a.page.waitForTimeout(1000); await a.league();
    ok('3 a phone that remembered the old Help tab opens Profile, where How to play is', (await a.page.evaluate(() => document.getElementById('settingsBox').dataset.sub)) === 'profile');
    await a.sub('league');
    const card = await a.T('#plOpt');
    ok('3 the League section is their league: name, players and week', await a.vis('#plOpt') && /^Old Crew \d+ players? · Week \d+/.test(card || ''), card);
    /* v1.62.0 (Lee): the "locks in, games left" line is cut; Picks says it. */
    ok('3 without the "locks in" line (Picks already says it)', !/locks in|left to pick/.test(card || ''), card);
    ok('3 no ticket and no league tools for a player', !(await a.vis('#tkOpt .gk')) && !(await a.page.$('#myOpt [data-act="more"]')) && !/Commissioner/.test(await a.T('#myOpt') || ''));
    ok('3 the strip has no Commish tag for a player', !/Commish/i.test(await a.T('#lgStrip') || ''), await a.T('#lgStrip'));
    await a.ctx.close();
    const b = await open(base, player(), { sub: 'owner' });
    await b.league();
    ok('3 a remembered Owner tab never opens for someone who is not the owner', (await b.page.evaluate(() => document.getElementById('settingsBox').dataset.sub)) === 'league' && !(await b.vis('#ownerOpt')));
  });

  await block(async () => { // 4. the leagues you run, in Your leagues (v1.78.0)
    const a = await open(base, lee());
    await a.league();
    /* each league's tools open from its row */
    ok('4 the tools are folded until the row is tapped', (await a.page.locator('#myOpt [data-act="copy"]').count()) === 0 && (await a.page.locator('#myOpt [data-act="more"]').count()) === 2);
    for (let i = 0; i < 4; i++) { const m = await a.page.$('#myOpt [data-act="more"][aria-expanded="false"]'); if (!m) break; await m.click(); await a.page.waitForTimeout(150); }
    const t = await a.T('#myOpt');
    ok('4 each one says Commissioner, the open one is marked Viewing', /^Your leagues/.test(t) && /Old Crew Commissioner · \d+ players? Viewing/.test(t) && /Joes Crew Commissioner · \d+ players?/.test(t), t);
    ok('4 the other league offers "Switch to this league", the open one does not', (await a.page.locator('#myOpt [data-act="open"]').count()) === 1
      && (await a.page.getAttribute('#myOpt [data-act="open"]', 'data-id')) === 'P9' && (await a.T('#myOpt [data-act="open"]')) === 'Switch to this league');
    ok('4 every league has Copy invite link and Hand over league', (await a.page.locator('#myOpt [data-act="copy"]').count()) === 2
      && (await a.page.locator('#myOpt [data-act="hand"]').count()) === 2 && /Hand over league/.test(t) && !/\bOpen\b/.test(t), t);
    ok('4 Join with a code and Start a league sit side by side under the list', await a.page.evaluate(() => { const j = document.querySelector('#myOpt .ytile[data-pl="joinopen"]'), s = document.querySelector('#myOpt .ytile[data-pl="startopen"]');
      if (!j || !s) return false; const a = j.getBoundingClientRect(), b = s.getBoundingClientRect(); return Math.abs(a.top - b.top) < 2 && a.right <= b.left; }) && !(await a.vis('#lgName')));
    await a.page.click('#myOpt [data-pl="startopen"]'); await a.page.waitForTimeout(300);
    ok('4 Start a league opens its sheet with the name box', await a.vis('#psStart') && await a.vis('#lgName') && await a.vis('#psStart [data-act="create"]'));
    await a.page.click('#psStart .ps-done'); await a.page.waitForTimeout(300);
    await a.page.click('#myOpt [data-act="open"]'); await a.page.waitForTimeout(1500);
    // The app reloads into the new league, so the stand-in notes it in sessionStorage.
    ok('4 Switch to this league opens that league', (await a.page.evaluate(() => sessionStorage.getItem('__opened'))) === 'P9',
      await a.page.evaluate(() => sessionStorage.getItem('__opened')));
    await a.ctx.close();
    const c = await open(base, { ...MID, league: { commissioner: true, uid: ME, coms: [], pools: [] } });
    await c.league();
    ok('4 a commissioner with no league yet has Start a league in the same place', await c.vis('#myOpt .ytile[data-pl="startopen"]'), await c.T('#myOpt'));
  });

  await block(async () => { // 5. the copy
    const a = await open(base, lee());
    await a.league();
    const all = await a.page.evaluate(() => document.body.innerText);
    ok('5 no em dash on the League tab', !/—/.test(all));
    ok('5 the word Settings is gone from what a person reads', !/\bSettings\b/.test(all), (all.match(/.{30}Settings.{30}/) || [''])[0]);
  });

  await block(async () => { // 6. small phones
    const a = await open(base, lee(), { w: 320 });
    await a.league();
    const over = await a.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok('6 at 320px nothing pushes the page sideways', over <= 0, String(over));
    const fit = await a.page.evaluate(() => [...document.querySelectorAll('#subSeg button:not(.hide)')].every(b => b.scrollWidth <= b.clientWidth + 1));
    ok('6 all four sub tab names fit', fit);
  });
  return { out, notes };
}

const MUTATIONS = [
  ['G1', 'the tab still says Settings', '<span class="glab">League</span>', '<span class="glab">Settings</span>', ['1 the fourth tab reads League']],   // v1.75.0 the label lives in the glass bar
  ['G2', 'no strip', "  const on=!DEMO&&!!(window.PS&&PS.poolId);", "  const on=false;", ['1 the strip names the league on the Picks tab']],
  ['G3', 'everyone is tagged Commish', "${runs?'<span class=\"role\">Commish</span>':''}", "<span class=\"role\">Commish</span>", ['3 the strip has no Commish tag for a player']],
  ['G4', 'the strip goes nowhere', "  subSet('league',true);\n  const t=document.querySelector('.tab[data-tab=\"settings\"]');", "  return;\n  const t=document.querySelector('.tab[data-tab=\"settings\"]');", ['1 tapping the strip opens the League tab on its League section']],
  ['G5', 'sections are not split by sub tab', '#settingsBox[data-sub="league"]  > .opt[data-pane]:not([data-pane="league"]),', '#nothing,', ['2 League opens first: the ticket and Your leagues']],
  ['G6', 'the Owner sub tab is never shown', "    if(b.dataset.sub==='owner')b.classList.toggle('hide',!owner);", '', ['2 League, Profile and Owner for the owner, no Help']],
  ['G7', 'a remembered Owner tab opens for anyone', "if(!['league','profile','owner'].includes(name)||(name==='owner'&&!owner))name='league';", "if(!['league','profile','owner'].includes(name))name='league';", ['3 a remembered Owner tab never opens for someone who is not the owner']],
  ['G8', 'the choice is not remembered', "  if(save){ SUB_LAST=name; try{ localStorage.setItem(SUB_KEY,name); }catch(e){} }", "  if(save){ SUB_LAST=name; }", ['2 the last sub tab used is remembered']],
  ['G9', 'no player card', "  const name=poolName(), on=!DEMO&&!!name&&!tkRunsHere();", "  const name=poolName(), on=false;", ['3 the League section is their league: name, players and week']],
  ['G10', 'the open league offers Switch too', "${l.lmember===true&&!isHere?", "${l.lmember===true?", ['4 the other league offers "Switch to this league", the open one does not']],
  ['G11', 'Hand over without "league"', '${dis}>Hand over league</button></div></div>`;\n    }', '${dis}>Hand over</button></div></div>`;\n    }', ['4 every league has Copy invite link and Hand over league']],
  ['G13', 'the start tile does nothing', "  else if(b.dataset.pl==='startopen')stOpen();", "", ['4 Start a league opens its sheet with the name box']],
  ['G15', 'the chevron opens nothing', "if(LG.opened.has(id))LG.opened.delete(id); else LG.opened.add(id); lgRender();", "lgRender();", ['4 every league has Copy invite link and Hand over league']],
  ['G16', 'the tools are always open', "open=taking||LG.opened.has(l.id);\n      const row=`<button type=\"button\" class=\"my-row yl-row", "open=true;\n      const row=`<button type=\"button\" class=\"my-row yl-row", ['4 the tools are folded until the row is tapped']],
  ['G22', 'no Start a league tile', '<button type="button" class="ytile" data-pl="startopen"', '<button type="button" class="ytile" style="display:none" data-pl="startopen"', ['4 Join with a code and Start a league sit side by side under the list']],
  ['G23', 'Commissioner is not said', ":(l.runs?'<em>Commissioner</em>'+(n?' &middot; ':''):'')+esc(n);", ":esc(n);", ['4 each one says Commissioner, the open one is marked Viewing']],
  ['G18', 'the old Help tab lands on League', "  if(name==='help')name='profile';", "  if(false)name='profile';", ['3 a phone that remembered the old Help tab opens Profile, where How to play is']],
  ['G19', 'no walkthrough row', "      +'<button type=\"button\" class=\"sl-row\" id=\"hpReplay\"><span class=\"sl-tx\"><b>Show me the walkthrough again</b></span></button>';", "      +'';", ['2 v1.74.0 How to play has the questions, the walkthrough row last, and no old full guide']],
  ['G20', 'the whole strip is boxed', ".lgstrip b{color:var(--paper);border:1.5px solid var(--paper);", ".lgstrip{border:1.5px solid #fff}.lgstrip b{color:var(--paper);border:0 solid var(--paper);", ['1 v1.74.0 only the name is boxed; the count and the arrow are outside the box']],
  ['G24', 'the name is pushed off center', ".lgrow .lgstrip b{grid-column:2;", ".lgrow .lgstrip b{grid-column:1;", ['1 v1.86.5 the name sits dead center on its own row']],
  ['G25', '"NFL Week" comes back', ".topbar .wklab{display:none}", ".topbar .wklabX{display:none}", ['1b "Weekly NFL" and "NFL Week" are gone from the header']],
  ['G26', 'a long name is never paired up', "  if(over)el.classList.add('fit');", "", ['1b at 320px a 33 letter name and COMMISH sit together, centered, inside the row, ending in "..." at worst']],
  ['G21', 'the strip drops below the week numbers', ".lgstrip{align-self:flex-start;", ".lgstrip{position:absolute;top:220px;align-self:flex-start;", ['1 v1.74.0 it sits under PICK\'EM, above the week numbers']],
  ['G14', 'Profile shows league tools', '<div class="opt hide" id="myOpt" data-pane="league">', '<div class="opt hide" id="myOpt" data-pane="profile">', ['2 Profile: reminders, time zone, sign out and version, no league tools']],
];

function serve(file, port) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC);
  let srv = await serve(f0, 8095);
  console.log('1. The League tab as it is');
  const base = await suite('http://127.0.0.1:8095'); srv.kill();
  for (const [n, g] of Object.entries(base.out)) say(g, n, base.notes[n] || '');
  if (base.notes.__stopped) say(false, 'every block ran to the end', base.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, SRC.replace(find, () => replace));
      srv = await serve(f, 8095);
      const res = (await suite('http://127.0.0.1:8095')).out; srv.kill();
      const missed = expect.filter(x => res[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { await browser.close(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
