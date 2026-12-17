/* v1.50.1 Picks and the Grid OPEN at the first live game (Lee, Nov 14 2026).
   "I don't want it auto sliding when they open the app, I would like it
   to open to that position of the live game on picks screen and the grid."

   Proves: the position is set at launch and on arriving at Picks or the
   Grid; it is a position, never a slide; it targets the first live game
   ON SCREEN; finished, stuck and future games never pull the screen; a
   re-render never moves anybody; other tabs still open at the top.

   Needs app-serve.mjs on 8098. Run: node scripts/test/openlive.ui.test.mjs */
import { chromium } from 'playwright';
const BASE = 'http://127.0.0.1:' + (process.env.PORT || 8098);
const browser = await chromium.launch();
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ok   ' + n); }
  else { fail++; console.log('  FAIL ' + n + (x !== '' ? '  -> ' + x : '')); } };

const H = 3600e3, D = 24 * H;
/* app-serve puts the Sunday 1pm games at Thursday + 3d 17h. Week 1's
   Thursday game is final, the 1pm games kicked off an hour ago. */
const SUN_LIVE = { startISO: new Date(Date.now() - (3 * D + 17 * H) - 60 * 60e3).toISOString(), weeks: 2 };
/* Nothing has kicked off: the season starts tomorrow. */
const NONE_LIVE = { startISO: new Date(Date.now() + D).toISOString(), weeks: 2 };
/* Monday night kicked off 8 hours ago and never got a final: stuck, past
   LIVE_MAX. Everything else in the week is final. */
const STUCK = { startISO: new Date(Date.now() - (4 * D + 15000e3) - 8 * H).toISOString(), weeks: 1, stuck: 1 };

/* The 1pm games kicked off 4 hours ago and are FINAL (app-serve marks a
   game final 200 minutes after kickoff), so they are still inside
   LIVE_MAX. The late games kicked off 30 minutes ago and are live. */
const LATE_LIVE = { startISO: new Date(Date.now() - (3 * D + 17 * H) - 4 * H).toISOString(), weeks: 2 };

async function open(plan, vp = { width: 390, height: 844 }) {
  const ctx = await browser.newContext({ viewport: vp });
  const page = await ctx.newPage();
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  /* Record every scroll call the page makes, and every scrollY a frame
     shows, from the very first frame. */
  await page.addInitScript(() => {
    window.__scrolls = [];
    const real = window.scrollTo.bind(window);
    window.scrollTo = (...a) => { window.__scrolls.push(a.length === 1 ? a[0] : { top: a[1] }); return real(...a); };
    window.__frames = [];
    const f = () => { const b = document.getElementById('boot');
      /* Before #boot is even parsed nothing of the app is painted: a frame
         from then is not "shown". (It raced: some runs caught one, at y 0.) */
      const covered = !b || (!b.classList.contains('hide') && getComputedStyle(b).display !== 'none');
      window.__frames.push({ y: Math.round(window.scrollY), covered }); if (window.__frames.length < 400) requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.request.post(BASE + '/__plan', { data: plan });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
  await page.waitForTimeout(700);
  return { ctx, page, errs };
}
const tab = async (page, t) => { await page.click(`.tab[data-tab="${t}"]`); await page.waitForTimeout(250); };
/* The app's script is a module, so nothing in it is a global: every
   check reads the DOM. "Live" here is the Grid header's own Live label
   (kicked off, not final). LIVE_MAX is the one rule that label does not
   apply, and section 6 is where that difference is tested. */
const LIVE_IN_PAGE = `[...document.querySelectorAll('#gridBody th.gm')].filter(t => t.querySelector('.st.live')).map(t => t.dataset.game)`;
const liveIds = page => page.evaluate(LIVE_IN_PAGE);
const picksState = page => page.evaluate(`(() => {
  const ids = ${LIVE_IN_PAGE};
  const top = document.querySelector('.topbar').getBoundingClientRect().bottom;
  const live = ids.map(id => document.querySelector('#slate .card[data-game="' + id + '"]')).filter(Boolean);
  const first = live.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
  const allCards = [...document.querySelectorAll('#slate .card')];
  const idx = first ? allCards.indexOf(first) : -1;
  return { y: Math.round(scrollY), topbar: Math.round(top),
    firstTop: first ? Math.round(first.getBoundingClientRect().top) : null,
    firstId: first ? first.dataset.game : null, idx,
    above: idx > 0 ? allCards.slice(0, idx).map(c => c.dataset.game) : [],
    aboveAllLocked: allCards.slice(0, Math.max(0, idx)).every(c => c.classList.contains('locked')) };
})()`);
const gridState = page => page.evaluate(`(() => {
  const ids = ${LIVE_IN_PAGE};
  const gs = document.querySelector('#gridBody .gridscroll');
  const pl = gs.querySelector('th.pl').getBoundingClientRect();
  const live = ids.map(id => gs.querySelector('th.gm[data-game="' + id + '"]')).filter(Boolean)
    .sort((a, b) => a.offsetLeft - b.offsetLeft);
  const all = [...gs.querySelectorAll('th.gm')];
  return { x: Math.round(gs.scrollLeft), plRight: Math.round(pl.right),
    firstLeft: live[0] ? Math.round(live[0].getBoundingClientRect().left) : null,
    firstIdx: live[0] ? all.indexOf(live[0]) : -1, nLive: live.length };
})()`);

console.log('\n1. Launch with games live: Picks opens at the first live game');
{
  const { ctx, page, errs } = await open(SUN_LIVE);
  const ids = await liveIds(page);
  ok('fixture: some games are live', ids.length >= 2, ids.length);
  const s = await picksState(page);
  ok('the page opened scrolled down', s.y > 100, s.y);
  ok('first live card sits just under the header (0 to 30px)', s.firstTop != null && s.firstTop - s.topbar >= 0 && s.firstTop - s.topbar <= 30,
     `${s.firstTop} vs ${s.topbar}`);
  ok('the finished Thursday game is above it, off screen', s.above.some(id => /_W1_/.test(id)), JSON.stringify(s.above));
  ok('everything above the first live card has kicked off', s.aboveAllLocked, JSON.stringify(s.above));
  const calls = await page.evaluate(() => window.__scrolls);
  const smooth = calls.filter(c => c && c.behavior === 'smooth');
  ok('no smooth scroll was asked for at launch', smooth.length === 0, JSON.stringify(smooth));
  const fr = await page.evaluate(() => window.__frames);
  const uncovered = fr.filter(f => !f.covered);
  const firstShown = uncovered[0];
  ok('the first frame without the loading cover is already in position', firstShown && Math.abs(firstShown.y - s.y) <= 2,
     JSON.stringify(firstShown) + ' final ' + s.y);
  const ys = [...new Set(uncovered.slice(0, 60).map(f => f.y))];
  ok('it never moves after the cover lifts (no slide)', ys.length === 1, JSON.stringify(ys));
  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log('\n2. A re-render never moves anybody');
  /* v1.86.5 the player scrolls (a wheel): a script scroll this soon after opening is held (holdstill.ui.test.mjs) */
  await page.mouse.move(195, 500); await page.mouse.wheel(0, -6000); await page.waitForTimeout(700);
  await page.evaluate(() => window.__pushWeek());
  await page.waitForTimeout(200);
  ok('player scrolled to the top, a re-render leaves them there', await page.evaluate(() => Math.round(scrollY)) === 0);
  console.log('\n3. Grid: opens at the first live column');
  await tab(page, 'grid');
  const g = await gridState(page);
  ok('the Grid opened scrolled across', g.x > 0, g.x);
  ok('first live column sits right beside the names column (within 4px)', g.firstLeft != null && Math.abs(g.firstLeft - g.plRight) <= 4,
     `${g.firstLeft} vs ${g.plRight}`);
  ok('the finished Thursday column is to the left, off screen', g.firstIdx > 0, g.firstIdx);
  await page.evaluate(() => { document.querySelector('#gridBody .gridscroll').scrollLeft = 0; window.__pushWeek(); });
  await page.waitForTimeout(150);
  ok('scrolled back to game 1, a Grid re-render leaves them there',
     await page.evaluate(() => document.querySelector('#gridBody .gridscroll').scrollLeft) === 0);
  console.log('\n4. Other tabs still open at the top; Picks again on return');
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await tab(page, 'standings');
  ok('Standings opens at the top', await page.evaluate(() => Math.round(scrollY)) === 0);
  await tab(page, 'picks');
  const s2 = await picksState(page);
  ok('back on Picks: at the live game again', s2.firstTop != null && s2.firstTop - s2.topbar >= 0 && s2.firstTop - s2.topbar <= 30, `${s2.firstTop} vs ${s2.topbar}`);
  await tab(page, 'settings');
  ok('Settings opens at the top', await page.evaluate(() => Math.round(scrollY)) === 0);
  await tab(page, 'grid');
  const g2 = await gridState(page);
  ok('back on the Grid: at the live column again', g2.firstLeft != null && Math.abs(g2.firstLeft - g2.plRight) <= 4, `${g2.firstLeft} vs ${g2.plRight}`);
  await ctx.close();
}

console.log('\n5. Nothing live: everything opens where it always did');
{
  const { ctx, page, errs } = await open(NONE_LIVE);
  ok('fixture: nothing live', (await liveIds(page)).length === 0);
  ok('Picks opens at the top', await page.evaluate(() => Math.round(scrollY)) === 0);
  await tab(page, 'grid');
  ok('Grid opens at game 1', (await gridState(page)).x === 0);
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

console.log('\n6. A stuck game past LIVE_MAX never pins the screen');
{
  const { ctx, page } = await open(STUCK);
  const stuck = (await liveIds(page)).length;
  ok('fixture: one game kicked off 8 hours ago and never went final', stuck === 1, stuck);
  ok('Picks opens at the top', await page.evaluate(() => Math.round(scrollY)) === 0);
  await tab(page, 'grid');
  ok('Grid opens at game 1', (await gridState(page)).x === 0);
  await ctx.close();
}

console.log('\n7. Early games just finished, late games live: opens at the late games');
{
  const { ctx, page } = await open(LATE_LIVE);
  const s = await picksState(page);
  const fin = await page.evaluate(`[...document.querySelectorAll('#gridBody th.gm')].filter(t => t.querySelector('.st.final')).length`);
  ok('fixture: games finished within the last few hours', fin >= 8, fin);
  ok('Picks opens at the first LIVE game, not a just-finished one', s.firstTop != null && s.firstTop - s.topbar >= 0 && s.firstTop - s.topbar <= 30, `${s.firstTop} vs ${s.topbar}`);
  ok('the finished 1pm games are all above it', s.above.length >= 8, s.above.length);
  await tab(page, 'grid');
  const g = await gridState(page);
  ok('Grid opens at the first live column, past the finished ones', g.firstLeft != null && Math.abs(g.firstLeft - g.plRight) <= 4 && g.firstIdx >= 8, `${g.firstLeft} vs ${g.plRight}, idx ${g.firstIdx}`);
  await ctx.close();
}

console.log('\n8. Small and large phones');
for (const vp of [{ width: 320, height: 568 }, { width: 430, height: 932 }]) {
  const { ctx, page } = await open(SUN_LIVE, vp);
  const s = await picksState(page);
  ok(`${vp.width}px: Picks at the first live game`, s.firstTop != null && s.firstTop - s.topbar >= 0 && s.firstTop - s.topbar <= 30, `${s.firstTop} vs ${s.topbar}`);
  await tab(page, 'grid');
  const g = await gridState(page);
  ok(`${vp.width}px: Grid at the first live column`, g.firstLeft != null && Math.abs(g.firstLeft - g.plRight) <= 4, `${g.firstLeft} vs ${g.plRight}`);
  await ctx.close();
}

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
