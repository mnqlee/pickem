/* WHAT'S NEW (Lee, Dec 16 2026). The Weekly Wrap's paper listing what changed, each
   with a small picture of the real thing, then what is coming in January.

   Once per player; never on a visit where the Weekly Wrap opens; never over a sheet;
   never for a brand new player (their welcome screens are their what's new); never
   with pop-ups off; and the rivals intro never opens over it.

     node scripts/test/whatsnew.ui.test.mjs     (NOMUT=1 skips the breaks)

   Starts its own app-serve on WN_PORT (default 8735). */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;
const REAL = ROOT + 'index.html';
const PORT = +(process.env.WN_PORT || 8735), BASE = 'http://127.0.0.1:' + PORT;
const D = 864e5, H = 3600e3, J = JSON.stringify;
const soon = () => new Date(Date.now() + 3 * D).toISOString();
const tuesday = () => new Date(Date.now() - (5 * D + 6 * H)).toISOString();   // week 1 just finished: its Wrap is due
let browser;

async function serve(appFile) {
  const p = spawn('node', [new URL('app-serve.mjs', import.meta.url).pathname], { env: { ...process.env, APP_FILE: appFile, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('server did not start')), 15000); p.stdout.on('data', d => { if (String(d).includes('ready')) { clearTimeout(t); res(); } }); });
  return p;
}
async function open(plan, o = {}) {
  const ctx = o.ctx || await browser.newContext({ viewport: { width: o.w || 390, height: o.h || 844 } });
  if (!o.ctx && o.onboarded !== false) await ctx.addInitScript(() => { try { localStorage.setItem('ps_onboarded', '1'); } catch (e) {} });
  const page = await ctx.newPage(); page.setDefaultTimeout(6000);
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  if (!o.ctx) await page.request.post(BASE + '/__plan', { data: { weeks: 2, gamesPerWeek: 12, playerCount: 8, whatsNew: true, autopop: true, ...plan } });
  await page.goto(BASE + '/'); await page.waitForTimeout(o.wait || 4200);
  const on = () => page.evaluate(() => { const o = document.getElementById('wnOv'); return !!o && !o.hidden; });
  return { ctx, page, errors, on };
}

async function checks(appFile, only) {
  const res = [];
  const ok = (id, name, pass, info) => { if (!only || only.includes(id)) res.push({ id, name, pass: !!pass, info }); };
  const run = id => !only || only.includes(id);
  const srv = await serve(appFile);
  try {
    if (run('A')) {   // the paper itself
      const a = await open({ startISO: soon() });
      ok('A', 'it opens by itself on the first visit after the update', await a.on());
      const p = await a.page.evaluate(() => {
        const c = document.getElementById('wnCard'), it = [...c.querySelectorAll('.wn-items > .wn-it')], nx = [...c.querySelectorAll('.wn-next .wn-it')];
        const first = document.querySelector('#slate .card .match'), look = c.querySelector('.wn-look .match');
        const codes = m => m ? [...m.querySelectorAll('.side')].map(s => (s.querySelector('[class*="badge"], .bd, .tm, .code') || s).innerText.split('\n')[0].trim()).join('|') : '';
        const cs = getComputedStyle(c);
        return { labs: it.map(x => x.querySelector('small').textContent), next: nx.map(x => x.querySelector('small').textContent),
          ver: (c.querySelector('.ear b') || {}).textContent, page: (document.querySelector('meta[name="app-version"]') || {}).content,
          look: !!look, same: !!look && !!first && look.innerText.replace(/\s+/g, ' ') === first.innerText.replace(/\s+/g, ' '),
          ids: c.querySelectorAll('[id]').length, sub: [...c.querySelectorAll('.wn-sg span')].map(s => s.textContent),
          realSub: [...document.querySelectorAll('#subSeg button')].filter(b => !b.classList.contains('hide')).map(b => b.textContent.trim()),
          bar: [...c.querySelectorAll('.wn-gb > span')].map(s => [...s.childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue).join('').trim()),
          chip: (c.querySelector('.wn-pv .cchip') || {}).textContent || '', ranks: c.querySelectorAll('.wn-rk .stampchip').length,
          text: c.innerText, h: c.getBoundingClientRect().height, sh: c.scrollHeight, ch: c.clientHeight, oy: cs.overflowY,
          btn: (() => { const b = document.getElementById('wnClose').getBoundingClientRect(); return { top: b.top, bottom: b.bottom, vh: innerHeight }; })(),
          lookH: (c.querySelector('.wn-look') || { getBoundingClientRect: () => ({ height: 0 }) }).getBoundingClientRect().height };
      });
      ok('A', 'seven things that changed, in order', J(p.labs) === J(['The look', 'The tab bar', 'The ranks', 'The pool bar', 'Rivals', 'League tab', 'Under the hood']), J(p.labs));
      ok('A', 'and six coming in January, Road to the Super Bowl first', J(p.next) === J(['Road to the Super Bowl', 'League history', 'What you need', 'My pick history', 'Avatars', 'League dues']), J(p.next));
      ok('A', 'the Road to the Super Bowl line says how it works: 13 ranks, each once, rank 1 pays 13 points', /13 ranks/.test(p.text) && /Use each rank once/.test(p.text) && /Rank 1 pays 13 points/.test(p.text), '');
      ok('A', 'League history names the trophy case and the Wooden Spoon', /trophy case/i.test(p.text) && /Wooden Spoon/.test(p.text), '');
      ok('A', 'the version box is this page\'s own version', p.ver && p.page && p.ver === p.page.replace(/^v/, ''), J([p.ver, p.page]));
      ok('A', 'The look is a copy of the first real card on Picks (its own colors), with no ids', p.look && p.same && p.ids === 0, J([p.look, p.same, p.ids]));
      ok('A', 'and shown small: 70% of the card', p.lookH > 40 && p.lookH < 90, String(p.lookH));
      ok('A', 'the copied pictures cannot be reached or tapped (inert)', await a.page.evaluate(() => { const w = document.querySelector('#wnCard .wn-look'); return !!w && !!w.closest('[inert]'); }), '');
      /* v1.86.6 (Lee's phone, Dec 17) the preview shows a picked side in its team's own color */
      const lit = await a.page.evaluate(() => { const w = document.querySelector('#wnCard .wn-look .side.won'); return w ? getComputedStyle(w).backgroundColor : null; });
      ok('A', 'The look shows a picked side in its team\'s own color (not two white panels)', !!lit && lit !== 'rgba(0, 0, 0, 0)' && !/^rgb\(2[2-5]\d, 2[2-5]\d, 2[2-5]\d\)$/.test(lit), String(lit));
      ok('A', 'League tab shows the sub tabs this player has, and no Help', J(p.sub) === J(p.realSub) && !p.sub.includes('Help'), J([p.sub, p.realSub]));
      ok('A', 'the tab bar preview is the four real tabs', J(p.bar) === J(['Picks', 'Grid', 'Standings', 'League']), J(p.bar));
      ok('A', 'the pool bar preview is the real chip, and the ranks preview the real 16 boxes', /^[A-Z]{2,3} 4%$/.test(p.chip.trim()) && p.ranks === 16, J([p.chip, p.ranks]));
      ok('A', 'it promises no photos (Lee, Dec 11: avatars and initials only)', !/photo|picture|selfie(?!s required)/i.test(p.text) && /\bavatars\b/i.test(p.text), "");
      ok('A', 'no em dash anywhere, and every points figure says points', !/—/.test(p.text) && !/\d+ pts\b/.test(p.text), '');
      ok('A', 'the paper scrolls, and the button stays on screen under it', p.oy === 'auto' && p.sh > p.ch && p.btn.bottom <= p.btn.vh && p.btn.top > 0, J(p));
      await a.page.evaluate(() => { const c = document.getElementById('wnCard'); c.scrollTop = c.scrollHeight; }); await a.page.waitForTimeout(200);
      ok('A', 'scrolled to the end: the footer, then Report a problem privately', /It goes privately to Pick.em support\.$/.test((await a.page.evaluate(() => document.querySelector('.wn-foot').innerText.trim()))), '');
      await a.page.click('#wnClose'); await a.page.waitForTimeout(300);
      ok('A', 'Back to the picks closes it and the page scrolls again', !(await a.on()) && await a.page.evaluate(() => document.body.style.overflow === ''));
      const b = await open({}, { ctx: a.ctx });
      ok('A', 'it does not open a second time', !(await b.on()));
      ok('A', 'no page errors', a.errors.length + b.errors.length === 0, a.errors[0] || b.errors[0]);
      await a.ctx.close();
      const s = await open({ startISO: soon() }, { w: 320, h: 568 });
      const g = await s.page.evaluate(() => { const b = document.getElementById('wnClose').getBoundingClientRect(), c = document.getElementById('wnCard').getBoundingClientRect();
        return { btn: b.bottom, vh: innerHeight, cardTop: c.top, sw: document.documentElement.scrollWidth - innerWidth, cw: c.width }; });
      ok('A', 'on a 320 x 568 phone the paper and the button both fit, no sideways scroll', (await s.on()) && g.btn <= g.vh && g.cardTop >= 0 && g.sw <= 0 && g.cw <= 320, J(g));
      await s.page.keyboard.press('Escape'); await s.page.waitForTimeout(250);
      ok('A', 'Escape closes it', !(await s.on()));
      await s.ctx.close();
    }
    if (run('B')) {   // never stacks
      const a = await open({ startISO: tuesday(), weeks: 3, gamesPerWeek: 16, playerCount: 8 });
      const both = await a.page.evaluate(() => ({ wrap: !document.getElementById('wrapOv').hidden, wn: !document.getElementById('wnOv').hidden, seen: localStorage.getItem('ps_wn_2026_12b') }));
      ok('B', 'the visit the Weekly Wrap opens, What\'s new waits (and is not spent)', both.wrap && !both.wn && !both.seen, J(both));
      await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(300);
      const b = await open({}, { ctx: a.ctx });
      ok('B', 'it opens on the next visit', await b.on());
      await a.ctx.close();
      // the rivals intro waits for it
      const c = await open({ startISO: soon() });
      await c.page.evaluate(() => { Object.keys(localStorage).filter(k => k.startsWith('ps_rv_intro_')).forEach(k => localStorage.removeItem(k)); document.querySelector('.tab[data-tab="standings"]').click(); });
      await c.page.waitForTimeout(800);
      const r = await c.page.evaluate(() => ({ wn: !document.getElementById('wnOv').hidden, info: !document.getElementById('infoSheet').hidden, spent: Object.keys(localStorage).some(k => k.startsWith('ps_rv_intro_')) }));
      ok('B', 'the rivals intro never opens over it, and is not spent', r.wn && !r.info && !r.spent, J(r));
      ok('B', 'no page errors', a.errors.length + c.errors.length === 0, a.errors[0] || c.errors[0]);
      await c.ctx.close();
      /* Lee, Dec 17: he never saw it. Last week's Wrap was due but he had no picks in it, so the
         Wrap had nothing to show and never opened, yet it still counted as "the Wrap had this
         visit" on every open for six days. Only a Wrap that really opens may hold it back. */
      const d = await open({ startISO: tuesday(), weeks: 3, gamesPerWeek: 16, playerCount: 8, noPicks: true, sitOut: ['u_0'] });
      const z = await d.page.evaluate(() => ({ wrap: !document.getElementById('wrapOv').hidden, wn: !document.getElementById('wnOv').hidden }));
      ok('B', 'a Wrap that is due but has nothing to show (no picks that week) does not hold it back', !z.wrap && z.wn, J(z));
      ok('B', 'no page errors (no picks)', d.errors.length === 0, d.errors[0]);
      await d.ctx.close();
    }
    if (run('C')) {   // who never sees it
      const a = await open({ startISO: soon(), joinWasNew: true }, { onboarded: false });
      const x = await a.page.evaluate(() => ({ wn: !document.getElementById('wnOv').hidden, seen: localStorage.getItem('ps_wn_2026_12b') }));
      ok('C', 'a brand new player never sees it (the welcome screens are theirs), and it is marked seen', !x.wn && x.seen === '1', J(x));
      await a.ctx.close();
      /* v1.86.6 (Lee's phone, Dec 17) nothing picked yet this week: the preview is still in color */
      const np = await open({ startISO: soon(), noPicks: true });
      const npx = await np.page.evaluate(() => { const w = document.querySelector('#wnCard .wn-look .side.won'), other = document.querySelector('#wnCard .wn-look .side.lost');
        return { on: !document.getElementById('wnOv').hidden, bg: w ? getComputedStyle(w).backgroundColor : null, other: !!other, slateLit: !!document.querySelector('#slate .match.lit') }; });
      ok('C', 'with nothing picked, The look is still drawn picked: one side in team color, the other washed', npx.on && !npx.slateLit && !!npx.bg && npx.bg !== 'rgba(0, 0, 0, 0)' && !/^rgb\(2[2-5]\d, 2[2-5]\d, 2[2-5]\d\)$/.test(npx.bg) && npx.other, JSON.stringify(npx));
      await np.ctx.close();
      /* v1.86.6 (Fable 3.1) a player in the pool since September who signed out and back in, or is on a
         new phone, has no ps_onboarded on this phone. They are not new: they get it. */
      const r = await open({ startISO: soon() }, { onboarded: false });
      const rx = await r.page.evaluate(() => ({ wn: !document.getElementById('wnOv').hidden }));
      ok('C', 'an existing player signing in again (no ps_onboarded on this phone) does see it', rx.wn, J(rx));
      await r.ctx.close();
      /* v1.86.6 (Fable 3.2) seen only when CLOSED: a reload while it is up brings it back */
      const q = await open({ startISO: soon() });
      const q1 = await q.on();
      await q.page.reload(); await q.page.waitForTimeout(4200);
      ok('C', 'a reload while it is on screen does not spend it: it opens again', q1 && await q.on() && !(await q.page.evaluate(() => localStorage.getItem('ps_wn_2026_12b'))), '');
      await q.page.click('#wnClose'); await q.page.waitForTimeout(250);
      ok('C', 'closing it is what marks it seen', (await q.page.evaluate(() => localStorage.getItem('ps_wn_2026_12b'))) === '1');
      await q.ctx.close();
      /* v1.86.6 (Fable 3.3) a Wrap that throws while drawing does not count as opened */
      const w = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await w.addInitScript(() => { try { localStorage.setItem('ps_onboarded', '1'); } catch (e) {}
        const dsc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
        Object.defineProperty(Element.prototype, 'innerHTML', { configurable: true, get() { return dsc.get.call(this); },
          set(v) { if (this.id === 'wrapCard' && !window.__threw) { window.__threw = true; throw new Error('test: the wrap fails to draw'); } return dsc.set.call(this, v); } }); });
      const wp = await w.newPage(); wp.setDefaultTimeout(6000);
      await wp.route('**/*', rr => rr.request().url().startsWith(BASE) ? rr.continue() : rr.abort());
      await wp.request.post(BASE + '/__plan', { data: { weeks: 3, gamesPerWeek: 16, playerCount: 8, whatsNew: true, autopop: true, startISO: tuesday() } });
      await wp.goto(BASE + '/'); await wp.waitForTimeout(4200);
      const wx = await wp.evaluate(() => ({ threw: !!window.__threw, wrap: !document.getElementById('wrapOv').hidden, wn: !document.getElementById('wnOv').hidden }));
      ok('C', 'a Wrap that fails while drawing does not hold What\'s new back', wx.threw && !wx.wrap && wx.wn, J(wx));
      await w.close();
      /* v1.86.6 (Fable 3.4) slow reads, and the player is typing when they land: neither pops up */
      const t = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await t.addInitScript(() => { try { localStorage.setItem('ps_onboarded', '1'); } catch (e) {} });
      const tp = await t.newPage(); tp.setDefaultTimeout(8000);
      await tp.route('**/*', rr => rr.request().url().startsWith(BASE) ? rr.continue() : rr.abort());
      await tp.request.post(BASE + '/__plan', { data: { weeks: 3, gamesPerWeek: 16, playerCount: 8, whatsNew: true, autopop: true, startISO: tuesday(), delay: { getRevealed: 4500 } } });
      await tp.goto(BASE + '/');
      await tp.waitForFunction(() => document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
      await tp.evaluate(() => { let i = document.getElementById('tbin'); if (!i || !i.offsetWidth) { i = document.createElement('input'); i.id = '__typing'; document.getElementById('slate').prepend(i); } i.focus(); });
      await tp.waitForTimeout(7000);
      const tx = await tp.evaluate(() => ({ focus: document.activeElement && document.activeElement.tagName, wrap: !document.getElementById('wrapOv').hidden, wn: !document.getElementById('wnOv').hidden, wnSeen: localStorage.getItem('ps_wn_2026_12b') }));
      ok('C', 'while a box is being typed in, the late Wrap and What\'s new both wait (focus kept, nothing spent)', tx.focus === 'INPUT' && !tx.wrap && !tx.wn && !tx.wnSeen, J(tx));
      await t.close();
      const b = await open({ startISO: soon(), autopop: false });
      const y = await b.page.evaluate(() => ({ wn: !document.getElementById('wnOv').hidden, seen: localStorage.getItem('ps_wn_2026_12b') }));
      ok('C', 'with pop-ups switched off it does not open, and is kept for later', !y.wn && !y.seen, J(y));
      /* v1.86.6 (Fable re-check 3.1) a phone that has the OLD key from v1.86.5 still gets it, once */
      const ok1 = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ok1.addInitScript(() => { try { localStorage.setItem('ps_onboarded', '1'); if (!sessionStorage.getItem('__k')) { localStorage.setItem('ps_wn_2026_12', '1'); sessionStorage.setItem('__k', '1'); } } catch (e) {} });
      const okp = await ok1.newPage(); okp.setDefaultTimeout(6000);
      await okp.route('**/*', rr => rr.request().url().startsWith(BASE) ? rr.continue() : rr.abort());
      await okp.request.post(BASE + '/__plan', { data: { weeks: 2, gamesPerWeek: 12, playerCount: 8, whatsNew: true, autopop: true, startISO: soon() } });
      await okp.goto(BASE + '/'); await okp.waitForTimeout(4200);
      ok('C', 'a phone with the v1.86.5 key already set still gets it once (the key was renamed)', !(await okp.evaluate(() => document.getElementById('wnOv').hidden)), '');
      await ok1.close();
      /* v1.86.6 (Fable re-check 3.3) a box being read when the late Wrap lands stays open, and the Wrap waits */
      const ib = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ib.addInitScript(() => { try { localStorage.setItem('ps_onboarded', '1'); } catch (e) {} });
      const ibp = await ib.newPage(); ibp.setDefaultTimeout(8000);
      await ibp.route('**/*', rr => rr.request().url().startsWith(BASE) ? rr.continue() : rr.abort());
      await ibp.request.post(BASE + '/__plan', { data: { weeks: 3, gamesPerWeek: 16, playerCount: 8, whatsNew: true, autopop: true, startISO: tuesday(), delay: { getRevealed: 4500 } } });
      await ibp.goto(BASE + '/');
      await ibp.waitForFunction(() => document.querySelectorAll('#slate .card').length > 0, null, { timeout: 15000 });
      await ibp.waitForTimeout(2200);   // past the Wrap's own first look: it is now waiting on its reads
      await ibp.evaluate(() => { document.getElementById('infoSheet').hidden = false; });
      await ibp.waitForTimeout(5500);
      const ibx = await ibp.evaluate(() => ({ box: !document.getElementById('infoSheet').hidden, wrap: !document.getElementById('wrapOv').hidden }));
      ok('C', 'the box being read is not closed by the late Wrap, and the Wrap waits for the next open', ibx.box && !ibx.wrap, J(ibx));
      await ib.close();
      /* v1.86.6 (Fable re-check 3.2 and the last review's 3.2) the app's own update reload never lands under What's new or the Wrap */
      for (const [what, plan, sel] of [["What's new", { startISO: soon() }, 'wnOv'], ['the Weekly Wrap', { startISO: tuesday(), weeks: 3, gamesPerWeek: 16 }, 'wrapOv']]) {
        const uc = await browser.newContext({ viewport: { width: 390, height: 844 } });
        await uc.addInitScript(() => { try { localStorage.setItem('ps_onboarded', '1'); sessionStorage.setItem('__loads', String(+(sessionStorage.getItem('__loads') || 0) + 1)); } catch (e) {} });
        const up = await uc.newPage(); up.setDefaultTimeout(8000);
        await up.route('**/*', rr => rr.request().url().startsWith(BASE) ? rr.continue() : rr.abort());
        await up.request.post(BASE + '/__plan', { data: { weeks: 2, gamesPerWeek: 12, playerCount: 8, whatsNew: true, autopop: true, swVersion: 'v9.9.9', ...plan } });
        await up.goto(BASE + '/'); await up.waitForTimeout(6000);
        const ux = await up.evaluate(s => ({ open: !document.getElementById(s).hidden, loads: +sessionStorage.getItem('__loads') }), sel);
        ok('C', `a newer version waiting does not reload the app out from under ${what}`, ux.open && ux.loads === 1, J(ux));
        await uc.close();
      }
      ok('C', 'no page errors', a.errors.length + b.errors.length === 0, a.errors[0] || b.errors[0]);
      await b.ctx.close();
    }
  } catch (e) { ok(only ? only[0] : 'A', 'group ran to the end', false, String(e).split('\n')[0]); }
  finally { srv.kill(); }
  return res;
}

const BREAKS = [
  ['N1 it is never remembered', "  lsSet(WN_KEY,'1');   // ", "  //   // ", 'A'],
  ['N13 it is marked seen the moment it opens (a reload spends it)', "  requestAnimationFrame(()=>{ ov.classList.add('on'); try{ $('#wnClose').focus({preventScroll:true}); }catch(_){} });\n  return true;", "  requestAnimationFrame(()=>{ ov.classList.add('on'); try{ $('#wnClose').focus({preventScroll:true}); }catch(_){} });\n  lsSet(WN_KEY,'1');\n  return true;", 'C'],
  ['N14 a player without ps_onboarded is taken for brand new (the v1.86.5 rule)', [["function popBusy(){", "const __WF=(()=>{ try{ return !localStorage.getItem('ps_onboarded'); }catch(_){ return false; } })();\nfunction popBusy(){"], ["  if(window.PS&&PS.joinWasNew===true){", "  if(__WF||(window.PS&&PS.joinWasNew===true)){"]], null, 'C'],
  ['N15 a Wrap that throws while drawing still blocks it', "  }catch(e){ wrapOpenWk=null; console.warn('wrap draw failed',e); return; }", "  }catch(e){ console.warn('wrap draw failed',e); return; }", 'C'],
  ['N16 the late Wrap opens on someone typing', "  if(auto&&popBusy())return;", "", 'C'],
  ['N17 What\'s new opens on someone typing', "  if(popBusy())return false;", "", 'C'],
  ['N2 it opens over the Weekly Wrap', "  if(wrapShown||wrapOpenWk!=null)return false;", "", 'B'],
  ['N11 a Wrap that never opened still holds it back', "  if(wrapShown||wrapOpenWk!=null)return false;", "  if(wrapTried||wrapOpenWk!=null)return false;", 'B'],
  ['N12 it does not wait to see whether the Wrap opened', "Promise.resolve(wp).catch(()=>{}).then(()=>{ try{ maybeWhatsNew(); }catch(e){} });", "try{ maybeWhatsNew(); }catch(e){}", 'B'],
  ['N3 a brand new player gets it', "  if(window.PS&&PS.joinWasNew===true){ lsSet(WN_KEY,'1'); return false; }", "", 'C'],
  ['N4 pop-ups off are ignored', "  if(!autoPopOK())return false;\n  /* ", "  /* ", 'C'],
  ['N5 the rivals intro opens over it', "  if(typeof WN!=='undefined'&&WN.open)return;", "", 'B'],
  ['N20 the old key name comes back', "const WN_KEY='ps_wn_2026_12b';", "const WN_KEY='ps_wn_2026_12';", 'C'],
  ['N21 the late Wrap shuts the box being read first', "  if(auto&&popBusy())return;   // v1.86.6 looked at BEFORE closeInfo", "  closeInfo(); if(auto&&popBusy())return;   // v1.86.6 looked at BEFORE closeInfo", 'C'],
  ['N22 the update reload lands under the Wrap', "if((typeof WN!=='undefined'&&WN.open)||(typeof wrapOpenWk!=='undefined'&&wrapOpenWk!=null)){ updPending=true; return; }", "if(typeof WN!=='undefined'&&WN.open){ updPending=true; return; }", 'C'],
  ['N23 the update reload lands under What\'s new', "if((typeof WN!=='undefined'&&WN.open)||(typeof wrapOpenWk!=='undefined'&&wrapOpenWk!=null)){ updPending=true; return; }", "if(typeof wrapOpenWk!=='undefined'&&wrapOpenWk!=null){ updPending=true; return; }", 'C'],
  ['N24 the pictures can be tabbed into', "<div class=\"wn-pv\" aria-hidden=\"true\" inert>", "<div class=\"wn-pv\" aria-hidden=\"true\">", 'A'],
  ['N6 The look is a drawing, not the real card', "    if(m){ const c=m.cloneNode(true);", "    if(m){ const c=document.createElement('div');", 'A'],
  ['N18 The look copies an unpicked card (two white panels)', "  try{ let m=document.querySelector('#slate .card .match.lit');\n    if(!m){", "  try{ let m=document.querySelector('#slate .card .match');\n    if(false){", 'C'],
  ['N19 with nothing picked, the drawn card has no colors', "side(g.a,'l','won',`style=\"background:${TEAM(g.a)[2]}\"`,'Away',null,false,false)", "side(g.a,'l','',``,'Away',null,false,false)", 'C'],
  ['N7 the paper does not scroll', "max-height:calc(100dvh - 150px - var(--safe-t) - var(--safe-b));overflow-y:auto;", "", 'A'],
  ['N8 the League tab shows a Help tab', "(subs.length?subs:['League','Profile'])", "['League','Profile','Help']", 'A'],
  ['N9 the January list loses Road to the Super Bowl', "      ${it('Road to the Super Bowl',", "      ${'' && it('Road to the Super Bowl',", 'A'],
  ['N10 the Wrap is never let go first', "let wp=null; try{ wp=maybeAutoWrap(); }catch(e){} Promise.resolve(wp).catch(()=>{}).then(()=>{ try{ maybeWhatsNew(); }catch(e){} });", "try{ maybeWhatsNew(); }catch(e){} try{ maybeAutoWrap(); }catch(e){}", 'B'],
];

browser = await chromium.launch();
let fails = 0, total = 0;
const real = await checks(REAL);
for (const r of real) { total++; if (!r.pass) fails++; console.log(`  ${r.pass ? 'ok  ' : 'FAIL'} [${r.id}] ${r.name}${r.pass ? '' : '   ' + (r.info || '')}`); }
let caught = 0;
if (!process.env.NOMUT) {
  const src = fs.readFileSync(REAL, 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-'));
  for (const [name, find, repl, group] of BREAKS) {
    total++;
    /* a break may need two edits at once: find is then a list of [find, replace] pairs */
    const pairs = Array.isArray(find) ? find : [[find, repl]];
    if (pairs.some(([a]) => src.split(a).length !== 2)) { fails++; console.log(`  FAIL break ${name}: text to break not found exactly once`); continue; }
    const f = path.join(dir, 'index.html'); fs.writeFileSync(f, pairs.reduce((s, [a, b]) => s.replace(a, () => b), src));
    const r = await checks(f, [group]);
    const red = r.filter(x => !x.pass);
    if (red.length) { caught++; console.log(`  ok   break ${name}: caught by "${red[0].name}"`); }
    else { fails++; console.log(`  FAIL break ${name}: nothing turned red`); }
  }
}
await browser.close();
console.log(`\n${total - fails} passed, ${fails} failed${process.env.NOMUT ? '' : ` (${caught} of ${BREAKS.length} breaks caught)`}`);
process.exit(fails ? 1 : 0);
