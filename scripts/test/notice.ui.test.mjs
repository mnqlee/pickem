/* v1.85.0 THE COMMISSIONER'S NOTE TO THE LEAGUE (ROADMAP slice 4d): the
   row under the league's settings for whoever runs it, the sheet (write,
   Post, change, take down, never posted by just closing), the banner every
   player sees at the top for 7 days or until they close it, a new note
   showing again, the league record beating this phone's kept copy, and
   the text drawn as text. The real index.html at phone size, against the
   stand-in desk in app-serve.mjs.

     node scripts/test/notice.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8203. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-notice-'));
const PORT = +(process.env.NT_PORT || 8203);
const DAY = 864e5;
const J = JSON.stringify;
const START = new Date(Date.now() - 9 * 7 * DAY + 2 * DAY).toISOString();
const ago = d => new Date(Date.now() - d * DAY).toISOString();
const runs = (o = {}, pool = {}) => ({ startISO: START, pool: { ownerUid: 'u_0', name: 'Sunday Crew', joinCode: 'SUN234', ...pool },
  league: { commissioner: true, uid: 'u_0', coms: [], pools: [{ id: 'p_test', name: 'Sunday Crew', code: 'SUN234', ownerUid: 'u_0' }] }, ...o });
const player = (pool = {}, o = {}) => ({ startISO: START, pool: { ownerUid: 'u_3', name: 'Old Crew', joinCode: 'OLD234', ...pool }, ...o });
const LINE = 'Dues by week 3. Venmo Lee.';

const browser = await chromium.launch();
async function open(url, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.w || 390, height: 844 } });
  await ctx.addInitScript(k => { try { localStorage.setItem('ps_name', 'Lee'); localStorage.setItem('ps_sub', 'league');
    if (k && !sessionStorage.getItem('__seeded')) { sessionStorage.setItem('__seeded', '1'); for (const [a, b] of Object.entries(k)) localStorage.setItem(a, b); } } catch (e) {} }, o.kept || null);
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
  const bar = async () => (await vis('#ntBar')) ? await T('#ntBar') : null;
  return { ctx, page, errs, T, vis, log, bar };
}

async function suite(url) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 300); };
  let bn = 0;
  const block = async fn => { bn++; try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + 'block ' + bn + ': ' + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };
  const league = async a => { await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(800); };

  await block(async () => { // 1. whoever runs it: write, post, change, take down
    const a = await open(url, runs());
    ok('1 no note, no banner', (await a.bar()) === null, await a.bar());
    await league(a);
    ok('1 whoever runs the league sees Note to the league', /^Note to the league At the top of everyone's app for 7 days Write$/.test(await a.T('#ntOpen') || ''), await a.T('#ntOpen'));
    await a.page.click('#ntOpen'); await a.page.waitForTimeout(300);
    ok('1 a tap opens the sheet, named for the league, the box ready to type in', await a.vis('#ntSheet') && /^Note to the league Sunday Crew Everyone sees it at the top of their app for 7 days, or until they close it\./.test(await a.T('#ntSheet') || '')
      && await a.page.evaluate(() => document.activeElement && document.activeElement.id === 'ntText'), await a.T('#ntSheet'));
    ok('1 Post note waits for words', await a.page.$eval('#ntPost', b => b.disabled && b.innerText === 'Post note'));
    await a.page.fill('#ntText', LINE); await a.page.waitForTimeout(100);
    ok('1 it counts as you type', (await a.T('#ntCount')) === '26/140', await a.T('#ntCount'));
    await a.page.click('#ntDone'); await a.page.waitForTimeout(200);
    ok('1 Done with words not posted asks once, and posts nothing', await a.vis('#ntSheet') && /^Not posted yet\. Tap Post note to send it, or close again to leave it\.$/.test(await a.T('#ntMsg') || '') && (await a.log('leagueNotice')).length === 0, await a.T('#ntSheet'));
    await a.page.click('#ntDone'); await a.page.waitForTimeout(200);
    ok('1 Done again leaves it, still nothing posted', !(await a.vis('#ntSheet')) && (await a.log('leagueNotice')).length === 0);
    await a.page.click('#ntOpen'); await a.page.waitForTimeout(300);
    await a.page.fill('#ntText', '  ' + LINE + '  '); await a.page.click('#ntPost'); await a.page.waitForTimeout(700);
    ok('1 Post note sends it once, for this league, trimmed', J(await a.log('leagueNotice:')) === J(['leagueNotice:p_test:' + LINE]), J(await a.log('leagueNotice:')));
    ok('1 the sheet closes and says who sees it', !(await a.vis('#ntSheet')) && /^Note posted\. Everyone sees it next time they open the app\.$/.test(await a.T('#toast') || ''), await a.T('#toast'));
    ok('1 the banner shows it to whoever posted it, as theirs', (await a.bar()) === 'YOUR NOTE TO THE LEAGUE ' + LINE + ' ×', await a.bar());
    ok('1 the row says it is up', /^Note to the league Up now: Dues by week 3\. Venmo Lee\. Change$/.test(await a.T('#ntOpen') || ''), await a.T('#ntOpen'));
    await a.page.click('#ntBody'); await a.page.waitForTimeout(300);
    ok('1 a tap on their own banner opens it to change, with the note in the box', await a.vis('#ntSheet') && (await a.page.$eval('#ntText', t => t.value)) === LINE, await a.T('#ntSheet'));
    ok('1 it says when it comes down on its own', /Up since \w{3}, \w{3} \d+\. It comes down on its own \w{3}, \w{3} \d+\./.test(await a.T('#ntSheet') || ''), await a.T('#ntSheet'));
    ok('1 Update note waits for a change', await a.page.$eval('#ntPost', b => b.disabled && b.innerText === 'Update note'));
    await a.page.click('#ntDone'); await a.page.waitForTimeout(200);
    ok('1 nothing changed: Done just closes', !(await a.vis('#ntSheet')));
    await a.page.click('#ntOpen'); await a.page.waitForTimeout(300);
    await a.page.fill('#ntText', 'Picks lock early Thursday'); await a.page.press('#ntText', 'Enter'); await a.page.waitForTimeout(500);
    ok('1 Return never posts, and adds no new line', await a.vis('#ntSheet') && (await a.log('leagueNotice:')).length === 1 && (await a.page.$eval('#ntText', t => t.value)) === 'Picks lock early Thursday', J(await a.log('leagueNotice:')));
    await a.page.click('#ntDone'); await a.page.waitForTimeout(200);
    ok('1 closing with a changed note says to tap Update note', /^Not posted yet\. Tap Update note to send it, or close again to leave it\.$/.test(await a.T('#ntMsg') || ''), await a.T('#ntMsg'));
    await a.page.click('#ntPost'); await a.page.waitForTimeout(700);
    ok('1 Update note posts the change', (await a.log('leagueNotice:')).includes('leagueNotice:p_test:Picks lock early Thursday') && (await a.bar()) === 'YOUR NOTE TO THE LEAGUE Picks lock early Thursday ×', await a.bar());
    ok('1 after posting, the focus is on the settings row', await a.page.evaluate(() => document.activeElement && document.activeElement.id === 'ntOpen'));
    await a.page.focus('#ntBody'); await a.page.click('.tab[data-tab="picks"]'); await a.page.focus('#ntBody');
    await a.page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); }); await a.page.waitForTimeout(150);
    ok('1 their banner is not rebuilt when nothing changed, so it keeps the focus', await a.page.evaluate(() => document.activeElement && document.activeElement.id === 'ntBody'));
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(500);
    await a.page.click('#ntOpen'); await a.page.waitForTimeout(300);
    await a.page.click('#ntDown'); await a.page.waitForTimeout(700);
    ok('1 Take it down asks the desk with no words', (await a.log('leagueNotice:')).slice(-1)[0] === 'leagueNotice:p_test:', J(await a.log('leagueNotice:')));
    ok('1 and the banner goes, the row back to Write', (await a.bar()) === null && /Write$/.test(await a.T('#ntOpen') || '') && /^Note taken down$/.test(await a.T('#toast') || ''), await a.bar() + ' ' + await a.T('#ntOpen'));
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 2. refusals, a slow desk
    const a = await open(url, runs());
    await league(a);
    await a.page.click('#ntOpen'); await a.page.waitForTimeout(300);
    await a.page.fill('#ntText', 'Pay up, damn it'); await a.page.click('#ntPost'); await a.page.waitForTimeout(500);
    ok('2 words that cannot be posted: the sheet stays and says so', await a.vis('#ntSheet') && /^Please reword that\. Some of it cannot be posted\.$/.test(await a.T('#ntMsg') || '') && (await a.bar()) === null, await a.T('#ntSheet'));
    await a.page.type('#ntText', '!'); await a.page.waitForTimeout(100);
    ok('2 typing clears the message', (await a.T('#ntMsg')) === '', await a.T('#ntMsg'));
    await a.ctx.close();
    const b = await open(url, runs({ ntSlowMs: 1500 }));
    await league(b);
    await b.page.click('#ntOpen'); await b.page.waitForTimeout(300);
    await b.page.fill('#ntText', LINE); await b.page.click('#ntPost'); await b.page.waitForTimeout(300);
    await b.page.keyboard.press('Escape'); await b.page.waitForTimeout(150);
    ok('2 while it posts the sheet stays, says Posting, and the box is locked', await b.vis('#ntSheet') && (await b.T('#ntPost')) === 'Posting' && await b.page.$eval('#ntText', t => t.readOnly), await b.T('#ntSheet'));
    await b.page.waitForTimeout(1600);
    ok('2 then it finishes as normal', !(await b.vis('#ntSheet')) && (await b.bar()) === 'YOUR NOTE TO THE LEAGUE ' + LINE + ' ×', await b.bar());
  });

  await block(async () => { // 3. a player: the banner, closing it, a new note
    const a = await open(url, player({ notice: { text: LINE, at: ago(2) } }));
    ok('3 a player sees the note at the top', (await a.bar()) === 'FROM THE COMMISSIONER ' + LINE + ' ×', await a.bar());
    ok('3 for a player it is text, not a button', await a.page.$eval('#ntBody', e => e.tagName === 'DIV'));
    await league(a);
    ok('3 a player has no Note to the league row', !(await a.page.$('#ntOpen')));
    await a.page.click('#ntX'); await a.page.waitForTimeout(200);
    ok('3 the x closes it', (await a.bar()) === null);
    await a.page.reload({ waitUntil: 'domcontentloaded' }); await a.page.waitForTimeout(1800);
    ok('3 and it stays closed next time', (await a.bar()) === null, await a.bar());
    await a.page.request.post(url + '/__plan', { data: player({ notice: { text: 'Playoff pool starts week 15', at: ago(0.1) } }) });
    await a.page.reload({ waitUntil: 'domcontentloaded' }); await a.page.waitForTimeout(1800);
    ok('3 a new note shows again, even after closing the old one', (await a.bar()) === 'FROM THE COMMISSIONER Playoff pool starts week 15 ×', await a.bar());
    ok('3 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 4. 7 days, the record wins, drawn as text
    const a = await open(url, player({ notice: { text: LINE, at: ago(7.2) } }));
    ok('4 a note more than 7 days old is not shown', (await a.bar()) === null, await a.bar());
    await a.ctx.close();
    const b = await open(url, player({}), { kept: { ps_nt_p_test: J({ text: 'Old news', at: Date.now() - DAY }) } });
    ok('4 a note taken down goes, even though this phone kept a copy', (await b.bar()) === null, await b.bar());
    await b.ctx.close();
    const c = await open(url, player({ notice: { text: '<img src=x onerror="window.__x=1">Bold <b>move</b>', at: ago(1) } }));
    ok('4 the note is drawn as text, never as markup', (await c.T('#ntBody')) === 'FROM THE COMMISSIONER <img src=x onerror="window.__x=1">Bold <b>move</b>' && !(await c.page.evaluate(() => window.__x)), await c.T('#ntBody'));
  });

  await block(async () => { // 5. the narrowest phone, the longest note
    const long = 'Reminder: picks lock at kickoff of the Thursday game, not Sunday. Dues are 20 by week 3, Venmo Lee. Ties split the pot. Good luck all!';
    const a = await open(url, player({ notice: { text: long.slice(0, 140), at: ago(1) } }), { w: 320 });
    const fit = await a.page.evaluate(() => { const b = document.getElementById('ntBar'), x = document.getElementById('ntX'); const r = b.getBoundingClientRect(), rx = x.getBoundingClientRect();
      return { right: r.right, xr: rx.right, w: innerWidth, wide: document.documentElement.scrollWidth > innerWidth, h: r.height, xw: rx.width }; });
    ok('5 at 320 the longest note wraps inside the bar, the x stays tappable', fit.right <= fit.w && fit.xr <= fit.w && !fit.wide && fit.xw >= 38 && fit.h < 140, J(fit));
  });
  return { out, notes };
}

const MUTATIONS = [
  ['N1', 'closed comes back', "  const show=!DEMO&&ntLive(n)&&!closed;", "  const show=!DEMO&&ntLive(n);", ['3 and it stays closed next time']],
  ['N2', 'no 7 days', "function ntLive(n){ return !!n&&Date.now()-n.at<NT_DAYS*864e5; }", "function ntLive(n){ return !!n; }", ['4 a note more than 7 days old is not shown']],
  ['N3', 'Done closes with words not posted', "if(!force&&ntDirty()&&!NTS.warned){", "if(false){", ['1 Done with words not posted asks once, and posts nothing']],
  ['N4', 'drawn as markup', "<span>${esc(n.text)}</span>`;", "<span>${n.text}</span>`;", ['4 the note is drawn as text, never as markup']],
  ['N5', 'a player gets the edit button', "  const mine=runsHereNow();", "  const mine=true;", ['3 for a player it is text, not a button']],
  ['N6', 'closing once hides every note', "closed=!!n&&localStorage.getItem(ntDisKey())===String(n.at);", "closed=!!n&&!!localStorage.getItem(ntDisKey());", ['3 a new note shows again, even after closing the old one']],
  ['N7', 'the kept copy beats the record', "  try{ if(pool.id===PS.poolId)ntKeep(POOL_DOC.notice); }catch(_){}\n", "", ['4 a note taken down goes, even though this phone kept a copy']],
  ['N8', 'a refusal says nothing', "NTS.err=(err&&err.message)||'That did not go through. Please try again.'; ntMeta();", "ntMeta();", ['2 words that cannot be posted: the sheet stays and says so']],
  ['N9', 'taken down stays up here', "if(PS.poolId===pid){ d.notice=n; ntKeep(n);", "if(PS.poolId===pid){ if(n){ d.notice=n; ntKeep(n); }", ['1 and the banner goes, the row back to Write']],
  ['N10', 'Update with nothing changed', "go.disabled=NTS.busy||!v||(!!n&&v===n.text);", "go.disabled=NTS.busy||!v;", ['1 Update note waits for a change']],
  ['N11', 'no count', "c.textContent=`${len}/${NT_MAX}`;", "c.textContent='';", ['1 it counts as you type']],
  ['N12', 'closable mid-post', "function ntClose(force){ const S=NTS.sheet; if(!S||!S.sh.classList.contains('on')||NTS.busy)return;", "function ntClose(force){ const S=NTS.sheet; if(!S||!S.sh.classList.contains('on'))return;", ['2 while it posts the sheet stays, says Posting, and the box is locked']],
  ['N14', 'Return posts the note', "sh.addEventListener('keydown',e=>{ if(e.target.id==='ntText'&&e.key==='Enter')e.preventDefault(); });", "sh.addEventListener('keydown',e=>{ if(e.target.id==='ntText'&&e.key==='Enter'){ e.preventDefault(); ntSend(ntVal()); } });", ['1 Return never posts, and adds no new line']],
  ['N15', 'the banner rebuilt on every render', "  if(body.dataset.k!==key){", "  if(true){", ['1 their banner is not rebuilt when nothing changed, so it keeps the focus']],
  ['N16', 'focus lost after posting', "    raceOptRender(); ntClose(true);", "    ntClose(true); raceOptRender();", ['1 after posting, the focus is on the settings row']],
  ['N13', 'a player gets the row', "  const d=raceDoc(), on=!!d&&!d.public&&runsHereNow()&&!DEMO;", "  const d=raceDoc(), on=!!d&&!d.public&&!DEMO;", ['3 a player has no Note to the league row']],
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
  console.log('1. The note to the league, as it is');
  const res0 = await suite('http://127.0.0.1:' + PORT); srv.kill();
  for (const [n, g] of Object.entries(res0.out)) say(g, n, res0.notes[n] || '');
  if (res0.notes.__stopped) say(false, 'every block ran to the end', res0.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const unknown = expect.filter(x => !(x in res0.out));
      if (unknown.length) { say(false, `${id} ${what}`, 'names a check that does not exist: ' + unknown.join(' | ')); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, SRC.replace(find, replace));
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
