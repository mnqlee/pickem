/* v1.69.0 A NAME PER LEAGUE (Lee, Nov 26 2026).

   "Can we have a player have a different name for each league he is in."

   The name a league shows is the one on that league's own member record.
   Opening a league must not copy the sign-up name (ps_name) over it, the
   reminders roster must carry that league's name, and Edit profile renames
   this league only, leaving the sign-up name and every other league alone.
   A record still reading "Player" (the old bug) is healed, as before.

   The real index.html and firebase-init.js against the fake Firestore in
   reads-true.mjs.

     node scripts/test/names.perleague.test.mjs      (NOMUT=1 skips part 2) */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measure } from './reads-true.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FI = fs.readFileSync(path.join(ROOT, 'firebase-init.js'), 'utf8');
const IX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-names-'));
const D = 864e5;
const P2 = { 'pools/P2': { name: 'Old Crew', season: '2026', ownerUid: 'u_9', joinCode: 'OLD234' },
  'pools/P2/members/u_0': { name: 'Lee in Old Crew', photo: null, joinedAt: { __ts: Date.now() - 30 * D } } };

async function suite(files = {}) {
  const out = {}, notes = {};
  const ok = (n, c, x = '') => { out[n] = !!c; if (!c) notes[n] = String(x).slice(0, 240); };
  const peek = page => page.evaluate(() => { const s = window.__store;
    return { mine: (s['pools/P1/members/u_0'] || {}).name, roster: ((s['pools/P1/private/roster'] || {}).u_0 || {}).name,
      other: (s['pools/P2/members/u_0'] || {}).name, ps: localStorage.getItem('ps_name'),
      snap: (((s['pools/P1/snapshots/roster'] || {}).members || {}).u_0 || {}).name }; });
  try {
    /* v1.84.0 a name is written by the league desk (word filter), never by
       the phone: this stand-in records what the phone asks it to save. */
    const calls = [];
    const nameDesk = q => { if (q.path !== '/api/league/name') return null; const b = JSON.parse(q.body || '{}'); calls.push(b);
      return { status: 200, body: { ok: true, name: String(b.name || '').replace(/\s+/g, ' ').trim() } }; };
    /* 1. This league calls him "Coach Lee"; he signed up as "Lee". */
    const a = await measure({ files, wait: 6000, desk: nameDesk, extra: { 'pools/P1/members/u_0': { name: 'Coach Lee', photo: null, joinedAt: { __ts: Date.now() - 60 * D } }, ...P2 },
      screens: true, rosterDoc: 'none', after: peek });   // names straight from the member records
    ok('1 opening the league keeps its own name ("Coach Lee"), not the sign-up name', a.after.mine === 'Coach Lee' && calls.length === 0, JSON.stringify(a.after) + ' ' + JSON.stringify(calls));
    ok('1 the reminders roster for this league carries the same name', a.after.roster === 'Coach Lee', JSON.stringify(a.after));
    ok('1 Standings shows "Coach Lee"', /Coach Lee/.test(a.screens.standings) && !/\bLee\b(?! in)/.test(a.screens.standings.replace(/Coach Lee/g, '')), a.screens.standings.slice(0, 200));
    ok('1 the other league is untouched', a.after.other === 'Lee in Old Crew', JSON.stringify(a.after));
    ok('1 no page errors', a.errors.length === 0, a.errors.join(' | '));

    /* 2. The old bug: a record that still reads "Player". */
    calls.length = 0;
    const b = await measure({ files, wait: 6000, desk: nameDesk, extra: { 'pools/P1/members/u_0': { name: 'Player', photo: null, joinedAt: { __ts: Date.now() - 60 * D } } }, after: peek });
    ok('2 a record still reading "Player" is healed to the sign-up name, through the desk', JSON.stringify(calls) === JSON.stringify([{ pool: 'P1', name: 'Lee' }]) && b.after.roster === 'Lee', JSON.stringify(calls) + ' ' + JSON.stringify(b.after));

    /* 3. Edit profile renames this league only. */
    calls.length = 0;
    const c = await measure({ files, wait: 6000, desk: nameDesk, extra: { ...P2 }, after: async page => {
      const r = await page.evaluate(async () => { try { return await PS.setMyName('  Big   Lee '); } catch (e) { return 'ERR ' + e.message; } });
      return { r, ...(await peek(page)) }; } });
    ok('3 Edit profile sends the new name to the desk for this league, and remembers it', c.after.r === 'Big Lee' && JSON.stringify(calls) === JSON.stringify([{ pool: 'P1', name: 'Big Lee' }]) && c.after.mine !== 'Big Lee', JSON.stringify(calls) + ' ' + JSON.stringify(c.after));
    ok('3 the sign-up name stays as it was, for leagues joined later', c.after.ps === 'Lee', JSON.stringify(c.after));
    ok('3 the other league keeps its own name', c.after.other === 'Lee in Old Crew', JSON.stringify(c.after));

    /* 4. Back again: the rename sticks on the next open. */
    const d = await measure({ files, wait: 6000, extra: { 'pools/P1/members/u_0': { name: 'Big Lee', photo: null, joinedAt: { __ts: Date.now() - 60 * D } } }, after: peek });
    ok('4 on the next open the league still says "Big Lee"', d.after.mine === 'Big Lee' && d.after.roster === 'Big Lee', JSON.stringify(d.after));
    /* 5. The reviewer's find: until this league's record has been read
       (or when that read fails) the app does not know the league's name.
       The launch-time roster write must then leave the name alone rather
       than fill it with the sign-up name. Here the record cannot be read. */
    const desk = q => q.path === '/api/league/join' ? { status: 200, body: { ok: true, poolId: 'P1', already: true, name: "Weekly NFL Pick'em", players: null } } : null;
    const e = await measure({ files, wait: 7000, rosterDoc: 'stale', desk, extra: {
      'pools/P1/members/u_0': null,   // this session cannot read his record
      'pools/P1/private/roster': { u_0: { name: 'Coach Lee', tz: 'Asia/Tokyo' } } }, after: async page => ({ ...(await peek(page)), joined: await page.evaluate(() => window.PS && PS.joinWasNew) }) });
    ok('5 with the league\'s record unread, the reminders roster keeps the league\'s name', e.after.roster === 'Coach Lee', JSON.stringify(e.after));
  } catch (e) { notes.__stopped = String(e.message).split('\n')[0].slice(0, 200); }
  return { out, notes };
}

const MUTATIONS = [
  ['N1', 'opening a league copies the sign-up name over it again', "  if (name !== 'Player' && !leagueName) {", "  if (name !== 'Player' && cur !== name) {",
    ['1 opening the league keeps its own name ("Coach Lee"), not the sign-up name']],
  ['N2', 'the roster takes the sign-up name', "  if (leagueName) entry.name = leagueName;", "  entry.name = myName();",
    ['1 the reminders roster for this league carries the same name']],
  ['N3', 'Edit profile changes the sign-up name too', "  const saved = r && typeof r.name === 'string' ? r.name : name;\n  leagueName = saved;", "  const saved = r && typeof r.name === 'string' ? r.name : name;\n  try { localStorage.setItem('ps_name', saved); } catch {}\n  leagueName = saved;",
    ['3 the sign-up name stays as it was, for leagues joined later']],
  ['N4', 'a "Player" record is never healed', "  if (name !== 'Player' && !leagueName) {", "  if (false) {",
    ['2 a record still reading "Player" is healed to the sign-up name, through the desk']],
  ['N5', 'a rename still writes Firestore from the phone', "  const r = await desk('POST', '/name', { pool: poolId, name }, 15000);", "  await writeMine({ name }); const r = { name };",
    ['3 Edit profile sends the new name to the desk for this league, and remembers it']],
  ['N7', 'an unknown league name is filled with the sign-up name', "  if (leagueName) entry.name = leagueName;", "  entry.name = leagueName || myName();",
    ['5 with the league\'s record unread, the reminders roster keeps the league\'s name']],
];

let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  console.log('1. A name per league, as built');
  const base = await suite();
  for (const [n, v] of Object.entries(base.out)) say(v, n, base.notes[n]);
  if (base.notes.__stopped) say(false, 'a block stopped early', base.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, rep, checks, file = 'firebase-init.js'] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const src = file === 'index.html' ? IX : FI;
      if (src.split(find).length !== 2) { say(false, `${id} ${what}: find string must match exactly once`); continue; }
      const f = path.join(TMP, file); fs.writeFileSync(f, src.replace(find, rep));
      const r = await suite({ [file]: f });
      const missed = checks.filter(c => r.out[c] !== false);
      say(!missed.length, `${id} ${what}: caught`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} finally { fs.rmSync(TMP, { recursive: true, force: true }); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
