/* How many Firestore documents one app open reads, and where they go.

   Runs the real index.html against the stub and wraps every data call the
   app makes in its first N seconds. Each call is costed the way the real
   firebase-init.js query costs it: one read per document returned, and a
   listener's first snapshot counts every document in it. Writes cost
   nothing here (usage rows, picks) because the question is reads.

   This is the baseline for the read fix, and the same script grades the
   fix: the number it prints must fall from about a thousand to single
   figures with every screen unchanged.

     node scripts/test/reads-audit.mjs                 27 players, week 9 live
     PLAYERS=50 node scripts/test/reads-audit.mjs
   Needs app-serve.mjs running (PORT 8098, or BASE=...). */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:8098';
const PLAYERS = +(process.env.PLAYERS || 27);
const WAIT = +(process.env.WAIT || 6000);
const D = 864e5;
/* Forty minutes into the Sunday 1pm window of week 9: eight weeks played,
   the current one live. That is where the season is now. */
const startISO = new Date(Date.now() - (8 * 7 * D + 3 * D + 61200000 + 40 * 60000)).toISOString();

export async function audit({ players = PLAYERS, wait = WAIT, plan: extra = {}, tabs = [] } = {}) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => {
    /* Catch window.PS the moment the data module assigns it and wrap every
       function on it before the app's first call. */
    const log = window.__reads = [];
    const size = v => Array.isArray(v) ? v.reduce((n, x) => n + (x && Array.isArray(x.games) ? x.games.length : 1), 0)
      : v && typeof v === 'object' ? (Array.isArray(v.games) ? v.games.length : Object.keys(v).length ? 1 : 0)
      : v == null ? 0 : 1;
    let real;
    Object.defineProperty(window, 'PS', { configurable: true, get: () => real, set(ps) {
      for (const k of Object.keys(ps)) {
        const f = ps[k];
        if (typeof f !== 'function' || k === 'watchAuth' || /^(sign|save|set|record|upsert|enable|register|sw|refresh|alerts)/.test(k)) continue;
        ps[k] = function (...args) {
          const at = performance.now();
          if (/^watch/.test(k) && typeof args[args.length - 1] === 'function') {
            const cb = args[args.length - 1]; let first = true;
            args[args.length - 1] = (...v) => { if (first) { first = false; log.push({ k, args: args.slice(0, -1), docs: size(v[0]), at }); } return cb(...v); };
            return f.apply(this, args);
          }
          const r = f.apply(this, args);
          Promise.resolve(r).then(v => log.push({ k, args, docs: k === 'myPicks' && v ? Object.keys(v).length : k === 'watchAuth' ? 0 : size(v), at }), () => log.push({ k, args, docs: 0, at, failed: true }));
          return r;
        };
      }
      real = ps;
    } });
  });
  const page = await ctx.newPage();
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  await page.request.post(BASE + '/__plan', { data: { startISO, weeks: 18, gamesPerWeek: 15, playerCount: players, ...extra } });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(wait);
  for (const t of tabs) { await page.click(`.tab[data-tab="${t}"]`); await page.waitForTimeout(1500); }
  const log = await page.evaluate(() => window.__reads);
  await browser.close();
  return log;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const log = await audit({ tabs: (process.env.TABS || '').split(',').filter(Boolean) });
  const by = {};
  for (const e of log) { const key = e.k + '(' + e.args.map(a => typeof a === 'object' ? '…' : a).join(',') + ')'; (by[key] ||= { calls: 0, docs: 0 }); by[key].calls++; by[key].docs += e.docs; }
  const rows = Object.entries(by).sort((a, b) => b[1].docs - a[1].docs);
  let total = 0;
  console.log(`\nOne app open, ${PLAYERS} players, week 9 live\n`);
  console.log('  docs  calls  call');
  for (const [k, v] of rows) { total += v.docs; console.log(`  ${String(v.docs).padStart(4)}  ${String(v.calls).padStart(5)}  ${k}`); }
  console.log(`\n  ${total} documents read on open`);
}
