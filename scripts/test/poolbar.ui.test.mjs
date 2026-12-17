/* v1.86.5 THE POOL BAR, VERSION C (Lee and Fable, Dec 16 2026, docs/mockups-poolbar/POOLBAR-FINAL-C.md).

   A side under 22% of the pool is an outlined chip on its own team's side
   ("NYJ 4%"), 0% shows nothing, 22% and up is a colored bar as before. The
   line under the bar is gone, so every final card is the same height.

   Two kinds of check:
     P  the real app on a lopsided pool (13 players, one dissenter: 8% chips
        on both sides, with upsets), at 390 px.
     Q  exact splits on real final cards: 0, 1, 21, 22, 50, 78, 99, 100,
        both ways round, at 390, 320 and 430 px, from a 100-player pool whose
        picks are set game by game
        own pool (app-serve P.splits, 100 players).
   Then every on-purpose break below must turn something red.

   Run: node poolbar.ui.test.mjs   (POOLBAR_PORT, default 8721) */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;
const REAL = ROOT + 'index.html';
const PORT = +(process.env.POOLBAR_PORT || 8721), BASE = 'http://127.0.0.1:' + PORT;
const J = JSON.stringify;
const past = () => new Date(Date.now() - 40 * 864e5).toISOString();
let browser;

async function serve(appFile) {
  const p = spawn('node', [new URL('app-serve.mjs', import.meta.url).pathname], { env: { ...process.env, APP_FILE: appFile, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('server did not start')), 15000); p.stdout.on('data', d => { if (String(d).includes('ready')) { clearTimeout(t); res(); } }); });
  return p;
}

async function open(width, plan) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => { try { localStorage.setItem('ps_sub', 'profile'); } catch (e) {} });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  await page.request.post(BASE + '/__plan', { data: { startISO: past(), weeks: 2, gamesPerWeek: 16, ...(plan || { playerCount: 13, lopsided: true }) } });
  await page.goto(BASE + '/');
  await page.waitForFunction(() => document.querySelectorAll('#slate .card .cons').length > 3, null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(800);
  return { ctx, page, errors };
}

/* WCAG contrast of two rgb() strings */
const CONTRAST = `(a,b)=>{const L=s=>{const m=s.match(/[\\d.]+/g).slice(0,3).map(v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)});return .2126*m[0]+.7152*m[1]+.0722*m[2]};const x=L(a),y=L(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}`;

async function checks(appFile, only) {
  const res = [];
  const ok = (id, name, pass, info) => { if (!only || only.includes(id)) res.push({ id, name, pass: !!pass, info }); };
  const srv = await serve(appFile);
  try {
    if (!only || only.includes('P')) {
      const { ctx, page, errors } = await open(390);
      try {
        const m = await page.evaluate(() => {
          const cards = [...document.querySelectorAll('#slate .card')].filter(c => c.querySelector('.resbar') && c.querySelector('.cons'));
          const h = e => Math.round(e.getBoundingClientRect().height);
          return {
            n: cards.length,
            cards: [...new Set(cards.map(h))],
            cons: [...new Set(cards.map(c => h(c.querySelector('.cons'))))],
            res: [...new Set(cards.map(c => h(c.querySelector('.resbar'))))],
            pill: [...new Set(cards.map(c => { const p = c.querySelector('.resbar .sb-word'); return p ? p.offsetHeight : -1; }))],
            bar: [...new Set(cards.map(c => h(c.querySelector('.cbar'))))],
            chips: cards.filter(c => c.querySelector('.cchip')).length,
            plain: cards.filter(c => !c.querySelector('.cchip')).length,
            upsetChip: cards.filter(c => c.querySelector('.upset') && c.querySelector('.cchip')).length,
            upsetPlain: cards.filter(c => c.querySelector('.upset') && !c.querySelector('.cchip')).length,
            key: document.querySelectorAll('.cons-key').length,
          };
        });
        ok('P', 'the lopsided pool has final cards with chips and without', m.n > 4 && m.chips > 0 && m.plain > 0, J(m));
        /* 159 here: 172 before (regress section 14) less 9 in the pool block and 4 in the bottom row.
           Fable's private copy measured 174 before and 161 after, the same 13 px saved. */
        ok('P', 'every final card is the same height, chip or not: 159 px (13 px less than before)', m.cards.length === 1 && m.cards[0] === 159, J(m.cards));
        ok('P', 'the pool block is 39 px on every card', m.cons.length === 1 && m.cons[0] === 39, J(m.cons));
        ok('P', 'the bar is 16 px', m.bar.length === 1 && m.bar[0] === 16, J(m.bar));
        ok('P', 'the bottom row is 28 px with a 19 px pill', J(m.res) === '[28]' && J(m.pill) === '[19]', J([m.res, m.pill]));
        ok('P', 'the old line under the bar is gone from the page', m.key === 0, String(m.key));
        ok('P', 'the red "Pool got it wrong" tag shows on chip cards and they stay the same height', m.upsetChip > 0 && m.cards.length === 1, J(m));
        const chips = await page.evaluate(() => [...document.querySelectorAll('#slate .card .cons')].filter(c => c.querySelector('.cchip')).map(cons => {
          const card = cons.closest('.card'), chip = cons.querySelector('.cchip'), bar = cons.querySelector('.cbar');
          const br = bar.getBoundingClientRect(), cr = chip.getBoundingClientRect(), mid = (br.left + br.right) / 2;
          const codes = [...card.querySelectorAll('.tm .code, .tcode, [data-code]')].map(e => e.dataset.code || e.textContent.trim());
          return { txt: chip.textContent.trim(), side: chip.classList.contains('l') ? 'l' : chip.classList.contains('r') ? 'r' : '?',
                   at: (cr.left + cr.right) / 2 < mid ? 'l' : 'r', label: bar.getAttribute('aria-label'), role: bar.getAttribute('role') };
        }));
        ok('P', 'each chip reads "CODE N%"', chips.length > 0 && chips.every(c => /^[A-Z]{2,3} \d{1,2}%$/.test(c.txt)), J(chips.slice(0, 3)));
        ok('P', 'and sits on its own team\'s side, both sides seen', chips.every(c => c.side === c.at) && new Set(chips.map(c => c.at)).size === 2, J(chips.slice(0, 4)));
        ok('P', 'the bar says both teams to a screen reader', chips.every(c => c.role === 'img' && /^[A-Z]{2,3} \d+%, [A-Z]{2,3} \d+%$/.test(c.label || '')), J(chips.slice(0, 2)));
        const con = await page.evaluate(`(()=>{const C=${CONTRAST};return [...document.querySelectorAll('.cchip')].map(ch=>{const s=getComputedStyle(ch);return +C(s.color,s.backgroundColor).toFixed(2)})})()`);
        ok('P', 'the chip text passes 4.5:1 on its background', con.length > 0 && con.every(x => x >= 4.5), J(con.slice(0, 4)));
        ok('P', 'no page errors', errors.length === 0, errors[0]);
      } finally { await ctx.close(); }
    }
    if (!only || only.includes('Q')) {
      for (const W of [390, 320, 430]) {   // 430: an iPhone Pro Max, the width where a 21% chip is narrower than 21% of the bar
        const { ctx, page, errors } = await open(W, { playerCount: 100, splits: [0, 100, 1, 99, 21, 79, 22, 78, 50, 0, 100, 1, 99, 21, 79, 22] });
        try {
          const cases = [[0, 100], [100, 0], [1, 99], [99, 1], [21, 79], [79, 21], [22, 78], [78, 22], [50, 50]];
          const out = await page.evaluate(() => [...document.querySelectorAll('#slate .card')].filter(c => c.querySelector('.resbar') && c.querySelector('.cons')).map(card => {
            const cons = card.querySelector('.cons'), bar = cons.querySelector('.cbar');
            const cs = getComputedStyle(cons), inner = cons.getBoundingClientRect().right - parseFloat(cs.paddingRight);
            const kids = [...bar.children], last = kids[kids.length - 1], chip = bar.querySelector('.cchip');
            const br = bar.getBoundingClientRect(), mid = (br.left + br.right) / 2;
            const nums = kids.map(k => +((k.textContent.match(/(\d+)%/) || [])[1]));
            const side = k => k.classList.contains('l') ? 'l' : 'r';
            const li = kids.findIndex(k => side(k) === 'l'), pa = li < 0 ? 0 : nums[li];
            return { pa, ph: 100 - pa, label: bar.getAttribute('aria-label'),
              kinds: kids.map(k => k.classList.contains('cchip') ? 'chip' : 'seg'),
              texts: kids.map(k => k.textContent.trim()), sides: kids.map(side),
              chipAt: chip ? ((chip.getBoundingClientRect().left + chip.getBoundingClientRect().right) / 2 < mid ? 'l' : 'r') : null,
              endGap: last ? +(inner - last.getBoundingClientRect().right).toFixed(2) : null,
              startGap: kids[0] ? +(kids[0].getBoundingClientRect().left - (cons.getBoundingClientRect().left + parseFloat(cs.paddingLeft))).toFixed(2) : null,
              consH: Math.round(cons.getBoundingClientRect().height), cardH: Math.round(card.getBoundingClientRect().height),
              clipped: kids.some(k => k.scrollWidth > k.clientWidth + 1 || [...k.querySelectorAll('span')].some(s => s.scrollWidth > s.clientWidth + 1)),
              over: bar.scrollWidth > bar.clientWidth + 1 };
          }));
          const at = (pa, ph) => (out || []).find(r => r.pa === pa && r.ph === ph) || {};
          ok('Q', `${W}px: the 100-player pool shows every split on a final card`, cases.every(([p, q]) => (out || []).some(r => r.pa === p && r.ph === q)), J((out || []).map(r => [r.pa, r.ph])));
          ok('Q', `${W}px: 0% on either side shows one full bar and no chip`, [at(0, 100), at(100, 0)].every(r => J(r.kinds) === '["seg"]' && /100%$/.test(r.texts[0]) && r.endGap <= .5 && r.startGap <= .5 && r.startGap >= -.5), J([at(0, 100), at(100, 0)]));
          ok('Q', `${W}px: 1% and 21% are a chip reading "CODE N%"`, [[1, 99], [21, 79], [99, 1], [79, 21]].every(([p, q]) => { const r = at(p, q); const i = r.kinds ? r.kinds.indexOf('chip') : -1; return i >= 0 && r.kinds.filter(k => k === 'chip').length === 1 && new RegExp(`^[A-Z]{2,3} ${Math.min(p, q)}%$`).test(r.texts[i]); }), J([at(1, 99).texts, at(99, 1).texts, at(21, 79).texts]));
          ok('Q', `${W}px: the chip is on its own team's side (away left, home right), never sorted by size`, [[1, 99, 'l'], [21, 79, 'l'], [99, 1, 'r'], [79, 21, 'r']].every(([p, q, s]) => { const r = at(p, q); return r.chipAt === s && r.sides && r.sides[0] === 'l' && r.sides[1] === 'r'; }), J([at(1, 99), at(99, 1)].map(r => [r.kinds, r.sides, r.chipAt])));
          ok('Q', `${W}px: 22% is a bar, not a chip`, [at(22, 78), at(78, 22)].every(r => J(r.kinds) === '["seg","seg"]' && r.texts.every(t => /\d+%$/.test(t))), J([at(22, 78).kinds, at(78, 22).kinds]));
          ok('Q', `${W}px: with a chip the row ends exactly at the block's edge (the 21% gap)`, [[1, 99], [99, 1], [21, 79], [79, 21]].every(([p, q]) => Math.abs(at(p, q).endGap) <= .5), J([[1, 99], [99, 1], [21, 79], [79, 21]].map(([p, q]) => at(p, q).endGap)));
          ok('Q', `${W}px: every split keeps the block at 39 px and the card at one height`, (out || []).every(r => r.consH === 39) && new Set((out || []).map(r => r.cardH)).size === 1, J((out || []).map(r => [r.pa, r.consH, r.cardH])));
          ok('Q', `${W}px: nothing is cut off or overflows`, (out || []).every(r => !r.clipped && !r.over), J((out || []).filter(r => r.clipped || r.over).map(r => [r.pa, r.ph, r.texts])));
          ok('Q', `${W}px: no page errors`, errors.length === 0, errors[0]);
          if (W === 390 && process.env.POOLBAR_SHOT) {
            await page.evaluate(() => { const c = [...document.querySelectorAll('#slate .card')].filter(c => c.querySelector('.resbar') && c.querySelector('.cons')); c[0].scrollIntoView({ block: 'start' }); scrollBy(0, -160); });
            await page.waitForTimeout(300); await page.screenshot({ path: process.env.POOLBAR_SHOT });
          }
        } finally { await ctx.close(); }
      }
    }
    if (!only || only.includes('R')) {   // Fable's review, item 2: the ranks bar keeps its shape while a week's picks load
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ctx.addInitScript(() => { try { localStorage.setItem('ps_pool', 'p_test'); localStorage.setItem('ps_onboarded', '1'); } catch (e) {} });
      const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(String(e)));
      await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
      await page.request.post(BASE + '/__plan', { data: { startISO: new Date(Date.now() + 3 * 864e5).toISOString(), weeks: 2, gamesPerWeek: 16, playerCount: 8, delay: { myPicks: 1500 } } });
      await page.goto(BASE + '/'); await page.waitForTimeout(4500);
      const top0 = await page.evaluate(() => [document.getElementById('tray').dataset.st, Math.round(document.querySelector('#slate .card').getBoundingClientRect().top)]);
      await page.evaluate(() => { window.__tops = []; const t0 = performance.now(); window.__iv = setInterval(() => { const c = document.querySelector('#slate .card'); if (c) window.__tops.push([Math.round(performance.now() - t0), document.getElementById('tray').dataset.st, Math.round(c.getBoundingClientRect().top)]); }, 40);
        document.querySelector('#weeks .wk[data-wk="2"]').click(); });
      await page.waitForTimeout(3000);
      const tops = await page.evaluate(() => { clearInterval(window.__iv); return window.__tops; });
      ok('R', 'all picks in: switching to another all-in week, the bar never takes the 16-box shape while the picks load (no jump)', top0[0] === 'done' && tops.length > 10 && tops.every(t => t[1] === 'done' && t[2] === top0[1]), J([top0, tops.filter((t, i) => i === 0 || t[1] !== tops[i - 1][1] || t[2] !== tops[i - 1][2])]));
      ok('R', 'no page errors', errors.length === 0, errors[0]);
      await ctx.close();
    }
  } catch (e) { ok(only ? only[0] : 'P', 'group ran to the end', false, String(e).split('\n')[0]); }
  finally { srv.kill(); }
  return res;
}

/* ---------- on-purpose breaks ---------- */
const BREAKS = [
  ['B1 the chip rule at 20% instead of 22%', "const seg=(pct,code,side)=>pct===0?'':pct<22?", "const seg=(pct,code,side)=>pct===0?'':pct<20?", 'Q'],
  ['B2 a 0% side gets a chip', "const seg=(pct,code,side)=>pct===0?'':pct<22?", "const seg=(pct,code,side)=>pct<22?", 'Q'],
  ['B3 the small side is sorted to the right', "${seg(c.pa,g.a,'l')}${seg(c.ph,g.h,'r')}</div>", "${c.pa<c.ph?seg(c.ph,g.h,'r')+seg(c.pa,g.a,'l'):seg(c.pa,g.a,'l')+seg(c.ph,g.h,'r')}</div>", 'Q'],
  ['B4 the big side keeps its own width (the 21% gap)', ".cbar.chipped .cseg{flex:1 1 0;width:auto!important;border-radius:5px}", ".cbar.chipped .cseg{border-radius:5px}", 'Q'],
  ['B5 the bar is never marked as holding a chip', "<div class=\"cbar${chipped?' chipped':''}\"", "<div class=\"cbar\"", 'Q'],
  ['B6 the old pool block padding comes back', ".cons{background:var(--paper-2);border-top:1px solid var(--rule);padding:3px 11px 5px}", ".cons{background:var(--paper-2);border-top:1px solid var(--rule);padding:6px 11px 7px}", 'P'],
  ['B7 the old 20 px bar comes back', ".cbar{display:flex;height:16px;gap:4px;background:transparent}", ".cbar{display:flex;height:20px;gap:4px;background:transparent}", 'P'],
  ['B8 the old bottom row comes back', ".resbar{cursor:default;border-top:1px solid var(--rule);height:28px}\n.resbar .sb-word{height:19px;", ".resbar{cursor:default;border-top:1px solid var(--rule);height:32px}\n.resbar .sb-word{height:21px;", 'P'],
  ['B9 the chip text goes white', "border-radius:8px;border:1.5px solid var(--tc);background:var(--paper);color:var(--ink);", "border-radius:8px;border:1.5px solid var(--tc);background:var(--paper);color:#fff;", 'P'],
  ['B10 the chip loses its team name', "<span class=\"cchip ${side}\" style=\"--tc:${TEAM(code)[2]}\"><i></i>${code} ${pct}%</span>", "<span class=\"cchip ${side}\" style=\"--tc:${TEAM(code)[2]}\"><i></i>${pct}%</span>", 'P'],
  ['B11 the bar loses its screen reader label', " role=\"img\" aria-label=", " data-x=", 'P'],
  ['B12 the chip is allowed to wrap and grow', "font-size:9.5px;font-weight:800;letter-spacing:.03em;white-space:nowrap;padding:0 7px 0 6px}", "font-size:9.5px;font-weight:800;letter-spacing:.03em;padding:0 7px 0 6px;width:30px}", 'Q'],
  /* (no B13: removing the keep-shape guard does not move the cards in this fixture, because a week's
     ranks bar is redrawn for it only once its picks are in. Group R checks the outcome, no jump.) */
];

browser = await chromium.launch();
let fails = 0, total = 0;
const real = await checks(REAL);
for (const r of real) { total++; if (!r.pass) fails++; console.log(`  ${r.pass ? 'ok  ' : 'FAIL'} [${r.id}] ${r.name}${r.pass ? '' : '   ' + (r.info || '')}`); }
let caught = 0;
if (!process.env.NOMUT) {
  const src = fs.readFileSync(REAL, 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poolbar-'));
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
