/* THE PHONE'S HALF OF THE OWNER SECTION AND "START A LEAGUE" (v1.48.0, slice 2c).

   The REAL index.html and firebase-init.js (reads-true.mjs), with a
   stand-in for the league desk that records exactly what the phone sent.
   The desk itself is graded by league.test.mjs and the screens by
   league.ui.test.mjs; this grades the eight PS.league* calls between them:

     - each asks the right address, the right way, with only what it should
     - none reads or writes the database from the phone
     - opening the app asks the desk nothing (so an open costs what it did)
     - every refusal reaches the screen as a line a person can read
     - "Open this league" changes the league on this phone and nothing else

     node scripts/test/desk.calls.test.mjs        (NOMUT=1 skips part 2)

   Part 2 breaks firebase-init.js on purpose, in a temp copy, and the
   named checks must go red. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measure } from './reads-true.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'firebase-init.js'), 'utf8');
/* The live app ships with leagues closed: no list of leagues is ever asked. */
const SHIPS_OPEN = /const LEAGUES_OPEN_DEFAULT=true;/.test(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-desk-'));
const U = n => 'u_' + String(n).padStart(24, '0');
const UNREACH = 'We could not reach the server. Check your connection and try again.';

const REFUSALS = [
  // [desk's word, status, what the person reads]
  ['forbidden', 403, 'You are not allowed to do that.'],
  ['bad_email', 400, 'That does not look like an email address.'],
  ['is_owner', 409, 'That is the owner account.'],
  ['has_leagues', 409, 'They still run a league. Pick who takes it over first.'],
  ['not_a_player', 409, 'That player is no longer in this league. Pick someone else.'],
  ['no_such_league', 404, 'That league could not be found.'],
  ['bad_name', 400, 'That name cannot be used. Use 3 to 30 letters, numbers and spaces.'],
  ['name_taken', 409, 'You already have a league with that name.'],
  ['league_limit', 409, 'You have reached the most leagues for one season.'],
  ['bad_display_name', 400, 'Your player name cannot be used for a league.'],
  ['try_again', 503, 'That did not go through. Please try again.'],
  ['too_many', 429, 'Too many tries. Wait a minute and try again.'],
  ['no_session', 401, 'Please sign in again.'],
  ['something_new', 500, UNREACH],
];

async function suite(files = {}) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { out[name] = !!cond; if (!cond) notes[name] = String(note); };
  const sent = []; let answer = { status: 200, body: { ok: true } };
  const r = await measure({ wait: 3500, files,
    desk: q => { sent.push(q); return answer; },
    after: async page => {
      const res = { atOpen: sent.length, openSent: sent.map(q => q.path) };
      const run = async (ans, code) => { answer = ans; const from = sent.length;
        const got = await page.evaluate(async code => {
          const before = JSON.stringify(window.__store);
          const ls = localStorage.getItem('ps_pool');
          let val = null, err = null, ecode = null, edata = null;
          try { val = await (new Function('U', 'return (' + code + ')'))(n => 'u_' + String(n).padStart(24, '0')); }
          catch (e) { err = String(e && e.message || e); ecode = e && e.code || null; edata = e && e.data || null; }
          return { val, err, ecode, edata, wrote: JSON.stringify(window.__store) !== before,
            ls, lsAfter: localStorage.getItem('ps_pool'), pool: PS.poolId };
        }, code);
        got.sent = sent.slice(from); return got; };
      const yes = body => ({ status: 200, body });
      res.me = await run(yes({ uid: U(0), owner: true, commissioner: true, leagueLimit: 3, maxPlayers: 60, leagues: [] }), 'PS.leagueMe()');
      res.coms = await run(yes({ commissioners: [{ uid: U(1), email: 'dex@example.com', leagues: 1, players: 12, leagueList: [{ id: 'P7', name: 'Sunday Crew', players: 12 }] }] }), 'PS.leagueCommissioners()');
      res.comsJunk = await run(yes({ commissioners: 'nope' }), 'PS.leagueCommissioners()');
      res.make = await run(yes({ ok: true, uid: U(2), email: 'craig@example.com', already: false }), 'PS.leagueMakeCommissioner("  Craig@Example.com ")');
      res.remove = await run(yes({ ok: true }), 'PS.leagueRemoveCommissioner(U(1))');
      res.players = await run(yes({ pool: { id: 'P7', name: 'Sunday Crew', ownerUid: U(1) }, players: [{ uid: U(3), name: 'Marcus' }] }), 'PS.leaguePlayers("P7 &x=1")');
      res.playersJunk = await run(yes({ players: null }), 'PS.leaguePlayers("P7")');
      res.progress = await run(yes({ pool: { id: 'P7', name: 'Sunday Crew' }, week: 10, games: 15, open: 10, firstLock: 1790000000000, players: [{ uid: U(3), name: 'Marcus', picked: 12, openLeft: 3 }] }), 'PS.leagueProgress("P7 &x=1", 10)');
      res.progressJunk = await run(yes({ week: 10, players: null }), 'PS.leagueProgress("P7", 10)');
      res.hand = await run(yes({ ok: true, pool: 'P7', toUid: U(3), already: false }), 'PS.leagueHandOver("P7", U(3))');
      res.create = await run(yes({ ok: true, poolId: 'P9', code: 'ABC234', name: 'Sunday Crew' }), 'PS.leagueCreate("Sunday Crew")');
      res.createLiar = await run(yes({ ok: true, name: 'Sunday Crew' }), 'PS.leagueCreate("Sunday Crew")');
      res.mine = await run(yes({ leagues: [{ id: 'P7', name: 'Sunday Crew', players: 12, runs: false, extra: 'x' }, { id: 5 }], more: true }), '[PS.leagueMine(), PS.poolId][0]');
      res.minePool = await page.evaluate(() => PS.poolId);
      res.mineJunk = await run(yes({ leagues: 'nope' }), 'PS.leagueMine()');
      res.join = await run(yes({ ok: true, poolId: 'P8', name: 'Westside', players: 9, already: false }), 'PS.leagueJoinCode(" abc-234 ")');
      res.joinLiar = await run(yes({ ok: true }), 'PS.leagueJoinCode("ABC234")');
      res.joinRefused = {};
      for (const [word, status] of [['league_full', 409], ['removed', 403], ['no_such_code', 404], ['bad_code', 400]]) res.joinRefused[word] = await run({ status, body: { error: word } }, 'PS.leagueJoinCode("ABC234")');
      res.refused = {};
      for (const [word, status] of REFUSALS) res.refused[word] = await run({ status, body: { error: word, leagues: [{ id: 'P7', name: 'Sunday Crew' }] } }, 'PS.leagueRemoveCommissioner(U(1))');
      res.offline = await run('abort', 'PS.leagueMe()');
      res.notJson = await run({ status: 200, body: 'hello' }, 'PS.leagueMe()');
      res.errorIn200 = await run(yes({ error: 'forbidden' }), 'PS.leagueMe()');
      /* v1.63.0: first log in = the join made the membership. */
      const jw = "(async () => { try { await PS.joinPool('ABC234'); } catch (e) {} return PS.joinWasNew; })()";
      res.joinNew = await run(yes({ ok: true, poolId: 'P7', already: false, name: 'Sunday Crew', players: 9 }), jw);
      res.joinOld = await run(yes({ ok: true, poolId: 'P7', already: true, name: 'Sunday Crew', players: null }), jw);
      /* v1.79.0 a name for this league, a whole pasted invite, and a refusal that says which name */
      res.joinNamed = await run(yes({ ok: true, poolId: 'P7', already: false }), "PS.joinPool('Lee invited you to Joes Crew. Join code ABC234. https://x.com/?join=ABC234 see you', ' Lee B. ')");
      res.joinTaken = await run({ status: 409, body: { error: 'player_name_taken', league: 'Joes Crew', taken: 'Lee' } }, "PS.joinPool('ABC234')");
      res.codeTaken = await run({ status: 409, body: { error: 'player_name_taken', league: 'Westside', taken: 'Lee' } }, "PS.leagueJoinCode('ABC234', 'Lee')");
      res.codeNamed = await run(yes({ ok: true, poolId: 'P8', name: 'Westside', players: 9, already: false }), "PS.leagueJoinCode('Join code abc 234', 'Lee B.')");
      /* v1.80.0 the ticket: the seat, who runs it, the seats there are */
      /* v1.82.0 my picture */
      res.ph = await run(yes({ ok: true, photo: 'av:shield', leagues: 2 }), 'PS.leaguePhoto("av:shield")');
      res.phNone = await run(yes({ ok: true, photo: null, leagues: 2 }), 'PS.leaguePhoto(null)');
      res.phNo = await run({ status: 400, body: { error: 'bad_photo' } }, 'PS.leaguePhoto("x")');
      res.gl = await run(yes({ ok: true, photo: 'k|av:shield', leagues: 2 }), 'PS.leagueGlass("black")');
      res.glOdd = await run(yes({ ok: true, photo: 'av:shield', leagues: 2 }), 'PS.leagueGlass("purple")');
      /* v1.84.0 a rename goes through the desk */
      res.nm = await run(yes({ ok: true, name: 'Big Lee' }), 'PS.setMyName("  Big   Lee ")');
      res.nmDirty = await run(yes({ ok: true, name: 'x' }), 'PS.setMyName("Sh1t Head")');
      res.nmNo = await run({ status: 409, body: { error: 'player_name_taken', taken: 'Bob' } }, 'PS.setMyName("Bob")');
      /* v1.81.0 a new join code */
      res.nc = await run(yes({ ok: true, pool: 'P7', code: 'NEW789' }), 'PS.leagueNewCode("P7")');
      res.ncLiar = await run(yes({ ok: true, code: '<b>' }), 'PS.leagueNewCode("P7")');
      res.ncNo = await run({ status: 403, body: { error: 'forbidden' } }, 'PS.leagueNewCode("P7")');
      /* v1.85.0 remove a player with undo, and the note to the league */
      res.rm = await run(yes({ ok: true, pool: 'P7', uid: U(3), name: 'Marcus', days: 30 }), 'PS.leagueRemove("P7", U(3))');
      res.rmNo = await run({ status: 409, body: { error: 'runs_it' } }, 'PS.leagueRemove("P7", U(1))');
      res.rs = await run(yes({ ok: true, pool: 'P7', uid: U(3), name: 'Marcus' }), 'PS.leagueRestore("P7", U(3))');
      res.rsAllow = await run(yes({ ok: true, pool: 'P7', uid: U(3), allowed: true }), 'PS.leagueRestore("P7", U(3), "allow")');
      res.rsLate = await run({ status: 410, body: { error: 'too_late' } }, 'PS.leagueRestore("P7", U(3))');
      res.rmList = await run(yes({ ok: true, removed: [{ uid: U(3), name: 'Marcus', at: '2026-12-01T00:00:00Z', left: 23, extra: 1 }, { uid: 5 }, null] }), 'PS.leagueRemoved("P7 &x=1")');
      res.nt = await run(yes({ ok: true, pool: 'P7', notice: { text: 'Dues by week 3', at: '2026-12-08T12:00:00.000Z' }, days: 7 }), 'PS.leagueNotice("P7", "Dues by week 3")');
      res.ntDown = await run(yes({ ok: true, pool: 'P7', notice: null }), 'PS.leagueNotice("P7", "")');
      res.ntWords = await run({ status: 400, body: { error: 'bad_words' } }, 'PS.leagueNotice("P7", "x")');
      res.ntLong = await run({ status: 400, body: { error: 'too_long', max: 140 } }, 'PS.leagueNotice("P7", "x")');
      res.ndt = await run(yes({ ok: true, by: 'push', pushed: 1, devices: 1 }), 'PS.leagueNudgeTest("P7", 7)');
      res.ndtNone = await run({ status: 409, body: { error: 'no_way_to_reach' } }, 'PS.leagueNudgeTest("P7", 7)');
      res.ndtMany = await run({ status: 429, body: { error: 'too_many_tests' } }, 'PS.leagueNudgeTest("P7", 7)');
      res.tixJoin = await run(yes({ ok: true, poolId: 'P7', name: 'Joes Crew', players: 4, already: false, seat: 4, by: 'Lee', seats: 40, extra: 'x' }), "(async () => { await PS.joinPool('ABC234'); return PS.lastJoin; })()");
      res.tixCode = await run(yes({ ok: true, poolId: 'P8', name: 'Westside', players: 9, already: false, seat: 9, by: 'Coach K', seats: 40 }), "PS.leagueJoinCode('ABC234')");
      res.tixJunk = await run(yes({ ok: true, poolId: 'P8', name: 'Westside', players: 9, already: false, seat: '9<b>', by: { x: 1 }, seats: 'lots' }), "PS.leagueJoinCode('ABC234')");
      /* v1.72.0 leave a league, delete an account */
      res.leave = await run(yes({ ok: true, pool: 'P7' }), 'PS.leagueLeave("P7")');
      res.leaveRefused = {};
      for (const [word, status] of [['runs_it', 409], ['not_member', 404], ['try_again', 409]]) res.leaveRefused[word] = await run({ status, body: { error: word } }, 'PS.leagueLeave("P7")');
      res.delCode = await run(yes({ ok: true, to: 'l\u2022\u2022\u2022@example.com', throttled: false }), 'PS.leagueDeleteCode()');
      res.delCodeRuns = await run({ status: 409, body: { error: 'runs_league', leagues: ['Sunday Crew'] } }, 'PS.leagueDeleteCode()');
      res.del = await run(yes({ ok: true, left: 2 }), 'PS.leagueDeleteAccount(" 12 34-56 ", "P7")');
      res.delRefused = {};
      for (const [word, status, extra] of [['bad_code', 400], ['wrong_code', 400, { left: 3 }], ['wrong_code1', 400, { left: 1 }], ['code_dead', 400], ['is_owner', 403], ['runs_league', 409, { leagues: ['Sunday Crew', 'Westside'] }], ['runs_league1', 409, { leagues: ['Sunday Crew'] }], ['try_again', 503, { left: 0 }], ['try_again_more', 503, { left: 15 }]])
        res.delRefused[word] = await run({ status, body: { error: word.replace(/1$|_more$/, ''), ...(extra || {}) } }, 'PS.leagueDeleteAccount("lee@example.com", "P7")');
      res.open = await run(yes({}), 'PS.leagueOpen("P9")');
      res.openBad = await run(yes({}), '[PS.leagueOpen(""), PS.leagueOpen(null), PS.leagueOpen({})]');
      return res;
    } });
  const a = r.after || {};
  const one = (x, p, m) => x && x.sent.length === 1 && x.sent[0].path === p && x.sent[0].method === m;
  const body = x => { try { return JSON.parse(x.sent[0].body); } catch { return null; } };
  const keys = x => Object.keys(body(x) || {}).sort().join(',');
  const json = x => /^application\/json/.test(x.sent[0].type);
  ok('the app still opens with the real data layer', r.cards === 15 && r.errors.length === 0, `cards ${r.cards} ${r.errors[0] || ''}`);
  /* v1.56.0 asks for the commissioner note waiting for me at open (one
     call, by design). Nothing else may be asked at open. */
  /* v1.61.0: on a phone that does not yet know whether this person runs a
     league, who-I-am (and so my leagues) is asked at open too, once each,
     so the Owner tab is ready when League opens. */
  const OPEN_ASKS = SHIPS_OPEN ? '["/api/league/me","/api/league/mine","/api/league/note"]' : '["/api/league/me","/api/league/note"]';
  ok(SHIPS_OPEN ? 'opening the app asks the league desk my note, who I am and my leagues, once each' : 'opening the app asks the league desk my note and who I am, once each, and never a list of leagues', JSON.stringify((a.openSent || []).slice().sort()) === OPEN_ASKS, JSON.stringify(a.openSent || []));
  ok('me: one GET to /api/league/me, nothing sent', one(a.me, '/api/league/me', 'GET') && a.me.sent[0].body == null, JSON.stringify(a.me && a.me.sent));
  ok('me: the answer comes back as the desk gave it', a.me.val && a.me.val.owner === true && a.me.val.maxPlayers === 60, JSON.stringify(a.me.val));
  ok('commissioners: one GET, and the list comes back', one(a.coms, '/api/league/commissioners', 'GET') && a.coms.val.length === 1 && a.coms.val[0].leagueList[0].name === 'Sunday Crew', JSON.stringify(a.coms.val));
  ok('commissioners: an answer with no list is an empty list, not a crash', Array.isArray(a.comsJunk.val) && a.comsJunk.val.length === 0 && !a.comsJunk.err, JSON.stringify(a.comsJunk));
  ok('make commissioner: POST, application/json', one(a.make, '/api/league/commissioners', 'POST') && json(a.make), JSON.stringify(a.make.sent));
  ok('make commissioner: the email is sent trimmed, and nothing else', keys(a.make) === 'email' && body(a.make).email === 'Craig@Example.com', a.make.sent[0].body);
  ok('remove: POST with that person\'s id, and nothing else', one(a.remove, '/api/league/commissioners/remove', 'POST') && json(a.remove) && keys(a.remove) === 'uid' && body(a.remove).uid === U(1), JSON.stringify(a.remove.sent));
  ok('players: one GET for that one league', one(a.players, '/api/league/players', 'GET') && a.players.val.players[0].name === 'Marcus', JSON.stringify(a.players));
  ok('players: the league id cannot smuggle in a second question', a.players.sent[0].search === '?pool=P7%20%26x%3D1', a.players.sent[0].search);
  ok('players: an answer with no list is an empty list, not a crash', Array.isArray(a.playersJunk.val.players) && a.playersJunk.val.players.length === 0, JSON.stringify(a.playersJunk));
  ok('progress: one GET for that league and week', one(a.progress, '/api/league/progress', 'GET') && a.progress.sent[0].body == null, JSON.stringify(a.progress && a.progress.sent));
  ok('progress: the league id cannot smuggle in a second question', a.progress.sent[0].search === '?pool=P7%20%26x%3D1&week=10', a.progress.sent[0].search);
  ok('progress: the counts come back as the desk gave them', a.progress.val && a.progress.val.week === 10 && a.progress.val.open === 10 && a.progress.val.firstLock === 1790000000000 && a.progress.val.players[0].picked === 12, JSON.stringify(a.progress.val));
  ok('progress: an answer with no list is an empty list, not a crash', a.progressJunk.val && Array.isArray(a.progressJunk.val.players) && a.progressJunk.val.players.length === 0 && !a.progressJunk.err, JSON.stringify(a.progressJunk));
  ok('hand over: POST with the league and the new person, and nothing else', one(a.hand, '/api/league/handover', 'POST') && json(a.hand) && keys(a.hand) === 'pool,toUid' && body(a.hand).pool === 'P7' && body(a.hand).toUid === U(3), JSON.stringify(a.hand.sent));
  ok('create: POST with the league name and my player name, and nothing else', one(a.create, '/api/league/create', 'POST') && json(a.create) && keys(a.create) === 'displayName,name' && body(a.create).name === 'Sunday Crew' && body(a.create).displayName === 'Lee', JSON.stringify(a.create.sent));
  ok('create: the new league and its code come back', a.create.val && a.create.val.poolId === 'P9' && a.create.val.code === 'ABC234', JSON.stringify(a.create.val));
  ok('create: making a league does not switch this phone to it', a.create.lsAfter === a.create.ls && a.create.pool !== 'P9', JSON.stringify(a.create));
  ok('create: a yes with no league or code in it is not believed', a.createLiar.err === UNREACH, JSON.stringify(a.createLiar));
  ok('mine: one GET to /api/league/mine naming the league open on this phone', one(a.mine, '/api/league/mine', 'GET') && a.mine.sent[0].search === '?current=' + encodeURIComponent(a.minePool || ''), JSON.stringify(a.mine.sent) + ' pool ' + a.minePool);
  ok('mine: only id, name, players and runs come back, and junk rows are dropped', a.mine.val && a.mine.val.leagues.length === 1 && Object.keys(a.mine.val.leagues[0]).sort().join() === 'id,name,players,runs' && a.mine.val.more === true, JSON.stringify(a.mine.val));
  ok('mine: an answer with no list is an empty list, not a crash', a.mineJunk.val && Array.isArray(a.mineJunk.val.leagues) && a.mineJunk.val.leagues.length === 0 && !a.mineJunk.err, JSON.stringify(a.mineJunk));
  ok('join another: POST with the cleaned code and my player name, and nothing else', one(a.join, '/api/league/join', 'POST') && json(a.join) && keys(a.join) === 'code,name' && body(a.join).code === 'ABC234' && body(a.join).name === 'Lee', JSON.stringify(a.join.sent));
  ok('join another: the league comes back, and this phone stays where it was', a.join.val && a.join.val.poolId === 'P8' && a.join.val.name === 'Westside' && a.join.val.players === 9 && a.join.lsAfter === a.join.ls && a.join.pool !== 'P8', JSON.stringify(a.join));
  ok('join another: a yes with no league in it is not believed', a.joinLiar.err === UNREACH, JSON.stringify(a.joinLiar));
  for (const [word, says] of [['league_full', 'This league is full. Ask your commissioner.'], ['removed', 'You were removed from this league. Ask your commissioner to invite you back.'], ['no_such_code', 'That code does not match a league.'], ['bad_code', 'That code does not match a league.']]) {
    const x = a.joinRefused[word];
    ok(`join another, ${word}: the person reads "${says}"`, x && x.err === says, JSON.stringify(x && x.err));
  }
  for (const [word, , says] of REFUSALS) {
    const x = a.refused[word];
    ok(`${word}: the person reads "${says}"`, x && x.err === says, JSON.stringify(x && x.err));
  }
  ok('a refusal keeps the desk\'s own word and what it sent with it', a.refused.has_leagues.ecode === 'has_leagues' && a.refused.has_leagues.edata.leagues[0].name === 'Sunday Crew', JSON.stringify(a.refused.has_leagues));
  ok('offline: the person reads the cannot-reach line', a.offline.err === UNREACH && a.offline.ecode === 'unreachable', JSON.stringify(a.offline));
  ok('an answer that is not an object is not believed', a.notJson.err === UNREACH, JSON.stringify(a.notJson));
  ok('an error inside a 200 is still a refusal', a.errorIn200.err === 'You are not allowed to do that.', JSON.stringify(a.errorIn200));
  ok('leave: POST with that league, and nothing else', one(a.leave, '/api/league/leave', 'POST') && json(a.leave) && keys(a.leave) === 'pool' && body(a.leave).pool === 'P7' && a.leave.val.ok === true, JSON.stringify(a.leave.sent));
  for (const [word, says] of [['runs_it', 'You run this league. Hand it over first, then you can leave it.'], ['not_member', 'You are not in that league any more.'], ['try_again', 'That did not go through. Please try again.']]) {
    const x = a.leaveRefused[word]; ok(`leave, ${word}: the person reads "${says}"`, x && x.err === says, JSON.stringify(x && x.err)); }
  ok('delete code: POST to /api/league/delete-code with nothing else, and the masked address comes back', one(a.delCode, '/api/league/delete-code', 'POST') && keys(a.delCode) === '' && a.delCode.val && a.delCode.val.to === 'l\u2022\u2022\u2022@example.com' && a.delCode.val.throttled === false, JSON.stringify(a.delCode));
  ok('delete code: someone who runs a league reads which', a.delCodeRuns.err === 'You run Sunday Crew. Hand it over first, then come back here.', JSON.stringify(a.delCodeRuns.err));
  ok('delete: POST with the code, digits only, and the league open here, and nothing else', one(a.del, '/api/league/delete-account', 'POST') && json(a.del) && keys(a.del) === 'code,pool' && body(a.del).code === '123456' && body(a.del).pool === 'P7', JSON.stringify(a.del.sent));
  for (const [word, says] of [['bad_code', 'Type the 6-digit code from the email.'], ['wrong_code', 'That code is not right. 3 tries left.'], ['wrong_code1', 'That code is not right. 1 try left.'],
    ['code_dead', 'That code has expired or was used up. Send a new code.'], ['is_owner', 'The owner account cannot be deleted from the app.'],
    ['runs_league', 'You run Sunday Crew and Westside. Hand them over first, then come back here.'], ['runs_league1', 'You run Sunday Crew. Hand it over first, then come back here.'],
    ['try_again', 'That did not go through. Please try again.'], ['try_again_more', 'Almost done. Tap Delete my account again to finish.']]) {
    const x = a.delRefused[word]; ok(`delete, ${word}: the person reads "${says}"`, x && x.err === says, JSON.stringify(x && x.err)); }
  const all = [a.me, a.coms, a.make, a.remove, a.players, a.progress, a.hand, a.create, a.open, a.leave, a.del, a.delCode, ...Object.values(a.refused)];
  ok('none of them writes to the database from the phone', all.every(x => x && x.wrote === false), '');
  ok('first log in: a join that made the membership says so', a.joinNew.val === true, JSON.stringify(a.joinNew.val));
  ok('first log in: a join of someone already in says not', a.joinOld.val === false, JSON.stringify(a.joinOld.val));
  ok('names: joinPool sends the name given, trimmed, and the code from a pasted invite', a.joinNamed.sent.length && body(a.joinNamed).code === 'ABC234' && body(a.joinNamed).name === 'Lee B.', JSON.stringify(a.joinNamed.sent));
  ok('names: a taken name comes back with the word, the league and the name', a.joinTaken.ecode === 'player_name_taken' && a.joinTaken.edata && a.joinTaken.edata.league === 'Joes Crew' && a.joinTaken.edata.taken === 'Lee' && !!a.joinTaken.err, JSON.stringify(a.joinTaken));
  ok('names: the join sheet gets the same', a.codeTaken.ecode === 'player_name_taken' && a.codeTaken.edata && a.codeTaken.edata.taken === 'Lee', JSON.stringify(a.codeTaken));
  ok('photo: one POST to /photo with the picture and the league open here', one(a.ph, '/api/league/photo', 'POST') && json(a.ph) && keys(a.ph) === 'photo,pool' && body(a.ph).photo === 'av:shield' && a.ph.val && a.ph.val.photo === 'av:shield' && a.ph.val.leagues === 2, JSON.stringify(a.ph));
  ok('photo: taking it off sends null', body(a.phNone).photo === null && a.phNone.val.photo === null, JSON.stringify(a.phNone.sent));
  ok('glass: one POST to /photo with just the color and the league open here, never a picture', one(a.gl, '/api/league/photo', 'POST') && json(a.gl) && keys(a.gl) === 'glass,pool' && body(a.gl).glass === 'black' && a.gl.val && a.gl.val.photo === 'k|av:shield', JSON.stringify(a.gl));
  ok('glass: anything but black is sent as red', body(a.glOdd).glass === 'red', JSON.stringify(a.glOdd.sent));
  ok('name: one POST to /name with this league and the tidied name, nothing written from the phone', one(a.nm, '/api/league/name', 'POST') && json(a.nm) && keys(a.nm) === 'name,pool' && body(a.nm).name === 'Big Lee' && body(a.nm).pool === a.nm.pool && a.nm.val === 'Big Lee' && !a.nm.wrote, JSON.stringify(a.nm));
  ok('name: a name the filter refuses never leaves the phone', a.nmDirty.sent.length === 0 && /different name/.test(a.nmDirty.err || ''), JSON.stringify(a.nmDirty));
  ok('name: a refusal from the desk is said in words', /already has that name/.test(a.nmNo.err || '') && a.nmNo.ecode === 'player_name_taken', JSON.stringify(a.nmNo));
  ok('photo: a refusal is said in words', a.phNo.err === 'That picture cannot be used. Try another one.' && a.phNo.ecode === 'bad_photo', JSON.stringify(a.phNo));
  ok('new code: one POST to /code with that league, and nothing else', one(a.nc, '/api/league/code', 'POST') && json(a.nc) && keys(a.nc) === 'pool' && body(a.nc).pool === 'P7' && a.nc.val && a.nc.val.code === 'NEW789', JSON.stringify(a.nc));
  ok('new code: an answer with no proper code is not believed', a.ncLiar.err === UNREACH, JSON.stringify(a.ncLiar));
  ok('remove: one POST to /remove with the league and the player, nothing written from the phone', one(a.rm, '/api/league/remove', 'POST') && json(a.rm) && keys(a.rm) === 'pool,uid' && body(a.rm).uid === U(3) && a.rm.val && a.rm.val.name === 'Marcus' && a.rm.val.days === 30 && !a.rm.wrote, JSON.stringify(a.rm));
  ok('remove: a refusal is said in words', a.rmNo.err === 'That person runs this league. Hand it over first.' && a.rmNo.ecode === 'runs_it', JSON.stringify(a.rmNo));
  ok('undo: one POST to /restore, no mode', one(a.rs, '/api/league/restore', 'POST') && keys(a.rs) === 'pool,uid' && !a.rs.wrote, JSON.stringify(a.rs));
  ok('let back in: the same address with mode allow', one(a.rsAllow, '/api/league/restore', 'POST') && keys(a.rsAllow) === 'mode,pool,uid' && body(a.rsAllow).mode === 'allow' && a.rsAllow.val.allowed === true, JSON.stringify(a.rsAllow));
  ok('undo: too late is said in words', /more than 30 days/.test(a.rsLate.err || ''), JSON.stringify(a.rsLate));
  ok('removed: one GET with the league id escaped, junk rows dropped', one(a.rmList, '/api/league/removed', 'GET') && a.rmList.sent[0].search === '?pool=P7%20%26x%3D1' && JSON.stringify(a.rmList.val) === JSON.stringify([{ uid: U(3), name: 'Marcus', at: '2026-12-01T00:00:00Z', left: 23 }]), JSON.stringify(a.rmList));
  ok('note: one POST to /notice with the league and the words, the answer as {text, at in ms}', one(a.nt, '/api/league/notice', 'POST') && keys(a.nt) === 'pool,text' && body(a.nt).text === 'Dues by week 3' && a.nt.val && a.nt.val.text === 'Dues by week 3' && a.nt.val.at === Date.parse('2026-12-08T12:00:00.000Z') && !a.nt.wrote, JSON.stringify(a.nt));
  ok('test nudge: one POST to /nudge/test with the league and the week, nothing written to the database', one(a.ndt, '/api/league/nudge/test', 'POST') && keys(a.ndt) === 'pool,week' && body(a.ndt).week === 7 && body(a.ndt).pool === 'P7' && a.ndt.val && a.ndt.val.by === 'push' && !a.ndt.wrote, JSON.stringify(a.ndt));
  ok('test nudge: no alerts and no address, and too many tests, each say so in their own words', a.ndtNone && /Turn on alerts in Profile/.test(a.ndtNone.err || '') && a.ndtMany && /three tests this hour/.test(a.ndtMany.err || ''), JSON.stringify([a.ndtNone, a.ndtMany]));
  ok('note: taking it down sends no words and answers null', one(a.ntDown, '/api/league/notice', 'POST') && body(a.ntDown).text === '' && a.ntDown.val === null, JSON.stringify(a.ntDown));
  ok('note: refusals are said in words', a.ntWords.err === 'Please reword that. Some of it cannot be posted.' && a.ntLong.err === 'Keep it to 140 characters.', JSON.stringify([a.ntWords.err, a.ntLong.err]));
  ok('new code: a refusal is said in words', a.ncNo.err === 'You are not allowed to do that.' && a.ncNo.ecode === 'forbidden', JSON.stringify(a.ncNo));
  ok('ticket: a join keeps the seat, who runs it and the seats, nothing else', JSON.stringify(a.tixJoin.val) === JSON.stringify({ poolId: 'P7', name: 'Joes Crew', players: 4, seat: 4, by: 'Lee', seats: 40, already: false }), JSON.stringify(a.tixJoin.val));
  ok('ticket: the join sheet gets them too', a.tixCode.val && a.tixCode.val.seat === 9 && a.tixCode.val.by === 'Coach K' && a.tixCode.val.seats === 40, JSON.stringify(a.tixCode.val));
  ok('ticket: a seat or name that is not one is dropped', a.tixJunk.val && a.tixJunk.val.seat === null && a.tixJunk.val.by === '' && a.tixJunk.val.seats === null, JSON.stringify(a.tixJunk.val));
  ok('names: the join sheet sends the new name and finds "code abc 234"', body(a.codeNamed).code === 'ABC234' && body(a.codeNamed).name === 'Lee B.', JSON.stringify(a.codeNamed.sent));
  ok('open this league: this phone now points at it', a.open.val === true && a.open.lsAfter === 'P9' && a.open.pool === 'P9', JSON.stringify(a.open));
  ok('open this league: the desk is not asked', a.open.sent.length === 0, JSON.stringify(a.open.sent));
  ok('open this league: nothing that is not a league id is taken', JSON.stringify(a.openBad.val) === '[false,false,false]' && a.openBad.lsAfter === 'P9', JSON.stringify(a.openBad));
  return { out, notes };
}

const MUTATIONS = [
  ['K99', 'the test goes to the real nudge', "desk('POST', '/nudge/test', {", "desk('POST', '/nudge', {",
    ['test nudge: one POST to /nudge/test with the league and the week, nothing written to the database']],
  ['K100', 'no alerts reads as a lost connection', "  no_way_to_reach: 'Alerts are off on your phone and there is no email for you yet. Turn on alerts in Profile, then try again.',\n", "",
    ['test nudge: no alerts and no address, and too many tests, each say so in their own words']],
  ['K95', 'the note answer is not read', "    ? { text: r.notice.text, at: +new Date(r.notice.at) || Date.now() } : null;", "    ? null : null;",
    ['note: one POST to /notice with the league and the words, the answer as {text, at in ms}']],
  ['K96', 'let back in sent as undo', "...(mode === 'allow' ? { mode: 'allow' } : {})", "",
    ['let back in: the same address with mode allow']],
  ['K97', 'the removed list not escaped', "desk('GET', '/removed?pool=' + encodeURIComponent(String(pool || ''))", "desk('GET', '/removed?pool=' + String(pool || '')",
    ['removed: one GET with the league id escaped, junk rows dropped']],
  ['K98', 'a word-list refusal reads as a lost connection', "  bad_words: 'Please reword that. Some of it cannot be posted.',\n", "",
    ['note: refusals are said in words']],
  ['K90', 'a refused picture reads as a lost connection', "  bad_photo: 'That picture cannot be used. Try another one.',\n", "",
    ['photo: a refusal is said in words']],
  ['K80', 'a junk code is believed', "  if (!/^[A-Z0-9]{4,12}$/.test(code)) throw Object.assign(new Error(JOIN_UNREACHABLE), { code: 'unreachable' });\n  if (poolSeen", "  if (poolSeen",
    ['new code: an answer with no proper code is not believed']],
  ['K70', 'the ticket fields are not kept', "    seat: Number.isInteger(d.seat) ? d.seat : null, by: typeof d.by === 'string' ? d.by : '', seats: +d.seats || null, already: d.already === true };", "    already: d.already === true };",
    ['ticket: a join keeps the seat, who runs it and the seats, nothing else']],
  ['K71', 'junk seats are believed', "/* v1.80.0 the ticket */ seat: Number.isInteger(d.seat) ? d.seat : null,", "/* v1.80.0 the ticket */ seat: d.seat,",
    ['ticket: a seat or name that is not one is dropped']],
  ['K60', 'joinPool ignores the name given', "body: JSON.stringify({ code: clean, name: (name && String(name).trim()) || myName() }),", "body: JSON.stringify({ code: clean, name: myName() }),",
    ['names: joinPool sends the name given, trimmed, and the code from a pasted invite']],
  ['K61', 'a refusal loses its word', "{ code: (d && d.error) || 'unreachable', data: d }", "{}",
    ['names: a taken name comes back with the word, the league and the name']],
  ['K62', 'a pasted invite is not read', " || s.match(/\\bcode:?\\s+([A-Za-z0-9]{3}[\\s-]?[A-Za-z0-9]{3})\\b/i);", ";",
    ['names: the join sheet sends the new name and finds "code abc 234"']],
  ['K40', 'leave: the league is not sent', "desk('POST', '/leave', { pool: String(pool || '') })", "desk('POST', '/leave', {})",
    ['leave: POST with that league, and nothing else']],
  ['K41', 'leave: owning it reads as a lost connection', "const GONE_SAYS = { runs_it: 'You run this league. Hand it over first, then you can leave it.', ", "const GONE_SAYS = { ",
    ['leave, runs_it: the person reads "You run this league. Hand it over first, then you can leave it."']],
  ['K42', 'delete: the code is not sent', "{ code: String(code || '').replace(/\\D/g, ''), pool: String(pool || '') }", "{ pool: String(pool || '') }",
    ['delete: POST with the code, digits only, and the league open here, and nothing else']],
  ['K45', 'delete: the code goes with its spaces', "{ code: String(code || '').replace(/\\D/g, ''), pool:", "{ code: String(code || ''), pool:",
    ['delete: POST with the code, digits only, and the league open here, and nothing else']],
  ['K46', 'delete: a wrong code does not say the tries left', "      e.message = n ? `That code is not right. ${n} ${n === 1 ? 'try' : 'tries'} left.` : 'That code is not right. Send a new code.'; }", "      e.message = 'No.'; }",
    ['delete, wrong_code: the person reads "That code is not right. 3 tries left."']],
  ['K47', 'delete code: the address does not come back', "return { to: String(d.to || ''), throttled: d.throttled === true };", "return {};",
    ['delete code: POST to /api/league/delete-code with nothing else, and the masked address comes back']],
  ['K43', 'delete: the leagues they run are not named', "  return `You run ${n.length ? n.join(' and ') : 'a league'}.", "  return `You run ${'a league'}.",
    ['delete, runs_league: the person reads "You run Sunday Crew and Westside. Hand them over first, then come back here."']],
  ['K44', 'delete: another tap needed reads as a failure', "    else if (e.code === 'try_again' && e.data && e.data.left > 0) e.message = 'Almost done. Tap Delete my account again to finish.';\n", "",
    ['delete, try_again_more: the person reads "Almost done. Tap Delete my account again to finish."']],
  ['K36', 'first log in is never recorded', "  joinWasNew = d.already === false;\n", "",
    ['first log in: a join that made the membership says so', 'first log in: a join of someone already in says not']],
  ['K37', 'every join reads as a first log in', "  joinWasNew = d.already === false;", "  joinWasNew = true;",
    ['first log in: a join of someone already in says not']],
  ['K30', 'mine: the open league is not sent', "desk('GET', '/mine' + (poolId ? '?current=' + encodeURIComponent(poolId) : ''))", "desk('GET', '/mine')",
    ['mine: one GET to /api/league/mine naming the league open on this phone']],
  ['K31', 'mine: rows passed on as given', "  return { leagues: (Array.isArray(d.leagues) ? d.leagues : []).filter(l => l && typeof l.id === 'string')\n    .map(l => ({ id: l.id, name: String(l.name || ''), players: Number.isInteger(l.players) ? l.players : null, runs: l.runs === true,\n      ...(l.public === true ? { public: true } : {}) })),", "  return { leagues: (Array.isArray(d.leagues) ? d.leagues : []),",
    ['mine: only id, name, players and runs come back, and junk rows are dropped']],
  ['K32', 'join another: the code is sent as typed', "  const clean = cleanCode(code);\n  const d = await desk('POST', '/join', { code: clean, name: (name && String(name).trim()) || joinName() });", "  const clean = String(code || '');\n  const d = await desk('POST', '/join', { code: clean, name: (name && String(name).trim()) || joinName() });",
    ['join another: POST with the cleaned code and my player name, and nothing else']],
  ['K33', 'join another: switches the phone', "  return { poolId: d.poolId, name: String(d.name || ''), players:", "  poolId = d.poolId; localStorage.setItem('ps_pool', poolId);\n  return { poolId: d.poolId, name: String(d.name || ''), players:",
    ['join another: the league comes back, and this phone stays where it was']],
  ['K34', 'join another: a full league reads as a lost connection', "  league_full: JOIN_SAYS.league_full,\n", "",
    ['join another, league_full: the person reads "This league is full. Ask your commissioner."']],
  ['K35', 'join another: a removed player reads as a lost connection', "  removed: JOIN_SAYS.removed,\n", "",
    ['join another, removed: the person reads "You were removed from this league. Ask your commissioner to invite you back."']],
  ['K20', 'progress: the league id goes into the address as typed', "'/progress?pool=' + encodeURIComponent(pool)", "'/progress?pool=' + pool",
    ['progress: the league id cannot smuggle in a second question']],
  ['K21', 'progress: a missing list is passed on', "           players: Array.isArray(d.players) ? d.players : [], nudge:", "           players: d.players, nudge:",
    ['progress: an answer with no list is an empty list, not a crash']],
  ['K1', 'every refusal reads the same', "throw Object.assign(new Error(DESK_SAYS[code] || JOIN_UNREACHABLE), { code, data: d });", "throw Object.assign(new Error(JOIN_UNREACHABLE), { code, data: d });",
    ['forbidden: the person reads "You are not allowed to do that."', 'has_leagues: the person reads "They still run a league. Pick who takes it over first."']],
  ['K2', 'an error inside a 200 is believed', "if (!r.ok || !d || typeof d !== 'object' || d.error) {\n    const code = (d && d.error) || 'unreachable';", "if (!r.ok || !d || typeof d !== 'object') {\n    const code = (d && d.error) || 'unreachable';",
    ['an error inside a 200 is still a refusal']],
  ['K3', 'no content type on a POST', "        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),", "        body: JSON.stringify(body) }),",
    ['make commissioner: POST, application/json']],
  ['K4', 'the league id goes into the address as typed', "'/players?pool=' + encodeURIComponent(pool)", "'/players?pool=' + pool",
    ['players: the league id cannot smuggle in a second question']],
  ['K5', 'creating a league switches the phone to it', "  if (!d.ok || !d.poolId || !d.code) throw Object.assign(new Error(JOIN_UNREACHABLE), { code: 'unreachable' });\n  return d;", "  if (!d.ok || !d.poolId || !d.code) throw Object.assign(new Error(JOIN_UNREACHABLE), { code: 'unreachable' });\n  poolId = d.poolId; localStorage.setItem('ps_pool', poolId);\n  return d;",
    ['create: making a league does not switch this phone to it']],
  ['K6', 'a create with no code in the answer is believed', "if (!d.ok || !d.poolId || !d.code) throw", "if (!d.ok) throw",
    ['create: a yes with no league or code in it is not believed']],
  ['K7', 'the email is sent with its spaces', "{ email: String(email || '').trim() }", "{ email: String(email || '') }",
    ['make commissioner: the email is sent trimmed, and nothing else']],
  ['K8', 'open takes anything', "  if (!id || typeof id !== 'string') return false;\n  poolId = id;", "  poolId = id;",
    ['open this league: nothing that is not a league id is taken']],
  ['K9', 'hand over sends the two the wrong way round', "desk('POST', '/handover', { pool, toUid })", "desk('POST', '/handover', { pool: toUid, toUid: pool })",
    ['hand over: POST with the league and the new person, and nothing else']],
  ['K10', 'the refusal loses the desk\'s own word', "{ code, data: d });", "{});",
    ['a refusal keeps the desk\'s own word and what it sent with it']],
  ['K11', 'a missing list crashes the screen', "return Array.isArray(d.commissioners) ? d.commissioners : [];", "return d.commissioners;",
    ['commissioners: an answer with no list is an empty list, not a crash']],
  ['K12', 'the create sends no player name', "{ name: String(name || ''), displayName: myName() }", "{ name: String(name || '') }",
    ['create: POST with the league name and my player name, and nothing else']],
];

let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  console.log('1. The eight league desk calls, as the phone makes them');
  const base = await suite();
  for (const [name, good] of Object.entries(base.out)) say(good, name, base.notes[name] || '');
  if (!process.env.NOMUT) {
    console.log('\n2. firebase-init.js broken on purpose: the named checks must go red');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '.js'); fs.writeFileSync(f, SRC.replace(find, replace));
      const res = (await suite({ 'firebase-init.js': f })).out;
      const missed = expect.filter(x => res[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
