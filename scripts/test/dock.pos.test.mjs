/* v1.86.3 WHERE THE GLASS BAR SITS (Lee, Dec 12 2026).

   It sat 12px above the home-line strip (about 46pt from the bottom on a
   Face ID iPhone); the competitor and iOS 26's own tab bar sit about 22pt.
   Now: env(safe-area-inset-bottom) - 12px, never under 12px. The toast,
   the "next unpicked" pill and the page's bottom padding move with it.

   A desktop browser reports a safe area of 0, so this serves the real page
   with env(safe-area-inset-bottom) written out as a number: 34 (a Face ID
   iPhone in the installed app), 20 and 0 (no home line), and measures.

   Run:  node scripts/test/dock.pos.test.mjs            (checks + breaks)
         NOMUT=1 node scripts/test/dock.pos.test.mjs    (checks only) */
import { chromium } from 'playwright';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { spawn } from 'node:child_process';
const HERE = path.dirname(new URL(import.meta.url).pathname), ROOT = path.join(HERE, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const PORT = +(process.env.DOCK_PORT || 8660);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-'));
const START = new Date(Date.now() - 3 * 7 * 86400000 + 2 * 86400000).toISOString();
const plan = { startISO: START, members: ['Lee', 'Monse', 'Dad'] };
const withSafe = (src, px) => src.replace(/env\(safe-area-inset-bottom(,0px)?\)/g, px + 'px');

function serve(file) {
  return new Promise(res => { const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); });
}

async function measure(browser, src, safe) {
  const f = path.join(TMP, `s${safe}.html`); fs.writeFileSync(f, withSafe(src, safe));
  const srv = await serve(f);
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage(); const errs = []; page.on('pageerror', e => errs.push(e.message));
    await page.route('**/*', r => r.request().url().startsWith('http://127.0.0.1:' + PORT) ? r.continue() : r.abort());
    await page.request.post(`http://127.0.0.1:${PORT}/__plan`, { data: plan });
    await page.goto(`http://127.0.0.1:${PORT}/`); await page.waitForTimeout(1600);
    const m = await page.evaluate(() => {
      const H = window.innerHeight, bar = document.querySelector('.gbar').getBoundingClientRect();
      const probe = cls => { const e = document.createElement('div'); e.className = cls; e.style.transform = 'none'; e.style.opacity = '1'; e.style.display = 'block'; e.textContent = 'x';
        document.body.appendChild(e); const r = e.getBoundingClientRect(); e.remove(); return Math.round(H - r.bottom); };
      return { gap: Math.round(H - bar.bottom), barTop: Math.round(H - bar.top), barH: Math.round(bar.height),
        toast: probe('toast'), nextup: probe('nextup'), pad: Math.round(parseFloat(getComputedStyle(document.body).paddingBottom)) };
    });
    await ctx.close(); return { ...m, errs };
  } finally { srv.kill(); }
}

async function checks(src) {
  const out = []; const ok = (n, c, x = '') => out.push({ n, c: !!c, x });
  const browser = await chromium.launch();
  try {
    const f = await measure(browser, src, 34), t = await measure(browser, src, 20), z = await measure(browser, src, 0);
    ok('1 Face ID iPhone (safe area 34): the bar sits 22 from the bottom, as iOS 26 and the competitor', f.gap === 22, f);
    ok('1 the bar is still 62 tall', f.barH === 62, f.barH);
    ok('2 no home line (safe area 0): the bar keeps a 12 gap', z.gap === 12, z);
    ok('2 a small safe area (20): never closer than 12', t.gap === 12, t);
    ok('3 the toast sits 10 above the bar, wherever the bar is', f.toast - f.barTop === 10 && z.toast - z.barTop === 10, [f, z]);
    ok('3 the next-unpicked pill sits 18 above the bar, wherever the bar is', f.nextup - f.barTop === 18 && z.nextup - z.barTop === 18, [f, z]);
    ok('4 the page ends 20 above the bar top plus the bar\'s own room, so the last card is never under it', f.pad >= f.barTop + 20 && z.pad >= z.barTop + 20, [f.pad, f.barTop, z.pad, z.barTop]);
    ok('4 and not more than 40 above it (no big empty tail)', f.pad <= f.barTop + 40 && z.pad <= z.barTop + 40, [f.pad, f.barTop]);
    ok('5 no page errors', !f.errs.length && !t.errs.length && !z.errs.length, [f.errs, z.errs]);
  } finally { await browser.close(); }
  return out;
}

const MUTATIONS = [
  ['D1', 'the bar back where it was', '  padding:0 16px var(--dock-b)}', '  padding:0 16px calc(12px + env(safe-area-inset-bottom,0px))}', ['1 Face ID iPhone (safe area 34): the bar sits 22 from the bottom, as iOS 26 and the competitor']],
  ['D2', 'no floor of 12', '  --dock-b:max(12px, calc(env(safe-area-inset-bottom,0px) - 12px));', '  --dock-b:calc(env(safe-area-inset-bottom,0px) - 12px);', ['2 no home line (safe area 0): the bar keeps a 12 gap']],
  ['D3', 'the toast left where it was', '  bottom:calc(var(--dock-b) + 72px);z-index:60;', '  bottom:calc(84px + env(safe-area-inset-bottom));z-index:60;', ['3 the toast sits 10 above the bar, wherever the bar is']],
  ['D4', 'the pill left where it was', '.nextup{position:fixed;left:50%;bottom:calc(var(--dock-b) + 80px);', '.nextup{position:fixed;left:50%;bottom:calc(92px + env(safe-area-inset-bottom));', ['3 the next-unpicked pill sits 18 above the bar, wherever the bar is']],
  ['D5', 'the page padding too short', '  padding-bottom:calc(var(--dock-b) + var(--bar-h) + 20px);', '  padding-bottom:calc(var(--dock-b) + 40px);', ['4 the page ends 20 above the bar top plus the bar\'s own room, so the last card is never under it']],
  ['D6', 'the page padding left at the old size', '  padding-bottom:calc(var(--dock-b) + var(--bar-h) + 20px);', '  padding-bottom:calc(var(--bar-h) + 80px + var(--safe-b));', ['4 and not more than 40 above it (no big empty tail)']],
];

const show = rs => rs.forEach(r => console.log((r.c ? '  ok   ' : '  FAIL ') + r.n + (r.c ? '' : '  -> ' + JSON.stringify(r.x))));
console.log('\nWhere the glass bar sits (v1.86.3)');
const base = await checks(SRC); show(base);
let failed = base.filter(r => !r.c).length;
console.log(`\n${base.length - failed} passed, ${failed} failed`);
if (!process.env.NOMUT && !failed) {
  console.log('\nBreaks'); let missed = 0;
  for (const [id, what, find, put, want] of MUTATIONS) {
    if (SRC.split(find).length !== 2) { console.log(`  BAD  ${id} find string not found once`); missed++; continue; }
    const rs = await checks(SRC.replace(find, put));
    const hit = want.every(n => rs.some(r => r.n === n && !r.c));
    console.log(`  ${hit ? 'caught' : 'NOT CAUGHT'}  ${id} ${what}`); if (!hit) missed++;
  }
  console.log(`\n${MUTATIONS.length - missed} of ${MUTATIONS.length} breaks caught`); if (missed) failed++;
}
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
