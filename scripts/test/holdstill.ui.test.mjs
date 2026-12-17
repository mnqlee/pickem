/* v1.86.5 HOLD STILL WHILE IT OPENS (Lee, Dec 16 2026: "Every time away from
   the app and go back into it, it does it").

   On his iPhone the page slid up under the header a few seconds after
   opening, just as the fresh data landed, then bounced back. Nobody had
   touched the screen. Chromium never does it on its own, so these checks
   make it happen on purpose: a scroll nobody asked for, fired at the
   worst moments, and every animation frame is recorded.

     A  instant open (the kept copy, slow reads): a stray jump right after
        the first paint and a stray smooth slide as the fresh data lands.
        No frame may show the page anywhere but where it opened.
     B  the player always wins: a wheel scroll during the refresh works and
        survives the refresh; after a touch, the app may scroll freely.
     C  it lets go: once the fresh load has settled, a scroll the app makes
        (a tab tap, a jump to a game) is not undone.
     D  every return to the app: a stray jump right after coming back is
        put back to where the player left it, not to the top.
     E  a normal open (no kept copy) is held too, and the header is
        complete (league name in) on the first frame without the cover.
   Then every on-purpose break below must turn something red.

   Run: node holdstill.ui.test.mjs   (HOLD_PORT, default 8733) */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;
const REAL = ROOT + 'index.html';
const PORT = +(process.env.HOLD_PORT || 8733), BASE = 'http://127.0.0.1:' + PORT;
const SLOW = 2500;
const SLOW_PLAN = { delay: { getAllWeeks: SLOW, myPicks: SLOW, getMembers: SLOW, ensureCurrentPool: SLOW } };
let browser;

async function serve(appFile) {
  const p = spawn('node', [new URL('app-serve.mjs', import.meta.url).pathname], { env: { ...process.env, APP_FILE: appFile, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('server did not start')), 15000); p.stdout.on('data', d => { if (String(d).includes('ready')) { clearTimeout(t); res(); } }); });
  return p;
}

/* Every frame: scroll position, whether the cover is up, the slate's top. */
async function context() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => {
    try { if (!localStorage.getItem('ps_pool')) { localStorage.setItem('ps_pool', 'p_test'); localStorage.setItem('ps_onboarded', '1'); } } catch (e) {}
    window.__f = []; const t0 = performance.now();
    const f = () => { const b = document.getElementById('boot');
      const cov = !b || (!b.classList.contains('hide') && getComputedStyle(b).display !== 'none');
      const s = document.getElementById('lgStrip');
      window.__f.push({ t: Math.round(performance.now() - t0), y: Math.round(scrollY), cov,
        name: s && !s.classList.contains('hide') ? (s.querySelector('b') || {}).textContent || '' : null,
        cd: (() => { const c = document.getElementById('countdown'); return c && c.offsetWidth ? Math.round(c.getBoundingClientRect().right) : null; })(),
        cl: (() => { const c = document.querySelector('#clock .dot'), t = document.querySelector('#clock .txt') || document.getElementById('countdown'); return c && c.offsetWidth && t ? Math.round(c.getBoundingClientRect().left) + '/' + Math.round(t.getBoundingClientRect().left) : null; })() });
      if (window.__f.length < 4000) requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
  return ctx;
}
async function go(ctx, plan) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  await page.request.post(BASE + '/__plan', { data: plan || {} });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  return { page, errors };
}
/* Leave the app the way a phone does, so the kept copy is written. */
async function leave(page) {
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(250);
}
const shown = fr => fr.filter(x => !x.cov);
const refreshing = page => page.evaluate(() => document.body.classList.contains('snap-refreshing'));

async function checks(appFile, only) {
  const res = [];
  const ok = (id, name, pass, info) => { if (!only || only.includes(id)) res.push({ id, name, pass: !!pass, info }); };
  const want = id => !only || only.includes(id);
  const srv = await serve(appFile);
  try {
    const ctx = await context();
    { /* a normal open first, to keep a copy */
      const { page } = await go(ctx, {});
      await page.waitForFunction(() => document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
      await page.waitForTimeout(2200); await leave(page); await page.close();
    }

    if (want('A')) {
      const { page, errors } = await go(ctx, SLOW_PLAN);
      await page.waitForFunction(() => document.getElementById('boot').classList.contains('hide') && document.querySelectorAll('#slate .card').length > 0, null, { timeout: 10000 });
      ok('A', 'the kept copy is on screen while the reads are still out', await refreshing(page));
      ok('A', 'the gold dot keeps its usual pulse while it refreshes (no faster blink)', await page.evaluate(() => getComputedStyle(document.querySelector('#clock .dot')).animationDuration) === '2.2s', await page.evaluate(() => getComputedStyle(document.querySelector('#clock .dot')).animationDuration));
      /* the jump, right after the first paint */
      await page.evaluate(() => window.scrollTo(0, 70));
      await page.waitForTimeout(150);
      ok('A', 'a stray jump right after the first paint is put back', await page.evaluate(() => Math.round(scrollY)) === 0, await page.evaluate(() => scrollY));
      /* the slide, as the fresh data lands */
      await page.waitForFunction(() => !document.body.classList.contains('snap-refreshing'), null, { timeout: 15000 });
      await page.evaluate(() => { document.querySelector('#slate .card:nth-of-type(3)')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => window.scrollBy(0, 64), 200); });
      await page.waitForTimeout(900);
      const fr = await page.evaluate(() => window.__f);
      const moved = shown(fr).filter(x => x.y !== 0);
      ok('A', 'no frame the player sees is ever off the top (jump and slide)', moved.length === 0, moved.slice(0, 4).map(x => `${x.t}ms y${x.y}`).join(', '));
      ok('A', 'frames were recorded through the whole open', shown(fr).length > 40, shown(fr).length);
      ok('A', 'the league name is in on the first frame without the cover', (shown(fr)[0] || {}).name && shown(fr)[0].name.length > 3, J(shown(fr)[0]));
      /* Lee's phone, Dec 17: the gold countdown opened left of its spot and jumped right
         when the fresh load landed (the word 'Updating' was added after it). */
      const cls = [...new Set(shown(fr).map(x => x.cl).filter(x => x != null))];
      ok('A', 'the dot and the time never move either (their left edges, every frame)', cls.length === 1, JSON.stringify(cls));
      const cds = [...new Set(shown(fr).map(x => x.cd).filter(x => x != null))];
      ok('A', 'the countdown never moves while it opens (one position on every frame)', cds.length === 1, JSON.stringify(cds));
      ok('A', 'the countdown was measured while the copy was refreshing', shown(fr).some(x => x.cd != null), '');
      ok('A', 'no page errors', errors.length === 0, errors.join(' | '));
      await page.close();
    }

    if (want('B')) {
      const { page, errors } = await go(ctx, SLOW_PLAN);
      await page.waitForFunction(() => document.getElementById('boot').classList.contains('hide') && document.querySelectorAll('#slate .card').length > 0, null, { timeout: 10000 });
      await page.mouse.move(195, 500);
      await page.mouse.wheel(0, 420); await page.waitForTimeout(400);
      const y1 = await page.evaluate(() => Math.round(scrollY));
      ok('B', 'the player can scroll during the refresh (wheel)', y1 > 300, y1);
      ok('B', 'the refresh was still running when they did', await refreshing(page));
      await page.waitForFunction(() => !document.body.classList.contains('snap-refreshing'), null, { timeout: 15000 });
      await page.waitForTimeout(500);
      const y2 = await page.evaluate(() => Math.round(scrollY));
      ok('B', 'and the fresh data does not move them', Math.abs(y2 - y1) <= 2, `${y1} -> ${y2}`);
      await page.evaluate(() => window.scrollTo(0, 900)); await page.waitForTimeout(150);
      ok('B', 'after a touch the app may scroll at once (nothing is held)', await page.evaluate(() => Math.round(scrollY)) === 900, await page.evaluate(() => scrollY));
      ok('B', 'no page errors', errors.length === 0, errors.join(' | '));
      await page.close();
    }

    if (want('C')) {
      const { page, errors } = await go(ctx, {});
      await page.waitForFunction(() => document.getElementById('boot').classList.contains('hide') && !document.body.classList.contains('snap-refreshing') && document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
      await page.waitForTimeout(3200);   // past HOLD_AFTER
      await page.evaluate(() => window.scrollTo(0, 600)); await page.waitForTimeout(150);
      ok('C', 'once the open has settled, a scroll the app makes is not undone', await page.evaluate(() => Math.round(scrollY)) === 600, await page.evaluate(() => scrollY));
      /* a programmatic tab arrival (no touch) still opens the tab at the top */
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));   // a return: held at 600
      await page.evaluate(() => window.scrollTo(0, 660)); await page.waitForTimeout(150);   // down the page: the jump's direction (toward the top is let go, see D)
      ok('C', 'a return holds the page where it was', await page.evaluate(() => Math.round(scrollY)) === 600, await page.evaluate(() => scrollY));
      await page.evaluate(() => document.querySelector('.tab[data-tab="standings"]').click()); await page.waitForTimeout(250);
      ok('C', 'during a hold, a tab the app opens still opens at the top', await page.evaluate(() => Math.round(scrollY)) === 0 && await page.evaluate(() => document.body.dataset.tab) === 'standings');
      ok('C', 'no page errors', errors.length === 0, errors.join(' | '));
      await page.close();
    }

    if (want('D')) {
      const { page, errors } = await go(ctx, {});
      await page.waitForFunction(() => !document.body.classList.contains('snap-refreshing') && document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
      await page.click('.tab[data-tab="picks"]'); await page.waitForTimeout(300);   // C left the copy on Standings
      await page.mouse.move(195, 500); await page.mouse.wheel(0, 520); await page.waitForTimeout(900);
      const y0 = await page.evaluate(() => Math.round(scrollY));
      /* away, then back */
      await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
      await page.waitForTimeout(200);
      await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
      await page.evaluate(() => { window.__f = []; window.scrollBy(0, 70); });
      await page.waitForTimeout(150);
      await page.evaluate(() => window.scrollBy({ top: 64, behavior: 'smooth' }));
      await page.waitForTimeout(700);
      const y1 = await page.evaluate(() => Math.round(scrollY));
      ok('D', 'a stray jump right after coming back is put back', y1 === y0, `${y0} -> ${y1}`);
      ok('D', 'to where the player left it, not to the top', y0 > 300, y0);
      const fr = await page.evaluate(() => window.__f);
      ok('D', 'no frame after coming back shows the page moved', fr.length > 10 && fr.every(x => x.y === y0), fr.filter(x => x.y !== y0).slice(0, 3).map(x => x.y).join(','));
      await page.waitForTimeout(5400);
      await page.evaluate(y => window.scrollTo(0, y + 200), y0); await page.waitForTimeout(150);   // down the page: what a hold would undo
      ok('D', 'the hold after a return ends by itself', await page.evaluate(() => Math.round(scrollY)) === y0 + 200, await page.evaluate(() => scrollY));
      ok('D', 'no page errors', errors.length === 0, errors.join(' | '));
      await page.close();
      /* v1.86.6 (Fable's review) the four cases the first version missed */
      const p2 = (await go(ctx, {})).page;
      await p2.waitForFunction(() => !document.body.classList.contains('snap-refreshing') && document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
      await p2.click('.tab[data-tab="picks"]'); await p2.waitForTimeout(300);
      await p2.mouse.move(195, 500); await p2.mouse.wheel(0, 900); await p2.waitForTimeout(900);
      const hide = () => p2.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
      const show = () => p2.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
      /* 1.1 the page moves while the app is away */
      const a0 = await p2.evaluate(() => Math.round(scrollY));
      await hide(); await p2.evaluate(() => window.scrollBy(0, 70)); await p2.waitForTimeout(150);
      await show(); await p2.waitForTimeout(250);
      const a1 = await p2.evaluate(() => Math.round(scrollY));
      ok('D', 'a page that moved while the app was away is put back where the player left it (Fable 1.1)', a0 > 300 && a1 === a0, `${a0} -> ${a1}`);
      /* 1.3 something is added above while held: the card under the player's eyes stays put */
      const c0 = await p2.evaluate(() => { const c = [...document.querySelectorAll('#slate .card')].find(x => x.getBoundingClientRect().top > 160); window.__c = c; return Math.round(c.getBoundingClientRect().top); });
      await p2.evaluate(() => { const d = document.createElement('div'); d.style.height = '86px'; d.id = '__above'; const s = document.getElementById('slate'); s.insertBefore(d, s.firstChild); });
      await p2.waitForTimeout(300);
      const c1 = await p2.evaluate(() => Math.round(window.__c.getBoundingClientRect().top));
      ok('D', 'something added above while held: the card being looked at does not move (Fable 1.3)', Math.abs(c1 - c0) <= 1, `${c0} -> ${c1}`);
      await p2.evaluate(() => document.getElementById('__above').remove()); await p2.waitForTimeout(200);
      /* 1.2 the iPhone clock tap: a smooth scroll to the top with no touch */
      await hide(); await show(); await p2.waitForTimeout(100);
      await p2.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await p2.waitForTimeout(1200);
      ok('D', 'a scroll to the top with no touch (the iPhone clock tap) is not undone (Fable 1.2)', await p2.evaluate(() => Math.round(scrollY)) === 0, await p2.evaluate(() => scrollY));
      /* 1.2 a finger already down when the app comes back: its first move ends the hold */
      await p2.evaluate(() => window.scrollTo(0, 800)); await p2.waitForTimeout(100);
      await hide(); await show(); await p2.waitForTimeout(100);
      await p2.evaluate(() => { document.dispatchEvent(new Event('touchmove', { bubbles: true })); window.scrollTo(0, 1100); });
      await p2.waitForTimeout(200);
      ok('D', 'a finger already down that moves is let go at once (touchmove ends the hold)', await p2.evaluate(() => Math.round(scrollY)) === 1100, await p2.evaluate(() => scrollY));
      await p2.close();
      /* v1.86.6 (Fable re-check 2.1) the cards redraw while held, THEN something is added above */
      const p3 = (await go(ctx, {})).page;
      await p3.waitForFunction(() => !document.body.classList.contains('snap-refreshing') && document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
      await p3.click('.tab[data-tab="picks"]'); await p3.waitForTimeout(300);
      await p3.mouse.move(195, 500); await p3.mouse.wheel(0, 900); await p3.waitForTimeout(900);
      await p3.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
      await p3.waitForTimeout(150);
      const r0 = await p3.evaluate(() => { const c = [...document.querySelectorAll('#slate .card')].find(x => x.getBoundingClientRect().top > 160); window.__id = c.dataset.game; return Math.round(c.getBoundingClientRect().top); });
      await p3.evaluate(() => window.__pushWeek()); await p3.waitForTimeout(250);
      await p3.evaluate(() => document.getElementById('updbar').classList.remove('hide'));   // the real "new version" bar, above the games
      await p3.waitForTimeout(300);
      const r1 = await p3.evaluate(() => Math.round(document.querySelector(`#slate .card[data-game="${window.__id}"]`).getBoundingClientRect().top));
      ok('D', 'after the cards redraw, something added above still does not move the card being looked at (Fable re-check 2.1)', Math.abs(r1 - r0) <= 1, `${r0} -> ${r1}`);
      await p3.close();
      /* v1.86.6 (Fable re-check, untested break) a real finger: a tap ends the hold */
      const tc = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      await tc.addInitScript(() => { try { localStorage.setItem('ps_pool', 'p_test'); localStorage.setItem('ps_onboarded', '1'); } catch (e) {} });
      const tp = (await go(tc, {})).page;
      await tp.waitForFunction(() => document.getElementById('boot').classList.contains('hide') && document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
      await tp.touchscreen.tap(3, 620); await tp.waitForTimeout(150);
      await tp.evaluate(() => window.scrollTo(0, 500)); await tp.waitForTimeout(200);
      ok('D', 'a real finger tap ends the hold at once (touch events, not a mouse)', await tp.evaluate(() => Math.round(scrollY)) === 500, await tp.evaluate(() => scrollY));
      await tc.close();
    }

    if (want('E')) {
      const c2 = await context();
      await c2.addInitScript(() => { try { localStorage.removeItem('ps_snap'); } catch (e) {} });
      const { page, errors } = await go(c2, SLOW_PLAN);
      await page.waitForFunction(() => document.getElementById('boot').classList.contains('hide') && document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
      ok('E', 'without a kept copy the cover waits for the reads', !(await refreshing(page)));
      await page.evaluate(() => { window.scrollTo(0, 70); setTimeout(() => window.scrollBy(0, 50), 300); });
      await page.waitForTimeout(800);
      const fr = await page.evaluate(() => window.__f);
      const moved = shown(fr).filter(x => x.y !== 0);
      ok('E', 'a normal open is held too: no frame off the top', moved.length === 0, moved.slice(0, 4).map(x => `${x.t}ms y${x.y}`).join(', '));
      ok('E', 'the league name is in on the first frame without the cover', (shown(fr)[0] || {}).name && shown(fr)[0].name.length > 3, J(shown(fr)[0]));
      ok('E', 'no page errors', errors.length === 0, errors.join(' | '));
      await c2.close();
    }
    await ctx.close();
  } finally { srv.kill(); }
  return res;
}
const J = JSON.stringify;

/* ---------- on-purpose breaks ---------- */
const BREAKS = [
  ['H1 nothing is put back', "  try{ window.scrollTo({top:HOLD.y,left:0,behavior:'instant'}); }catch(_){ window.scrollTo(0,HOLD.y); }\n  requestAnimationFrame", "  requestAnimationFrame", 'A'],
  ['H2 the hold is never started on open', "holdStill(20000);   // from the first paint", "/*holdStill(20000);*/   // from the first paint", 'A'],
  ['H3 the hold ends when the cover lifts (before the fresh data)', "  try{ holdRepin(); }catch(_){}   // v1.86.5 where the cover lifts", "  try{ holdEnd(); }catch(_){}   // v1.86.5 where the cover lifts", 'A'],
  ['H4 a touch does not end it (the player is fought)', "['pointerdown','touchstart','touchmove','wheel','keydown'].forEach(t=>addEventListener(t,holdEnd", "[].forEach(t=>addEventListener(t,holdEnd", 'B'],
  ['H5 it never lets go after the open', "function holdSettle(){ if(HOLD.y!=null)HOLD.until=performance.now()+HOLD_AFTER; }", "function holdSettle(){}", 'C'],
  ['H6 a return to the app is not held', "if(document.visibilityState==='visible')holdReturn(); else {", "if(false)holdReturn(); else {", 'D'],
  ['H7 a return puts the page back at the top', "  HOLD.y=hy;\n", "  HOLD.y=0;\n", 'D'],
  ['H8 the hold after a return never ends', "if(performance.now()>HOLD.until){ holdEnd(); return; }", "if(false){ holdEnd(); return; }", 'D'],
  ['H10 the word Updating comes back after the countdown', "nothing in the header moves or changes while it opens. */", "*/ body.snap-refreshing .clock::after{content:'Updating';margin-left:8px;font-size:9px;letter-spacing:.14em;font-weight:800;color:var(--ink-mute,#9a978f);animation:pulse 1.6s infinite} /*", 'A'],
  ['H11 the dot blinks faster while it refreshes', "nothing in the header moves or changes while it opens. */", "*/ body.snap-refreshing .clock .dot{animation:pulse .8s infinite} /*", 'A'],
  ['H19 a real finger does not end it', "['pointerdown','touchstart','touchmove','wheel','keydown']", "['touchmove','wheel','keydown']", 'D'],
  ['H20 no new anchor after the cards redraw', "if(!bt||bt.classList.contains('hide'))holdAnchor(); } }catch(_){}\n}", "} }catch(_){}\n}", 'D'],
  ['H12 a return pins wherever the page is by then', "  const hy=HOLD.hy; HOLD.hy=null;", "  const hy=null; HOLD.hy=null;", 'D'],
  ['H13 a scroll to the top with no touch is undone', "  if(y<HOLD.y&&y>=0){ holdEnd(); return; }", "", 'D'],
  ['H14 touchmove does not end it', "['pointerdown','touchstart','touchmove','wheel','keydown']", "['pointerdown','touchstart','wheel','keydown']", 'D'],
  ['H15 the browser keeping the page steady is undone', "  if(HOLD.a&&HOLD.a.isConnected){ const r=HOLD.a.getBoundingClientRect(); if(r.height&&Math.abs(r.top-HOLD.at)<=1){ HOLD.y=Math.round(y); return; } }", "", 'D'],
  /* (no H18: the anchor skips pinned elements, but bootHide also re-pins once the cover is gone, so
     neither alone can be broken to a visible fault in Chromium. Kept as defence in depth.) */
  ['H16 the dot is pushed left while it refreshes', "nothing in the header moves or changes while it opens. */", "*/ body.snap-refreshing #clock .dot{margin-right:24px} /*", 'A'],
  /* (H9 retired, v1.86.6: a scroll to the top now ends the hold by itself, and open-at-the-live-game
     runs before the cover lifts, where bootHide re-pins anyway; openlive.ui.test.mjs covers that position.) */
];

browser = await chromium.launch();
let fails = 0, total = 0;
const real = await checks(REAL);
for (const r of real) { total++; if (!r.pass) fails++; console.log(`  ${r.pass ? 'ok  ' : 'FAIL'} [${r.id}] ${r.name}${r.pass ? '' : '   ' + (r.info || '')}`); }
let caught = 0;
if (!process.env.NOMUT) {
  const src = fs.readFileSync(REAL, 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holdstill-'));
  for (const f of fs.readdirSync(ROOT)) { if (/\.(js|css|html|json|webmanifest|png|svg)$/.test(f) && f !== 'index.html') { try { fs.symlinkSync(ROOT + f, path.join(dir, f)); } catch (e) {} } }
  for (const [name, find, repl, group] of BREAKS) {
    total++;
    if (!src.includes(find)) { fails++; console.log(`  FAIL break ${name}: text to break not found`); continue; }
    const f = path.join(dir, 'index.html'); fs.writeFileSync(f, src.replace(find, repl));
    const r = await checks(f, [group]);
    const red = r.filter(x => !x.pass);
    if (red.length) { caught++; console.log(`  ok   break ${name}: caught by "${red[0].name}"`); }
    else { fails++; console.log(`  FAIL break ${name}: nothing turned red`); }
  }
}
await browser.close();
console.log(`\n${total - fails} passed, ${fails} failed${process.env.NOMUT ? '' : ` (${caught} of ${BREAKS.length} breaks caught)`}`);
process.exit(fails ? 1 : 0);
