/* v1.86.4 THE PICK CARD, ROUND 9C (Lee, Dec 15 2026; Fable's docs/FABLE-MOCKUPS-9C.md, Angle 1).

   A card with a lit side (my pick before kickoff and while live, the winner
   once final): the side not lit gets a soft wash of its own team color, the
   middle slot is 34 wide and slanted 14 degrees so the lit color reaches the
   rank circle. A card with nothing lit is exactly as before.

   Runs the real index.html against app-serve.mjs, open week with 4 picks and
   the rest unpicked, then a finished week. "Before" is the same card with the
   9C rules taken off in the page (the lit class and the wash colors removed),
   so heights are compared against the card as it was, on the same screen.

   Run:  node scripts/test/cards9c.ui.test.mjs            (checks + breaks)
         NOMUT=1 node scripts/test/cards9c.ui.test.mjs    (checks only)
   Own server on C9_PORT (8670). */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-c9-'));
const PORT = +(process.env.C9_PORT || 8670), J = JSON.stringify, DAY = 864e5;
const PLAN = { startISO: new Date(Date.now() - 3 * 7 * DAY + 2 * DAY).toISOString(), myPickCount: 4 };
const browser = await chromium.launch();

async function suite(url) {
  const out = {}; const notes = {};
  const ok = (n, c, x = '') => { if (n in out) throw new Error('two checks share a name: ' + n); out[n] = !!c; if (!c) notes[n] = String(x).slice(0, 300); };
  for (const w of [390, 320]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 } });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const errs = []; page.on('pageerror', e => errs.push(e.message));
    await page.route('**/*', r => r.request().url().startsWith(url) ? r.continue() : r.abort());
    await page.request.post(url + '/__plan', { data: PLAN });
    await page.goto(url + '/'); await page.waitForTimeout(2500);
    const read = () => page.evaluate(() => [...document.querySelectorAll('#slate .card[data-game]')].map(c => {
      const m = c.querySelector('.match'); if (!m) return null;
      const l = m.querySelector('.side.l'), r = m.querySelector('.side.r'), g = m.querySelector('.gutter'), k = g && g.querySelector('.rkc');
      const cs = e => e ? getComputedStyle(e) : {};
      const side = e => e ? { won: e.classList.contains('won'), lost: e.classList.contains('lost'), bg: cs(e).backgroundColor, img: cs(e).backgroundImage, w1: e.style.getPropertyValue('--w1') } : null;
      return { id: c.dataset.game, lit: m.classList.contains('lit'), h: Math.round(c.getBoundingClientRect().height), mh: Math.round(m.getBoundingClientRect().height),
        gw: g ? Math.round(parseFloat(cs(g).flexBasis)) : null, gt: g ? cs(g).transform : '', rk: k ? cs(k).backgroundColor : null, l: side(l), r: side(r) };
    }).filter(Boolean));
    /* the same cards with the 9C rules taken off, for the "before" heights */
    const before = () => page.evaluate(() => { const back = [];
      document.querySelectorAll('#slate .match.lit').forEach(m => { m.classList.remove('lit'); back.push(m); });
      const out = [...document.querySelectorAll('#slate .card[data-game]')].map(c => ({ id: c.dataset.game, h: Math.round(c.getBoundingClientRect().height) }));
      back.forEach(m => m.classList.add('lit')); return out; });
    const open = await read(), openB = await before();
    const lit = open.filter(c => c.l.won || c.r.won), none = open.filter(c => !c.l.won && !c.r.won && !c.l.lost && !c.r.lost);
    ok(`${w} open week: picked cards are lit, the rest are not (4 picked)`, lit.length === 4 && lit.every(c => c.lit) && none.length >= 4 && none.every(c => !c.lit), J([lit.length, none.length]));
    ok(`${w} picked card: the side not picked has its team's soft wash`, lit.every(c => { const s = c.l.lost ? c.l : c.r; return /linear-gradient/.test(s.img) && /,\s*0?\.24\)/.test(s.w1); }), J(lit.map(c => [c.l, c.r])));
    ok(`${w} picked card: the picked side is its team's full color, no wash`, lit.every(c => { const s = c.l.won ? c.l : c.r; return s.img === 'none' && !s.w1 && s.bg !== 'rgba(0, 0, 0, 0)'; }), J(lit.map(c => c.l.won ? c.l : c.r)));
    ok(`${w} picked card: the middle is 34 wide and slanted 14 degrees`, lit.every(c => c.gw === 34 && /matrix\(1, 0, -0\.249/.test(c.gt)), J(lit.map(c => [c.gw, c.gt])));
    ok(`${w} picked card: the rank circle keeps the cream of its strip (Lee's earlier choice)`, lit.every(c => c.rk === 'rgb(237, 232, 222)'), J(lit.map(c => c.rk)));
    ok(`${w} unpicked card exactly as before: no wash, middle 42 wide at 9 degrees`, none.every(c => !c.l.w1 && !c.r.w1 && c.l.img === 'none' && c.r.img === 'none' && c.gw === 42 && /matrix\(1, 0, -0\.158/.test(c.gt)), J(none.slice(0, 2)));
    ok(`${w} every card is the same height as before`, open.every(c => { const b = openB.find(x => x.id === c.id); return b && b.h === c.h; }), J(open.map(c => [c.h, (openB.find(x => x.id === c.id) || {}).h])));
    /* a finished week: the winner is lit, the loser washed */
    const prev = await page.evaluate(() => { const on = document.querySelector('.wk.on'); const w = on && +on.dataset.wk; return w > 1 ? w - 1 : null; });
    if (prev) { await page.click(`.wk[data-wk="${prev}"]`); await page.waitForTimeout(1200); }
    const fin = (await read()).filter(c => c.l.won || c.r.won);
    ok(`${w} final cards: the winner is lit, the loser washed, same middle`, fin.length > 0 && fin.every(c => c.lit && c.gw === 34 && /linear-gradient/.test((c.l.lost ? c.l : c.r).img)), J(fin.slice(0, 2)));
    ok(`${w} no page errors`, errs.length === 0, J(errs));
    await ctx.close();
  }
  return { out, notes };
}

const MUTATIONS = [
  ['C1', 'the card never gets the lit class', `<div class="match\${(litA||litH)?' lit':''}">`, `<div class="match">`,
    ['390 open week: picked cards are lit, the rest are not (4 picked)', '390 picked card: the middle is 34 wide and slanted 14 degrees']],
  ['C2', 'every card is lit, the unpicked card changes', `<div class="match\${(litA||litH)?' lit':''}">`, `<div class="match lit">`,
    ['390 unpicked card exactly as before: no wash, middle 42 wide at 9 degrees']],
  ['C3', 'no wash on the side not picked', `(litA===false?wash9c(TEAM(g.a)[2]):'')`, `''`,
    ['390 picked card: the side not picked has its team\'s soft wash']],
  ['C4', 'the wash too strong', "--w1:rgba(${v},.24)", "--w1:rgba(${v},.6)",
    ['390 picked card: the side not picked has its team\'s soft wash']],
  ['C5', 'the old middle on a picked card', '.match.lit .gutter{flex-basis:34px;transform:skewX(-14deg)}', '.match.lit .gutter{}',
    ['390 picked card: the middle is 34 wide and slanted 14 degrees']],
  ['C6', 'the lit card made taller', '.match.lit .gutter{flex-basis:34px;transform:skewX(-14deg)}', '.match.lit .gutter{flex-basis:34px;transform:skewX(-14deg)}.match.lit{height:80px}',
    ['390 every card is the same height as before']],
  ['C7', 'the rank circle turned white', '.gutter .rkc.fin{color:var(--ink-mute)}', '.gutter .rkc.fin{color:var(--ink-mute)}.match.lit .gutter .rkc{background:var(--paper)}',
    ['390 picked card: the rank circle keeps the cream of its strip (Lee\'s earlier choice)']],
];

function serve(file) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (c, n, x = '') => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  console.log('\n1. The pick card, round 9C (v1.86.4)');
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC);
  let srv = await serve(f0); const r0 = await suite('http://127.0.0.1:' + PORT); srv.kill();
  for (const [n, c] of Object.entries(r0.out)) say(c, n, r0.notes[n]);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, put, want] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, SRC.replace(find, put));
      srv = await serve(f); const r = (await suite('http://127.0.0.1:' + PORT)).out; srv.kill();
      const missed = want.filter(x => r[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${want.length} named check${want.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { await browser.close(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
