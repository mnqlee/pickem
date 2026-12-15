/* A NEW PLAYER SHOWS IN THEIR OWN LEAGUE AND NOWHERE ELSE (v1.50.0).

   Lee, Nov 12 2026: "Prove with a test that a new player shows only in
   their own league's Standings (0 points) and Grid, never another league."

   The real index.html and the real firebase-init.js against the counting
   fake Firestore (reads-true.mjs), holding TWO leagues at once:

     P1  the usual 27 players, plus Nia Newhere, who joined a minute ago
     P2  Olive, Otto and Lee, plus Zed Newcomer, who joined a minute ago

   The same person (Lee, in both) opens the app pointed at each league in
   turn. What is graded is what he can SEE on Standings and the Grid, and
   every document the app asked the database for.

   The other half of the wall is the database's own rules (a member of one
   league cannot read another league at all): scripts/test/rules, checks
   D2b to D2d and the per-collection denies. This file is the app's half.

     node scripts/test/league.isolation.test.mjs      (NOMUT=1 skips part 2, ONLY=I3,I4 runs chosen breaks)
   About 2 minutes for the checks, 2 more for each break. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measure } from './reads-true.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-iso-'));
const now = Date.now(), MIN = 60e3, D = 864e5;
const weeks = base => { const w = {}; for (let k = 1; k <= 8; k++) w[k] = { pts: base + k, correct: 8 }; return w; };
const stand = base => ({ pts: Object.values(weeks(base)).reduce((s, w) => s + w.pts, 0), weeks: weeks(base) });
const EXTRA = {
  'pools/P1/members/u_nia': { name: 'Nia Newhere', photo: null, joinedAt: { __ts: now - MIN } },
  'pools/P2': { name: 'Other League', season: '2026', ownerUid: 'u_50', joinCode: 'OTH234' },
  'joinCodes/OTH234': { poolId: 'P2' },
  'pools/P2/members/u_50': { name: 'Olive Other', photo: null, joinedAt: { __ts: now - 60 * D } },
  'pools/P2/members/u_51': { name: 'Otto Other', photo: null, joinedAt: { __ts: now - 60 * D } },
  'pools/P2/members/u_0': { name: 'Lee', photo: null, joinedAt: { __ts: now - 60 * D } },
  'pools/P2/members/u_zed': { name: 'Zed Newcomer', photo: null, joinedAt: { __ts: now - MIN } },
  'pools/P2/standings/u_50': stand(70), 'pools/P2/standings/u_51': stand(60), 'pools/P2/standings/u_0': stand(50),
};

/* One open of the app pointed at one league. Season standings are read
   off the screen row by row: [name, the row's whole text]. */
async function look(pool, files = {}) {
  const r = await measure({ rosterDoc: 'none', /* v1.60.0: these planted members are written straight to members/, which the desk's one-document roster copy would also carry; with no copy the app reads members/ as before */ extra: EXTRA, local: { ps_pool: pool }, screens: true, wait: 6000, files,
    after: async page => {
      await page.click('.tab[data-tab="standings"]').catch(() => {}); await page.waitForTimeout(500);
      /* Clicked from inside the page: a first visit can put the rivals
         walkthrough over the table, and that is not what is graded here. */
      await page.evaluate(() => { const b = document.querySelector('[data-stand="season"]'); if (b) b.click(); });
      await page.waitForTimeout(700);
      return page.evaluate(() => ({ season: (document.getElementById('v-standings') || {}).innerText || '',
        rows: [...document.querySelectorAll('#v-standings .row')].map(e => e.innerText.replace(/\s+/g, ' ').trim()) }));
    } });
  return r;
}

async function suite(files) {
  const out = {}, notes = {};
  const ok = (name, cond, note = '') => { out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 500); };
  /* The Season table prints a row's total as "0 PTS" ("0 points" in some views). */
  const ZERO = /(^|\s)0 (PTS|points)\b/i, J = JSON.stringify;
  const rowOf = (r, name) => (r.after.rows || []).find(x => x.includes(name)) || '';
  const seen = r => [r.screens.grid, r.screens.standings, r.after.season, r.screens.picks].join('\n');
  const poolReads = r => r.log.map(e => e.k).filter(k => /pools\//.test(k));

  const a = await look('P1', files);
  ok('league P1: the new player is on its Standings', /Nia Newhere/.test(a.after.season), a.after.season.slice(0, 300));
  ok('league P1: with 0 points', ZERO.test(rowOf(a, 'Nia Newhere')), rowOf(a, 'Nia Newhere'));
  ok('league P1: a player who was already there keeps their own season points', /\b796\b|\b8\d\d\b/.test(rowOf(a, 'Player 5')), rowOf(a, 'Player 5') + ' || ' + J(a.after.rows.slice(0, 3)));
  ok('league P1: the new player is on its Grid', /Nia Newhere/.test(a.screens.grid), a.screens.grid.slice(0, 200));
  ok('league P1: nobody from the other league is anywhere on Picks, Grid or Standings', !/Zed Newcomer|Olive Other|Otto Other/.test(seen(a)));
  ok('league P1: the app never asks the database for anything in the other league', poolReads(a).length > 5 && !poolReads(a).some(k => /P2/.test(k)), poolReads(a).filter(k => /P2/.test(k)).join(' | '));
  ok('league P1: opened without errors', a.errors.length === 0 && a.cards > 0, a.errors.join(' | '));

  const b = await look('P2', files);
  ok('league P2: the new player is on its Standings', /Zed Newcomer/.test(b.after.season), b.after.season.slice(0, 300));
  ok('league P2: with 0 points', ZERO.test(rowOf(b, 'Zed Newcomer')), rowOf(b, 'Zed Newcomer'));
  ok('league P2: the new player is on its Grid', /Zed Newcomer/.test(b.screens.grid), b.screens.grid.slice(0, 200));
  ok('league P2: the players who were already there keep their own points', /\b596\b/.test(rowOf(b, 'Olive Other')) && /\b516\b/.test(rowOf(b, 'Otto Other')), rowOf(b, 'Olive Other') + ' || ' + J(b.after.rows));
  ok('league P2: nobody from the first league is anywhere on Picks, Grid or Standings', !/Nia Newhere|Player 5\b|Player 12\b/.test(seen(b)));
  ok('league P2: the app never asks the database for anything in the first league', poolReads(b).length > 5 && poolReads(b).every(k => /P2/.test(k)), poolReads(b).filter(k => !/P2/.test(k)).join(' | '));
  ok('league P2: opened without errors', b.errors.length === 0 && b.cards > 0, b.errors.join(' | '));
  return { out, notes };
}

/* [id, what is broken, file, find, replace, the checks that must go red] */
const MUTATIONS = [
  ['I1', 'Standings are read from one fixed league whatever league is open', 'firebase-init.js',
    "const res = await getDocs(collection(db, 'pools', poolId, 'standings'));", "const res = await getDocs(collection(db, 'pools', 'P1', 'standings'));",
    ['league P2: the app never asks the database for anything in the first league', 'league P2: the players who were already there keep their own points']],
  ['I2', 'the roster is read from one fixed league whatever league is open', 'firebase-init.js',
    "R.stop = onSnapshot(collection(db, 'pools', poolId, 'members'),", "R.stop = onSnapshot(collection(db, 'pools', 'P1', 'members'),",
    ['league P2: the new player is on its Standings', 'league P2: the new player is on its Grid', 'league P2: nobody from the first league is anywhere on Picks, Grid or Standings', 'league P2: the app never asks the database for anything in the first league']],
  ['I3', 'the roster listens to every league at once', 'firebase-init.js',
    "R.stop = onSnapshot(collection(db, 'pools', poolId, 'members'),", "R.stop = onSnapshot(collection(db, 'pools', poolId === 'P1' ? 'P2' : 'P1', 'members'),",
    ['league P1: the app never asks the database for anything in the other league', 'league P1: nobody from the other league is anywhere on Picks, Grid or Standings', 'league P1: the new player is on its Standings']],
  ['I4', 'a player who has only just joined is left off the screens', 'index.html',
    "PLAYERS=members.length?members.map(m=>m.uid).sort((a,b)=>", "PLAYERS=members.length?members.filter(m=>!(m.joinedAt&&m.joinedAt.toMillis&&Date.now()-m.joinedAt.toMillis()<3600e3)).map(m=>m.uid).sort((a,b)=>",
    ['league P1: the new player is on its Standings', 'league P1: the new player is on its Grid', 'league P2: the new player is on its Standings', 'league P2: with 0 points']],
];

let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  console.log('1. Two leagues, a new player in each');
  const base = await suite({});
  for (const [name, good] of Object.entries(base.out)) say(good, name, base.notes[name] || '');
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, file, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
      const hits = src.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '-' + file); fs.writeFileSync(f, src.replace(find, replace));
      /* index.html asks for firebase-init.js?v=..., which the harness
         serves by path, so a broken copy of either file is swapped in by name. */
      const res = (await suite({ [file]: f })).out;
      const missed = expect.filter(x => res[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
