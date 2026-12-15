/* INVITE A FRIEND and SEE WHO'S PLAYING (v1.58.0): the two buttons on a
   player's League card, and the roster sheet.

     node scripts/test/who.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8083 (WHO_PORT to change). */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '../../index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-who-'));
const PORT = +(process.env.WHO_PORT || 8083);
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString() };
const player = (o = {}) => ({ ...MID, members: ['Lee', 'Zoe', 'Ana', 'Coach K', '<img src=x onerror="window.__x=1">'],
  pool: { name: 'Old Crew', ownerUid: 'u_3', joinCode: 'OLD234', ...(o.pool || {}) } });

const browser = await chromium.launch();
async function open(base, plan, share, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage(); page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.addInitScript(s => { window.__shared = null;
    if (s === 'abort') navigator.share = async () => { const e = new Error('x'); e.name = 'AbortError'; throw e; };
    else if (s === 'err') navigator.share = async () => { throw new Error('not allowed'); };
    else if (s) navigator.share = async d => { window.__shared = d; };
    else try { delete Navigator.prototype.share; } catch (e) {}
    navigator.clipboard.writeText = async t => { window.__copied = t; }; }, share || false);
  await page.request.post(base + '/__plan', { data: plan });
  /* v1.62.0: regular players see the count only; ?whonames=1 turns the
     names sheet on, so this suite can keep grading it. */
  await page.goto(base + (opts.names === false ? '/' : '/?whonames=1')); await page.waitForTimeout(1300);
  const vis = s => page.evaluate(x => { const e = document.querySelector(x); return !!e && e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden'; }, s);
  const T = s => page.evaluate(x => { const e = document.querySelector(x); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, s);
  return { page, errs, vis, T, league: async () => { await page.click('.tab[data-tab="settings"]'); await page.waitForTimeout(900); } };
}
const onSheet = p => p.evaluate(() => { const s = document.querySelector('#whoSheet'); return !!s && s.classList.contains('on'); });
async function suite(base) {
  const out = {}; const notes = {};
  const ok = (n, c, x = '') => { out[n] = !!c; if (!c) notes[n] = String(x).slice(0, 300); };
  const block = async fn => { try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + String(e.message || e).split('\n')[0] + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };
  await block(async () => {
    const a = await open(base, player(), true); await a.league();
    const btns = await a.page.$$eval('#plOpt [data-pl]', b => b.map(x => x.dataset.pl));
    /* v1.80.0 the season pass: the code strip and the invite stub, then Who's playing. */
    ok('a player sees the season pass and Who\'s playing', btns.join('|') === 'who' && !!(await a.page.$('#plOpt .gk-slim .gk-cstrip[data-gkc="code"]')) && !!(await a.page.$('#plOpt .gk-slim .gk-link[data-gkc="link"]')), btns.join('|'));
    ok('the pass shows the league, the season and the join code', /OLD234/.test(await a.T('#plOpt .gk')) && /OLD CREW/i.test(await a.T('#plOpt .gk .gk-name')) && /2026/.test(await a.T('#plOpt .gk .gk-admit')), await a.T('#plOpt .gk'));
    ok('Who\'s playing counts the seats', /Who's playing 5 of \d+ seats/.test(await a.T('#plOpt')), await a.T('#plOpt'));
    ok('the league name, size and week sit above the sub tabs', /^Old Crew 5 players · Week \d+/.test(await a.T('#lgHead')) && await a.page.evaluate(() => document.getElementById('lgHead').nextElementSibling.id === 'subSeg'), await a.T('#lgHead'));
    ok('the old "locks in, games left" line is gone', !/locks in|left to pick/.test(await a.T('#plOpt')), await a.T('#plOpt'));
    await a.page.click('[data-pl="who"]'); await a.page.waitForTimeout(300);
    ok('the sheet opens', await onSheet(a.page));
    ok('its Done pill is the new one: 58 by 26 in a thumb-sized button', await a.page.evaluate(() => { const d = document.getElementById('whoDone'), r = d.getBoundingClientRect(), c = getComputedStyle(d, '::before'); return c.width === '58px' && c.height === '26px' && r.height >= 36 && r.width >= 58; }));
    ok('the title is the league and the head count', (await a.T('#whoTitle')) === 'Old Crew: 5 players', await a.T('#whoTitle'));
    const names = await a.page.$$eval('#whoSheet .who-nm', n => n.map(x => x.textContent));
    ok('You first, then everyone by name', names.join('|') === 'Lee|<img src=x onerror="window.__x=1">|Ana|Coach K|Zoe', names.join('|'));
    const tags = await a.page.$$eval('#whoSheet .who-it', r => r.map(x => [...x.querySelectorAll('.who-tag')].map(t => t.textContent).join('+')));
    ok('You on me, Commissioner on the owner, nothing on anyone else', tags.join('|') === 'You|||Commissioner|', tags.join('|'));
    ok('names are shown as text, never run as markup', await a.page.evaluate(() => !document.querySelector('#whoSheet img') && !window.__x));
    ok('only names: no picks, points or emails on the sheet', !/@|pts|points/i.test((await a.T('#whoSheet .who-list')).replace('<img src=x onerror="window.__x=1">', '')));
    await a.page.click('#whoDone'); await a.page.waitForTimeout(250);
    ok('Done closes it', !(await onSheet(a.page)));
    await a.page.click('[data-pl="who"]'); await a.page.waitForTimeout(250);
    await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(250);
    ok('Escape closes it', !(await onSheet(a.page)));
    await a.page.click('[data-pl="who"]'); await a.page.waitForTimeout(250);
    await a.page.mouse.click(195, 40); await a.page.waitForTimeout(250);
    ok('tapping outside closes it', !(await onSheet(a.page)));
    await a.page.click('#plOpt .gk-cstrip'); await a.page.waitForTimeout(250);
    /* v1.65.0 Lee: the code copies the code itself, no share menu, no link. */
    const s = await a.page.evaluate(() => ({ shared: window.__shared, copied: window.__copied, done: document.querySelector('#plOpt .gk-cstrip').classList.contains('done') }));
    ok('the code strip copies just the join code, no share menu', s.copied === 'OLD234' && !s.shared, JSON.stringify(s));
    ok('and it turns green', s.done, JSON.stringify(s));
    await a.page.click('#plOpt .gk-link'); await a.page.waitForTimeout(250);
    const l = await a.page.evaluate(() => ({ shared: window.__shared, copied: window.__copied, lab: document.querySelector('#plOpt .gk-link').innerText.trim(), code: document.querySelector('#plOpt .gk-cstrip').classList.contains('done') }));
    ok('the stub copies one message: who, the league, the code and the link', /^Lee invited you to Old Crew on Weekly NFL Pick'em\. Join code OLD234\. http\S+\?join=OLD234$/.test(l.copied || '') && !l.shared && /^link copied$/i.test(l.lab) && !l.code, JSON.stringify(l));
    await a.page.evaluate(() => { window.__b = document.querySelector('#plOpt .gk-cstrip'); });
    await a.page.click('.wk:not(.on)'); await a.page.waitForTimeout(300); await a.page.click('.wk:not(.on)'); await a.page.waitForTimeout(300);
    ok('a redraw keeps the same buttons (no focus or tap lost)', await a.page.evaluate(() => window.__b.isConnected && document.querySelector('#plOpt .gk-cstrip') === window.__b));
    await a.page.click('[data-pl="who"]'); await a.page.waitForTimeout(250);
    await a.page.keyboard.press('Tab'); await a.page.keyboard.press('Tab');
    ok('Tab stays inside the open sheet', await a.page.evaluate(() => !!document.activeElement.closest('#whoSheet')));
    await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(250);
    ok('closing puts focus back on the button', await a.page.evaluate(() => document.activeElement && document.activeElement.dataset.pl === 'who'));
    ok('no page errors', a.errs.length === 0, a.errs.join(' | '));
  });
  await block(async () => {
    const w = await open(base, { ...player(), delay: { getMembers: 6000 } }, true);
    await w.page.evaluate(() => document.querySelector('.tab[data-tab="settings"]').click()); await w.page.waitForTimeout(500);
    const early = { card: await w.vis('#plOpt'), who: !!(await w.page.$('[data-pl="who"]')) };
    await w.page.waitForTimeout(7000);
    const late = !!(await w.page.$('[data-pl="who"]'));
    ok('before the real roster is in, no Who button (never the demo names)', !early.who && late, JSON.stringify({ early, late }));
  });
  await block(async () => {
    const a = await open(base, player(), 'err'); await a.league();
    await a.page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('denied'); }; document.execCommand = () => false; });
    await a.page.click('#plOpt .gk-cstrip'); await a.page.waitForTimeout(400);
    const st = await a.page.evaluate(() => ({ toast: (document.querySelector('.toast') || {}).innerText || '', done: document.querySelector('#plOpt .gk-cstrip').classList.contains('done'), shared: window.__shared }));
    ok('when the phone will not copy, it says the code out loud instead', /OLD234/.test(st.toast) && !st.done && !st.shared, JSON.stringify(st));
  });
  await block(async () => {
    const b = await open(base, player(), false); await b.league();
    await b.page.click('#plOpt .gk-cstrip'); await b.page.waitForTimeout(300);
    const c = await b.page.evaluate(() => window.__copied);
    ok('with no share sheet, the strip copies the code', c === 'OLD234', c);
    const d = await open(base, player({ pool: { joinCode: '' } }), true); await d.league();
    const btns = await d.page.$$eval('#plOpt [data-pl]', b => b.map(x => x.dataset.pl));
    ok('no code, no pass (Who is still there)', btns.join('|') === 'who' && !(await d.page.$('#plOpt .gk')), btns.join('|'));
    const e = await open(base, player({ pool: { joinCode: 'bad code!' } }), true); await e.league();
    ok('a malformed code is never shared', !(await e.vis('#plOpt .gk')));
  });
  await block(async () => {
    /* v1.80.0 (Lee, Dec 7 2026): every player can see who is playing. */
    const r = await open(base, player(), true, { names: false }); await r.league();
    ok('every player can open Who\'s playing, no switch needed', !!(await r.page.$('#plOpt [data-pl="who"]')) && /Who's playing 5 of \d+ seats/.test(await r.T('#plOpt')), await r.T('#plOpt'));
    await r.page.click('#plOpt [data-pl="who"]'); await r.page.waitForTimeout(250);
    ok('and the row opens the names', await onSheet(r.page));
    await r.page.keyboard.press('Escape'); await r.page.waitForTimeout(250);
    /* The + is there exactly when the join box is, and it puts the cursor in it. */
    /* v1.66.0 the code box is folded under "Join with a code"; the + opens it. */
    const hasJoin = !!(await r.page.$('#myOpt [data-pl="joinopen"]')), hasPlus = !!(await r.page.$('#lgHead [data-pl="joinfocus"]'));
    let focused = !hasJoin;
    if (hasJoin && hasPlus) { await r.page.click('#lgHead [data-pl="joinfocus"]'); await r.page.waitForTimeout(250); focused = await r.page.evaluate(() => document.activeElement && document.activeElement.id === 'jnCode'); }
    ok('the + in the header opens the join box with the cursor in it', hasJoin === hasPlus && focused, JSON.stringify({ hasJoin, hasPlus, focused }));
    ok('no page errors (names off)', r.errs.length === 0, r.errs.join(' | '));
  });
  return { out, notes };
}
const MUTATIONS = [
  ['WH21', 'the old big Done pill', ".sheet-x::before,.pill-done::before{height:26px;line-height:26px;width:58px;padding:0;", ".sheet-x::before,.pill-done::before{height:34px;line-height:34px;padding:0 18px;", ['its Done pill is the new one: 58 by 26 in a thumb-sized button']],
  ['WH1', 'Who never opens', "  if(b.dataset.pl==='who'){ if(whoNamesOpen())whoOpen(); }", "  if(b.dataset.pl==='who'){ }", ['the sheet opens']],
  ['WH16', 'names for the owner only again', "const whoNamesOpen=()=>true;", "const whoNamesOpen=()=>!!(LG.me&&LG.me.owner);", ['every player can open Who\'s playing, no switch needed']],
  ['WH17', 'the header is gone', "  try{ lgHeadRender(); }catch(_){}\n", "", ['the league name, size and week sit above the sub tabs']],
  ['WH18', 'the + does nothing', "  else if(b.dataset.pl==='joinopen'||b.dataset.pl==='joinfocus')jnSheetOpen();", "  else if(b.dataset.pl==='joinopen')jnSheetOpen();", ['the + in the header opens the join box with the cursor in it']],
  ['WH2', 'names run as markup', '<span class="who-nm">${esc(r.name)}</span>', '<span class="who-nm">${r.name}</span>', ['names are shown as text, never run as markup']],
  ['WH3', 'no You first', "(a.uid===ME?-1:b.uid===ME?1:0)||", "", ['You first, then everyone by name']],
  ['WH4', 'Commissioner tag lost', "${r.uid===boss?'<span class=\"who-tag gold\">Commissioner</span>':''}", "", ['You on me, Commissioner on the owner, nothing on anyone else']],
  ['WH5', 'Done does nothing', "if(e.target.closest('#whoDone'))close();", "", ['Done closes it']],
  ['WH6', 'Escape does nothing', "      if(e.key==='Escape'){ e.preventDefault(); close(); }\n      else if(e.key==='Tab'){ e.preventDefault(); try{ $('#whoDone')", "      if(0){}\n      else if(e.key==='Tab'){ e.preventDefault(); try{ $('#whoDone')", ['Escape closes it']],
  ['WH7', 'the code copies the link again', "  const ok=await plCopyText(link?gkInvite(z.dataset.by,z.dataset.lg,code):code);", "  const ok=await plCopyText(link?gkInvite(z.dataset.by,z.dataset.lg,code):lgLink(code));", ['the code strip copies just the join code, no share menu', 'with no share sheet, the strip copies the code']],
  ['WH8', 'a pass with no code', "    const ticket=code?gkB({league:name,code,by}):'';", "    const ticket=gkB({league:name,code,by});", ['no code, no pass (Who is still there)']],
  ['WH9', 'any code is trusted', "/^[A-Z0-9]{4,12}$/.test(String(pool.joinCode||''))?String(pool.joinCode):''", "String(pool.joinCode||'')", ['a malformed code is never shared']],
  ['WH11', 'buttons rebuilt every redraw', "  if(b.dataset.k!==key){", "  if(1){", ['a redraw keeps the same buttons (no focus or tap lost)']],
  ['WH12', 'Tab escapes the sheet', "      else if(e.key==='Tab'){ e.preventDefault(); try{ $('#whoDone').focus({preventScroll:true}); }catch(_){} } });", " });", ['Tab stays inside the open sheet']],
  ['WH13', 'Who before the roster', "real=plReal(), names=real&&whoNamesOpen();", "real=true, names=whoNamesOpen();", ['before the real roster is in, no Who button (never the demo names)']],
  ['WH14', 'a failed copy says nothing', "  if(!ok){ toast(`Could not copy. The code is ${code}.`,'fail'); return; }", "  if(!ok)return;", ['when the phone will not copy, it says the code out loud instead']],
  ['WH19', 'no sign it copied', "  z.classList.add('done'); gkLab(z,z.dataset.d);", "", ['and it turns green']],
  ['WH20', 'the invite copies only the code', "  const ok=await plCopyText(link?gkInvite(z.dataset.by,z.dataset.lg,code):code);", "  const ok=await plCopyText(code);", ['the stub copies one message: who, the league, the code and the link']],
  ['WH15', 'Who never comes back after boot', "    try{ plRender(); }catch(_){}     // v1.58.0: Who's playing waits for the real roster\n", "", ['before the real roster is in, no Who button (never the demo names)']],
  ['WH10', 'wrong head count', "${rows.length} ${rows.length===1?'player':'players'}", "${rows.length-1} players", ['the title is the league and the head count']],
];
function serve(file) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC);
  let srv = await serve(f0); console.log('1. Invite and who is playing, as they are');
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
