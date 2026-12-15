/* JOINING GOES THROUGH THE LEAGUE DESK (v1.47.0, slice 2b).

   The REAL index.html and firebase-init.js (reads-true.mjs), with a
   stand-in for the desk that records exactly what the phone sent. The
   desk itself is graded by league.test.mjs; this grades the phone's half:

     - it asks the desk, with the code tidied and the player's name
     - it never writes its own membership (the rules refuse that now)
     - the pool on the phone changes only after the desk says yes
     - every refusal is shown in Lee's words

     node scripts/test/join.desk.test.mjs        (NOMUT=1 skips part 2)

   Part 2 breaks firebase-init.js on purpose, in a temp copy, and the
   named checks must go red. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measure } from './reads-true.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'firebase-init.js'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-join-'));

const CASES = [
  // [key, what the desk answers, what the player must read (null = success)]
  ['yes', { status: 200, body: { ok: true, poolId: 'P2', already: false } }, null],
  ['already', { status: 200, body: { ok: true, poolId: 'P2', already: true } }, null],
  ['full', { status: 409, body: { error: 'league_full', max: 60 } }, 'This league is full. Ask your commissioner.'],
  ['removed', { status: 403, body: { error: 'removed' } }, 'You were removed from this league. Ask your commissioner to invite you back.'],
  ['nocode', { status: 404, body: { error: 'no_such_code' } }, 'That code does not match a league.'],
  ['badcode', { status: 400, body: { error: 'bad_code' } }, 'That code does not match a league.'],
  ['badname', { status: 400, body: { error: 'bad_name' } }, 'That name cannot be used. Please pick another.'],
  ['toomany', { status: 429, body: { error: 'too_many' } }, 'Too many tries. Wait a minute and try again.'],
  ['signedout', { status: 401, body: { error: 'no_session' } }, 'Please sign in again.'],
  ['broken', { status: 500, body: { error: 'server_error' } }, 'We could not reach the server. Check your connection and try again.'],
  ['offline', 'abort', 'We could not reach the server. Check your connection and try again.'],
  ['liar', { status: 200, body: { ok: true } }, 'We could not reach the server. Check your connection and try again.'],
  // A refusal is a refusal even if it happens to name a league.
  ['trick', { status: 403, body: { error: 'removed', poolId: 'P2' } }, 'You were removed from this league. Ask your commissioner to invite you back.'],
];

/* One page load, every case run on it in turn. */
async function suite(files = {}) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { out[name] = !!cond; if (!cond) notes[name] = String(note); };
  const sent = []; let answer = null;
  const r = await measure({ wait: 3500, files,
    desk: q => { sent.push(q); return answer; },
    after: async page => {
      const res = {};
      for (const [key, ans] of CASES) {
        answer = ans;
        res[key] = await page.evaluate(async () => {
          // P2 exists and the desk has just made this player a member of it.
          window.__fsWrite('pools/P2', { name: 'Second League', season: '2026', joinCode: 'ABC234', ownerUid: 'u_9' });
          localStorage.setItem('ps_pool', 'P1');
          const before = Object.keys(window.__store).filter(k => k.includes('/members/')).sort().join(',');
          let pool = null, err = null;
          try { pool = await PS.joinPool('  abc234 '); } catch (e) { err = String(e && e.message || e); }
          const after = Object.keys(window.__store).filter(k => k.includes('/members/')).sort().join(',');
          return { pool: pool && pool.id, err, ls: localStorage.getItem('ps_pool'), wrote: before !== after };
        });
      }
      return res;
    } });
  const a = r.after || {};
  ok('the app still opens with the real data layer', r.cards === 15 && r.errors.length === 0, `cards ${r.cards} ${r.errors[0] || ''}`);
  /* v1.61.0 asks who-I-am (and my leagues) at boot; those are not joins. */
  const joins = sent.filter(q => q.path === '/api/league/join');
  const other = sent.filter(q => q.path !== '/api/league/join').map(q => q.path);
  ok('each join asks the desk exactly once', joins.length === CASES.length && other.every(x => /^\/api\/league\/(me|mine|note)$/.test(x)), sent.map(q => q.path).join(' '));
  const first = joins[0] || {};
  let body = {}; try { body = JSON.parse(first.body) || {}; } catch {}
  ok('it asks with POST and application/json (so the desk will accept it)', first.method === 'POST' && /^application\/json/.test(first.type), `${first.method} ${first.type}`);
  ok('the code is sent tidied: capitals, no stray spaces', body.code === 'ABC234', first.body);
  ok('the player\'s own name is sent', body.name === 'Lee', first.body);
  ok('nothing else is sent', Object.keys(body).sort().join(',') === 'code,name', first.body);
  ok('yes: joinPool returns the league', a.yes && a.yes.pool === 'P2' && a.yes.err === null, JSON.stringify(a.yes));
  ok('yes: the phone now points at that league', a.yes && a.yes.ls === 'P2', JSON.stringify(a.yes));
  ok('already a member: treated as a yes', a.already && a.already.pool === 'P2' && a.already.ls === 'P2', JSON.stringify(a.already));
  ok('the phone NEVER writes a membership itself, in any case', CASES.every(([k]) => a[k] && a[k].wrote === false), JSON.stringify(Object.fromEntries(CASES.map(([k]) => [k, a[k] && a[k].wrote]))));
  for (const [key, , says] of CASES) {
    if (says === null) continue;
    ok(`${key}: the player reads "${says}"`, a[key] && a[key].err === says, JSON.stringify(a[key]));
    ok(`${key}: the phone stays on the league it was in`, a[key] && a[key].ls === 'P1' && a[key].pool === null, JSON.stringify(a[key]));
  }
  return { out, notes };
}

const MUTATIONS = [
  ['J1', 'the phone writes its own membership as well', "  localStorage.setItem('ps_pool', poolId);\n  return await getPool();\n}\nlet joinWasNew = null;",
    "  localStorage.setItem('ps_pool', poolId);\n  await setDoc(doc(db, 'pools', poolId, 'members', user.uid), { name: myName(), code: clean });\n  return await getPool();\n}\nlet joinWasNew = null;",
    ['the phone NEVER writes a membership itself, in any case']],
  ['J2', 'the pool is switched before the desk answers', "  let r, d = null;\n  try {\n    r = await fetch('/api/league/join', {",
    "  let r, d = null;\n  localStorage.setItem('ps_pool', 'P2');\n  try {\n    r = await fetch('/api/league/join', {",
    ['full: the phone stays on the league it was in', 'offline: the phone stays on the league it was in']],
  ['J3', 'the code is sent as typed', "  const clean = cleanCode(code);\n  let r, d = null;", "  const clean = String(code || '');\n  let r, d = null;",
    ['the code is sent tidied: capitals, no stray spaces']],
  ['J4', 'no content type on the request', "      headers: { 'Content-Type': 'application/json' },\n      body: JSON.stringify({ code: clean, name: (name && String(name).trim()) || myName() }),", "      body: JSON.stringify({ code: clean, name: (name && String(name).trim()) || myName() }),",
    ['it asks with POST and application/json (so the desk will accept it)']],
  ['J5', 'a yes that names no league is believed', "if (!r.ok || !d || !d.ok || !d.poolId) {", "if (!r.ok || !d || !d.ok) {",
    ['liar: the player reads "We could not reach the server. Check your connection and try again."', 'liar: the phone stays on the league it was in']],
  ['J9', 'a refusal that names a league is treated as a yes', "if (!r.ok || !d || !d.ok || !d.poolId) {", "if (!d || !d.poolId) {",
    ['trick: the phone stays on the league it was in']],
  ['J6', 'every refusal reads the same', "throw Object.assign(new Error(JOIN_SAYS[d && d.error] || JOIN_UNREACHABLE),", "throw Object.assign(new Error(JOIN_UNREACHABLE),",
    ['full: the player reads "This league is full. Ask your commissioner."', 'removed: the player reads "You were removed from this league. Ask your commissioner to invite you back."', 'signedout: the player reads "Please sign in again."']],
  ['J7', 'the name is not sent', "body: JSON.stringify({ code: clean, name: (name && String(name).trim()) || myName() }),", "body: JSON.stringify({ code: clean }),",
    ['the player\'s own name is sent']],
  ['J8', 'ensureMember creates a membership again', "       so there is nothing to attempt here. */\n    return;", "       so there is nothing to attempt here. */\n    await setDoc(ref, { name, photo: null, joinedAt: serverTimestamp() });",
    []],
];

let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  console.log('1. The phone\'s half of joining');
  const base = await suite();
  for (const [name, good] of Object.entries(base.out)) say(good, name, base.notes[name] || '');
  if (!process.env.NOMUT) {
    console.log('\n2. firebase-init.js broken on purpose: the named checks must go red');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (!expect.length) continue;   // listed for the record, see the note below
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '.js'); fs.writeFileSync(f, SRC.replace(find, replace));
      const res = (await suite({ 'firebase-init.js': f })).out;
      const missed = expect.filter(x => res[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
    console.log('\nNot proven here: that ensureMember() no longer creates a membership (J8). The fake database');
    console.log('accepts any write, and the path only runs for a signed-in non-member. The rules suite proves');
    console.log('the write is refused (D4a, D4b, mutation M3).');
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
