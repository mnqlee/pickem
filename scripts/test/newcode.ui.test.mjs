/* v1.81.0 A NEW JOIN CODE (ROADMAP slice 4: "old links stop at once.
   Confirm first."): the row under the league's settings for whoever runs
   it, the check before anything changes, the new code everywhere at once,
   and nothing for a player or a public pool. The real index.html at phone
   size, against the stand-in desk in app-serve.mjs.

     node scripts/test/newcode.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8182. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const MAIN = (SRC.match(/const DEFAULT_JOIN='([A-Z0-9]+)'/) || [])[1];   // v1.85.0 the main pool's own code (test copy or live)
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-newcode-'));
const PORT = +(process.env.NC_PORT || 8182);
const DAY = 864e5;
const J = JSON.stringify;
const U = n => 'u_' + String(n).padStart(24, '0');
const MID = { startISO: new Date(Date.now() - 9 * 7 * DAY + 2 * DAY).toISOString(), weeks: 12, playerCount: 12 };
const PUBP = { p_pub1: { name: 'Flea Flicker', ownerUid: '', public: true, races: true } };
const fresh = (o = {}) => ({ ...MID, noPool: true, follow: true, mine: { leagues: [] }, pools: { ...PUBP, p_new1: { name: 'Joes Crew', ownerUid: 'u_0' } }, ...o });
const crew = n => Array.from({ length: n }, (_, i) => ({ uid: i ? U(i) : 'u_0', name: ['Lee', 'Dana', 'Chris', 'Mike', 'Jen'][i] || 'P' + i, picked: 0, openLeft: 16, tb: false }));
const runs = (o = {}) => ({ playerCount: 5, pool: { ownerUid: 'u_0', name: 'Joes Crew', joinCode: 'JOE234' }, league: { commissioner: true, uid: 'u_0', coms: [],
  pools: [{ id: 'p_test', name: 'Joes Crew', code: 'JOE234', ownerUid: 'u_0', members: crew(5).map(p => ({ uid: p.uid, name: p.name })) }],
  progress: { games: 16, open: 16, tbOpen: true, players: crew(5) } }, ...o });

const withHook = s => s;
const browser = await chromium.launch();
async function open(url, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(n => { try { if (n) localStorage.setItem('ps_name', n); localStorage.setItem('ps_sub', 'league'); } catch (e) {} }, o.name || '');
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(url) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(url + '/__plan', { data: plan });
  await page.goto(url + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { navigator.clipboard.writeText = t => { window.__clip = t; return Promise.resolve(); }; });
  await page.waitForTimeout(o.wait || 1800);
  const T = sel => page.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
  const vis = sel => page.evaluate(s => { const e = document.querySelector(s); if (!e) return false;
    const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);
  const log = pre => page.evaluate(p => window.__ps.log.filter(x => x.startsWith(p)), pre);
  /* Tap through the wizard until a screen says `stop`, or it closes. */
  const until = async stop => { for (let i = 0; i < 10 && await vis('#ob'); i++) {
    if (stop && stop.test(await T('#obBody') || '')) return true;
    const sk = await page.$('#obSkip'); const go = await page.$('#obGo:not([hidden])');
    if (sk && await sk.isVisible()) await sk.click(); else if (go && await go.isVisible()) await go.click(); else break;
    await page.waitForTimeout(700); } return false; };
  return { ctx, page, errs, T, vis, log, until };
}

async function suite(url) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 300); };
  let bn = 0;
  const block = async fn => { bn++; try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + 'block ' + bn + ': ' + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };
  const league = async a => { await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(800); };

  await block(async () => { // 1. the row, the check, the new code
    const a = await open(url, { ...runs(), startISO: MID.startISO });
    await league(a);
    ok('1 whoever runs the league sees New join code, with the code it has now', /^New join code The code now is JOE234 New code$/.test(await a.T('#codeNew') || ''), await a.T('#codeNew'));
    await a.page.click('#codeNew'); await a.page.waitForTimeout(250);
    ok('1 a tap asks first and changes nothing yet', await a.vis('#ncSheet') && (await a.log('leagueNewCode')).length === 0, await a.T('#ncSheet'));
    ok('1 the check says the old code stops at once and nobody is taken out', /^Make a new join code\? JOE234 stops working at once\. Everyone already in stays in\. Anyone with the old link or code will need the new one\. Not now Make new code$/.test(await a.T('#ncSheet') || ''), await a.T('#ncSheet'));
    await a.page.click('#ncNo'); await a.page.waitForTimeout(200);
    ok('1 Not now closes it and changes nothing', !(await a.vis('#ncSheet')) && (await a.log('leagueNewCode')).length === 0);
    await a.page.click('#codeNew'); await a.page.waitForTimeout(200); await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(150);
    ok('1 Escape closes it too', !(await a.vis('#ncSheet')) && (await a.log('leagueNewCode')).length === 0);
    await a.page.click('#codeNew'); await a.page.waitForTimeout(200);
    await a.page.evaluate(() => { const b = document.getElementById('ncGo'); b.click(); b.click(); });
    await a.page.waitForTimeout(800);
    ok('1 Make new code asks the desk once, for this league', J(await a.log('leagueNewCode:')) === J(['leagueNewCode:p_test']), J(await a.log('leagueNewCode:')));
    ok('1 the check closes and says the new code', !(await a.vis('#ncSheet')) && /New code: NEW789\. The old one no longer works\./.test(await a.T('#toast') || ''), await a.T('#toast'));
    ok('1 the focus goes back to the row', await a.page.evaluate(() => document.activeElement && document.activeElement.id === 'codeNew'));
    ok('1 the row shows the new code', /The code now is NEW789/.test(await a.T('#codeNew') || ''), await a.T('#codeNew'));
    ok('1 the pass stub copies the new code', /^CODE NEW789$/.test(await a.T('#tkOpt .gk-stub [data-gkc="code"]') || ''), await a.T('#tkOpt .gk-stub'));
    await a.page.click('#tkOpt .gk-stub [data-gkc="link"]'); await a.page.waitForTimeout(250);
    ok('1 and the invite carries it', /Join code NEW789\. http\S+\?join=NEW789$/.test(await a.page.evaluate(() => window.__clip) || ''), await a.page.evaluate(() => window.__clip));
    ok('1 this phone keeps the new code for the next open, not the old one', await a.page.evaluate(() => { const k = Object.keys(localStorage).find(x => /^ps_lg/.test(x)); const v = k && localStorage.getItem(k) || ''; return /NEW789/.test(v) && !/JOE234/.test(v); }));
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 2. when the desk says no
    const a = await open(url, { ...runs(), startISO: MID.startISO, newCode: { error: 'That did not go through. Please try again.' } });
    await league(a);
    await a.page.click('#codeNew'); await a.page.waitForTimeout(200); await a.page.click('#ncGo'); await a.page.waitForTimeout(500);
    ok('2 a refusal keeps the check open, says so, and can be tried again', await a.vis('#ncSheet') && /did not go through/.test(await a.T('#ncErr') || '') && await a.page.$eval('#ncGo', b => !b.disabled && b.innerText === 'Make new code'), await a.T('#ncSheet'));
    ok('2 and the code is unchanged', /The code now is JOE234/.test(await a.T('#codeNew') || ''), await a.T('#codeNew'));
    await a.ctx.close();
    const b = await open(url, { ...runs(), startISO: MID.startISO, newCode: { slowMs: 1500 } });
    await league(b);
    await b.page.click('#codeNew'); await b.page.waitForTimeout(200); await b.page.click('#ncGo'); await b.page.waitForTimeout(300);
    await b.page.keyboard.press('Escape'); await b.page.waitForTimeout(150);
    ok('2 while it is being made the check cannot be closed, and says Making', await b.vis('#ncSheet') && /^Making$/.test(await b.T('#ncGo') || ''), await b.T('#ncSheet'));
  });

  await block(async () => { // 3. who does not see it
    const a = await open(url, { ...MID, pool: { name: 'Old Crew', ownerUid: 'u_3', joinCode: 'OLD234' } });
    await league(a);
    ok('3 a player has no New join code', !(await a.page.$('#codeNew')));
    await a.ctx.close();
    const b = await open(url, { ...MID, pool: { name: 'Flea Flicker', ownerUid: '', public: true, joinCode: 'PUB234' } });
    await league(b);
    ok('3 a public pool has none', !(await b.page.$('#codeNew')));
    await b.ctx.close();
    const c = await open(url, { ...runs({ pool: { ownerUid: 'u_0', name: "Weekly NFL Pick'em", joinCode: MAIN } }), startISO: MID.startISO });
    await league(c);
    ok('3 the main pool keeps its code: no row', !(await c.page.$('#codeNew')));
  });
  return { out, notes };
}

const MUTATIONS = [
  ['C1', 'no check: a tap makes the code', "document.addEventListener('click',e=>{ if(e.target.closest&&e.target.closest('#codeNew'))ncOpen(); });", "document.addEventListener('click',e=>{ if(e.target.closest&&e.target.closest('#codeNew'))ncGo(); });", ['1 a tap asks first and changes nothing yet']],
  ['C3', 'the pass keeps the old code', "    try{ const l=(LG.me&&LG.me.leagues||[]).find(x=>x&&x.id===pid); if(l)l.code=r.code; lgKeep(); }catch(_){}", "", ['1 the pass stub copies the new code']],
  ['C4', 'a refusal says nothing', "btn.textContent='Make new code'; }\n    if(err){ err.textContent=(e&&e.message)||'That did not go through. Please try again.'; err.hidden=false; }", "btn.textContent='Make new code'; }", ['2 a refusal keeps the check open, says so, and can be tried again']],
  ['C5', 'closable mid-way', "function ncClose(){ const S=NC.sheet; if(!S||!S.sh.classList.contains('on')||NC.busy)return;", "function ncClose(){ const S=NC.sheet; if(!S||!S.sh.classList.contains('on'))return;", ['2 while it is being made the check cannot be closed, and says Making']],
  ['C6', 'a player sees it', "  const d=raceDoc(), on=!!d&&!d.public&&runsHereNow()&&!DEMO;", "  const d=raceDoc(), on=!!d&&!d.public&&!DEMO;", ['3 a player has no New join code']],
  ['C8', 'the old code kept on this phone', "if(l)l.code=r.code; lgKeep(); }catch(_){}", "if(l)l.code=r.code; }catch(_){}", ['1 this phone keeps the new code for the next open, not the old one']],
  ['C9', 'the main pool offers a new code', "    ${d.code&&d.code!==DEFAULT_JOIN?`<button", "    ${d.code?`<button", ['3 the main pool keeps its code: no row']],
  ['C7', 'the row keeps the old code', "    if(PS.poolId===pid&&POOL_DOC&&POOL_DOC.id===pid)POOL_DOC.code=r.code;", "", ['1 the row shows the new code']],
];

function serve(file, port) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, withHook(SRC));
  let srv = await serve(f0, PORT);
  console.log('1. A new join code, as it is');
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
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, withHook(SRC.replace(find, replace)));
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
