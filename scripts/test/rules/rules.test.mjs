/* THE SECURITY RULES, TESTED AGAINST THE REAL RULES ENGINE (v1.46.2, v1.47.0).

   firestore.rules is the security boundary: it is what stops a late pick,
   a peek at an unrevealed pick, or a stranger walking into a league.
   Until this file, none of the project's checks read it at all.

   This suite loads the REAL firestore.rules into Google's Firestore
   emulator (a pretend database on this computer) and does two things:

     ALLOW  every write and read the app really makes must still work.
            The shapes are copied from firebase-init.js, field for field.
     DENY   every attack must be refused.

   Then it PROVES the deny checks, the way mutate.mjs proves the UI
   checks: each rule is broken on purpose (in memory, never on disk) and
   the checks named beside it must go red. A check that cannot fail is
   not a check.

   IT CANNOT REACH A REAL PROJECT. The project id starts with "demo-",
   which the Firebase tools treat as local-only, it refuses to start
   unless it is pointed at 127.0.0.1 or localhost, and it never opens
   serviceAccount.json or .firebaserc.

   RUN IT (from the repo root, see docs/RULES-TESTS.md):
     firebase emulators:exec --only firestore --project demo-pickem-rules "node scripts/test/rules/rules.test.mjs"

   NO EMULATOR NEEDED for the dry run, which checks that every mutation
   still finds its line in firestore.rules (a mutation that matches
   nothing is silently not applied, see scripts/test/README.md):
     node scripts/test/rules/rules.test.mjs --dry

   ONLY=A6,D12c  runs just those checks.     NOMUT=1  skips the mutations.
   Results are also written to scripts/test/rules/rules-test-output.txt. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
/* v1.86.0 RULES_FILE=path tests another copy's rules with this folder's
   test tools (the live folder's switch-over rules, from the test copy). */
const RULES_PATH = process.env.RULES_FILE ? path.resolve(process.env.RULES_FILE) : path.join(ROOT, 'firestore.rules');
const OUT_PATH = path.join(HERE, 'rules-test-output.txt');
const PROJECT = 'demo-pickem-rules';
const RULES = fs.readFileSync(RULES_PATH, 'utf8');

const lines = [];
const say = (s = '') => { console.log(s); lines.push(s); };
const flush = () => { try { fs.writeFileSync(OUT_PATH, lines.join('\n') + '\n'); } catch {} };

/* ------------------------------------------------------------------
   MUTATIONS. [id, what is broken, find, replace, checks that must go red]
   `find` must occur in firestore.rules EXACTLY once.
   ------------------------------------------------------------------ */
/* v1.86.0 THE SWITCH-OVER (Fable's review, finding 3). For the first weeks
   on live, single join-code lookups stay open as they are on live today:
   every phone runs the old page once more after the switch, and its sign-in
   reads the code itself. The live build carries this line; the test copy
   keeps the strict one. Listing stays refused either way. */
const JC_STRICT = "allow get:   if false;            // the league desk looks codes up, with the admin key";
const JC_OPEN = "allow get:   if signedIn();       // SWITCH-OVER (Dec 2026): the old live page reads codes itself. Back to false once phones have updated.";
const TRANSITION = RULES.includes(JC_OPEN);
const MUTATIONS = [
  ['M1', 'join codes can be listed again',
    (TRANSITION ? JC_OPEN : JC_STRICT) + "\n      allow list:  if false;",
    "allow read:  if signedIn();",
    TRANSITION ? ['D1a', 'D1b'] : ['D1a', 'D1b', 'D1e', 'D1f', 'D1g']],
  ...(TRANSITION ? [] : [['M1b', 'join codes can be looked up one at a time again (guessing past the desk)',
    JC_STRICT,
    "allow get:   if signedIn();",
    ['D1e', 'D1f', 'D1g']]]),
  ['M2', 'anyone can create a pool, the owner can change or delete it',
    "allow create, update, delete: if false;",
    "allow create: if signedIn() && request.resource.data.ownerUid == request.auth.uid;\n      allow update, delete: if isOwner(poolId);",
    ['D2a', 'D3a', 'D3b', 'D3c']],
  ['M3', 'a phone can create its own membership again, given the code',
    "        allow create: if false;\n\n        /* Editing your own record",
    "        allow create: if signedIn() && request.auth.uid == uid\n          && request.resource.data.code ==\n               get(/databases/$(database)/documents/pools/$(poolId)).data.joinCode;\n\n        /* Editing your own record",
    ['D4a', 'D4b']],
  ['M7', 'an existing member may rewrite code, joinedAt and photo',
    ".hasOnly(['rivals']);",
    ".hasOnly(['rivals', 'code', 'joinedAt', 'photo']);",
    ['D5a', 'D5b', 'D5c']],
  ['M8', 'the first rival is not checked',
    "(d.rivals.size() < 1 || (d.rivals[0] is string && d.rivals[0].size() <= 64))",
    "true",
    ['D5h', 'D5i']],
  ['M9', 'the second rival is not checked',
    "(d.rivals.size() < 2 || (d.rivals[1] is string && d.rivals[1].size() <= 64))",
    "true",
    ['D5j']],
  ['M10', 'a member can delete their own membership',
    "never by a client delete.\n        allow delete: if false;",
    "never by a client delete.\n        allow delete: if signedIn() && request.auth.uid == uid;",
    ['D6b']],
  ['M11', 'the owner can write config again',
    "// v1.46.2: was the owner. Nothing in the app writes here.\n        allow write: if false;",
    "allow write: if isOwner(poolId);",
    ['D7a']],
  ['M12', 'a roster entry accepts an unknown key',
    "e.diff(old).affectedKeys().hasOnly(['name', 'tz', 'tokens', 'prefs'])",
    "e.diff(old).affectedKeys().hasOnly(['name', 'tz', 'tokens', 'prefs', 'junk'])",
    ['D8b', 'D8n']],
  ['M13', 'a roster name of any size',
    "e.name.size() <= 80",
    "e.name.size() <= 8000000",
    ['D8c']],
  ['M14', 'a roster timezone of any size',
    "e.tz.size() <= 64",
    "e.tz.size() <= 6400000",
    ['D8d']],
  ['M15', 'many push tokens in one write',
    "e.tokens.removeAll(old.get('tokens', [])).size() <= 1",
    "e.tokens.removeAll(old.get('tokens', [])).size() <= 9",
    ['D8e']],
  ['M16', 'a push token of any size',
    "[0].size() <= 512",
    "[0].size() <= 5120000",
    ['D8f']],
  ['M17', 'a new push token of any size or type',
    "e.tokens.removeAll(old.get('tokens', [])).size() == 0",
    "true",
    ['D8f', 'D8g']],
  ['M18', 'any number of push tokens per person',
    "e.tokens.size() <= 10",
    "e.tokens.size() <= 1000",
    ['D8h']],
  ['M19', 'an unknown alert switch',
    "e.prefs.keys().hasOnly(['open', 'day', 'hours', 'final', 'results'])",
    "e.prefs.keys().hasOnly(['open', 'day', 'hours', 'final', 'results', 'x'])",
    ['D8i']],
  ['M20', 'an alert switch that is not on or off',
    "e.prefs.get('open', true) is bool",
    "true",
    ['D8j']],
  ['M21', 'the first roster writer is not checked',
    "&& validRosterEntry(request.resource.data[request.auth.uid], {});",
    ";",
    ['D8n']],
  ['M22', 'a pick carries extra fields',
    "['uid', 'gameId', 'wk', 'winner', 'weight', 'revealAt', 'updatedAt'])",
    "['uid', 'gameId', 'wk', 'winner', 'weight', 'revealAt', 'updatedAt', 'junk'])",
    ['D9a']],
  ['M23', 'a pick names any winner',
    "request.resource.data.winner == game().away ||",
    "true ||",
    ['D9b', 'D9c']],
  ['M24', 'a tiebreak carries extra fields',
    "['uid', 'wk', 'gameId', 'total', 'revealAt', 'updatedAt'])",
    "['uid', 'wk', 'gameId', 'total', 'revealAt', 'updatedAt', 'junk'])",
    ['D10a']],
  ['M25', 'a usage row with any number of tabs',
    "request.resource.data.tabs.size() <= 8",
    "request.resource.data.tabs.size() <= 800",
    ['D11b']],
  ['M26', 'a usage row for any week number',
    "request.resource.data.wk <= 30\n",
    "request.resource.data.wk <= 3000\n",
    ['D11c']],
  ['M27', 'pools can be listed by a member',
    "allow list:   if false;\n      /* ONLY THE SERVER WRITES A POOL RECORD",
    "allow list:   if signedIn();\n      /* ONLY THE SERVER WRITES A POOL RECORD",
    ['D2c']],

  /* The rules that were already there. Never proven before either. */
  /* v1.84.0 a phone no longer writes a name at all (the desk does), so the
     length limits on it can no longer be shown by a break of their own:
     the affectedKeys lock (M70) refuses any name change first. */
  ['M70', 'a phone may rename itself again, skipping the desk word filter',
    ".hasOnly(['rivals']);",
    ".hasOnly(['name', 'rivals']);",
    ['D5n']],
  ['M32', 'any number of rivals',
    "d.rivals.size() <= 2",
    "d.rivals.size() <= 20",
    ['D5f']],
  ['M33', 'yourself as a rival',
    "&& !(uid in d.rivals)",
    "",
    ['D5g']],
  ['M34', "a member may write another member's roster entry",
    ".affectedKeys().hasOnly([request.auth.uid])\n          && validRosterEntry(request.resource.data[request.auth.uid],\n",
    ".affectedKeys().size() >= 0\n          && validRosterEntry(request.resource.data[request.auth.uid],\n",
    ['D8a']],
  ['M35', 'THE LOCK: a pick after kickoff',
    "&& request.time < game().kickoff",
    "",
    ['D9f']],
  ['M36', 'a pick may set its own reveal time',
    "&& request.resource.data.revealAt == game().kickoff",
    "",
    ['D9g']],
  ['M37', 'a pick filed under any week',
    "&& request.resource.data.wk == game().wk",
    "",
    ['D9h']],
  ['M38', 'a rank above 16',
    "request.resource.data.weight <= 16))",
    "request.resource.data.weight <= 1600))",
    ['D9d']],
  ['M39', 'a rank below 1',
    "request.resource.data.weight >= 1 &&",
    "request.resource.data.weight >= -5 &&",
    ['D9e']],
  ['M40', "writing somebody else's pick",
    "&& pickId == request.auth.uid + '_' + request.resource.data.gameId\n          && request.resource.data.uid == request.auth.uid",
    "",
    ['D9i']],
  ['M41', 'THE REVEAL: picks readable before kickoff',
    "resource.data.revealAt <= request.time\n        );\n\n        // WRITE: seven",
    "true\n        );\n\n        // WRITE: seven",
    ['D9l', 'D9m', 'D9n', 'D15a']],
  ['M42', 'a pick can be deleted',
    "// Picks are never deleted, only overwritten before kickoff.\n        allow delete: if false;",
    "allow delete: if isMember(poolId);",
    ['D9k']],
  ['M43', 'a tiebreak total above 120',
    "request.resource.data.total <= 120;",
    "request.resource.data.total <= 12000;",
    ['D10b']],
  ['M44', "a tiebreak may name another week's game",
    "&& tbGame().wk == request.resource.data.wk",
    "",
    ['D10c']],
  ['M45', 'a tiebreak after kickoff',
    "&& request.time < tbGame().kickoff",
    "",
    ['D10d']],
  ['M49', 'any member may change any roster entry',
    ".affectedKeys().hasOnly([request.auth.uid])\n          && sameEntry",
    ".affectedKeys().size() > 0\n          && sameEntry",
    ['D14a']],
  ['M50', 'a roster join date may change',
    "            && n.get('joinedAt', null) == o.get('joinedAt', null)\n", "",
    ['D14d']],
  ['M51', 'a roster code may change',
    "            && n.get('code', null) == o.get('code', null)\n", "",
    ['D14e']],
  ['M52', 'the roster count may change',
    "request.resource.data.diff(resource.data).affectedKeys().hasOnly(['members'])\n          && request.auth.uid in resource.data.members",
    "request.resource.data.diff(resource.data).affectedKeys().hasOnly(['members', 'count'])\n          && request.auth.uid in resource.data.members",
    ['D14c']],
  ['M54', 'a roster entry may grow new fields',
    "n.keys().hasOnly(['name', 'photo', 'joinedAt', 'code', 'rivals'])", "n.keys().size() > 0",
    ['D14j']],
  /* No break for the roster name length, a rival of yourself, or a
     non-member editing a stale entry: each is ALSO stopped by the match
     with the member record (getAfter, M56 below), and the member record
     has the same limits and only exists for members. Removing one of the
     two locks leaves the other holding, so no single break can show it
     (Lee's emulator run, Nov 25 2026: M53, M55, M57 stayed denied). */
  /* M56 (a roster entry may drift from the member record, by name) was
     retired in v1.85.0. Since v1.84.0 sameEntry also requires the roster
     name to stay exactly as it was (the desk writes names), so a rename
     only in the roster is refused by that line AND by the getAfter match.
     Two locks on one door: removing either alone leaves D14k denied
     (Lee's emulator run, Dec 8 2026: M56 stayed denied, 265 of 266). */
  ['M58', 'a roster photo may change',
    "            && n.get('photo', null) == o.get('photo', null)\n", "",
    ['D14m']],
  ['M47', 'a player may read and write their own league index',
    "match /plays/{uid}/{rest=**} {\n      allow read, write: if false;",
    "match /plays/{uid}/{rest=**} {\n      allow read, write: if request.auth != null && request.auth.uid == uid;",
    ['D13a', 'D13b', 'D13c']],
  ['M48', 'anyone signed in may read every league index',
    "match /plays/{uid}/{rest=**} {\n      allow read, write: if false;",
    "match /plays/{uid}/{rest=**} {\n      allow read: if request.auth != null; allow write: if false;",
    ['D13a', 'D13b', 'D13d']],
  ['M70', 'box taps may be anything', "          && (!('taps' in request.resource.data) || validTaps(request.resource.data.taps));", "          && true;",
    ['D11e', 'D11f']],
  ['M46', 'a usage row may carry a uid',
    "['mode', 'started', 'updated', 'visibleMs', 'tabs', 'taps', 'wk'])",
    "['mode', 'started', 'updated', 'visibleMs', 'tabs', 'taps', 'wk', 'uid'])",
    ['D11a']],
  ['M60', 'who-has-picked can be read by members',
    "        allow read: if false;\n        allow create, update: if isMember(poolId)\n          && wk.matches",
    "        allow read: if isMember(poolId);\n        allow create, update: if isMember(poolId)\n          && wk.matches",
    ['D20c', 'D20d']],
  ['M61', 'who-has-picked: any member may write any entry',
    "                    .hasOnly([request.auth.uid])",
    "                    .size() > 0",
    /* Not D20a: writing only someone else's entry leaves no entry of
       your own, so mine() fails and the write is refused anyway. */
    ['D20b', 'D20k']],
  ['M62', 'who-has-picked: no membership check',
    "        allow create, update: if isMember(poolId)\n          && wk.matches",
    "        allow create, update: if signedIn()\n          && wk.matches",
    ['D20e']],
  ['M63', 'who-has-picked: no limit on the list',
    "(,[A-Za-z0-9_]{1,40}){0,15})?$');",
    "(,[A-Za-z0-9_]{1,40})*)?$');",
    ['D20f']],
  ['M64', 'who-has-picked: any text allowed',
    "          && mine().matches('^([A-Za-z0-9_]{1,40}(,[A-Za-z0-9_]{1,40}){0,15})?$');",
    "          && mine().size() < 2000;",
    ['D20f', 'D20g', 'D20l']],
  /* No mutant for "mine() is string": without it, .matches() on a map is
     an evaluation error, and an error is a denial, so D20h stays refused
     either way. The line is kept as a plain statement of intent. */
  ['M68', 'who-has-picked: a new week may be started with anyone\'s entries',
    "                ? request.resource.data.keys().hasOnly([request.auth.uid])",
    "                ? request.resource.data.keys().hasAny([request.auth.uid])",
    ['D20m']],
  ['M69', 'who-has-picked: a new week may be started with any entries',
    "                ? request.resource.data.keys().hasOnly([request.auth.uid])",
    "                ? true",
    ['D20m']],
  ['M66', 'who-has-picked: any document name',
    "          && wk.matches('^([1-9]|1[0-9]|2[0-2])$')\n",
    "\n",
    ['D20i']],
  ['M67', 'who-has-picked: the document can be deleted',
    "        allow delete: if false;\n      }\n\n      // ---------- PICKS",
    "        allow delete: if isMember(poolId);\n      }\n\n      // ---------- PICKS",
    ['D20j']],
];

/* ---------- the dry run: no emulator, no packages ---------- */
function dryRun() {
  let bad = 0;
  for (const [id, what, find] of MUTATIONS) {
    const n = RULES.split(find).length - 1;
    if (n !== 1) { bad++; say(`  FAIL ${id} "${what}": find matched ${n} times, needs exactly 1`); }
    else say(`  ok   ${id} applies: ${what}`);
  }
  say('');
  say(`${MUTATIONS.length - bad} passed, ${bad} failed`);
  return bad;
}

if (process.argv.includes('--dry')) {
  say('Dry run: does every mutation still find its line in firestore.rules?');
  const bad = dryRun();
  process.exit(bad ? 1 : 0);
}

/* ---------- from here on the emulator is needed ---------- */
const hostEnv = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const [HOST, PORT_S] = hostEnv.split(':');
const PORT = Number(PORT_S) || 8080;
if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(HOST)) {
  say(`REFUSING TO RUN: the database address is "${hostEnv}", which is not this computer.`);
  flush(); process.exit(2);
}

let T, F;
try {
  T = await import('@firebase/rules-unit-testing');
  F = await import('firebase/firestore');
} catch (e) {
  say('The test packages are not installed yet. From the repo root run:');
  say('  cd scripts\\test\\rules');
  say('  npm install');
  say('  cd ..\\..\\..');
  say('(' + String(e && e.message || e).split('\n')[0] + ')');
  flush(); process.exit(2);
}
const { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, where,
        writeBatch, serverTimestamp, Timestamp, arrayUnion, setLogLevel, deleteField } = F;
setLogLevel('silent');

/* ---------- the world every check starts from ---------- */
const NOW = Date.now(), H = 3600e3, D = 864e5;
const KICK_FUT = Timestamp.fromMillis(NOW + 2 * D);     // Sunday game, not kicked off
const KICK_MNF = Timestamp.fromMillis(NOW + 3 * D);     // this week's Monday night game
const KICK_PAST = Timestamp.fromMillis(NOW - 2 * D);    // last week, long final
const KICK_W18 = Timestamp.fromMillis(NOW + 60 * D);
const JOINED = Timestamp.fromMillis(NOW - 30 * D);
const TEN_TOKENS = Array.from({ length: 10 }, (_, i) => 'token-' + i);

async function seed(env) {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    const b = writeBatch(db);
    const put = (p, v) => b.set(doc(db, p), v);
    put('seasons/2026/games/G_FUT', { wk: 10, away: 'BUF', home: 'MIA', kickoff: KICK_FUT, status: 'scheduled' });
    put('seasons/2026/games/G_MNF', { wk: 10, away: 'KC', home: 'DEN', kickoff: KICK_MNF, status: 'scheduled' });
    put('seasons/2026/games/G_PAST', { wk: 9, away: 'DAL', home: 'NYG', kickoff: KICK_PAST, status: 'final', winner: 'DAL' });
    put('seasons/2026/games/G_W18', { wk: 18, away: 'SF', home: 'SEA', kickoff: KICK_W18, status: 'scheduled' });
    put('seasons/2026/meta/schedule', { count: 4 });
    // P1: the league the checks live in.
    put('pools/P1', { name: 'Test League', season: '2026', ownerUid: 'u_owner', joinCode: 'ABC234' });
    put('joinCodes/ABC234', { poolId: 'P1' });
    put('plays/u_a/leagues/P1', { season: '2026', at: JOINED });   // v1.59.0 the desk's index
    // v1.60.0 the one-document roster: everyone but u_c (missing, as a stale copy would be).
    // u_x: a stale entry for someone who is no longer a member.
    put('pools/P1/snapshots/roster', { v: 1, count: 4, members: Object.fromEntries([['u_owner', 'Lee'], ['u_a', 'Ann'], ['u_b', 'Bob'], ['u_x', 'Gone']]
      .map(([u, n]) => [u, { name: n, photo: null, joinedAt: JOINED, code: 'ABC234' }])) });
    for (const [u, n] of [['u_owner', 'Lee'], ['u_a', 'Ann'], ['u_b', 'Bob'], ['u_c', 'Cy']]) {
      put(`pools/P1/members/${u}`, { name: n, photo: null, joinedAt: JOINED, code: 'ABC234' });
    }
    put('pools/P1/private/roster', {
      u_a: { name: 'Ann', tz: 'America/New_York', tokens: ['token-a'],
             prefs: { open: true, day: true, hours: true, final: true, results: true } },
      // An entry holding something older, as a script might have left it.
      u_b: { name: 'Bob', tz: 'America/Chicago', tokens: [], legacy: 'from an old script' },
      u_c: { name: 'Cy', tz: 'America/Denver', tokens: TEN_TOKENS },
    });
    put('pools/P1/picks/u_b_G_FUT', { uid: 'u_b', gameId: 'G_FUT', wk: 10, winner: 'MIA', weight: 3, revealAt: KICK_FUT });
    put('pools/P1/picks/u_b_G_PAST', { uid: 'u_b', gameId: 'G_PAST', wk: 9, winner: 'DAL', weight: 7, revealAt: KICK_PAST });
    put('pools/P1/picks/u_a_G_FUT', { uid: 'u_a', gameId: 'G_FUT', wk: 10, winner: 'BUF', weight: 9, revealAt: KICK_FUT });
    put('pools/P1/standings/u_a', { total: 100 });
    put('pools/P1/progress/10', { u_b: 'G_FUT' });
    put('pools/P1/config/main', { note: 'x' });
    // P2: somebody else's league. u_a is NOT in it.
    put('pools/P2', { name: 'Other League', season: '2026', ownerUid: 'u_other', joinCode: 'ZZZ999' });
    put('joinCodes/ZZZ999', { poolId: 'P2' });
    put('pools/P2/members/u_other', { name: 'Olga', photo: null, joinedAt: JOINED, code: 'ZZZ999' });
    // P3: a league whose roster document has not been created yet.
    put('pools/P3', { name: 'New League', season: '2026', ownerUid: 'u_a', joinCode: 'NEW234' });
    put('joinCodes/NEW234', { poolId: 'P3' });
    put('pools/P3/members/u_a', { name: 'Ann', photo: null, joinedAt: JOINED, code: 'NEW234' });
    await b.commit();
  });
}

/* ---------- the checks ----------
   [id, 'allow' | 'deny', what it says, (as) => promise]
   `as(uid)` is a database signed in as that person; as(null) is signed out. */
const pick = (uid, gameId, over = {}) => ({
  uid, gameId, wk: 10, winner: 'BUF', weight: 5, revealAt: KICK_FUT,
  updatedAt: serverTimestamp(), ...over });
const tb = (uid, over = {}) => ({
  uid, wk: 10, gameId: 'G_MNF', total: 44, revealAt: KICK_MNF,
  updatedAt: serverTimestamp(), ...over });
const usage = (over = {}) => ({
  mode: 'standalone', started: Timestamp.fromMillis(NOW - 60e3), updated: serverTimestamp(),
  visibleMs: 60000, tabs: { picks: 40000, grid: 20000 }, wk: 10, ...over });
const member = (over = {}) => ({ name: 'Xavier', photo: null, joinedAt: serverTimestamp(), code: 'ABC234', ...over });
const mem = (db, u, pool = 'P1') => doc(db, `pools/${pool}/members/${u}`);
const roster = (db, pool = 'P1') => doc(db, `pools/${pool}/private/roster`);
const snapRoster = (db, pool = 'P1') => doc(db, `pools/${pool}/snapshots/roster`);
/* What writeMine() in firebase-init.js sends: the member record and the
   roster entry, in one batch. */
const mine = (db, u, fields, extra) => { const b = writeBatch(db); b.set(mem(db, u), fields, { merge: true });
  b.update(snapRoster(db), extra || Object.fromEntries(Object.entries(fields).map(([k, v]) => [`members.${u}.${k}`, v]))); return b.commit(); };
const prog = (db, wk = '10', pool = 'P1') => doc(db, `pools/${pool}/progress/${wk}`);
const SIXTEEN = Array.from({ length: 16 }, (_, i) => String(401772900 + i)).join(',');

const CHECKS = [
  /* ===== ALLOW: what the app really does (shapes from firebase-init.js) ===== */
  /* v1.84.0 renames go through the league desk (word filter), never a phone */
  ['D5n', 'deny', 'a member renames their own record from the phone', as => setDoc(mem(as('u_a'), 'u_a'), { name: 'Annie' }, { merge: true })],
  ['A4a', 'allow', 'a member picks one rival (setRivals)', as => setDoc(mem(as('u_a'), 'u_a'), { rivals: ['u_b'] }, { merge: true })],
  ['A4b', 'allow', 'a member picks two rivals', as => setDoc(mem(as('u_a'), 'u_a'), { rivals: ['u_b', 'u_c'] }, { merge: true })],
  ['A4c', 'allow', 'a member clears their rivals', as => setDoc(mem(as('u_a'), 'u_a'), { rivals: [] }, { merge: true })],
  ['A5a', 'allow', 'a member reads their pool', as => getDoc(doc(as('u_a'), 'pools/P1'))],
  ['A5b', 'allow', 'a member lists the members', as => getDocs(collection(as('u_a'), 'pools/P1/members'))],
  ['A5c', 'allow', 'a stranger reads their own membership before it exists', as => getDoc(mem(as('u_x'), 'u_x'))],
  ['A5d', 'allow', 'a member reads standings', as => getDocs(collection(as('u_a'), 'pools/P1/standings'))],
  ['A6a', 'allow', 'a pick with a rank, before kickoff (savePicks)', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_MNF'), pick('u_a', 'G_MNF', { winner: 'KC', revealAt: KICK_MNF }))],
  ['A6b', 'allow', 'changing an existing pick before kickoff', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'), pick('u_a', 'G_FUT', { winner: 'MIA', weight: 16 }))],
  ['A6c', 'allow', 'a pick with no rank yet', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'), pick('u_a', 'G_FUT', { weight: null }))],
  ['A6d', 'allow', 'clearing a pick (winner and rank both empty)', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'), pick('u_a', 'G_FUT', { winner: null, weight: null }))],
  ['A6e', 'allow', 'picking the home team', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'), pick('u_a', 'G_FUT', { winner: 'MIA', weight: 1 }))],
  ['A7a', 'allow', 'reading your own pick before kickoff', as => getDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'))],
  ['A7b', 'allow', "reading someone else's pick after kickoff", as => getDoc(doc(as('u_a'), 'pools/P1/picks/u_b_G_PAST'))],
  ['A7c', 'allow', 'the Grid query: picks revealed for a week (getRevealed)', as => getDocs(query(collection(as('u_a'), 'pools/P1/picks'), where('wk', '==', 9), where('revealAt', '<=', Timestamp.fromMillis(NOW - 5000))))],
  ['A7d', 'allow', 'your own picks for a week (myPicks)', as => getDocs(query(collection(as('u_a'), 'pools/P1/picks'), where('uid', '==', 'u_a'), where('wk', '==', 10)))],
  ['A8', 'allow', 'the Monday night total, before kickoff (saveTiebreak)', as => setDoc(doc(as('u_a'), 'pools/P1/tiebreaks/u_a_10'), tb('u_a'))],
  ['A9a', 'allow', 'name and timezone into the roster (upsertRoster)', as => updateDoc(roster(as('u_a')), { 'u_a.name': 'Annie', 'u_a.tz': 'Asia/Tokyo' })],
  ['A9b', 'allow', 'one new push token (arrayUnion)', as => updateDoc(roster(as('u_a')), { 'u_a.tokens': arrayUnion('token-new') })],
  ['A9c', 'allow', 'the same push token again (no change)', as => updateDoc(roster(as('u_a')), { 'u_a.tokens': arrayUnion('token-a') })],
  ['A9d', 'allow', 'the five alert switches (savePrefs)', as => updateDoc(roster(as('u_a')), { 'u_a.prefs': { open: false, day: true, hours: true, final: true, results: false } })],
  ['A9e', 'allow', 'a member with no roster entry yet adds one', as => updateDoc(roster(as('u_owner')), { 'u_owner.name': 'Lee', 'u_owner.tz': 'Asia/Tokyo' })],
  ['A9f', 'allow', 'an entry holding an older field can still update its name', as => updateDoc(roster(as('u_b')), { 'u_b.name': 'Bobby' })],
  ['A9g', 'allow', 'a person already at ten tokens can still update their name', as => updateDoc(roster(as('u_c')), { 'u_c.name': 'Cyrus' })],
  ['A9h', 'allow', 'the first roster writer creates the document (setDoc merge)', as => setDoc(roster(as('u_a'), 'P3'), { u_a: { name: 'Ann', tz: 'America/New_York' } }, { merge: true })],
  ['A10', 'allow', 'a usage row (recordUsage)', as => setDoc(doc(as('u_a'), 'pools/P1/usage/s-123'), usage())],
  ['A10b', 'allow', 'a usage row from a phone still on v1.44.10, with its box taps', as => setDoc(doc(as('u_a'), 'pools/P1/usage/s-124'), usage({ taps: { pts: 2, stand: 0, games: 1, finish: 0 } }))],
  ['A11a', 'allow', 'reading a game', as => getDoc(doc(as('u_x'), 'seasons/2026/games/G_FUT'))],
  ['A11b', 'allow', 'reading the whole-season schedule document', as => getDoc(doc(as('u_x'), 'seasons/2026/meta/schedule'))],
  ['A11c', 'allow', "listing a week's games", as => getDocs(query(collection(as('u_a'), 'seasons/2026/games'), where('wk', '==', 10)))],

  /* ===== DENY: gap 1, join codes ===== */
  ['D1a', 'deny', 'a stranger lists every join code', as => getDocs(collection(as('u_x'), 'joinCodes'))],
  ['D1b', 'deny', 'a member lists every join code', as => getDocs(collection(as('u_a'), 'joinCodes'))],
  ['D1c', 'deny', 'anyone writes a join code', as => setDoc(doc(as('u_a'), 'joinCodes/MINE99'), { poolId: 'P1' })],
  ['D1d', 'deny', 'a signed-out visitor looks up a join code', as => getDoc(doc(as(null), 'joinCodes/ABC234'))],
  /* v1.50.0: the desk looks codes up now. A phone cannot, so codes cannot be guessed straight against the database. */
  ['D1e', TRANSITION ? 'allow' : 'deny', 'a signed-in stranger looks up one join code (it was allowed until v1.50.0)', as => getDoc(doc(as('u_x'), 'joinCodes/ABC234'))],
  ['D1f', TRANSITION ? 'allow' : 'deny', "a member of one league looks up another league's code", as => getDoc(doc(as('u_a'), 'joinCodes/ZZZ999'))],
  ['D1g', TRANSITION ? 'allow' : 'deny', 'a member tries a code that does not exist (no telling real codes from made-up ones)', as => getDoc(doc(as('u_a'), 'joinCodes/NOPE99'))],

  /* ===== DENY: gaps 2 and 3, pool records ===== */
  ['D2a', 'deny', 'a stranger creates a pool naming themselves owner', as => setDoc(doc(as('u_x'), 'pools/EVIL'), { name: 'Mine', season: '2026', ownerUid: 'u_x', joinCode: 'EVIL99' })],
  ['D2b', 'deny', 'a stranger reads a pool they are not in', as => getDoc(doc(as('u_x'), 'pools/P1'))],
  ['D2c', 'deny', 'a member lists pools', as => getDocs(collection(as('u_a'), 'pools'))],
  ['D2d', 'deny', "a member of one pool reads another pool", as => getDoc(doc(as('u_a'), 'pools/P2'))],
  ['D3a', 'deny', 'the owner changes the season on the pool', as => updateDoc(doc(as('u_owner'), 'pools/P1'), { season: '2026PRE' })],
  ['D3b', 'deny', 'the owner writes scoringHistory (the old setScoringMode)', as => setDoc(doc(as('u_owner'), 'pools/P1'), { scoringHistory: [{ week: 1, mode: 'straight' }] }, { merge: true })],
  ['D3c', 'deny', 'the owner deletes the pool', as => deleteDoc(doc(as('u_owner'), 'pools/P1'))],
  ['D3d', 'deny', 'a member changes the join code on the pool', as => updateDoc(doc(as('u_a'), 'pools/P1'), { joinCode: 'AAAAAA' })],

  /* ===== DENY: joining from a phone. The league desk does it now (v1.47.0) ===== */
  ['D4a', 'deny', 'a stranger writes their own membership with the RIGHT code (the old way in)', as => setDoc(mem(as('u_x'), 'u_x'), member())],
  ['D4b', 'deny', 'a removed player writes their membership back with the code', as => setDoc(mem(as('u_gone'), 'u_gone'), member({ name: 'Gone' }))],
  ['D4c', 'deny', 'joining as somebody else', as => setDoc(mem(as('u_x'), 'u_victim'), member())],
  ['D4d', 'deny', 'joining while signed out', as => setDoc(mem(as(null), 'u_x'), member())],

  /* ===== DENY: gap 4, editing a membership ===== */
  ['D5a', 'deny', 'a member rewrites their code', as => setDoc(mem(as('u_a'), 'u_a'), { code: 'OTHER1' }, { merge: true })],
  ['D5b', 'deny', 'a member rewrites when they joined', as => setDoc(mem(as('u_a'), 'u_a'), { joinedAt: Timestamp.fromMillis(NOW - 400 * D) }, { merge: true })],
  ['D5c', 'deny', 'a member sets a photo after joining', as => setDoc(mem(as('u_a'), 'u_a'), { photo: 'https://example.com/a.png' }, { merge: true })],
  ['D5d', 'deny', 'a member renames to 41 characters', as => setDoc(mem(as('u_a'), 'u_a'), { name: 'N'.repeat(41) }, { merge: true })],
  ['D5e', 'deny', 'a member adds an unknown field', as => setDoc(mem(as('u_a'), 'u_a'), { role: 'commissioner' }, { merge: true })],
  ['D5f', 'deny', 'three rivals', as => setDoc(mem(as('u_a'), 'u_a'), { rivals: ['u_b', 'u_c', 'u_owner'] }, { merge: true })],
  ['D5g', 'deny', 'yourself as a rival', as => setDoc(mem(as('u_a'), 'u_a'), { rivals: ['u_a'] }, { merge: true })],
  ['D5h', 'deny', 'a rival that is a number', as => setDoc(mem(as('u_a'), 'u_a'), { rivals: [12345] }, { merge: true })],
  ['D5i', 'deny', 'a 65-character rival', as => setDoc(mem(as('u_a'), 'u_a'), { rivals: ['r'.repeat(65)] }, { merge: true })],
  ['D5k', 'deny', 'a member renames to nothing', as => setDoc(mem(as('u_a'), 'u_a'), { name: '' }, { merge: true })],
  ['D5j', 'deny', 'a second rival that is a 65-character string', as => setDoc(mem(as('u_a'), 'u_a'), { rivals: ['u_b', 'r'.repeat(65)] }, { merge: true })],
  ['D6a', 'deny', "a member edits another member's record", as => setDoc(mem(as('u_a'), 'u_b'), { name: 'Hacked' }, { merge: true })],
  ['D6b', 'deny', 'a member deletes their own membership', as => deleteDoc(mem(as('u_a'), 'u_a'))],
  ['D6c', 'deny', "a stranger reads a member's record", as => getDoc(mem(as('u_x'), 'u_a'))],
  ['D7a', 'deny', 'the owner writes config', as => setDoc(doc(as('u_owner'), 'pools/P1/config/main'), { anything: true })],

  /* ===== DENY: gap 5, the alerts roster ===== */
  ['D8a', 'deny', "a member writes another member's roster entry", as => updateDoc(roster(as('u_a')), { 'u_b.name': 'Hacked' })],
  ['D8b', 'deny', 'an unknown field in your own roster entry', as => updateDoc(roster(as('u_a')), { 'u_a.junk': 'x' })],
  ['D8c', 'deny', 'an 81-character roster name', as => updateDoc(roster(as('u_a')), { 'u_a.name': 'N'.repeat(81) })],
  ['D8d', 'deny', 'a 65-character timezone', as => updateDoc(roster(as('u_a')), { 'u_a.tz': 'Z'.repeat(65) })],
  ['D8e', 'deny', 'two push tokens in one write', as => updateDoc(roster(as('u_a')), { 'u_a.tokens': arrayUnion('token-x', 'token-y') })],
  ['D8f', 'deny', 'a 513-character push token', as => updateDoc(roster(as('u_a')), { 'u_a.tokens': arrayUnion('t'.repeat(513)) })],
  ['D8g', 'deny', 'a push token that is a number', as => updateDoc(roster(as('u_a')), { 'u_a.tokens': arrayUnion(12345) })],
  ['D8h', 'deny', 'an eleventh push token', as => updateDoc(roster(as('u_c')), { 'u_c.tokens': arrayUnion('token-eleven') })],
  ['D8i', 'deny', 'an unknown alert switch', as => updateDoc(roster(as('u_a')), { 'u_a.prefs': { open: true, x: true } })],
  ['D8j', 'deny', 'an alert switch that is text', as => updateDoc(roster(as('u_a')), { 'u_a.prefs': { open: 'yes' } })],
  ['D8k', 'deny', 'a member reads the roster', as => getDoc(roster(as('u_a')))],
  ['D8l', 'deny', 'a member deletes the roster', as => deleteDoc(roster(as('u_a')))],
  ['D8m', 'deny', 'a stranger writes into the roster', as => updateDoc(roster(as('u_x')), { 'u_x.name': 'Xavier' })],
  ['D8n', 'deny', 'the first roster writer includes an unknown field', as => setDoc(roster(as('u_a'), 'P3'), { u_a: { name: 'Ann', junk: 'x' } }, { merge: true })],

  /* ===== DENY: gap 6 and the pick lock ===== */
  ['D9a', 'deny', 'a pick carrying an extra field', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'), pick('u_a', 'G_FUT', { junk: 'x'.repeat(1000) }))],
  ['D9b', 'deny', 'a pick naming a team that is not in the game', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'), pick('u_a', 'G_FUT', { winner: 'KC' }))],
  ['D9c', 'deny', 'a pick whose winner is a number', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'), pick('u_a', 'G_FUT', { winner: 7 }))],
  ['D9d', 'deny', 'a rank of 17', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'), pick('u_a', 'G_FUT', { weight: 17 }))],
  ['D9e', 'deny', 'a rank of 0', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'), pick('u_a', 'G_FUT', { weight: 0 }))],
  ['D9f', 'deny', 'a pick after kickoff', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_PAST'), pick('u_a', 'G_PAST', { wk: 9, winner: 'DAL', revealAt: KICK_PAST }))],
  ['D9g', 'deny', 'a pick with a reveal time that is not kickoff', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'), pick('u_a', 'G_FUT', { revealAt: KICK_W18 }))],
  ['D9h', 'deny', 'a pick filed under the wrong week', as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_W18'), pick('u_a', 'G_W18', { wk: 10, winner: 'SF', revealAt: KICK_W18 }))],
  ['D9i', 'deny', "writing somebody else's pick", as => setDoc(doc(as('u_a'), 'pools/P1/picks/u_b_G_FUT'), pick('u_b', 'G_FUT'))],
  ['D9j', 'deny', 'a stranger writes a pick', as => setDoc(doc(as('u_x'), 'pools/P1/picks/u_x_G_FUT'), pick('u_x', 'G_FUT'))],
  ['D9k', 'deny', 'deleting a pick', as => deleteDoc(doc(as('u_a'), 'pools/P1/picks/u_a_G_FUT'))],
  ['D9l', 'deny', "reading someone else's pick before kickoff", as => getDoc(doc(as('u_a'), 'pools/P1/picks/u_b_G_FUT'))],
  ['D9m', 'deny', "listing a week's picks without the reveal bound", as => getDocs(query(collection(as('u_a'), 'pools/P1/picks'), where('wk', '==', 10)))],
  ['D9n', 'deny', 'the owner reads a pick before kickoff', as => getDoc(doc(as('u_owner'), 'pools/P1/picks/u_b_G_FUT'))],

  /* ===== DENY: tiebreaks, usage, and everything only the server writes ===== */
  ['D10a', 'deny', 'a tiebreak carrying an extra field', as => setDoc(doc(as('u_a'), 'pools/P1/tiebreaks/u_a_10'), tb('u_a', { junk: 1 }))],
  ['D10b', 'deny', 'a tiebreak total of 121', as => setDoc(doc(as('u_a'), 'pools/P1/tiebreaks/u_a_10'), tb('u_a', { total: 121 }))],
  ['D10c', 'deny', "a tiebreak naming another week's game", as => setDoc(doc(as('u_a'), 'pools/P1/tiebreaks/u_a_10'), tb('u_a', { gameId: 'G_W18', revealAt: KICK_W18 }))],
  ['D10d', 'deny', 'a tiebreak after kickoff', as => setDoc(doc(as('u_a'), 'pools/P1/tiebreaks/u_a_9'), tb('u_a', { wk: 9, gameId: 'G_PAST', revealAt: KICK_PAST }))],
  ['D11a', 'deny', 'a usage row carrying a uid', as => setDoc(doc(as('u_a'), 'pools/P1/usage/s-1'), usage({ uid: 'u_a' }))],
  ['D11b', 'deny', 'a usage row with nine tabs', as => setDoc(doc(as('u_a'), 'pools/P1/usage/s-1'), usage({ tabs: Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['t' + i, 1])) }))],
  ['D11c', 'deny', 'a usage row for week 31', as => setDoc(doc(as('u_a'), 'pools/P1/usage/s-1'), usage({ wk: 31 }))],
  ['D11e', 'deny', 'box taps under a name that is not one of the four boxes', as => setDoc(doc(as('u_a'), 'pools/P1/usage/s-1'), usage({ taps: { pts: 1, who: 3 } }))],
  ['D11f', 'deny', 'a box tap count that is not a whole number from 0 to 10000', as => setDoc(doc(as('u_a'), 'pools/P1/usage/s-1'), usage({ taps: { pts: 10001 } }))],
  /* ===== v1.53.0 who has picked: pools/{id}/progress/{wk} ===== */
  ['A20a', 'allow', 'a member writes their own entry (savePicks merge)', as => setDoc(prog(as('u_a')), { u_a: 'G_FUT,G_MNF' }, { merge: true })],
  ['A20b', 'allow', 'the first entry of a week creates the document', as => setDoc(prog(as('u_a'), '11'), { u_a: 'G_FUT' }, { merge: true })],
  ['A20c', 'allow', 'a member with no picks writes an empty entry', as => setDoc(prog(as('u_a')), { u_a: '' }, { merge: true })],
  ['A20d', 'allow', 'sixteen games, ESPN-style numeric ids', as => setDoc(prog(as('u_a')), { u_a: SIXTEEN }, { merge: true })],
  ['D20a', 'deny', "a member writes somebody else's entry", as => setDoc(prog(as('u_a')), { u_b: 'G_FUT,G_MNF' }, { merge: true })],
  ['D20b', 'deny', 'a member writes theirs and someone else\'s at once', as => setDoc(prog(as('u_a')), { u_a: 'G_FUT', u_c: 'G_FUT' }, { merge: true })],
  ['D20c', 'deny', 'a member reads the document', as => getDoc(prog(as('u_b')))],
  ['D20d', 'deny', 'the owner reads it from a phone', as => getDoc(prog(as('u_owner')))],
  ['D20e', 'deny', 'a stranger writes an entry', as => setDoc(prog(as('u_x')), { u_x: 'G_FUT' }, { merge: true })],
  ['D20f', 'deny', 'seventeen games', as => setDoc(prog(as('u_a')), { u_a: SIXTEEN + ',G_EXTRA' }, { merge: true })],
  ['D20g', 'deny', 'an entry carrying text that is not game ids', as => setDoc(prog(as('u_a')), { u_a: 'BUF beats MIA' }, { merge: true })],
  ['D20h', 'deny', 'an entry that is not a string', as => setDoc(prog(as('u_a')), { u_a: { G_FUT: 'BUF' } }, { merge: true })],
  ['D20i', 'deny', 'a week that is not a week', as => setDoc(prog(as('u_a'), 'notes'), { u_a: 'G_FUT' }, { merge: true })],
  ['D20j', 'deny', 'the document is deleted', as => deleteDoc(prog(as('u_b')))],
  ['D20k', 'deny', "a member wipes the week with a full overwrite", as => setDoc(prog(as('u_a')), { u_a: 'G_FUT' })],
  ['D20m', 'deny', "a member starts a new week claiming for someone else", as => setDoc(prog(as('u_a'), '11'), { u_a: '', u_b: 'G_FUT,G_MNF' }, { merge: true })],
  ['D20n', 'deny', "a member starts a new week with only someone else's entry", as => setDoc(prog(as('u_a'), '11'), { u_b: 'G_FUT,G_MNF' }, { merge: true })],
  ['D20l', 'deny', 'an id longer than 40 characters', as => setDoc(prog(as('u_a')), { u_a: 'G'.repeat(41) }, { merge: true })],
  ['D11d', 'deny', 'anyone reads usage', as => getDocs(collection(as('u_owner'), 'pools/P1/usage'))],
  ['D12a', 'deny', 'a member writes standings', as => setDoc(doc(as('u_a'), 'pools/P1/standings/u_a'), { total: 9999 })],
  ['D12b', 'deny', 'a member writes the reveals document', as => setDoc(doc(as('u_a'), 'pools/P1/reveals/10'), { picks: [] })],
  ['D12c', 'deny', 'a member writes a game result', as => setDoc(doc(as('u_a'), 'seasons/2026/games/G_FUT'), { status: 'final', winner: 'BUF' }, { merge: true })],
  ['D12d', 'deny', 'a member writes the archive', as => setDoc(doc(as('u_a'), 'pools/P1/archive/x'), { state: 'public' })],
  ['D12e', 'deny', 'a member writes a snapshot', as => setDoc(doc(as('u_a'), 'pools/P1/snapshots/x'), { a: 1 })],
  ['D12f', 'deny', 'a signed-out visitor reads the schedule', as => getDoc(doc(as(null), 'seasons/2026/games/G_FUT'))],
  /* v1.60.0 the one-document roster: a member changes only their own entry. */
  ['D14q', 'deny', 'a member renames, record and roster entry together, from the phone', as => mine(as('u_a'), 'u_a', { name: 'Annie' })],
  ['A14b', 'allow', 'a member picks two rivals, record and roster entry together', as => mine(as('u_a'), 'u_a', { rivals: ['u_b', 'u_c'] })],
  ['A14c', 'allow', 'a member reads the roster document', as => getDoc(snapRoster(as('u_b')))],
  ['A15a', 'allow', "a member's own picks written since a time (myPicks short read, v1.60.0)", as => getDocs(query(collection(as('u_a'), 'pools/P1/picks'), where('uid', '==', 'u_a'), where('wk', '==', 10), where('updatedAt', '>', Timestamp.fromMillis(NOW - D))))],
  ['D15a', 'deny', "someone else's picks written since a time, before kickoff", as => getDocs(query(collection(as('u_a'), 'pools/P1/picks'), where('uid', '==', 'u_b'), where('wk', '==', 10), where('updatedAt', '>', Timestamp.fromMillis(NOW - D))))],
  ['D14a', 'deny', "a member renames someone else in the roster document", as => updateDoc(snapRoster(as('u_a')), { 'members.u_b.name': 'Bobby' })],
  ['D14b', 'deny', 'a member missing from the roster document adds themselves', as => updateDoc(snapRoster(as('u_c')), { 'members.u_c': { name: 'Cy', photo: null, joinedAt: JOINED, code: 'ABC234' } })],
  ['D14c', 'deny', 'a member changes the roster count', as => updateDoc(snapRoster(as('u_a')), { count: 9 })],
  ['D14d', 'deny', 'a member changes their own join date in the roster', as => updateDoc(snapRoster(as('u_a')), { 'members.u_a.joinedAt': Timestamp.fromMillis(NOW) })],
  ['D14e', 'deny', 'a member changes their own code in the roster', as => updateDoc(snapRoster(as('u_a')), { 'members.u_a.code': 'ZZZ999' })],
  ['D14f', 'deny', 'a 41 character name in the roster', as => updateDoc(snapRoster(as('u_a')), { 'members.u_a.name': 'A'.repeat(41) })],
  ['D14g', 'deny', 'a member makes themselves their own rival in the roster', as => updateDoc(snapRoster(as('u_a')), { 'members.u_a.rivals': ['u_a'] })],
  ['D14h', 'deny', 'a member replaces the whole roster document', as => setDoc(snapRoster(as('u_a')), { v: 1, count: 1, members: { u_a: { name: 'Ann', photo: null, joinedAt: JOINED, code: 'ABC234' } } })],
  ['D14i', 'deny', 'a stranger reads the roster document', as => getDoc(snapRoster(as('u_x')))],
  ['D14k', 'deny', 'a member renames only in the roster, not in their member record', as => updateDoc(snapRoster(as('u_a')), { 'members.u_a.name': 'Annie' })],
  ['D14l', 'deny', 'a member deletes their own roster entry', as => updateDoc(snapRoster(as('u_a')), { 'members.u_a': deleteField() })],
  ['D14m', 'deny', 'a member changes their own photo in the roster', as => updateDoc(snapRoster(as('u_a')), { 'members.u_a.photo': 'https://x.test/me.png' })],
  ['D14n', 'deny', 'a member deletes the roster document', as => deleteDoc(snapRoster(as('u_a')))],
  ['D14p', 'deny', 'someone no longer a member edits their stale roster entry', as => updateDoc(snapRoster(as('u_x')), { 'members.u_x.name': 'Back' })],
  ['D14j', 'deny', 'a member adds a field to their roster entry', as => updateDoc(snapRoster(as('u_a')), { 'members.u_a.admin': true })],
  /* v1.59.0 the leagues-I-play-in index is the desk's alone. */
  ['D13a', 'deny', 'a player reads their own league index', as => getDoc(doc(as('u_a'), 'plays/u_a/leagues/P1'))],
  ['D13b', 'deny', 'a player lists their own league index', as => getDocs(collection(as('u_a'), 'plays/u_a/leagues'))],
  ['D13c', 'deny', 'a player adds a league to their own index', as => setDoc(doc(as('u_a'), 'plays/u_a/leagues/P2'), { season: '2026' })],
  ['D13d', 'deny', "a player reads someone else's index", as => getDoc(doc(as('u_b'), 'plays/u_a/leagues/P1'))],
];

/* ---------- running ---------- */
const only = (process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
const active = only.length ? CHECKS.filter(c => only.includes(c[0])) : CHECKS;

const denied = e => !!e && (e.code === 'permission-denied' || /PERMISSION_DENIED|permission-denied|Missing or insufficient permissions|false for '/i.test(String(e.message || e)));

async function runOne(env, [id, want, , fn]) {
  await seed(env);
  const as = uid => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();
  try {
    await fn(as);
    return want === 'allow' ? { ok: true } : { ok: false, why: 'the rules ALLOWED it' };
  } catch (e) {
    if (denied(e)) return want === 'deny' ? { ok: true } : { ok: false, why: 'the rules REFUSED it' };
    // Anything else is the test itself being wrong, never a pass.
    return { ok: false, why: 'TEST ERROR, not a rules answer: ' + String(e && e.message || e).split('\n')[0] };
  }
}

async function runAll(rules, list) {
  const env = await T.initializeTestEnvironment({
    projectId: PROJECT, firestore: { rules, host: HOST, port: PORT } });
  const out = {};
  try { for (const c of list) out[c[0]] = await runOne(env, c); }
  finally { await env.cleanup(); }
  return out;
}

let failed = 0, passed = 0;
const ok = (name, good, detail = '') => {
  if (good) { passed++; say(`  ok   ${name}`); }
  else { failed++; say(`  FAIL ${name}${detail ? '  <- ' + detail : ''}`); }
};

try {
  say(`Security rules test. Rules: firestore.rules (${RULES.length} bytes). Database: emulator at ${HOST}:${PORT}, project ${PROJECT}.`);
  say('');
  say('0. Every mutation still finds its line');
  for (const [id, what, find] of MUTATIONS) {
    const n = RULES.split(find).length - 1;
    ok(`${id} applies: ${what}`, n === 1, `find matched ${n} times`);
  }

  say('');
  say('1. The rules as they are: the app still works, every attack is refused');
  const base = await runAll(RULES, active);
  let section = '';
  for (const [id, want, name] of active) {
    const s = want === 'allow' ? 'ALLOWED, the app does this' : 'REFUSED';
    if (s !== section) { section = s; say(` ${s}:`); }
    ok(`${id} ${name}`, base[id].ok, base[id].why);
  }

  if (!process.env.NOMUT && !only.length) {
    say('');
    say('2. Each rule broken on purpose: the named checks must go red');
    /* Only the refusals are re-run: every mutation LOOSENS a rule, so a
       check that the app is allowed to do something cannot turn red. */
    const DENIES = CHECKS.filter(c => c[1] === 'deny');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (RULES.split(find).length - 1 !== 1) { ok(`${id} ${what}`, false, 'not applied, see section 0'); continue; }
      let res;
      try { /* A function, not the string: a replacement holding "$'" (as a
         regex ending in $'); does) would otherwise be read as "the rest of
         the file" and paste it in, so the broken rules would not compile. */
      res = await runAll(RULES.replace(find, () => replace), DENIES); }
      catch (e) { ok(`${id} ${what}`, false, 'the broken rules did not load: ' + String(e && e.message || e).split('\n')[0]); continue; }
      const red = DENIES.filter(c => !res[c[0]].ok).map(c => c[0]);
      const missed = expect.filter(x => !red.includes(x));
      const extra = red.filter(x => !expect.includes(x));
      ok(`${id} ${what}: caught by ${expect.join(', ')}`, missed.length === 0,
         `NOT caught by ${missed.join(', ')}`);
      if (extra.length) say(`       also red, not listed as expected: ${extra.map(x => `${x} (${res[x].why})`).join('; ')}`);
    }
    /* Said out loud rather than left to be assumed: a refusal no mutation
       names is a true statement about the rules, but nothing here has
       shown it CAN fail. Mostly these are the blanket `if false` lines. */
    const proven = new Set(MUTATIONS.flatMap(m => m[4]));
    const unproven = CHECKS.filter(c => c[1] === 'deny' && !proven.has(c[0])).map(c => c[0]);
    say('');
    say(`Refusals not yet proven by a mutation (${unproven.length}): ${unproven.join(', ') || 'none'}`);
  }
} catch (e) {
  failed++;
  say('');
  say('STOPPED: ' + String(e && e.stack || e));
  if (/ECONNREFUSED|fetch failed|Could not reach/i.test(String(e && e.message || e))) {
    say('The emulator is not running. Use the firebase emulators:exec line in docs/RULES-TESTS.md.');
  }
}

say('');
say(`${passed} passed, ${failed} failed`);
flush();
process.exit(failed ? 1 : 0);
