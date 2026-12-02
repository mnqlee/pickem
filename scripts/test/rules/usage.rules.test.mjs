/* THE USAGE ROW'S SECURITY RULE, TESTED AGAINST THE REAL RULES ENGINE (v1.44.10).

   v1.44.10 adds `taps` to the anonymous usage row: how often each box at
   the foot of Picks was tapped in one session. This suite loads the REAL
   firestore.rules from this repo into Google's Firestore emulator (a
   pretend database on this computer) and checks:

     ALLOW  the row an older phone sends (no taps) and the row v1.44.10
            sends (four taps) must both still be accepted.
     DENY   anything else about taps, a uid, a stranger, or a read.

   Then it breaks the rule on purpose, in memory only, and the named
   refusals must go red. A check that cannot fail is not a check.

   IT CANNOT REACH THE LIVE PROJECT. The project id starts with "demo-",
   which the Firebase tools treat as local-only, it refuses to run unless
   the database is on 127.0.0.1 or localhost, and it never opens
   serviceAccount.json.

   RUN IT, from the repo root (C:\Users\ancon\Downloads\poolsheet):
     cd scripts\test\rules
     npm install                       (first time only)
     cd ..\..\..
     npx firebase-tools emulators:exec --only firestore --project demo-pickem-usage "node scripts/test/rules/usage.rules.test.mjs"

   NO EMULATOR NEEDED for the dry run, which checks every break still
   finds its line:   node scripts/test/rules/usage.rules.test.mjs --dry
   Results are also written to scripts/test/rules/usage-rules-output.txt. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const RULES = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const OUT = path.join(HERE, 'usage-rules-output.txt');
const PROJECT = 'demo-pickem-usage';
const lines = [];
const say = (s = '') => { console.log(s); lines.push(s); };
const flush = () => { try { fs.writeFileSync(OUT, lines.join('\n') + '\n'); } catch {} };

/* [id, what is broken, find (exactly once), replace, refusals that must go red] */
const MUTATIONS = [
  ['M1', 'taps may hold any box name', "          && t.keys().hasOnly(['pts', 'stand', 'games', 'finish'])\n", '', ['D1']],
  ['M2', 'taps are not checked at all', '|| validTaps(request.resource.data.taps));', '|| true);', ['D1', 'D2p', 'D3', 'D4', 'D5']],
  ['M3', 'a points count can be negative or huge', '(t.pts is int && t.pts >= 0 && t.pts <= 10000)', '(t.pts is int)', ['D2p', 'D3']],
  ['M4', 'a points count can be a fraction', '(t.pts is int && t.pts >= 0', '(t.pts >= 0', ['D5']],
  ['M5', 'a place count can be negative', '(t.stand is int && t.stand >= 0 && t.stand <= 10000)', '(t.stand is int)', ['D2s']],
  ['M6', 'a games count can be negative', '(t.games is int && t.games >= 0 && t.games <= 10000)', '(t.games is int)', ['D2g']],
  ['M7', 'a finish count can be negative', '(t.finish is int && t.finish >= 0 && t.finish <= 10000)', '(t.finish is int)', ['D2f']],
  ['M8', 'a usage row may carry a uid', "['mode', 'started', 'updated', 'visibleMs', 'tabs', 'taps', 'wk'])", "['mode', 'started', 'updated', 'visibleMs', 'tabs', 'taps', 'wk', 'uid'])", ['D6']],
  ['M9', 'a usage row may carry any extra key', "          && request.resource.data.keys().hasOnly(\n               ['mode', 'started', 'updated', 'visibleMs', 'tabs', 'taps', 'wk'])\n", '\n', ['D6', 'D9']],
  ['M10', 'anyone signed in may write usage', '        allow create, update: if isMember(poolId)\n          && request.resource.data.keys()', '        allow create, update: if request.auth != null\n          && request.resource.data.keys()', ['D7']],
  ['M11', 'usage can be read', '        allow read, delete: if false;\n      }\n      function validTaps(t) {', '        allow read: if true;\n        allow delete: if false;\n      }\n      function validTaps(t) {', ['D8']],
];

if (process.argv.includes('--dry')) {
  say('Dry run: does every break still find its line in firestore.rules?');
  let bad = 0;
  for (const [id, what, find] of MUTATIONS) {
    const n = RULES.split(find).length - 1;
    if (n !== 1) { bad++; say(`  FAIL ${id} "${what}": find matched ${n} times, needs exactly 1`); } else say(`  ok   ${id} applies: ${what}`);
  }
  say(''); say(`${MUTATIONS.length - bad} passed, ${bad} failed`); flush(); process.exit(bad ? 1 : 0);
}

const hostEnv = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const [HOST, PORT_S] = hostEnv.split(':');
const PORT = Number(PORT_S) || 8080;
if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(HOST)) { say(`REFUSING TO RUN: the database address "${hostEnv}" is not this computer.`); flush(); process.exit(2); }

let T, F;
try { T = await import('@firebase/rules-unit-testing'); F = await import('firebase/firestore'); }
catch (e) { say('The test packages are not installed yet. From the repo root run:'); say('  cd scripts\\test\\rules'); say('  npm install'); say('  cd ..\\..\\..'); flush(); process.exit(2); }
const { doc, getDoc, getDocs, setDoc, collection, writeBatch, serverTimestamp, Timestamp, setLogLevel } = F;
setLogLevel('silent');

const NOW = Date.now(), JOINED = Timestamp.fromMillis(NOW - 30 * 864e5);
async function seed(env) {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore(); const b = writeBatch(db);
    b.set(doc(db, 'pools/P1'), { name: 'Test Pool', season: '2026', ownerUid: 'u_owner', joinCode: 'ABC234' });
    for (const [u, n] of [['u_owner', 'Lee'], ['u_a', 'Ann']]) b.set(doc(db, `pools/P1/members/${u}`), { name: n, photo: null, joinedAt: JOINED });
    b.set(doc(db, 'pools/P1/usage/s-old'), { mode: 'browser', started: Timestamp.fromMillis(NOW - 9e5), visibleMs: 1000, tabs: { picks: 1000 }, wk: 13 });
    b.set(doc(db, 'pools/P2'), { name: 'Other', season: '2026', ownerUid: 'u_other', joinCode: 'ZZZ999' });
    b.set(doc(db, 'pools/P2/members/u_other'), { name: 'Olga', photo: null, joinedAt: JOINED });
    await b.commit();
  });
}
/* The two shapes the app really sends, field for field from firebase-init.js recordUsage(). */
const old = (over = {}) => ({ mode: 'standalone', started: Timestamp.fromMillis(NOW - 60e3), updated: serverTimestamp(),
  visibleMs: 60000, tabs: { picks: 40000, grid: 10000, standings: 10000, help: 0, settings: 0 }, wk: 13, ...over });
const now = (taps = {}, over = {}) => old({ taps: { pts: 0, stand: 0, games: 0, finish: 0, ...taps }, ...over });
const put = (as, u, row, id = 's-1', pool = 'P1') => setDoc(doc(as(u), `pools/${pool}/usage/${id}`), row);

const CHECKS = [
  ['A1', 'allow', 'an older phone (v1.44.9) sends a row with no taps', as => put(as, 'u_a', old())],
  ['A2', 'allow', 'v1.44.10 sends a row with all four taps', as => put(as, 'u_a', now({ pts: 2, stand: 1, games: 1, finish: 0 }))],
  ['A3', 'allow', 'a session that tapped nothing (every box at zero)', as => put(as, 'u_a', now())],
  ['A4', 'allow', 'the next flush rewrites the same session with more taps', async as => { await put(as, 'u_a', now({ pts: 1 })); await put(as, 'u_a', now({ pts: 5, stand: 2 })); }],
  ['A5', 'allow', 'the top of the range, 10000 taps', as => put(as, 'u_a', now({ pts: 10000 }))],
  ['A6', 'allow', 'taps with only some of the four boxes', as => put(as, 'u_a', old({ taps: { stand: 3 } }))],
  ['D1', 'deny', 'a tap on a box name the app does not have', as => put(as, 'u_a', now({ zzz: 1 }))],
  ['D2p', 'deny', 'a negative points count', as => put(as, 'u_a', now({ pts: -1 }))],
  ['D2s', 'deny', 'a negative place count', as => put(as, 'u_a', now({ stand: -1 }))],
  ['D2g', 'deny', 'a negative games count', as => put(as, 'u_a', now({ games: -1 }))],
  ['D2f', 'deny', 'a negative finish count', as => put(as, 'u_a', now({ finish: -1 }))],
  ['D3', 'deny', 'more than 10000 taps', as => put(as, 'u_a', now({ pts: 10001 }))],
  ['D4', 'deny', 'taps that are not a map', as => put(as, 'u_a', old({ taps: 'lots' }))],
  ['D5', 'deny', 'a count that is not a whole number', as => put(as, 'u_a', now({ pts: 1.5 }))],
  ['D6', 'deny', 'a row with taps AND a uid', as => put(as, 'u_a', now({ pts: 1 }, { uid: 'u_a' }))],
  ['D7', 'deny', 'someone outside the pool writes a row', as => put(as, 'u_other', now({ pts: 1 }))],
  ['D8', 'deny', 'the owner reads usage', as => getDocs(collection(as('u_owner'), 'pools/P1/usage'))],
  ['D8b', 'deny', 'a member reads one usage row', as => getDoc(doc(as('u_a'), 'pools/P1/usage/s-old'))],
  ['D9', 'deny', 'a row with a stray extra key', as => put(as, 'u_a', now({}, { device: 'iPhone' }))],
  ['D10', 'deny', 'a count sent as text', as => put(as, 'u_a', now({ pts: '5' }))],
];

const denied = e => !!e && (e.code === 'permission-denied' || /PERMISSION_DENIED|permission-denied|Missing or insufficient permissions|false for '/i.test(String(e.message || e)));
async function runAll(rules, list) {
  const env = await T.initializeTestEnvironment({ projectId: PROJECT, firestore: { rules, host: HOST, port: PORT } });
  const out = {};
  try {
    for (const [id, want, , fn] of list) {
      await seed(env);
      const as = u => (u ? env.authenticatedContext(u) : env.unauthenticatedContext()).firestore();
      try { await fn(as); out[id] = want === 'allow' ? { ok: true } : { ok: false, why: 'the rules ALLOWED it' }; }
      catch (e) { out[id] = denied(e) ? (want === 'deny' ? { ok: true } : { ok: false, why: 'the rules REFUSED it' }) : { ok: false, why: 'TEST ERROR: ' + String(e && e.message || e).split('\n')[0] }; }
    }
  } finally { await env.cleanup(); }
  return out;
}

let passed = 0, failed = 0;
const ok = (n, g, d = '') => { if (g) { passed++; say(`  ok   ${n}`); } else { failed++; say(`  FAIL ${n}${d ? '  <- ' + d : ''}`); } };
try {
  say(`Usage rule test. Rules: firestore.rules (${RULES.length} bytes). Emulator ${HOST}:${PORT}, project ${PROJECT}.`);
  say(''); say('0. Every break still finds its line');
  for (const [id, what, find] of MUTATIONS) { const n = RULES.split(find).length - 1; ok(`${id} applies: ${what}`, n === 1, `find matched ${n} times`); }
  say(''); say('1. The rule as it is');
  const base = await runAll(RULES, CHECKS);
  for (const [id, , name] of CHECKS) ok(`${id} ${name}`, base[id].ok, base[id].why);
  if (!process.env.NOMUT) {
    say(''); say('2. The rule broken on purpose: the named refusals must go red');
    const DENIES = CHECKS.filter(c => c[1] === 'deny');
    for (const [id, what, find, rep, expect] of MUTATIONS) {
      if (RULES.split(find).length - 1 !== 1) { ok(`${id} ${what}`, false, 'not applied'); continue; }
      let res; try { res = await runAll(RULES.replace(find, () => rep), DENIES); }
      catch (e) { ok(`${id} ${what}`, false, 'the broken rules did not load: ' + String(e && e.message || e).split('\n')[0]); continue; }
      const red = DENIES.filter(c => !res[c[0]].ok).map(c => c[0]);
      const missed = expect.filter(x => !red.includes(x));
      ok(`${id} ${what}: caught by ${expect.join(', ')}`, !missed.length, `NOT caught by ${missed.join(', ')}`);
    }
    const proven = new Set(MUTATIONS.flatMap(m => m[4]));
    say(''); say(`Refusals not proven by a break (they fail closed whatever the rule says): ${CHECKS.filter(c => c[1] === 'deny' && !proven.has(c[0])).map(c => c[0]).join(', ') || 'none'}`);
  }
} catch (e) { failed++; say(''); say('STOPPED: ' + String(e && e.stack || e)); }
say(''); say(`${passed} passed, ${failed} failed`); flush(); process.exit(failed ? 1 : 0);
