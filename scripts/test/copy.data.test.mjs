/* v1.75.1 COPY MY PICKS TO ANOTHER LEAGUE: THE REAL DATA LAYER.

   The real index.html and the real firebase-init.js against the counting
   fake Firestore (reads-true.mjs), holding three leagues Lee plays in:
   P1 (open on the phone), P2 and P3. Every check calls the shipped
   PS.leagueWeekMine / PS.copyPicksTo and then reads the documents they
   left in the database.

   Each written pick and tiebreaker is also put through the same conditions
   firestore.rules applies to a normal save (the seven fields, your own
   document id, before kickoff, revealAt equal to kickoff, the game's real
   week, a legal rank, one of the two teams), so a copy that the live rules
   would refuse fails here too. The rules themselves are unchanged and are
   covered by scripts/test/rules.

     node scripts/test/copy.data.test.mjs          (NOMUT=1 skips the breaks)
*/
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measure } from './reads-true.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-copy-'));
const now = Date.now(), D = 864e5;
const EXTRA = {
  'pools/P2': { name: 'Work League', season: '2026', ownerUid: 'u_50', joinCode: 'WRK234' },
  'pools/P2/members/u_0': { name: 'Lee', photo: null, joinedAt: { __ts: now - 30 * D } },
  'pools/P2/members/u_50': { name: 'Olive', photo: null, joinedAt: { __ts: now - 30 * D } },
  'pools/P3': { name: 'Family', season: '2026', ownerUid: 'u_60', joinCode: 'FAM234' },
  'pools/P3/members/u_0': { name: 'Lee', photo: null, joinedAt: { __ts: now - 30 * D } },
};

/* Everything below runs inside the page, against the real PS. */
async function scenarios(page) {
  return page.evaluate(async () => {
    const S = window.__store, out = {}, D = 864e5;
    const G = wk => Object.entries(S).filter(([k, v]) => k.startsWith('seasons/2026/games/') && v.wk === wk)
      .map(([k, v]) => ({ id: k.split('/').pop(), kick: v.kickoff.__ts, kickoff: v.kickoff, away: v.away, home: v.home, wk: v.wk }))
      .sort((a, b) => a.kick - b.kick);
    const wipe = pool => Object.keys(S).filter(k => k.startsWith(`pools/${pool}/picks/`) || k.startsWith(`pools/${pool}/tiebreaks/`) || k.startsWith(`pools/${pool}/progress/`)).forEach(k => delete S[k]);
    const put = (pool, g, winner, weight, wk) => { S[`pools/${pool}/picks/u_0_${g.id}`] = { uid: 'u_0', gameId: g.id, wk, winner, weight, revealAt: g.kickoff, updatedAt: { __ts: Date.now() - D } }; };
    const picksIn = (pool, wk) => Object.fromEntries(Object.entries(S).filter(([k, v]) => k.startsWith(`pools/${pool}/picks/u_0_`) && v.wk === wk).map(([k, v]) => [v.gameId, v]));
    const ms = v => v && v.__ts != null ? v.__ts : v && typeof v.toMillis === 'function' ? v.toMillis() : v;
    /* The rule's conditions for a pick write, at the moment it was made. */
    const ruleOk = (pool, wk, games) => {
      const bad = [];
      Object.entries(S).filter(([k]) => k.startsWith(`pools/${pool}/picks/`)).forEach(([k, v]) => {
        const g = games.find(x => x.id === v.gameId);
        const keys = Object.keys(v).sort().join();
        if (keys !== 'gameId,revealAt,uid,updatedAt,weight,winner,wk') bad.push(k + ' keys ' + keys);
        if (k !== `pools/${pool}/picks/u_0_${v.gameId}` || v.uid !== 'u_0') bad.push(k + ' id');
        if (!g) { bad.push(k + ' game'); return; }
        if (ms(v.revealAt) !== g.kick) bad.push(k + ' revealAt');
        if (v.wk !== g.wk) bad.push(k + ' wk');
        if (!(v.weight == null || (Number.isInteger(v.weight) && v.weight >= 1 && v.weight <= 16))) bad.push(k + ' weight');
        if (!(v.winner == null || v.winner === g.away || v.winner === g.home)) bad.push(k + ' winner');
      });
      return bad;
    };
    const dupRanks = picks => { const w = Object.values(picks).map(p => p.weight).filter(Number.isInteger); return w.length !== new Set(w).size; };
    const progress = (pool, wk) => ((S[`pools/${pool}/progress/${wk}`] || {}).u_0 || '').split(',').filter(Boolean);
    const settle = () => new Promise(r => setTimeout(r, 50));

    const g10 = G(10), tb10 = g10[g10.length - 1];
    const mine10 = { picks: Object.fromEntries(g10.map((g, k) => [g.id, { winner: g.home, weight: k + 1 }])), tb: 47 };
    const N10 = g10.length;

    /* 1. an empty league, fill */
    wipe('P2'); wipe('P3');
    const writesBefore = (window.__writes || []).length;
    let r = await PS.copyPicksTo('P2', 10, mine10, g10, tb10, 'fill'); await settle();
    let p2 = picksIn('P2', 10);
    out.c1 = { r, n: Object.keys(p2).length, N: N10,
      match: g10.every((g, k) => p2[g.id] && p2[g.id].winner === g.home && p2[g.id].weight === k + 1),
      tb: S['pools/P2/tiebreaks/u_0_10'] || null, tbGame: tb10.id, tbKick: tb10.kick,
      prog: progress('P2', 10).length, rule: ruleOk('P2', 10, g10),
      p1writes: (window.__writes || []).slice(writesBefore).filter(p => p.startsWith('pools/P1/')),
      p3: Object.keys(picksIn('P3', 10)).length };
    out.c1.tbOk = !!out.c1.tb && out.c1.tb.total === 47 && out.c1.tb.uid === 'u_0' && out.c1.tb.wk === 10 && out.c1.tb.gameId === tb10.id && ms(out.c1.tb.revealAt) === tb10.kick
      && Object.keys(out.c1.tb).sort().join() === 'gameId,revealAt,total,uid,updatedAt,wk';

    /* 2. fill keeps picks already there, and never doubles a rank */
    wipe('P2');
    g10.slice(0, 4).forEach((g, k) => put('P2', g, g.away, 16 - k, 10));   // ranks 16,15,14,13 already used
    S['pools/P2/tiebreaks/u_0_10'] = { uid: 'u_0', wk: 10, gameId: tb10.id, total: 30, revealAt: tb10.kickoff };
    const preview = PS.copyPlan(mine10, await PS.leagueWeekMine('P2', 10), g10, 'fill');
    r = await PS.copyPicksTo('P2', 10, mine10, g10, tb10, 'fill'); await settle();
    p2 = picksIn('P2', 10);
    out.c2 = { r, preview: { add: preview.add, unranked: preview.unranked },
      kept: g10.slice(0, 4).every((g, k) => p2[g.id].winner === g.away && p2[g.id].weight === 16 - k),
      filled: g10.slice(4).every(g => p2[g.id] && p2[g.id].winner === g.home),
      dup: dupRanks(p2), nullRanks: Object.values(p2).filter(p => p.weight == null).length,
      tb: (S['pools/P2/tiebreaks/u_0_10'] || {}).total, rule: ruleOk('P2', 10, g10) };

    /* 3. replace overwrites them, tiebreaker included */
    r = await PS.copyPicksTo('P2', 10, mine10, g10, tb10, 'replace'); await settle();
    p2 = picksIn('P2', 10);
    out.c3 = { r, all: g10.every((g, k) => p2[g.id].winner === g.home && p2[g.id].weight === k + 1),
      dup: dupRanks(p2), tb: (S['pools/P2/tiebreaks/u_0_10'] || {}).total, prog: progress('P2', 10).length, rule: ruleOk('P2', 10, g10) };

    /* 4. replacing with the same picks writes nothing */
    const w4 = (window.__writes || []).length;
    r = await PS.copyPicksTo('P2', 10, mine10, g10, tb10, 'replace'); await settle();
    out.c4 = { r, pickWrites: (window.__writes || []).slice(w4).filter(p => p.includes('/picks/')).length,
      tbWrites: (window.__writes || []).slice(w4).filter(p => p.includes('/tiebreaks/')).length };

    /* 5. week 9 is under way: kicked-off games are never touched, and a
          locked pick's rank is not handed to a copied one */
    wipe('P2');
    const g9 = G(9), tb9 = g9[g9.length - 1], nowMs = Date.now();
    const locked = g9.filter(g => g.kick <= nowMs), openG = g9.filter(g => g.kick > nowMs);
    locked.forEach((g, k) => put('P2', g, g.away, k + 1, 9));          // P2 holds ranks 1..L on locked games
    const mine9 = { picks: Object.fromEntries(g9.map((g, k) => [g.id, { winner: g.home, weight: k + 1 }])), tb: 51 };
    r = await PS.copyPicksTo('P2', 9, mine9, g9, tb9, 'replace'); await settle();
    p2 = picksIn('P2', 9);
    out.c5 = { r, L: locked.length, O: openG.length,
      lockedKept: locked.every((g, k) => p2[g.id].winner === g.away && p2[g.id].weight === k + 1),
      openCopied: openG.every(g => p2[g.id] && p2[g.id].winner === g.home),
      dup: dupRanks(p2), rule: ruleOk('P2', 9, g9) };

    /* 6. never into the league that is open */
    try { await PS.copyPicksTo(PS.poolId, 10, mine10, g10, tb10, 'replace'); out.c6 = 'no error'; } catch (e) { out.c6 = String(e.message); }

    /* 7. one pick refused: counted as failed, and left off who-has-picked */
    wipe('P3');
    const refusedId = g10[3].id;
    window.__failWrites = [`pools/P3/picks/u_0_${refusedId}`];
    r = await PS.copyPicksTo('P3', 10, mine10, g10, tb10, 'fill'); await settle();
    window.__failWrites = [];
    out.c7 = { r, prog: progress('P3', 10), refusedId, has: !!picksIn('P3', 10)[refusedId] };

    /* 8. a tiebreaker game that has kicked off is not written */
    wipe('P3');
    const pastTb = { ...tb10, kick: Date.now() - 60e3 };
    r = await PS.copyPicksTo('P3', 10, mine10, g10, pastTb, 'replace'); await settle();
    out.c8 = { r, tb: S['pools/P3/tiebreaks/u_0_10'] || null };

    /* 9. leagueWeekMine: a cleared pick (tombstone) is not a pick */
    wipe('P3');
    put('P3', g10[0], g10[0].home, 3, 10);
    put('P3', g10[1], null, null, 10);
    const st = await PS.leagueWeekMine('P3', 10);
    out.c9 = { n: Object.keys(st.picks).length, tb: st.tb };

    /* 11. a swap (A takes B's rank, B takes A's) with B refused: never two
           picks on one rank, whatever lands */
    const [A, B, C2] = g10.slice(0, 3);
    const swapMine = { picks: { [A.id]: { winner: A.home, weight: 3 }, [B.id]: { winner: B.home, weight: 5 } }, tb: null };
    wipe('P3'); put('P3', A, A.away, 5, 10); put('P3', B, B.away, 3, 10);
    window.__failWrites = [`pools/P3/picks/u_0_${B.id}`];
    r = await PS.copyPicksTo('P3', 10, swapMine, g10, null, 'replace'); await settle();
    window.__failWrites = [];
    let p3 = picksIn('P3', 10);
    out.c11 = { r, dup: dupRanks(p3), A: p3[A.id], B: p3[B.id] };
    /* 12. the same swap with nothing refused ends exactly swapped */
    wipe('P3'); put('P3', A, A.away, 5, 10); put('P3', B, B.away, 3, 10);
    r = await PS.copyPicksTo('P3', 10, swapMine, g10, null, 'replace'); await settle();
    p3 = picksIn('P3', 10);
    out.c12 = { r, dup: dupRanks(p3), A: p3[A.id], B: p3[B.id] };
    /* 13. a game the server may already have locked (kicks off in 1 minute
           on this phone's clock) is treated as locked */
    wipe('P3');
    const soonG = g10.map((g, k) => k === 0 ? { ...g, kick: Date.now() + 60e3 } : g);
    r = await PS.copyPicksTo('P3', 10, mine10, soonG, tb10, 'fill'); await settle();
    out.c13 = { r, first: !!picksIn('P3', 10)[g10[0].id], others: Object.keys(picksIn('P3', 10)).length };
    /* 14. the server refuses the rewrite that would free a rank (its game
           had locked): the pick waiting for that rank comes over without one */
    wipe('P3'); put('P3', A, A.away, 7, 10);
    const m14 = { picks: { [A.id]: { winner: A.home, weight: 2 }, [C2.id]: { winner: C2.home, weight: 7 } }, tb: null };
    window.__failWrites = [`pools/P3/picks/u_0_${A.id}`];
    r = await PS.copyPicksTo('P3', 10, m14, g10, null, 'replace'); await settle();
    window.__failWrites = [];
    p3 = picksIn('P3', 10);
    out.c14 = { r, dup: dupRanks(p3), A: p3[A.id], C: p3[C2.id] };

    /* 15. offline: the read fails rather than answering from the cache, and
           nothing is written */
    wipe('P3'); put('P3', A, A.away, 9, 10);
    const w15 = (window.__writes || []).length;
    window.__offline = true;
    let e15 = '';
    try { await PS.copyPicksTo('P3', 10, mine10, g10, tb10, 'fill'); } catch (e) { e15 = e.code || String(e); }
    window.__offline = false;
    out.c15 = { e15, writes: (window.__writes || []).slice(w15).filter(p => p.startsWith('pools/P3/')).length };
    /* 15b. the phone's cache for that league is empty; the copy still sees
            what is really there, so fill keeps the pick already made */
    wipe('P3'); put('P3', A, A.away, 9, 10);
    window.__cacheEmpty = 'pools/P3/picks';
    await PS.copyPicksTo('P3', 10, mine10, g10, tb10, 'fill'); await settle();
    window.__cacheEmpty = null;
    out.c15b = picksIn('P3', 10)[A.id];
    /* 16. a missing tiebreaker the rule refuses to read counts as none */
    wipe('P3'); window.__tbDenied = true;
    let st16 = null; try { st16 = await PS.leagueWeekMine('P3', 10); } catch (e) { st16 = 'threw ' + (e.code || e); }
    window.__tbDenied = false;
    out.c16 = st16;

    /* 17. a write that never answers (offline) does not hang the copy */
    wipe('P3');
    window.__hangWrites = [`pools/P3/picks/u_0_${g10[2].id}`];
    const t17 = Date.now();
    r = await Promise.race([PS.copyPicksTo('P3', 10, mine10, g10, tb10, 'fill'), new Promise(res => setTimeout(() => res({ failed: -1, hung: true }), 40000))]);
    window.__hangWrites = [];
    out.c17 = { r, secs: Math.round((Date.now() - t17) / 1000) };

    /* 10. what it reads: only my own documents, in that league */
    const before = window.__reads.length;
    await PS.leagueWeekMine('P2', 10);
    out.c10 = window.__reads.slice(before).map(e => e.k);
    return out;
  });
}

async function suite(files) {
  const res = {}, notes = {};
  const ok = (name, cond, note = '') => { res[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 400); };
  const m = await measure({ rosterDoc: 'none', extra: EXTRA, local: { ps_pool: 'P1' }, wait: 5000, files, after: scenarios });
  const o = m.after || {}, J = JSON.stringify;
  if (!o.c1) { ok('the scenarios ran', false, J(m.errors)); return { res, notes }; }
  ok('1 every pick lands in the other league, same teams and ranks', o.c1.n === o.c1.N && o.c1.match, J(o.c1));
  ok('1 and the tiebreaker, on the week\'s last game', o.c1.tbOk, J(o.c1.tb));
  ok('1 who-has-picked in that league lists every game', o.c1.prog === o.c1.N, o.c1.prog);
  ok('1 every document passes the same conditions the database rules check', o.c1.rule.length === 0, J(o.c1.rule));
  ok('1 nothing is written in the league that is open', o.c1.p1writes.length === 0, J(o.c1.p1writes));
  ok('1 nor in a league that was not chosen', o.c1.p3 === 0, o.c1.p3);
  ok('1 it reports what it did', o.c1.r.copied === o.c1.N && o.c1.r.failed === 0 && o.c1.r.tb === 'copied' && o.c1.r.picked === o.c1.N && o.c1.r.tbIn === true, J(o.c1.r));
  ok('2 fill: picks already there stay exactly as they were', o.c2.kept, J(o.c2));
  ok('2 fill: the blank games are filled', o.c2.filled, J(o.c2));
  ok('2 fill: no rank is ever used twice', !o.c2.dup, J(o.c2));
  /* The other league already holds ranks 16, 15, 14 and 13; mine are 1..N. */
  const N = o.c1.N, clash = [...Array(N).keys()].slice(4).filter(k => k + 1 >= 13).length;
  ok('2 fill: a copied pick whose rank is taken comes over without a rank, and is counted', clash > 0 && o.c2.nullRanks === clash && o.c2.r.unranked === clash, J(o.c2) + ' want ' + clash);
  ok('2 the sheet\'s preview says the same as the copy did', o.c2.preview.add === N - 4 && o.c2.preview.unranked === clash, J(o.c2.preview));
  ok('2 fill: their tiebreaker stays', o.c2.tb === 30 && o.c2.r.tb === 'kept', J(o.c2));
  ok('2 every document passes the rule conditions', o.c2.rule.length === 0, J(o.c2.rule));
  ok('3 replace: every pick becomes yours, ranks and all', o.c3.all && !o.c3.dup, J(o.c3));
  ok('3 replace: the tiebreaker too', o.c3.tb === 47 && o.c3.r.tb === 'copied', J(o.c3));
  ok('3 replace: who-has-picked is complete', o.c3.prog === o.c1.N, o.c3.prog);
  ok('4 copying what is already there writes nothing', o.c4.pickWrites === 0 && o.c4.tbWrites === 0 && o.c4.r.copied === 0 && o.c4.r.same === o.c1.N && o.c4.r.tb === 'same', J(o.c4));
  ok('5 a game that has kicked off is never written', o.c5.L > 0 && o.c5.lockedKept, J(o.c5));
  ok('5 the games still to play are copied', o.c5.O > 0 && o.c5.openCopied, J(o.c5));
  ok('5 a locked pick\'s rank is not handed to a copied one', !o.c5.dup, J(o.c5));
  ok('5 every document passes the rule conditions', o.c5.rule.length === 0, J(o.c5.rule));
  ok('6 it refuses to copy into the league that is open', /league you are in/i.test(o.c6), o.c6);
  ok('7 a refused pick is reported as not copied', o.c7.r.failed === 1 && o.c7.r.copied === o.c1.N - 1 && !o.c7.has, J(o.c7.r));
  ok('7 and left off who-has-picked, which never claims a pick that is not there', !o.c7.prog.includes(o.c7.refusedId) && o.c7.prog.length === o.c1.N - 1, J(o.c7));
  ok('8 a tiebreaker whose game has kicked off is not written', o.c8.tb === null && o.c8.r.tb === 'locked', J(o.c8));
  ok('9 a cleared pick is not counted as a pick', o.c9.n === 1 && o.c9.tb === null, J(o.c9));
  ok('10 reading another league asks only for my own picks and tiebreaker there',
    o.c10.length === 2 && o.c10.every(k => /P2/.test(k)) && o.c10.some(k => /picks uid==u_0 wk==10/.test(k)) && o.c10.some(k => /getDoc pools\/P2\/tiebreaks\/uid/.test(k)), J(o.c10));
  ok('11 a swap where one write is refused never leaves two picks on one rank', !o.c11.dup && o.c11.r.failed >= 1, J(o.c11));
  ok('11 and the pick that could not take its rank comes over without one, and is counted', o.c11.A && o.c11.A.winner && o.c11.A.weight == null && o.c11.r.unranked >= 1, J(o.c11));
  ok('12 a swap with nothing refused ends exactly swapped', !o.c12.dup && o.c12.A.weight === 3 && o.c12.B.weight === 5 && o.c12.r.failed === 0 && o.c12.r.unranked === 0, J(o.c12));
  ok('13 a game kicking off within two minutes is treated as locked', !o.c13.first && o.c13.others === o.c1.N - 1, J(o.c13));
  ok('14 a refused rewrite keeps its rank, and the pick waiting for it comes over without one', !o.c14.dup && o.c14.A.weight === 7 && o.c14.C && o.c14.C.weight == null, J(o.c14));
  ok('15 offline, the copy stops instead of trusting the phone\'s cache, and writes nothing', o.c15.e15 === 'unavailable' && o.c15.writes === 0, J(o.c15));
  ok('15 an empty cache on the phone does not hide the picks already there', o.c15b && o.c15b.weight === 9, J(o.c15b));
  ok('16 a tiebreaker the rule will not let you read (none there) counts as none', o.c16 && o.c16.tb === null && typeof o.c16 === 'object', J(o.c16));
  ok('17 a write that never answers gives up after about 15 seconds and is counted as not copied', o.c17.r.failed === 1 && o.c17.secs >= 14 && o.c17.secs <= 25, J(o.c17));
  ok('no page errors', m.errors.length === 0, J(m.errors));
  return { res, notes };
}

const BREAKS = [
  ['D1 a taken rank is copied anyway', "if (held.has(w)) { writes[id].weight = null; unranked++; }\n    else held.add(w);", "held.add(w);"],
  ['D2 fill overwrites picks already there', "    if (had && fill) continue;\n    if (had && had.winner", "    if (had && had.winner"],
  ['D3 kicked-off games are copied', "if (!p || p.winner == null || !open(g)) continue;", "if (!p || p.winner == null || !g) continue;"],
  ['D4 revealAt is not the kickoff', "    revealAt: byId[gameId].kickoff, updatedAt: serverTimestamp() });\n\n  /* REVIEW", "    revealAt: serverTimestamp(), updatedAt: serverTimestamp() });\n\n  /* REVIEW"],
  ['D5 fill replaces their tiebreaker', "(mode === 'replace' || there.tb == null)", "(true)"],
  ['D6 who-has-picked claims a refused pick', "const ids = [...new Set([...Object.keys(plan.keep), ...wrote])]", "const ids = [...new Set([...Object.keys(plan.keep), ...Object.keys(plan.writes)])]"],
  ['D7 written into the league that is open', "const write = (gameId, winner, weight) => setDoc(doc(db, 'pools', pid, 'picks',", "const write = (gameId, winner, weight) => setDoc(doc(db, 'pools', poolId, 'picks',"],
  ['D8 an extra field rides along', "    revealAt: byId[gameId].kickoff, updatedAt: serverTimestamp() });\n\n  /* REVIEW", "    revealAt: byId[gameId].kickoff, updatedAt: serverTimestamp(), from: poolId });\n\n  /* REVIEW"],
  ['D9 the guard against the open league is gone', "  if (pid === poolId) throw new Error('That is the league you are in.');\n", ""],
  ['D10 a tombstone counts as a pick', "if (v && v.winner != null) picks[v.gameId]", "if (v) picks[v.gameId]"],
  ['D12 picks take their ranks without waiting for them to be free', "const free = it => !Number.isInteger(it.weight) || owner[it.weight] === undefined || owner[it.weight] === it.id;", "const free = it => true;"],
  ['D13 no early margin for the server clock', "const open = g => g && now < g.kick - COPY_MARGIN_MS;", "const open = g => g && now < g.kick;"],
  ['D14 the read may come from the phone\'s cache', "const res = await getDocsFromServer(query(collection(db, 'pools', pid, 'picks'),", "const res = await getDocs(query(collection(db, 'pools', pid, 'picks'),"],
  ['D15 no time limit on a write', "const timed = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('timeout'), { code: 'timeout' })), COPY_WAIT_MS))]);", "const timed = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('timeout'), { code: 'timeout' })), 600000))]);"],
  ['D11 a locked tiebreaker is written', "const tbOpen = tbGame && Date.now() < tbGame.kick - COPY_MARGIN_MS;\n  if (mine.tb != null && tbGame && !tbOpen) tb = 'locked';", "const tbOpen = !!tbGame;\n  if (false) tb = 'locked';"],
];

const base = await suite({});
let fails = 0, total = 0;
for (const [n, v] of Object.entries(base.res)) { total++; if (!v) fails++; console.log(`  ${v ? 'ok  ' : 'FAIL'} ${n}${v ? '' : '   ' + base.notes[n]}`); }
let caught = 0;
if (!process.env.NOMUT) {
  const src = fs.readFileSync(path.join(ROOT, 'firebase-init.js'), 'utf8');
  console.log('\nBreaks (each must turn at least one check red):');
  for (const [name, find, repl] of BREAKS) {
    if (process.env.ONLY && !process.env.ONLY.split(',').some(x => name.startsWith(x + ' '))) continue;
    total++;
    if (src.split(find).length !== 2) { fails++; console.log(`  FAIL ${name}: text to break found ${src.split(find).length - 1} times`); continue; }
    const f = path.join(TMP, 'firebase-init.js'); fs.writeFileSync(f, src.replace(find, repl));
    const r = await suite({ 'firebase-init.js': f });
    const red = Object.entries(r.res).filter(([, v]) => !v).map(([k]) => k);
    if (red.length) { caught++; console.log(`  ok   ${name}: caught by "${red[0]}"`); }
    else { fails++; console.log(`  FAIL ${name}: nothing turned red`); }
  }
}
console.log(`\n${total - fails} passed, ${fails} failed${process.env.NOMUT ? '' : ` (${caught} of ${BREAKS.length} breaks caught)`}`);
process.exit(fails ? 1 : 0);
