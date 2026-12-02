/* v1.44.10 recordUsage() in firebase-init.js, run on its own with a fake
   setDoc: the four taps are cleaned before sending, and if the database
   refuses the row (the new rule not deployed yet) it is sent again without
   taps so the session's timings are never lost. Breaks below must go red.
     node scripts/test/recordusage.test.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '../../firebase-init.js'), 'utf8');
const grab = src => { const i = src.indexOf('async function recordUsage(row) {'); let d = 0, j = i;
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}') { d--; if (d === 0) break; } } return src.slice(i, j + 1); };
function load(src, refuseTaps) {
  const sent = [];
  const env = { poolId: 'P1', db: {}, doc: (...a) => a.join('/'), serverTimestamp: () => 'SERVER', Timestamp: { fromMillis: n => ({ ms: n }) },
    setDoc: async (ref, data) => { sent.push(JSON.parse(JSON.stringify(data))); if (refuseTaps && 'taps' in data) { const e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; throw e; } } };
  const fn = new Function(...Object.keys(env), grab(src) + '\nreturn recordUsage;')(...Object.values(env));
  return { fn, sent };
}
const row = (taps) => ({ id: 's1', mode: 'standalone', started: 1, visibleMs: 5000, tabs: { picks: 5000 }, wk: 13, taps });
async function suite(src) {
  const out = {};
  const ok = (n, c) => { out[n] = !!c; };
  let L = load(src, false);
  await L.fn(row({ pts: 2, stand: '3', games: -4, finish: 2.6, zzz: 9, __proto__: { x: 1 } }));
  const d = L.sent[0] || {};
  ok('only the four boxes are sent', JSON.stringify(Object.keys(d.taps || {})) === '["pts","stand","games","finish"]');
  ok('each count is a whole number from 0 up, junk becomes 0', JSON.stringify(d.taps) === '{"pts":2,"stand":3,"games":0,"finish":3}');
  L = load(src, false); await L.fn(row({ pts: 1e9 })); ok('a huge count is held to 10000', (L.sent[0] || {}).taps && L.sent[0].taps.pts === 10000);
  L = load(src, false); await L.fn(row(undefined)); ok('no taps from the page sends every box at zero', JSON.stringify((L.sent[0] || {}).taps) === '{"pts":0,"stand":0,"games":0,"finish":0}');
  ok('the row keeps no uid, name or email', !Object.keys(L.sent[0] || {}).some(k => /uid|name|email/.test(k)));
  L = load(src, true); let threw = false; try { await L.fn(row({ pts: 1 })); } catch (e) { threw = true; }
  ok('refused because of taps: it is sent again without them, and the timings arrive', !threw && L.sent.length === 2 && !('taps' in L.sent[1]) && L.sent[1].visibleMs === 5000);
  const L2 = { sent: [] }; const env2 = load(src, false);
  return out;
}
const MUT = [
  ['R1', 'no retry without taps', "    if (!(e && e.code === 'permission-denied' && 'taps' in data)) throw e;\n    delete data.taps;\n    await setDoc(ref, data);", '    throw e;', ['refused because of taps: it is sent again without them, and the timings arrive']],
  ['R2', 'retry keeps the taps', '    delete data.taps;\n', '', ['refused because of taps: it is sent again without them, and the timings arrive']],
  ['R3', 'counts not clamped', 'Math.min(10000, Math.max(0, Math.round(Number((row.taps || {})[k]) || 0)))', 'Number((row.taps || {})[k])', ['each count is a whole number from 0 up, junk becomes 0', 'a huge count is held to 10000', 'no taps from the page sends every box at zero']],
  ['R4', 'whatever the page sends is passed on', "taps: Object.fromEntries(['pts', 'stand', 'games', 'finish']\n      .map(k =>", "taps: Object.fromEntries(Object.keys(Object.assign({pts:0,stand:0,games:0,finish:0}, row.taps || {}))\n      .map(k =>", ['only the four boxes are sent']],
];
let pass = 0, fail = 0; const say = (g, n) => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n); } };
console.log('1. recordUsage as built');
const base = await suite(SRC); for (const [n, g] of Object.entries(base)) say(g, n);
console.log('\n2. Broken on purpose');
for (const [id, what, find, rep, expect] of MUT) {
  const n = SRC.split(find).length - 1; if (n !== 1) { say(false, `${id} ${what}: find matched ${n}`); continue; }
  let r; try { r = await suite(SRC.replace(find, () => rep)); } catch (e) { r = {}; }
  const missed = expect.filter(x => r[x] !== false); say(!missed.length, `${id} ${what}: caught` + (missed.length ? ' (NOT by ' + missed.join(' | ') + ')' : ''));
}
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
