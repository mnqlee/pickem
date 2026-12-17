/* v1.51.0 Instant open (Lee, Nov 17 2026).
   A cold open shows the last screen at once, from a copy kept on the
   phone, and the normal load runs underneath it.

   Proves: the copy is written after a real load; a cold open with a slow
   network is visible in well under a second (the old path waited for
   every read); it reopens on the tab you left; the "Updating" state
   clears when the fresh load lands; a pick made during the refresh is
   held, then saved on top of the fresh data and never overwritten; a
   copy from another version, another pool or another person, or an
   old one, is ignored; signing out deletes it; no page errors.

   Needs app-serve.mjs. Run: node scripts/test/instantopen.ui.test.mjs */
import { chromium } from 'playwright';
const BASE = 'http://127.0.0.1:' + (process.env.PORT || 8098);
const browser = await chromium.launch();
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ok   ' + n); }
  else { fail++; console.log('  FAIL ' + n + (x !== '' ? '  -> ' + x : '')); } };
const SLOW = 2500;
const slowPlan = { delay: { getAllWeeks: SLOW, myPicks: SLOW, getMembers: SLOW, ensureCurrentPool: SLOW } };

async function ctxWithPool() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => {
    try { if (!sessionStorage.getItem('noseed') && !localStorage.getItem('ps_pool')) { localStorage.setItem('ps_pool', 'p_test'); localStorage.setItem('ps_onboarded', '1'); } } catch (e) {}
    window.__frames = []; const t0 = performance.now();
    const f = () => { const b = document.getElementById('boot');
      const covered = !b || b.classList.contains('hide') ? false : getComputedStyle(b).display !== 'none';
      const cards = document.querySelectorAll('#slate .card').length;
      window.__frames.push({ t: Math.round(performance.now() - t0), covered, cards });
      if (window.__frames.length < 4000) requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
  return ctx;
}
async function go(page, plan) {
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  await page.request.post(BASE + '/__plan', { data: plan });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  return errs;
}
const snap = page => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('ps_snap') || 'null'); } catch (e) { return 'bad'; } });
const firstVisible = page => page.evaluate(() => (window.__frames.find(f => !f.covered && f.cards > 0) || {}).t ?? null);
const tray = page => page.evaluate(() => document.querySelector('#trayCount')?.textContent || '');

console.log('\n1. A normal open writes the copy');
const ctx = await ctxWithPool();
let page = await ctx.newPage();
let errs = await go(page, {});
await page.waitForFunction(() => document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
await page.waitForTimeout(2200);
let s = await snap(page);
ok('a copy is kept after the load', s && s.uid === 'u_0' && s.pool === 'p_test', JSON.stringify(s && { uid: s.uid, pool: s.pool }));
ok('it carries the app version', s && /^v\d/.test(s.v || ''), s && s.v);
ok('it holds the schedule and my picks', s && Object.keys(s.weeks || {}).length > 0 && Object.keys(s.picks || {}).length > 0);
ok('it holds no secrets', s && !JSON.stringify(s).match(/token|email|@/i), '');
ok('no page errors on a normal open', errs.length === 0, errs.join(' | '));
await page.close();

console.log('\n2. Baseline: no copy, slow network, the cover waits for the reads');
{
  const c2 = await ctxWithPool(); const p2 = await c2.newPage();
  await go(p2, slowPlan);
  await p2.waitForFunction(() => document.getElementById('boot').classList.contains('hide'), null, { timeout: 30000 });
  await p2.waitForTimeout(100);
  const t = await firstVisible(p2);
  ok(`without a copy the first game shows only after the reads (${t}ms)`, t != null && t >= SLOW, t);
  await c2.close();
}

console.log('\n3. Cold open with the copy: visible at once, then refreshed');
page = await ctx.newPage();
errs = await go(page, slowPlan);
await page.waitForTimeout(700);
let t = await firstVisible(page);
ok(`games are on screen almost at once (${t}ms, the reads take ${SLOW}ms)`, t != null && t < 900, t);
ok('the loading cover is gone', await page.evaluate(() => document.getElementById('boot').classList.contains('hide')));
ok('a quiet "Updating" state is showing', await page.evaluate(() => document.body.classList.contains('snap-refreshing')));
ok('the welcome screens are not shown', await page.evaluate(() => document.getElementById('ob').classList.contains('hide')));
/* v1.86.5 a real scroll (a wheel), not a script: the app holds still against scrolls nobody made (holdstill.ui.test.mjs) */
await page.mouse.move(195, 500); await page.mouse.wheel(0, 400); await page.waitForTimeout(600);
ok('scrolling works during the refresh', await page.evaluate(() => Math.round(scrollY) > 300), await page.evaluate(() => scrollY));
await page.waitForFunction(() => !document.body.classList.contains('snap-refreshing'), null, { timeout: 15000 });
ok('"Updating" clears when the fresh load lands', true);
ok('it did not jump back to the top after the refresh', await page.evaluate(() => Math.round(scrollY) > 300), await page.evaluate(() => scrollY));
ok('no page errors', errs.length === 0, errs.join(' | '));

console.log('\n4. It reopens on the tab you left');
await page.click('.tab[data-tab="grid"]'); await page.waitForTimeout(400);
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
await page.waitForTimeout(300);
s = await snap(page);
ok('the copy remembers Grid', s && s.tab === 'grid', s && s.tab);
await page.close();
page = await ctx.newPage();
await go(page, slowPlan);
await page.waitForTimeout(700);
ok('a cold open lands on Grid, not Picks', await page.evaluate(() => document.body.dataset.tab === 'grid' && !document.getElementById('v-grid').classList.contains('hide')));
await page.waitForFunction(() => !document.body.classList.contains('snap-refreshing'), null, { timeout: 15000 });
ok('and stays on Grid after the refresh', await page.evaluate(() => document.body.dataset.tab === 'grid'));
await page.click('.tab[data-tab="picks"]'); await page.waitForTimeout(300);
await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
await page.close();

console.log('\n5. A pick made during the refresh is kept and saved');
page = await ctx.newPage();
await go(page, slowPlan);
await page.waitForTimeout(800);
const before = await tray(page);
await page.click('#slate .card .side.l');
await page.waitForTimeout(300);
const during = await tray(page);
ok('the tap works during the refresh', during !== before, `${before} -> ${during}`);
ok('nothing is written before sign-in is ready', await page.evaluate(() => window.__ps.calls('savePicks')) === 0);
await page.waitForFunction(() => !document.body.classList.contains('snap-refreshing'), null, { timeout: 15000 });
await page.waitForTimeout(600);
ok('the held pick is saved once the fresh load lands', await page.evaluate(() => window.__ps.calls('savePicks')) >= 1);
ok('the fresh data did not overwrite it', await tray(page) === during, `${await tray(page)} vs ${during}`);
await page.close();

console.log('\n6. A copy that is not yours, or not current, is ignored');
const ORIGINAL = JSON.stringify(s);
for (const [label, code] of [
  ['another app version', "d.v='v0.0.1'"],
  ['another pool', "d.pool='p_other'"],
  ['another person', "d.uid='u_9'; d.pool='p_other'"],
  ['older than a week', "d.at=Date.now()-8*864e5"],
  ['damaged', null],
]) {
  page = await ctx.newPage();
  await page.goto(BASE + '/__nothing').catch(() => {});
  await page.evaluate(([code, orig]) => {
    if (code === null) { localStorage.setItem('ps_snap', '{not json'); return; }
    const d = JSON.parse(orig); d.at = Date.now(); (new Function('d', code))(d); localStorage.setItem('ps_snap', JSON.stringify(d)); }, [code, ORIGINAL]);
  await go(page, slowPlan);
  await page.waitForTimeout(800);
  ok(`${label}: the normal loading cover shows instead`, await page.evaluate(() => !document.getElementById('boot').classList.contains('hide')));
  await page.close();
}
/* A genuine copy still works after all that: the checks reject only what they should. */
page = await ctx.newPage();
await page.goto(BASE + '/__nothing').catch(() => {});
await page.evaluate(orig => { const d = JSON.parse(orig); d.at = Date.now(); localStorage.setItem('ps_snap', JSON.stringify(d)); }, ORIGINAL);
await go(page, slowPlan);
await page.waitForTimeout(800);
ok('control: an untouched copy still opens instantly', await page.evaluate(() => document.getElementById('boot').classList.contains('hide')));
await page.close();

console.log('\n7. Signing out deletes the copy');
page = await ctx.newPage();
await go(page, {});
await page.waitForFunction(() => document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
await page.waitForTimeout(2000);
ok('a copy exists before signing out', !!(await snap(page)));
page.on('dialog', d => d.accept());
await page.evaluate(() => sessionStorage.setItem('noseed', '1'));
await page.request.post(BASE + '/__plan', { data: { signedOut: true } });
await page.evaluate(() => { const b = document.getElementById('logout'); if (b) b.click(); });
await page.waitForTimeout(1500);
const after = await page.evaluate(() => localStorage.getItem('ps_snap'));
ok('the copy is gone after signing out', after === null, String(after).slice(0, 40));
await ctx.close();

console.log('\n8. A stale copy: only what the player changed is sent back');
{
  const c8 = await ctxWithPool(); let p8 = await c8.newPage();
  await go(p8, {}); await p8.waitForFunction(() => document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
  await p8.waitForTimeout(2200);
  const fresh = await snap(p8); await p8.close();
  const g0 = null;
  p8 = await c8.newPage(); await p8.goto(BASE + '/__nothing').catch(() => {});
  /* Another device changed game B since this copy was kept: make the copy stale on B. */
  const ids = Object.keys(fresh.picks);
  const B = ids[ids.length - 1];
  await p8.evaluate(([orig, B]) => { const d = JSON.parse(orig); const p = d.picks[B];
    d.picks[B] = { winner: p.winner === 'XXX' ? 'YYY' : 'XXX', weight: p.weight }; localStorage.setItem('ps_snap', JSON.stringify(d)); }, [JSON.stringify(fresh), B]);
  await go(p8, slowPlan); await p8.waitForTimeout(800);
  const A = await p8.evaluate(() => document.querySelector('#slate .card').dataset.game);
  await p8.click('#slate .card .side.l'); await p8.waitForTimeout(300);
  await p8.waitForFunction(() => !document.body.classList.contains('snap-refreshing'), null, { timeout: 15000 });
  await p8.waitForTimeout(700);
  const saved = await p8.evaluate(() => window.__lastSave || null);
  ok('the held change is saved', saved && A in saved && JSON.stringify(saved[A]) !== JSON.stringify(fresh.picks[A]), JSON.stringify(saved && saved[A]));
  ok('the game changed on another device keeps the fresh pick, not the stale copy', saved && JSON.stringify(saved[B]) === JSON.stringify(fresh.picks[B]), JSON.stringify(saved && saved[B]));
  await c8.close();
}

console.log('\n9. A copy from another person on this phone is never saved as yours');
{
  const c9 = await ctxWithPool(); let p9 = await c9.newPage();
  await go(p9, {}); await p9.waitForFunction(() => document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
  await p9.waitForTimeout(2200);
  await p9.close(); p9 = await c9.newPage();
  /* Edited after the app page is closed: closing it writes a fresh copy. */
  await p9.goto(BASE + '/__nothing').catch(() => {});
  await p9.evaluate(() => { const d = JSON.parse(localStorage.getItem('ps_snap')); d.uid = 'u_9'; localStorage.setItem('ps_snap', JSON.stringify(d)); });
  await go(p9, slowPlan); await p9.waitForTimeout(800);
  await p9.click('#slate .card .side.l'); await p9.waitForTimeout(300);
  await p9.waitForFunction(() => !document.body.classList.contains('snap-refreshing'), null, { timeout: 15000 });
  await p9.waitForTimeout(800);
  ok('nothing held from the other copy is written', await p9.evaluate(() => window.__ps.calls('savePicks')) === 0);
  await p9.waitForTimeout(2000);
  const s9 = await snap(p9);
  ok('the copy is replaced with this person\'s own', s9 && s9.uid === 'u_0', s9 && s9.uid);
  await c9.close();
}

console.log('\n10. The pool is gone: the copy is dropped and the join screen shows');
{
  const c10 = await ctxWithPool(); let p10 = await c10.newPage();
  await go(p10, {}); await p10.waitForFunction(() => document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
  await p10.waitForTimeout(2200); await p10.close(); p10 = await c10.newPage();
  await go(p10, { ...slowPlan, noPool: true }); await p10.waitForTimeout(700);
  ok('the copy opened instantly first', await p10.evaluate(() => document.body.classList.contains('snap-refreshing')));
  await p10.waitForTimeout(SLOW * 3);
  ok('"Updating" does not pulse forever', await p10.evaluate(() => !document.body.classList.contains('snap-refreshing')));
  ok('the join screen is showing', await p10.evaluate(() => !document.getElementById('ob').classList.contains('hide')));
  ok('the copy is deleted', await p10.evaluate(() => localStorage.getItem('ps_snap')) === null);
  await c10.close();
}

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
