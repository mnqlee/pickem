/* The read bill, held in place. Runs the REAL index.html and the REAL
   firebase-init.js against the counting fake in reads-true.mjs.

   v1.45.0 step 1 of the read fix:
     - this week's picks are read ONCE per open (they were read twice: a
       one-off read, then the listener's first snapshot of the same docs)
     - the roster is read once plus its live listener (it was re-read
       inside getRevealed, watchRevealed and getTiebreaks as well)
   Measured 743 -> 527 at 27 players mid-Sunday, every screen identical
   to the old code on the same data (checked when the change was made).

   v1.46.0 step 3: each week's revealed picks come from one document
   (pools/{pool}/reveals/{wk}, scripts/reveal_doc.py) plus a live read of
   only what revealed after it, and the roster is ONE listener whose first
   snapshot is the boot read. 271 -> 109 at 27 players mid-Sunday.

     node scripts/test/reads.true.test.mjs */
import { measure, world } from './reads-true.mjs';

let pass = 0, fail = 0; const fails = [];
const ok = (name, cond, info = '') => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; fails.push(name); console.log('  FAIL ' + name + (info ? '   :: ' + info : '')); }
};
const sum = (log, f = () => true) => log.filter(f).reduce((s, e) => s + e.n, 0);
const isPicksWk = e => /pools\/picks wk==9 (revealAt>t )?revealAt<=t/.test(e.k);
const isRoster = e => /pools\/members$/.test(e.k);

/* ONLY8=1 runs just section 8 (progress-breaks.mjs uses it). */
if (!process.env.ONLY8) {
console.log('\n1. A normal open reads each thing once');
{
  const r = await measure();
  const total = sum(r.log);
  ok('the app is on screen: 15 cards for the week', r.cards === 15, String(r.cards));
  ok('no page errors', r.errors.length === 0, r.errors[0] || '');
  const pk = r.log.filter(isPicksWk);
  /* v1.76.0: nothing can have been revealed since the reveals document (no
     kickoff after it, nothing held back), so the live part is not read at
     all. reads.cut.test.mjs holds the cases where it must be. */
  ok("this week's revealed picks: no live read when nothing can be in it (v1.76.0)", pk.length === 0, JSON.stringify(pk.map(e => e.k)));
  const ro = r.log.filter(isRoster);
  /* v1.60.0: the roster is ONE document, listened to once. */
  ok('the roster is one document, listened to once, and no member document is read',
     r.log.filter(e => e.k === 'listen pools/P1/snapshots/roster').length === 1 && ro.length === 0, JSON.stringify(r.log.filter(e => /members|roster/.test(e.k)).map(e => e.k)));
  ok('at 27 players a normal open reads 120 documents or fewer', total <= 120, String(total));
  ok("this week's picks come from the reveals document, read once", r.log.filter(e => e.k === 'getDoc pools/reveals/9').length === 1);
  ok('and no other read of the week\'s picks either', !r.log.some(e => /^(getDocs|listen) pools\/picks wk==9/.test(e.k)), JSON.stringify(pk));
  ok('the roster is never read twice: no one-off read beside its listener', ro.filter(e => /^getDocs/.test(e.k)).length === 0, JSON.stringify(ro.map(e => e.k)));
  ok('the season comes from one schedule document', r.log.filter(e => e.k === 'getDoc seasons/2026/meta/schedule').length === 1);
  ok('the games collection is never read whole', !r.log.some(e => e.k === 'getDocs seasons/2026/games'), JSON.stringify(r.log.filter(e => /games/.test(e.k)).map(e => e.k)));
  /* v1.60.0: and only ONCE, by its listener; the boot read is its first answer. */
  /* v1.76.0: and its scores come from the week's ONE scores document. */
  ok('only the week underway is read live, once, from its scores document', r.log.filter(e => /seasons\/2026\/(games wk==|live\/)/.test(e.k)).map(e => e.k).join() === 'listen seasons/2026/live/9',
     JSON.stringify(r.log.filter(e => /games wk==|live\//.test(e.k)).map(e => e.k)));
  console.log(`       (${total} documents)`);
}

console.log('\n2. Bigger pools grow by the roster, not twice the picks');
{
  const a = sum((await measure({ players: 27 })).log), b = sum((await measure({ players: 54 })).log);
  /* Doubling the pool adds one more read of everyone's revealed picks
     (5 games x 27 more players) and one of each per-player list, nothing
     doubled. The old code added the picks twice and the roster five times. */
  ok('doubling the pool adds under 300 reads', b - a < 300, `${a} -> ${b}`);
}

console.log('\n3. A listener that never answers still gives a full Grid');
{
  /* A denied or stalled picks query: the first-snapshot promise never
     resolves, so loadWeek must fall back to a one-off read. */
  /* v1.76.0: an older reveals document (no `held`), so the listener is opened. */
  const r = await measure({ silent: ['pools/P1/picks'], wait: 12000, screens: true, world: { revealsX: 'old' } });
  const once = r.log.filter(e => /^getDocs pools\/picks wk==9 revealAt/.test(e.k));
  ok('the fallback read happens, once', once.length === 1, JSON.stringify(r.log.filter(isPicksWk).map(e => e.k)));
  ok('and the Grid still shows other players\' picks', /Player 1/.test(r.screens.grid) && r.grid >= 27, `${r.grid} rows`);
  ok('no page errors', r.errors.length === 0, r.errors[0] || '');
}

console.log('\n4. Someone who joins after you opened the app is named, not "Player"');
{
  const w = world(27);
  /* A 1pm game, and a reveals document from before 1pm: in real life a
     pick cannot be written after its kickoff, so a late joiner's pick is
     one made before the slate and revealed AT kickoff, which the live
     part of the read carries. */
  const g = Object.entries(w).find(([k, v]) => k.startsWith('seasons/2026/games/2026_W9_') && v.status === 'live');
  const gid = g[0].split('/').pop();   // the game's id, not its storage path
  /* v1.60.0: the desk adds a player to the roster document in the same
     write that makes them a member, so the stand-in does both. */
  const larry = { name: 'Late Larry', photo: null, joinedAt: { __ts: Date.now() } };
  const rd = w['pools/P1/snapshots/roster'];
  const r = await measure({ screens: true, reveals: 'stale', joinLater: [
    ['pools/P1/members/u_new', larry],
    ['pools/P1/snapshots/roster', { ...rd, members: { ...rd.members, u_new: larry }, count: rd.count + 1 }],
    [`pools/P1/picks/u_new_${gid}`, { uid: 'u_new', gameId: gid, wk: 9, winner: g[1].home, weight: 3, revealAt: g[1].kickoff }],
  ] });
  ok('the late joiner appears by name on the Grid', /Late Larry/.test(r.screens.grid), r.screens.grid.slice(0, 120));
  /* With a real pick, not just a roster row: the Grid line for Larry shows
     the team he picked. (The first draft of this test wrote the pick
     under the game's storage path instead of its id, so it matched no
     game and the check above passed on the roster row alone.) */
  const line = r.screens.grid.split('\n').findIndex(l => /Late Larry/.test(l));
  ok('and his pick is on his Grid row', line >= 0 && r.screens.grid.split('\n').slice(line, line + 20).join(' ').includes(g[1].home),
     r.screens.grid.split('\n').slice(line, line + 8).join(' | '));
  const ln = (r.layer || []).find(x => x[0] === 'u_new');
  ok('and the data layer itself names them too, from the live roster', ln && ln[1] === 'Late Larry', JSON.stringify(ln));
  ok('without another roster read', r.log.filter(e => /^getDocs pools\/members$/.test(e.k)).length <= 1,
     JSON.stringify(r.log.filter(isRoster).map(e => e.k)));
}

console.log('\n5. The schedule document can be stale or missing and the screens do not change');
{
  const norm = t => t.replace(/\b\d+[DHMS]\b/g, '#').replace(/\d+:\d\d\s*(AM|PM)?/g, '#');
  const fresh = await measure({ screens: true });
  /* Stale: the document still shows week 9's live games, and all of week
     8, as not started (what worker/live.js leaves until the next scoring
     run). Every one of those weeks must be read live. */
  const stale = await measure({ screens: true, schedule: 'stale' });
  /* v1.76.0: read live from each week's scores document. */
  const wks = stale.log.filter(e => /^(getDocs|listen) seasons\/2026\/(games wk==|live\/)/.test(e.k)).map(e => e.k.split(/==|live\//)[1]).sort();
  ok('a stale document: every week it shows as underway is read live', JSON.stringify(wks) === '["8","9"]', JSON.stringify(wks));
  for (const k of ['picks', 'grid', 'standings', 'grid8'])
    ok(`a stale document changes nothing on ${k === 'grid8' ? "last week's Grid" : k}`, norm(stale.screens[k]) === norm(fresh.screens[k]),
       k === 'grid8' ? norm(stale.screens[k]).slice(0, 160) : '');
  ok('a stale document changes nothing on the week strip (which weeks are finished)', stale.strip === fresh.strip, `${stale.strip}  vs  ${fresh.strip}`);
  ok('and the strip marks weeks 1 to 8 finished', /^1:done 2:done 3:done 4:done 5:done 6:done 7:done 8:done 9 /.test(fresh.strip + ' '), fresh.strip);
  ok("last week's Grid really shows a finished week", /14 final · 0 live · 0 to come/.test(fresh.screens.grid8), fresh.screens.grid8.slice(0, 160));
  /* Missing: a pool whose scripts have not run since this shipped. */
  const none = await measure({ screens: true, schedule: 'none' });
  ok('no document: the old full read, once', none.log.filter(e => e.k === 'getDocs seasons/2026/games').length === 1);
  const broken = await measure({ schedule: 'broken' });
  ok('a broken document (count disagrees with its list) is not trusted: full read instead', broken.log.filter(e => e.k === 'getDocs seasons/2026/games').length === 1,
     JSON.stringify(broken.log.filter(e => /games/.test(e.k)).map(e => e.k)));
  for (const k of ['picks', 'grid', 'standings'])
    ok(`no document changes nothing on ${k}`, norm(none.screens[k]) === norm(fresh.screens[k]));
  ok('no page errors in any of the three', fresh.errors.length + stale.errors.length + none.errors.length === 0,
     [...fresh.errors, ...stale.errors, ...none.errors][0] || '');
}

console.log('\n6. The reveals document can be stale, missing or broken and the screens do not change');
{
  const norm = t => t.replace(/\b\d+[DHMS]\b/g, '#').replace(/\d+:\d\d\s*(AM|PM)?/g, '#');
  const fresh = await measure({ screens: true });
  const live9 = r => r.log.filter(isPicksWk);
  for (const mode of ['stale', 'none', 'broken']) {
    const r = await measure({ screens: true, reveals: mode });
    for (const k of ['picks', 'grid', 'standings', 'grid8'])
      ok(`${mode} reveals document: ${k === 'grid8' ? "last week's Grid" : k} is unchanged`, norm(r.screens[k]) === norm(fresh.screens[k]),
         norm(r.screens[k]).slice(0, 120));
    ok(`${mode}: no page errors`, r.errors.length === 0, r.errors[0] || '');
    if (mode === 'stale') ok('stale: the picks revealed since it are read live, and only those (4 games x 27)', live9(r).length === 1 && live9(r)[0].n === 108 && /revealAt>t/.test(live9(r)[0].k), JSON.stringify(live9(r)));
    else ok(`${mode}: not trusted, the old full read instead`, live9(r).length === 1 && !/revealAt>t/.test(live9(r)[0].k) && live9(r)[0].n === 135, JSON.stringify(live9(r)));
  }
}

{
  /* The overlap: live rows must win over the document's, a cleared pick
     included, or the Grid shows a pick the player took back. */
  const norm = t => t.replace(/\b\d+[DHMS]\b/g, '#').replace(/\d+:\d\d\s*(AM|PM)?/g, '#');
  const a = await measure({ screens: true, reveals: 'clash' }), b = await measure({ screens: true, reveals: 'clash-none' });
  for (const k of ['grid', 'standings'])
    ok(`where the document and the live part disagree, the live part wins (${k} matches the old read)`, norm(a.screens[k]) === norm(b.screens[k]),
       norm(a.screens[k]).slice(0, 100));
  ok('and the data layer agrees row for row', JSON.stringify(a.layer.slice().sort()) === JSON.stringify(b.layer.slice().sort()), `${a.layer.length} vs ${b.layer.length}`);
}

console.log('\n7. The shared roster listener cannot hold the app up');
{
  /* A members listener that never answers: getMembers must fall back to
     the one-off read after eight seconds and the app must still open,
     with names on the Grid. */
  /* v1.60.0: the roster now comes from one document; it is that
     listener that never answers here. */
  const r = await measure({ silent: ['pools/P1/snapshots/roster'], wait: 14000, screens: true });
  ok('the app still opens', r.cards === 15, String(r.cards));
  ok('through the old one-off roster read', r.log.filter(e => /^getDocs pools\/members$/.test(e.k)).length >= 1, JSON.stringify(r.log.filter(isRoster).map(e => e.k)));
  ok('and the Grid still has names', /Player 1\b/.test(r.screens.grid), r.screens.grid.slice(0, 120));
  ok('no page errors', r.errors.length === 0, r.errors[0] || '');
}

}

console.log('\n9. Read fix steps 4 to 7 (v1.60.0): one document each, and the screens do not change');
{
  const norm = t => t.replace(/\b\d+[DHMS]\b/g, '#').replace(/\d+:\d\d\s*(AM|PM)?/g, '#');
  const fresh = await measure({ screens: true });
  ok('standings: one document, and no standings document is read', fresh.log.filter(e => e.k === 'getDoc pools/snapshots/standings').length === 1 && !fresh.log.some(e => /pools\/standings$/.test(e.k)),
     JSON.stringify(fresh.log.filter(e => /standings/.test(e.k)).map(e => e.k)));
  ok('the league record is read once', fresh.log.filter(e => e.k === 'getDoc pools/P1').length === 1, String(fresh.log.filter(e => e.k === 'getDoc pools/P1').length));
  ok('at 27 players a first open with a game on reads 45 documents or fewer', fresh.log.reduce((n, e) => n + e.n, 0) <= 45, String(fresh.log.reduce((n, e) => n + e.n, 0)));
  for (const [what, opt] of [['no standings document', { standingsDoc: 'none' }], ['a standings document that does not add up', { standingsDoc: 'broken' }],
                             ['no roster document', { rosterDoc: 'none' }], ['a roster document that does not add up', { rosterDoc: 'broken' }],
                             ['a roster document without me in it', { rosterDoc: 'stale' }]]) {
    const r = await measure({ screens: true, ...opt });
    const st = !!opt.standingsDoc;
    ok(`${what}: the old read instead`, st ? r.log.some(e => e.k === 'getDocs pools/standings') : r.log.some(e => e.k === 'listen pools/members'),
       JSON.stringify(r.log.filter(e => /standings|members|roster/.test(e.k)).map(e => e.k)));
    for (const k of ['picks', 'grid', 'standings'])
      ok(`${what}: ${k} is unchanged`, norm(r.screens[k]) === norm(fresh.screens[k]), norm(r.screens[k]).slice(0, 100));
    ok(`${what}: no page errors`, r.errors.length === 0, r.errors[0] || '');
  }
  // Opening again: my own picks come from this phone, plus anything written since.
  const again = await measure({ screens: true, reload: true });
  const mine = again.log.filter(e => /^getDocs pools\/picks uid==u_0 wk==9/.test(e.k));
  ok('opening again: my picks cost one read, not fifteen', mine.length === 1 && mine[0].n === 1 && /updatedAt>t/.test(mine[0].k), JSON.stringify(mine));
  ok('opening again: picks and Grid are unchanged', norm(again.screens.picks) === norm(fresh.screens.picks) && norm(again.screens.grid) === norm(fresh.screens.grid));
  ok('opening again with a game on reads 30 documents or fewer', again.log.reduce((n, e) => n + e.n, 0) <= 30, String(again.log.reduce((n, e) => n + e.n, 0)));
  ok('opening again: no page errors', again.errors.length === 0, again.errors[0] || '');
  // My own entry: written with my member record, in one batch.
  const rv = async (opt, before = '') => (await measure({ ...opt, after: async page => page.evaluate(async b => {
    if (b) eval(b);
    let err = null; try { await PS.setRivals(['u_1', 'u_2']); } catch (e) { err = String(e && e.message || e); }
    const st = window.__store, d = st['pools/P1/snapshots/roster'];
    return { err, doc: d && d.members && d.members.u_0 ? d.members.u_0.rivals || null : 'none', mem: (st['pools/P1/members/u_0'] || {}).rivals || null,
             others: d && d.members ? JSON.stringify(Object.entries(d.members).filter(([k]) => k !== 'u_0').map(([k, v]) => [k, v.rivals || null])) : '' };
  }, before) })).after;
  const w1 = await rv({});
  ok('picking rivals writes my member record and my roster entry together', w1 && !w1.err && JSON.stringify(w1.doc) === '["u_1","u_2"]' && JSON.stringify(w1.mem) === '["u_1","u_2"]', JSON.stringify(w1));
  ok('and nobody else\'s roster entry changes', w1 && JSON.parse(w1.others || '[]').length === 26 && JSON.parse(w1.others).every(([, r]) => r === null), w1 && w1.others.slice(0, 120));
  const w2 = await rv({ rosterDoc: 'none' });
  ok('with no roster document, the member record is still written and nothing breaks', w2 && !w2.err && JSON.stringify(w2.mem) === '["u_1","u_2"]' && w2.doc === 'none', JSON.stringify(w2));
  const w3 = await rv({}, "window.__failWrites = ['pools/P1/snapshots/roster']");
  ok('if the roster entry is refused, the member record is written alone', w3 && !w3.err && JSON.stringify(w3.mem) === '["u_1","u_2"]' && w3.doc === null, JSON.stringify(w3));
}

console.log('\n8. Who has picked (v1.53.0): the player\'s own entry, game ids only');
{
  const r = await measure({ files: process.env.FI ? { 'firebase-init.js': process.env.FI } : {},
    after: async page => page.evaluate(async () => {
    const s = window.__store, K = 'pools/P1/progress/9';
    const g = await PS.getWeek(9), ids = new Set(g.map(x => x.id));
    const mine = await PS.myPicks(9);
    const entry = (s[K] || {})[PS.user.uid];
    const out = { entry, others: Object.keys(s[K] || {}).filter(k => k !== PS.user.uid),
                  allIds: typeof entry === 'string' && entry.split(',').every(x => ids.has(x)),
                  same: typeof entry === 'string' && entry.split(',').sort().join() === Object.keys(mine).sort().join() };
    // Opening the week again on this phone writes nothing new.
    delete s[K]; window.__writes = [];
    await PS.myPicks(9); await new Promise(f => setTimeout(f, 300));
    out.rewrote = (window.__writes || []).includes(K);
    // A cleared pick leaves the entry once it saves.
    const open = g.filter(x => x.kick > Date.now());
    const drop = open.find(x => mine[x.id]);
    const picks = { ...mine }; picks[drop.id] = null;
    await PS.savePicks(9, picks, g); await new Promise(f => setTimeout(f, 300));
    const after = ((s[K] || {})[PS.user.uid] || '').split(',');
    out.dropped = !after.includes(drop.id) && after.length === Object.keys(mine).length - 1;
    // A refused progress write never turns a saved pick into an error.
    window.__failWrites = [K];
    picks[drop.id] = mine[drop.id];
    try { await PS.savePicks(9, picks, g); out.saveOk = true; } catch (e) { out.saveOk = String(e); }
    out.pickBack = (s['pools/P1/picks/' + PS.user.uid + '_' + drop.id] || {}).winner === mine[drop.id].winner;
    // And a failed pick write leaves the entry alone.
    window.__failWrites = ['pools/P1/picks/'];
    const before = (s[K] || {})[PS.user.uid];
    // (The entry still lacks drop.id, from the refused write just above.)
    const p2 = { ...picks, [drop.id]: { winner: mine[drop.id].winner, weight: mine[drop.id].weight } };
    try { await PS.savePicks(9, p2, g); } catch (e) {}
    await new Promise(f => setTimeout(f, 300));
    out.untouched = (s[K] || {})[PS.user.uid] === before;
    // A clear whose pick lands but whose final entry write is lost: the
    // entry must not go on claiming the cleared game.
    window.__failWrites = []; await PS.savePicks(9, picks, g); await new Promise(f => setTimeout(f, 300));
    const had = ((s[K] || {})[PS.user.uid] || '').split(',').includes(drop.id);
    window.__writes = []; window.__failAfter = { [K]: 1 };
    const p3 = { ...picks, [drop.id]: null };
    try { await PS.savePicks(9, p3, g); } catch (e) {}
    await new Promise(f => setTimeout(f, 300));
    const now = ((s[K] || {})[PS.user.uid] || '').split(',');
    const w = window.__writes || [];
    out.shrunk = had && (s['pools/P1/picks/' + PS.user.uid + '_' + drop.id] || {}).winner == null && !now.includes(drop.id);
    out.firstWrite = w[0] === K;
    window.__failAfter = {};
    // And the shrink holds only locked games: a NEW pick sent in the same
    // save, whose write fails, is not claimed either.
    const drop2 = open.find(x => x.id !== drop.id && mine[x.id]);
    const p4 = { ...p3, [drop2.id]: null };
    await PS.savePicks(9, p4, g); await new Promise(f => setTimeout(f, 300));   // drop2 now really cleared
    window.__failWrites = ['pools/P1/picks/' + PS.user.uid + '_' + drop2.id];
    window.__failAfter = { [K]: 1 };
    const p5 = { ...p4, [drop2.id]: { winner: mine[drop2.id].winner, weight: mine[drop2.id].weight } };
    try { await PS.savePicks(9, p5, g); } catch (e) {}
    await new Promise(f => setTimeout(f, 300));
    out.newNotClaimed = !((s[K] || {})[PS.user.uid] || '').split(',').includes(drop2.id);
    window.__failWrites = []; window.__failAfter = {};
    return out;
  }) });
  const a = r.after || {};
  ok('opening the week records the player\'s own entry', typeof a.entry === 'string' && a.entry.length > 0, JSON.stringify(a.entry));
  ok('only this week\'s game ids, exactly the games they have picked', a.allIds && a.same, JSON.stringify(a));
  ok('and only their own entry', Array.isArray(a.others) && a.others.length === 0, JSON.stringify(a.others));
  ok('opening the same week again writes nothing', a.rewrote === false, String(a.rewrote));
  ok('clearing a pick takes it out of the entry once it saves', a.dropped === true, JSON.stringify(a));
  ok('a refused entry never turns a saved pick into an error', a.saveOk === true && a.pickBack === true, String(a.saveOk));
  ok('a pick that fails to save leaves the entry alone', a.untouched === true, JSON.stringify(a));
  ok('clearing a pick shrinks the entry before any pick is written', a.firstWrite === true, JSON.stringify(a));
  ok('so a lost final write never leaves a cleared game claimed', a.shrunk === true, JSON.stringify(a));
  ok('and a new pick that failed to save is never claimed', a.newNotClaimed === true, JSON.stringify(a));
  ok('no page errors', r.errors.length === 0, r.errors.join(' | '));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fails.length) { console.log('FAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
process.exit(fail ? 1 : 0);
