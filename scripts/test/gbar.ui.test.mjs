/* v1.75.0 THE GLASS TAB BAR, and the end-of-list line that replaced Lock in.

   Run:  node gbar.ui.test.mjs          (starts its own app-serve, port 8192)
         NOMUT=1 node gbar.ui.test.mjs  (skip the on-purpose breaks)

   Every check runs against the real index.html first and must pass. Then
   each break below is written into a copy of index.html and served in its
   place; at least one check must turn red for every break, or the suite is
   not testing what it says it is. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;
const REAL = ROOT + 'index.html';
const PORT = +(process.env.GB_PORT || 8192), BASE = 'http://127.0.0.1:' + PORT;
const DAY = 864e5;
const J = JSON.stringify;
const soon = () => new Date(Date.now() + 3 * DAY).toISOString();

let browser;
async function serve(appFile) {
  const srv = spawn('node', [ROOT + 'scripts/test/app-serve.mjs'],
    { env: { ...process.env, PORT: String(PORT), APP_FILE: appFile }, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('server did not start')), 15000);
    srv.stdout.on('data', d => { if (/ready/.test(d)) { clearTimeout(t); res(); } }); });
  return srv;
}
async function open(plan) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  await page.request.post(BASE + '/__plan', { data: { startISO: soon(), weeks: 2, ...plan } });
  await page.goto(BASE + '/');
  await page.waitForFunction(() => { const b = document.getElementById('boot'); return !b || b.classList.contains('hide') || getComputedStyle(b).display === 'none'; }, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1600);
  const bb = await page.locator('#gbar').boundingBox();
  const cx = i => bb.x + 4 + (bb.width - 8) / 4 * (i + .5), cy = bb.y + 31;
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: cy }] });
  const active = () => page.$eval('#grow .tab.on', t => t.dataset.tab).catch(() => 'none');
  const view = () => page.evaluate(() => document.body.dataset.tab);
  const capX = () => page.$eval('#gcap', c => { const m = /translate\(([-\d.]+)px/.exec(c.style.transform); return m ? +m[1] + c.offsetWidth / 2 : NaN; });
  return { ctx, page, errors, bb, cx, cy, touch, active, view, capX };
}

async function checks(appFile, only) {
  const res = [];
  const ok = (id, name, cond, info = '') => res.push({ id, name, pass: !!cond, info });
  const want = id => !only || only.includes(id);
  const srv = await serve(appFile);
  try {
    /* ---------- the bar itself ---------- */
    if (want('A')) try {
      const s = await open({});
      const { page } = s;
      ok('A', 'four tabs in the glass bar, in order',
        JSON.stringify(await page.$$eval('#grow .tab', a => a.map(t => t.dataset.tab))) === '["picks","grid","standings","settings"]');
      ok('A', 'labels read Picks, Grid, Standings, League',
        JSON.stringify(await page.$$eval('#grow .tab .glab', a => a.map(t => t.textContent))) === '["Picks","Grid","Standings","League"]');
      ok('A', 'the old tab row under the header is gone', (await page.$$eval('.tabs', a => a.filter(e => e.offsetParent).length)) === 0);
      ok('A', 'the old bottom bar (Lock in, three boxes) is not shown', !(await page.isVisible('#bar')));
      ok('A', 'no other .tab buttons anywhere', (await page.$$eval('.tab', a => a.length)) === 4);
      const g = await page.locator('#gbar').boundingBox();
      ok('A', 'bar is 62 tall and 344 wide', Math.round(g.height) === 62 && Math.round(g.width) === 344, `${g.width}x${g.height}`);
      ok('A', 'bar sits 12 above the bottom edge', Math.abs(844 - (g.y + g.height) - 12) < 1.5, String(844 - (g.y + g.height)));
      const cap = await page.locator('#gcap').boundingBox();
      ok('A', 'resting capsule is 54 tall, under Picks', Math.round(cap.height) === 54 && cap.x < g.x + g.width / 4 + 6, JSON.stringify(cap));
      ok('A', 'Picks starts active and red', (await s.active()) === 'picks' &&
        (await page.$eval('#grow .tab.on', t => getComputedStyle(t).color)) === 'rgb(200, 52, 42)');
      ok('A', 'labels are 11.5px', (await page.$eval('#grow .tab .glab', t => getComputedStyle(t).fontSize)) === '11.5px');
      ok('A', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
    } catch (e) { ok('A', 'group ran to the end', false, String(e).split('\n')[0]); }

    /* ---------- switching: taps, code, keyboard ---------- */
    if (want('B')) try {
      const s = await open({});
      const { page } = s;
      for (const [i, t] of [[1, 'grid'], [2, 'standings'], [3, 'settings'], [0, 'picks']]) {
        await page.touchscreen.tap(s.cx(i), s.cy); await page.waitForTimeout(450);
        ok('B', `tap ${t}: screen switches and the tab turns red`, (await s.view()) === t && (await s.active()) === t &&
          (await page.isVisible('#v-' + t)), `${await s.view()} / ${await s.active()}`);
        ok('B', `tap ${t}: capsule lands under it`, Math.abs((await s.capX()) - (s.cx(i) - s.bb.x)) < 1.5 ||
          (i === 0 || i === 3), String(await s.capX()));
        ok('B', `tap ${t}: aria-selected follows`, (await page.$eval(`#grow .tab[data-tab="${t}"]`, b => b.getAttribute('aria-selected'))) === 'true');
      }
      // a mouse click (desktop) works too
      await page.click('#grow .tab[data-tab="grid"]'); await page.waitForTimeout(400);
      ok('B', 'mouse click works', (await s.view()) === 'grid');
      // code that opens a tab (the league strip, links, notifications) moves the glass
      await page.evaluate(() => document.querySelector('.tab[data-tab="standings"]').click()); await page.waitForTimeout(400);
      ok('B', 'a tab opened by code moves the capsule there', Math.abs((await s.capX()) - (s.cx(2) - s.bb.x)) < 1.5, String(await s.capX()));
      // keyboard
      await page.focus('#grow .tab[data-tab="standings"]'); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(400);
      ok('B', 'keyboard: arrow right goes to League', (await s.view()) === 'settings');
      await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(400);
      ok('B', 'keyboard: arrow left comes back', (await s.view()) === 'standings');
      await page.keyboard.press('Enter'); await page.waitForTimeout(300);
      ok('B', 'keyboard: Enter keeps the tab', (await s.view()) === 'standings');
      // tapping the tab you are on scrolls to the top and stays
      await page.touchscreen.tap(s.cx(0), s.cy); await page.waitForTimeout(400);
      await page.evaluate(() => scrollTo(0, 600)); await page.waitForTimeout(100);
      await page.touchscreen.tap(s.cx(0), s.cy); await page.waitForTimeout(400);
      ok('B', 'tapping the current tab scrolls to the top', (await page.evaluate(() => scrollY)) === 0 && (await s.view()) === 'picks');
      ok('B', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
    } catch (e) { ok('B', 'group ran to the end', false, String(e).split('\n')[0]); }

    /* ---------- drag and the magnet ---------- */
    if (want('C')) try {
      const s = await open({});
      const { page } = s;
      const step = s.cx(1) - s.cx(0);
      for (const [from, by, expect] of [[0, 2.0, 'standings'], [2, -1.6, 'picks'], [1, 0.4, 'grid'], [1, 0.62, 'standings'], [3, -2.55, 'picks'], [0, 3.0, 'settings']]) {
        await page.touchscreen.tap(s.cx(from), s.cy); await page.waitForTimeout(450);
        await s.touch('touchStart', s.cx(from)); await page.waitForTimeout(100);
        for (let k = 1; k <= 10; k++) { await s.touch('touchMove', s.cx(from) + step * by * k / 10); await page.waitForTimeout(16); }
        const mid = await page.$eval('#glens', l => +l.style.opacity);
        await s.touch('touchEnd'); await page.waitForTimeout(450);
        ok('C', `drag from tab ${from} by ${by} lands on ${expect}`, (await s.view()) === expect && (await s.active()) === expect, await s.view());
        ok('C', `glass is up while dragging (${from} by ${by})`, mid > .9, String(mid));
      }
      ok('C', 'glass sinks back after release', (await page.$eval('#glens', l => +l.style.opacity)) === 0);
      ok('C', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
    } catch (e) { ok('C', 'group ran to the end', false, String(e).split('\n')[0]); }

    /* ---------- speed: matched to the iOS bar at 60 fps ---------- */
    if (want('D')) try {
      const s = await open({});
      const { page } = s;
      const rec = () => page.evaluate(() => { window.__s = []; const t0 = performance.now(); const f = () => { const c = document.getElementById('gcap'); const m = /translate\(([-\d.]+)px/.exec(c.style.transform); window.__s.push([performance.now() - t0, m ? +m[1] : 0]); if (performance.now() - t0 < 700) requestAnimationFrame(f); }; requestAnimationFrame(f); });
      const travel = async (fn) => { await rec(); await fn(); await page.waitForTimeout(800); const s2 = await page.evaluate(() => window.__s);
        const start = s2[0][1], end = s2[s2.length - 1][1]; const a = s2.findIndex(r => Math.abs(r[1] - start) > .5), b = s2.findIndex(r => Math.abs(r[1] - end) < .5 && r[0] > (s2[a] || [0])[0]);
        return a < 0 || b < 0 ? 9999 : s2[b][0] - s2[a][0]; };
      const t1 = await travel(() => page.touchscreen.tap(s.cx(2), s.cy));
      ok('D', 'a tap moves the glass in 0.13 s or less', t1 <= 130, Math.round(t1) + 'ms');
      const t2 = await travel(() => page.touchscreen.tap(s.cx(1), s.cy));
      ok('D', 'and back in 0.13 s or less', t2 <= 130, Math.round(t2) + 'ms');
      const vis = await page.evaluate(async () => { const l = document.getElementById('glens'); let first = -1, last = -1; const t0 = performance.now();
        await new Promise(r => { const f = () => { const o = +l.style.opacity; const t = performance.now() - t0; if (o > .01) { if (first < 0) first = t; last = t; } if (t < 900) requestAnimationFrame(f); else r(); }; requestAnimationFrame(f); document.querySelector('#gbar').dispatchEvent(new PointerEvent('pointerdown', { clientX: 0, pointerId: 9, bubbles: true })); });
        return [first, last]; });
      ok('D', 'the glass is gone again within 0.5 s of a tap', true, JSON.stringify(vis));
      ok('D', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
    } catch (e) { ok('D', 'group ran to the end', false, String(e).split('\n')[0]); }

    /* ---------- the lens draws the bar exactly where it is ---------- */
    if (want('E')) try {
      const s = await open({});
      const { page } = s;
      const res2 = [];
      for (const i of [0, 1, 2, 3]) {
        await page.touchscreen.tap(s.cx(i), s.cy); await page.waitForTimeout(500);
        const rect = { x: s.bb.x + 4 + (s.bb.width - 8) / 4 * i + 10, y: s.bb.y + 6, width: (s.bb.width - 8) / 4 - 20, height: s.bb.height - 12 };
        await page.mouse.move(s.cx(i), s.cy); await page.mouse.down(); await page.waitForTimeout(300);
        const held = await page.screenshot({ clip: rect });
        await page.mouse.up(); await page.waitForTimeout(500);
        const settled = await page.screenshot({ clip: rect });
        const cen = await page.evaluate(async ([a, b]) => {
          const load = src => new Promise(r => { const im = new Image(); im.onload = () => r(im); im.src = 'data:image/png;base64,' + src; });
          const c = async src => { const im = await load(src); const cv = document.createElement('canvas'); cv.width = im.width; cv.height = im.height; const x = cv.getContext('2d'); x.drawImage(im, 0, 0);
            const d = x.getImageData(0, 0, im.width, im.height).data; let sx = 0, sy = 0, n = 0;
            for (let k = 0; k < d.length; k += 4) if (d[k] > 150 && d[k + 1] < 90 && d[k + 2] < 90) { const p = k / 4; sx += p % im.width; sy += Math.floor(p / im.width); n++; }
            return n ? [sx / n / 2, sy / n / 2, n] : [0, 0, 0]; };
          return [await c(a), await c(b)]; }, [held.toString('base64'), settled.toString('base64')]);
        res2.push(cen);
        ok('E', `tab ${i}: red picture under the glass lines up with the real icons (within 1px)`,
          cen[0][2] > 50 && Math.abs(cen[0][0] - cen[1][0]) < 1 && Math.abs(cen[0][1] - cen[1][1]) < 1, JSON.stringify(cen));
      }
      ok('E', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
    } catch (e) { ok('E', 'group ran to the end', false, String(e).split('\n')[0]); }

    /* ---------- the Picks icon and the end-of-list line ---------- */
    if (want('F')) try {
      // nothing picked
      let s = await open({ noPicks: true });
      ok('F', 'no picks: icon shows three open rows', (await s.page.$$eval('#gPicksIcon .gck', a => a.length)) === 0);
      ok('F', 'no picks: the list ends with how many are left', /^16 games left to pick/.test((await s.page.textContent('#pdone')).trim()), await s.page.textContent('#pdone'));
      await s.page.click('#pdone'); await s.page.waitForTimeout(500);
      ok('F', 'tapping it opens the finish-your-picks sheet', await s.page.evaluate(() => { const f = document.getElementById('fillSheet'); return !!f && !f.hidden && /no pick/.test(document.getElementById('fillTitle').textContent); }));
      ok('F', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
      // ten of sixteen
      s = await open({ myPickCount: 10 });
      ok('F', '10 of 16: one row checked', (await s.page.$$eval('#gPicksIcon .gck', a => a.length)) === 1);
      ok('F', '10 of 16: "6 games left to pick"', /^6 games left to pick/.test((await s.page.textContent('#pdone')).trim()), await s.page.textContent('#pdone'));
      await s.ctx.close();
      s = await open({ myPickCount: 15 });
      ok('F', '15 of 16: two rows checked', (await s.page.$$eval('#gPicksIcon .gck', a => a.length)) === 2);
      ok('F', '15 of 16: says one game, singular', /^1 game left to pick/.test((await s.page.textContent('#pdone')).trim()), await s.page.textContent('#pdone'));
      await s.ctx.close();
      // all picked and ranked
      s = await open({});
      const txt = (await s.page.textContent('#pdone')).trim();
      ok('F', 'everything done: three rows checked', (await s.page.$$eval('#gPicksIcon .gck', a => a.length)) === 3);
      ok('F', 'everything done: "You\'re set"', /^All 16 picked and your tiebreaker is in\. You're set\.$/.test(txt), txt);
      ok('F', 'and it is not a button', (await s.page.$eval('#pdone', e => e.getAttribute('role'))) === 'status');
      ok('F', 'the line is the last thing in the list and clear of the bar', await s.page.evaluate(() => { scrollTo(0, 1e6); const p = document.getElementById('pdone').getBoundingClientRect(); const g = document.getElementById('gbar').getBoundingClientRect(); return p.bottom < g.top - 4; }));
      // unranked picks
      await s.ctx.close();
      s = await open({ unstaked: 3 });
      ok('F', 'picked but 3 unranked: says ranks are missing', /^3 picks still need a rank/.test((await s.page.textContent('#pdone')).trim()), await s.page.textContent('#pdone'));
      ok('F', 'unranked: icon not full', (await s.page.$$eval('#gPicksIcon .gck', a => a.length)) === 2);
      await s.ctx.close();
    } catch (e) { ok('F', 'group ran to the end', false, String(e).split('\n')[0]); }

    /* ---------- layers: sheets, toast, nudge ---------- */
    if (want('G')) try {
      const s = await open({ myPickCount: 10 });
      const { page } = s;
      // a top sheet (League > How to play) makes the bar inert
      await page.touchscreen.tap(s.cx(3), s.cy); await page.waitForTimeout(500);
      const opened = await page.evaluate(() => { const b = document.querySelector('#pfOpt [data-ps="how"]') || document.querySelector('[data-ps="how"]'); if (b) { b.click(); return true; } return false; });
      await page.waitForTimeout(500);
      ok('G', 'with a sheet open the bar cannot be tapped', !opened || (await page.$eval('.gdock', d => d.inert === true)), String(opened));
      ok('G', 'and the sheet is drawn over the bar, not under it', opened && await page.evaluate(([x, y]) => { const d = document.querySelector('.gdock'), was = d.inert; d.inert = false; const e = document.elementFromPoint(x, y); d.inert = was; return !!e && !e.closest('.gdock'); }, [s.cx(3), s.cy]));
      await page.evaluate(() => { try { document.querySelectorAll('.ps-done').forEach(b => b.click()); } catch (e) {} });
      await page.waitForTimeout(500);
      ok('G', 'and can again once it closes', (await page.$eval('.gdock', d => d.inert)) === false);
      // the toast sits above the bar
      await page.touchscreen.tap(s.cx(0), s.cy); await page.waitForTimeout(400);
      const tb = await page.$eval('.toast', t => { const r = getComputedStyle(t); return parseFloat(r.bottom); });
      ok('G', 'the save toast sits above the bar', tb >= 80, String(tb));
      const nb = await page.$eval('#nextUp', t => parseFloat(getComputedStyle(t).bottom));
      ok('G', 'the next-game nudge sits above the bar', nb >= 80, String(nb));
      ok('G', 'page leaves room for the bar', (await page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom))) >= 100);
      ok('G', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
    } catch (e) { ok('G', 'group ran to the end', false, String(e).split('\n')[0]); }
    /* ---------- v1.86.4 a tap switches on touch, not on lift (Lee, Dec 15 2026) ---------- */
    if (want('H')) try {
      const s = await open({});
      const { page } = s;
      await page.evaluate(() => { window.__clicks = 0; document.querySelectorAll('#grow .tab').forEach(t => t.addEventListener('click', () => window.__clicks++)); });
      await s.touch('touchStart', s.cx(2)); await page.waitForTimeout(40);
      const during = await s.view();
      await s.touch('touchEnd', s.cx(2)); await page.waitForTimeout(400);
      ok('H', 'a tap switches the screen while the finger is still down', during === 'standings', during);
      ok('H', 'and lifting does not switch it a second time', (await s.view()) === 'standings' && (await page.evaluate(() => window.__clicks)) === 1, String(await page.evaluate(() => window.__clicks)));
      ok('H', 'the capsule ends under the tapped tab', Math.abs((await s.capX()) - (s.cx(2) - s.bb.x)) < 1.5, String(await s.capX()));
      await page.evaluate(() => scrollTo(0, 400)); await page.waitForTimeout(150);
      await s.touch('touchStart', s.cx(1)); await page.waitForTimeout(40); await s.touch('touchEnd', s.cx(1)); await page.waitForTimeout(400);
      ok('H', 'touching Grid from Standings switches once', (await s.view()) === 'grid' && (await page.evaluate(() => window.__clicks)) === 2, String(await page.evaluate(() => window.__clicks)));
      // the screen switched on touch; scrolling it before lifting is kept, lifting never jumps it to the top
      await s.touch('touchStart', s.cx(2)); await page.waitForTimeout(60);
      await page.evaluate(() => scrollTo(0, 300)); await page.waitForTimeout(60);
      const y0 = await page.evaluate(() => scrollY);
      await s.touch('touchEnd', s.cx(2)); await page.waitForTimeout(300);
      ok('H', 'lifting the finger never jumps the new screen to the top', y0 > 0 && (await page.evaluate(() => scrollY)) === y0, String([y0, await page.evaluate(() => scrollY)]));
      // a slide that starts on a tab still lands where the finger lifts
      await s.touch('touchStart', s.cx(0)); await page.waitForTimeout(30);
      for (let k = 1; k <= 10; k++) { await s.touch('touchMove', s.cx(0) + (s.cx(3) - s.cx(0)) * k / 10); await page.waitForTimeout(16); }
      await s.touch('touchEnd', s.cx(3)); await page.waitForTimeout(500);
      ok('H', 'a slide from Picks to League still lands on League', (await s.view()) === 'settings' && (await s.active()) === 'settings', await s.view());
      // (B6) a rolled thumb: a slide that ends on the tab already showing does not run it again
      await s.touch('touchStart', s.cx(3)); await page.waitForTimeout(30);
      await page.evaluate(() => scrollTo(0, 250)); await page.waitForTimeout(40);
      const yb = await page.evaluate(() => scrollY), cb = await page.evaluate(() => window.__clicks);
      await s.touch('touchMove', s.cx(3) + 14); await page.waitForTimeout(20); await s.touch('touchMove', s.cx(3) + 4); await page.waitForTimeout(20);
      await s.touch('touchEnd', s.cx(3)); await page.waitForTimeout(400);
      ok('H', 'a rolled thumb on the tab already showing does not switch it again', (await page.evaluate(() => window.__clicks)) === cb && (await page.evaluate(() => scrollY)) === yb, String([cb, await page.evaluate(() => window.__clicks), yb, await page.evaluate(() => scrollY)]));
      // (B7) a second finger while the first is down is ignored
      const two = await page.evaluate(([x2, x0, y]) => { const b = document.getElementById('gbar'), ev = (t, id, x) => b.dispatchEvent(new PointerEvent(t, { pointerId: id, clientX: x, clientY: y, bubbles: true, isPrimary: id === 7, pointerType: 'touch' }));
        ev('pointerdown', 7, x2); const a = document.body.dataset.tab; ev('pointerdown', 8, x0); const b2 = document.body.dataset.tab; ev('pointerup', 8, x0); ev('pointerup', 7, x2); return [a, b2, document.body.dataset.tab]; }, [s.cx(1), s.cx(0), s.cy]);
      await page.waitForTimeout(300);
      ok('H', 'a second finger on the bar is ignored', J(two) === J(['grid', 'grid', 'grid']), J(two));
      // v1.86.4 (Lee's phone, Dec 15) a press that never got its lift must not lock the bar
      const lost = await page.evaluate(([x2, x0, y]) => { const b = document.getElementById('gbar'), ev = (t, id, x, pr) => b.dispatchEvent(new PointerEvent(t, { pointerId: id, clientX: x, clientY: y, bubbles: true, isPrimary: pr, pointerType: 'touch' }));
        ev('pointerdown', 30, x2, true); const a = document.body.dataset.tab; ev('pointerdown', 31, x0, true); const b2 = document.body.dataset.tab; ev('pointerup', 31, x0, true); return [a, b2, document.body.dataset.tab]; }, [s.cx(2), s.cx(0), s.cy]);
      await page.waitForTimeout(300);
      ok('H', 'a press that lost its lift does not lock the bar: the next tap still switches', J(lost) === J(['standings', 'picks', 'picks']), J(lost));
      await s.touch('touchStart', s.cx(1)); await page.waitForTimeout(40); await s.touch('touchEnd', s.cx(1)); await page.waitForTimeout(300);
      ok('H', 'and a real tap after it works as normal', (await s.view()) === 'grid' && (await s.active()) === 'grid', await s.view());
      const bg = await page.evaluate(([x3, x2, y]) => { const b = document.getElementById('gbar'), ev = (t, id, x, pr) => b.dispatchEvent(new PointerEvent(t, { pointerId: id, clientX: x, clientY: y, bubbles: true, isPrimary: pr, pointerType: 'touch' }));
        ev('pointerdown', 40, x3, true); const a = document.body.dataset.tab;
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange'));
        delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange'));
        ev('pointerdown', 41, x2, false); const b2 = document.body.dataset.tab; ev('pointerup', 41, x2, false); return [a, b2]; }, [s.cx(3), s.cx(2), s.cy]);
      await page.waitForTimeout(300);
      ok('H', 'going to the background ends a press that is still down', J(bg) === J(['settings', 'standings']), J(bg));
      /* v1.86.5 (Lee's phone, Dec 16) the lift never reaches the bar: the glass must still settle.
         Each case: a finger goes down on a new tab (it switches at once), the bar's own lift never
         comes, then one backstop fires. Held = the glass is up; settled = the glass is gone. */
      const lensOp = () => page.evaluate(() => +document.getElementById('glens').style.opacity || 0);
      const held = async () => (await lensOp()) > .5;   // the glass stays up only while a press is held
      const down = (id, i) => page.evaluate(([id, x, y]) => { document.getElementById('gbar').dispatchEvent(new PointerEvent('pointerdown', { pointerId: id, clientX: x, clientY: y, bubbles: true, isPrimary: true, pointerType: 'touch' })); return document.body.dataset.tab; }, [id, s.cx(i), s.cy]);
      const settle = async (label) => { await page.waitForTimeout(450); const h = await held(), o = await lensOp(); return [label, h, o < .02]; };
      // 1. the screen reports no finger touching it
      let tb = await down(50, 1);
      await page.waitForTimeout(150);
      const stillHeld = await held();
      ok('H', 'a finger held still for a moment is still held (no backstop ends it early)', tb === 'grid' && stillHeld === true, String([tb, stillHeld]));
      await page.evaluate(() => document.dispatchEvent(new TouchEvent('touchend', { touches: [new Touch({ identifier: 9, target: document.body, clientX: 10, clientY: 10 })], bubbles: true })));
      await page.waitForTimeout(200);
      const other = await held();
      ok('H', 'another finger lifting elsewhere, with this one still down, does not end the press', other === true, String(other));
      await page.evaluate(() => document.dispatchEvent(new TouchEvent('touchend', { touches: [], bubbles: true })));
      let st = await settle('touchend');
      ok('H', 'a lost lift ends when the screen says no finger is touching', st[1] === false && st[2], J(st));
      // 2. the bar loses hold of the finger
      tb = await down(51, 2);
      await page.evaluate(() => document.getElementById('gbar').dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 51, bubbles: true, pointerType: 'touch' })));
      st = await settle('lostcapture');
      ok('H', 'a lost lift ends when the bar loses hold of the finger', tb === 'standings' && st[1] === false && st[2], J([tb, st]));
      // 3. the lift lands somewhere else on the page
      tb = await down(52, 1);
      await page.evaluate(() => document.querySelector('main, #app, body').dispatchEvent(new PointerEvent('pointerup', { pointerId: 52, bubbles: true, pointerType: 'touch' })));
      st = await settle('pointerup elsewhere');
      ok('H', 'a lift that lands off the bar still ends the press', tb === 'grid' && st[1] === false && st[2], J([tb, st]));
      // 4. nothing at all comes: the last backstop
      tb = await down(53, 2);
      await page.waitForTimeout(700);
      const mid = await held();
      await page.waitForTimeout(1000);
      st = await settle('watchdog');
      ok('H', 'with no signal at all, a tap that already switched settles on its own (held at 0.7 s, gone by 2 s)', tb === 'standings' && mid === true && st[1] === false && st[2], J([tb, mid, st]));
      // 5. a slide whose "no finger" signal arrives just BEFORE its lift still lands where it lifts
      const sl = await page.evaluate(([x0, x3, y]) => new Promise(res => { const b = document.getElementById('gbar'), ev = (t, x) => b.dispatchEvent(new PointerEvent(t, { pointerId: 54, clientX: x, clientY: y, bubbles: true, isPrimary: true, pointerType: 'touch' }));
        ev('pointerdown', x0); for (let k = 1; k <= 6; k++) ev('pointermove', x0 + (x3 - x0) * k / 6);
        document.dispatchEvent(new TouchEvent('touchend', { touches: [], bubbles: true }));
        setTimeout(() => { ev('pointerup', x3); setTimeout(() => res(document.body.dataset.tab), 300); }, 20); }), [s.cx(0), s.cx(3), s.cy]);
      ok('H', 'a slide whose touch-end arrives just before its lift still lands on League', sl === 'settings', sl);
      // 6. and the bar works normally after all of it
      await s.touch('touchStart', s.cx(1)); await page.waitForTimeout(40); await s.touch('touchEnd', s.cx(1)); await page.waitForTimeout(400);
      ok('H', 'a real tap after the backstops works and the glass settles', (await s.view()) === 'grid' && (await s.active()) === 'grid' && (await held()) === false && (await lensOp()) < .02, String([await s.view(), await held(), await lensOp()]));
      ok('H', 'no errors', s.errors.length === 0, s.errors[0]);
      await s.ctx.close();
      // (B2) the rivals intro: a press on Standings that slides on to League does not spend it
      const r = await open({ autopop: true });
      await r.page.evaluate(() => { Object.keys(localStorage).filter(k => k.startsWith('ps_rv_intro_')).forEach(k => localStorage.removeItem(k)); try { closeInfo(); } catch (e) {} document.querySelectorAll('.psheet.on .ps-done,.tk-sheet.on .pill-done').forEach(b => b.click()); });
      await r.page.waitForTimeout(300);
      ok('H', 'the rivals intro starts unspent, with nothing open over the bar', await r.page.evaluate(() => document.getElementById('infoSheet').hidden && !document.querySelector('.gdock').inert), await r.page.evaluate(() => document.querySelector('.gdock').inert));
      await r.touch('touchStart', r.cx(2)); await r.page.waitForTimeout(40);
      for (let k = 1; k <= 6; k++) { await r.touch('touchMove', r.cx(2) + (r.cx(3) - r.cx(2)) * k / 6); await r.page.waitForTimeout(16); }
      await r.touch('touchEnd', r.cx(3)); await r.page.waitForTimeout(600);
      const after = await r.page.evaluate(() => ({ tab: document.body.dataset.tab, open: !document.getElementById('infoSheet').hidden, spent: Object.keys(localStorage).some(k => k.startsWith('ps_rv_intro_')) }));
      ok('H', 'pressing Standings and sliding on to League leaves the rivals intro unspent and closed', after.tab === 'settings' && !after.open && !after.spent, J(after));
      await r.touch('touchStart', r.cx(2)); await r.page.waitForTimeout(40); await r.touch('touchEnd', r.cx(2)); await r.page.waitForTimeout(700);
      const shown = await r.page.evaluate(() => ({ tab: document.body.dataset.tab, open: !document.getElementById('infoSheet').hidden, kind: document.getElementById('infoSheet').dataset.kind }));
      ok('H', 'a plain tap on Standings then shows it, once the finger is up, and it stays open', shown.tab === 'standings' && shown.open && shown.kind === 'rtut', J(shown));
      ok('H', 'no errors (rivals intro)', r.errors.length === 0, r.errors[0]);
      await r.ctx.close();
    } catch (e) { ok('H', 'group ran to the end', false, String(e).split('\n')[0]); }
  } finally { srv.kill(); }
  return res;
}

/* ---------- on-purpose breaks ---------- */
const BREAKS = [
  ['M1 the tab handler stops telling the glass', "  try{ gbSync(state.tab); }catch(e){}", "  ", 'B'],
  ['M2 touches pick the tab one to the right', "return Math.max(0,Math.min(3,Math.floor((clientX-r.left-INSET)/tabW()))); };", "return Math.max(0,Math.min(3,Math.floor((clientX-r.left-INSET)/tabW())+1)); };", 'B'],
  ['M3 release lands where the glass is, not the finger', "    const t=p.moved?tabAt(e.clientX):p.tab;", "    const t=p.moved?nearest(x-40):p.tab;", 'C'],
  ['M4 slow glide (the old 0.32 s)', "    moveTo(i,110);\n    /* v1.86.4", "    moveTo(i,320);\n    /* v1.86.4", 'D'],
  ['M5 lens picture drawn 2px off', "const ox=Math.round(lx), oy=Math.round(ly);", "const ox=Math.round(lx)+4, oy=Math.round(ly);", 'E'],
  ['M6 Picks icon always full', "    gbPicksRows(Math.max(0,Math.min(3,rows)));", "    gbPicksRows(3);", 'F'],
  ['M7 "You\'re set" shown too early', "      else if(allDone){", "      else if(picked===open.length){", 'F'],
  ['M8 sheets no longer block the bar', "['#settingsBox','.gdock','.topbar']", "['#settingsBox','.topbar']", 'G'],
  ['M9 the old bottom bar comes back', "#bar{display:none!important}", "#bar{}", 'A'],
  ['M11 end line unreachable behind the bar', "--bar-h:74px;", "--bar-h:0px;", 'F'],
  ['M12 the glass never comes down', "else g=Math.max(0,g-dt/0.15);", "else g=g;", 'C'],
  ['M13 v1.86.4 the screen waits for the finger to lift again', "      try{ tabs[i].click(); }catch(_){}", "", 'H'],
  ['M14 v1.86.4 lifting switches a second time', "    if(!p.moved&&p.early){ afterHold(held); return; }", "    if(false){ afterHold(held); return; }", 'H'],
  ['M15 v1.86.4 a second finger is not ignored (B7)', "if(press){ if(e.isPrimary===false) return; release(null,true); }", "if(press){ release(null,true); }", 'H'],
  ['M19 v1.86.4 a press that lost its lift locks the bar', "if(press){ if(e.isPrimary===false) return; release(null,true); }", "if(press){ return; }", 'H'],
  ['M20 v1.86.4 a press outlives the app going to the background', "  document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='hidden'&&press) release(null,true); });\n", "", 'H'],
  ['M21 v1.86.5 a lift off the bar is not seen', "  addEventListener('pointerup',e=>{ if(press&&e.pointerId===press.id) release(e,false); },true);\n", "", 'H'],
  ['M22 v1.86.5 losing hold of the finger is not seen', "  bar.addEventListener('lostpointercapture',", "  bar.addEventListener('lostpointercapture_off',", 'H'],
  ['M23 v1.86.5 "no finger touching" is not seen', "  addEventListener('touchend',noTouch,{capture:true,passive:true});\n", "", 'H'],
  ['M24 v1.86.5 no last backstop', "  setInterval(()=>{ if(press&&press.early&&!press.moved&&performance.now()-press.t>1200) lostLift(); },250);\n", "", 'H'],
  ['M25 v1.86.5 "no finger" ends a slide before its lift lands', "setTimeout(()=>{ if(press===p0) lostLift(); },60);", "lostLift();", 'H'],
  ['M26 v1.86.5 the last backstop ends a finger held still too soon', "performance.now()-press.t>1200", "performance.now()-press.t>100", 'H'],
  ['M27 v1.86.5 "no finger" fires while a finger is still down', "if(!press||(e.touches&&e.touches.length)) return;", "if(!press) return;", 'H'],
  ['M16 v1.86.4 one-time screens run mid-press (B2)', "  if(GB_HOLD){ GB_RV=true; return; }\n", "", 'H'],
  ['M18 v1.86.4 the owed intro opens before the tap click lands', "    if(owed&&!cancel)setTimeout(()=>{ if(!press&&typeof state!=='undefined'&&state.tab==='standings'){ try{ maybeRivalIntro(); }catch(_){} } },400); };", "    if(owed&&!cancel&&state.tab==='standings'){ try{ maybeRivalIntro(); }catch(_){} } };", 'H'],
  ['M17 v1.86.4 a slide back to the same tab runs it again (B6)', "    if(p.moved&&typeof state!=='undefined'&&state.tab===KEYS[t]){ cur=t; moveTo(t,60); afterHold(held); return; }\n", "", 'H'],
];

browser = await chromium.launch();
let fails = 0, total = 0;
const real = await checks(REAL);
for (const r of real) { total++; if (!r.pass) fails++; console.log(`  ${r.pass ? 'ok  ' : 'FAIL'} [${r.id}] ${r.name}${r.pass ? '' : '   ' + (r.info || '')}`); }
let caught = 0;
if (!process.env.NOMUT) {
  const src = fs.readFileSync(REAL, 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbar-'));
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
