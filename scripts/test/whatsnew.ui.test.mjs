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
      const both = await a.page.evaluate(() => ({ wrap: !document.getElementById('wrapOv').hidden, wn: !document.getElementById('wnOv').hidden, seen: localStorage.getItem('ps_wn_2026_12') }));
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
      const a = await open({ startISO: soon() }, { onboarded: false });
      const x = await a.page.evaluate(() => ({ wn: !document.getElementById('wnOv').hidden, seen: localStorage.getItem('ps_wn_2026_12') }));
      ok('C', 'a brand new player never sees it (the welcome screens are theirs), and it is marked seen', !x.wn && x.seen === '1', J(x));
      await a.ctx.close();
      const b = await open({ startISO: soon(), autopop: false });
      const y = await b.page.evaluate(() => ({ wn: !document.getElementById('wnOv').hidden, seen: localStorage.getItem('ps_wn_2026_12') }));
      ok('C', 'with pop-ups switched off it does not open, and is kept for later', !y.wn && !y.seen, J(y));
      ok('C', 'no page errors', a.errors.length + b.errors.length === 0, a.errors[0] || b.errors[0]);
      await b.ctx.close();
    }
  } catch (e) { ok(only ? only[0] : 'A', 'group ran to the end', false, String(e).split('\n')[0]); }
  finally { srv.kill(); }
  return res;
}

const BREAKS = [
  ['N1 it is never remembered', "  lsSet(WN_KEY,'1');\n  return true;", "  return true;", 'A'],
  ['N2 it opens over the Weekly Wrap', "  if(wrapShown||wrapOpenWk!=null)return false;", "", 'B'],
  ['N11 a Wrap that never opened still holds it back', "  if(wrapShown||wrapOpenWk!=null)return false;", "  if(wrapTried||wrapOpenWk!=null)return false;", 'B'],
  ['N12 it does not wait to see whether the Wrap opened', "Promise.resolve(wp).catch(()=>{}).then(()=>{ try{ maybeWhatsNew(); }catch(e){} });", "try{ maybeWhatsNew(); }catch(e){}", 'B'],
  ['N3 a brand new player gets it', "  if(WN_FIRST){ lsSet(WN_KEY,'1'); return false; }", "", 'C'],
  ['N4 pop-ups off are ignored', "  if(!autoPopOK())return false;\n  /* ", "  /* ", 'C'],
  ['N5 the rivals intro opens over it', "  if(typeof WN!=='undefined'&&WN.open)return;", "", 'B'],
  ['N6 The look is a drawing, not the real card', "const m=document.querySelector('#slate .card .match');", "const m=null;", 'A'],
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
    if (src.split(find).length !== 2) { fails++; console.log(`  FAIL break ${name}: text to break not found exactly once`); continue; }
    const f = path.join(dir, 'index.html'); fs.writeFileSync(f, src.replace(find, () => repl));
    const r = await checks(f, [group]);
    const red = r.filter(x => !x.pass);
    if (red.length) { caught++; console.log(`  ok   break ${name}: caught by "${red[0].name}"`); }
    else { fails++; console.log(`  FAIL break ${name}: nothing turned red`); }
  }
}
await browser.close();
console.log(`\n${total - fails} passed, ${fails} failed${process.env.NOMUT ? '' : ` (${caught} of ${BREAKS.length} breaks caught)`}`);
process.exit(fails ? 1 : 0);
