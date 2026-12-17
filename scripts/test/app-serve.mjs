/* Serves the real index.html with a PS stub that returns data in the exact
   shape Firestore holds it (per scripts/import_schedule.py), so the app's
   own mapping layer is exercised rather than bypassed. */
import http from 'node:http';
import fs from 'node:fs';

/* RESOLVED FROM THIS FILE, NOT HARDCODED. This was an absolute path to
   one checkout, so running the harness from a second copy of the repo
   silently graded the FIRST copy's index.html: the server said ready,
   every test passed, and none of them had looked at the file being
   worked on. Caught while building this release beside an older tree,
   by grepping the served HTML for a class that was definitely in the
   file on disk and definitely not in the response. */
/* APP_FILE: league.ui.test.mjs serves a copy of index.html it has broken
   on purpose, on its own port, to prove its checks can fail. Unset, this
   is the real file beside this one, as it always was. */
const APP = process.env.APP_FILE || new URL('../../index.html', import.meta.url).pathname;
let plan = {};

const STUB = `
const P = window.__plan || {};
const log = [];
window.__ps = { log, calls: c => log.filter(x => x === c).length };
const boom = n => { if (P.fail && P.fail[n]) throw new Error('stub failure: ' + n); };
const slow = async n => { const d = (P.delay && P.delay[n]) || 0; if (d) await new Promise(r => setTimeout(r, d)); };
const call = async n => { log.push(n); await slow(n); boom(n); };

/* ---- ESPN, INTERCEPTED -------------------------------------------
   index.html reads the public ESPN scoreboard straight from the browser
   now (see pullEspn) because no scheduled job could be relied on to
   write it: Cloudflare's egress is denied by Akamai, and GitHub Actions
   never once fired its own cron. That read is therefore app behaviour,
   and app behaviour has to be forceable from a test — INCLUDING its
   failure paths, which are the entire safety argument. A stub that only
   ever returned good data would prove nothing about what a player sees
   when ESPN is down.

   window.__espn takes the events array, or one of three sabotage modes:
   'down' (503), 'throw' (network gone), 'junk' (200 whose body is not
   JSON). window.__espnCalls records every URL asked for, so a test can
   also assert that NOTHING was asked when nothing was live. */
window.__espnCalls = [];
/* Seeded from the plan so it is in place BEFORE the app boots — espnLoop
   runs off the first week snapshot, which happens during boot, so a test
   that set this afterwards would be grading the second poll, not the
   first. */
/* P.espnDetail: "give me a scoreboard for whatever is actually live".
   Seeding window.__espn by hand means knowing which team abbreviations
   buildGames() chose, which a test would have to duplicate to guess —
   and setting it AFTER boot is no help, because nothing re-polls for
   sixty seconds and there is no visibilitychange hook to force one. So
   the server, which already knows the schedule, builds the events: one
   per live-and-unfinished game in the plan, carrying this shortDetail.
   That is how ESPN's own clock string gets on screen inside a test. */
window.__espn = P.espn;
const realFetch = window.fetch.bind(window);
window.fetch = (u, o) => {
  const url = String((u && u.url) || u || '');
  if (!url.includes('site.api.espn.com')) return realFetch(u, o);
  window.__espnCalls.push(url);
  const e = window.__espn;
  if (e === 'down')  return Promise.resolve(new Response('', { status: 503 }));
  if (e === 'throw') return Promise.reject(new Error('network down'));
  if (e === 'junk')  return Promise.resolve(new Response('<html>nope', { status: 200 }));
  return Promise.resolve(new Response(JSON.stringify({ events: e || [] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }));
};
/* One ESPN event in exactly the shape pullEspn destructures — scores as
   STRINGS, because that is what ESPN sends and parseInt is what the app
   relies on. Pass state 'pre' or 'post' to model the other two. */
window.__espnEvent = (away, home, as, hs, state, poss, rz) => {
  /* Ids so a test can drive possession by hand as well as through the
     plan. poss is 'away', 'home', or omitted for no situation at all,
     which is what ESPN sends outside a live drive. */
  const ids = { away: 'a1', home: 'h1' };
  const c = {
    status: { type: { state: state || 'in' } },
    competitors: [
      { homeAway: 'away', team: { abbreviation: away, id: ids.away },
        score: as == null ? null : String(as) },
      { homeAway: 'home', team: { abbreviation: home, id: ids.home },
        score: hs == null ? null : String(hs) } ]
  };
  if (poss) c.situation = { possession: ids[poss], ...(rz ? { isRedZone: true } : {}) };
  return { competitions: [c] };
};

const TEAMS = ['KC','BAL','BUF','CIN','DAL','PHI','SF','DET','GB','MIN','NYJ','MIA',
               'LAC','DEN','SEA','ATL','NO','TB','HOU','IND','JAX','TEN','CLE','PIT',
               'LV','ARI','LAR','CHI','WSH','NYG','CAR','NE'];
const NETS = ['CBS','FOX','NBC','ESPN','AMZN','NFLN'];
const ts = ms => ({ toMillis: () => ms, seconds: Math.floor(ms/1000) });

/* THE DEFAULT SEASON OPENER IS THE NEXT THURSDAY, NOT A FIXED DATE.

   It used to be Date.parse('2026-09-10T00:20:00Z') — the real 2026
   opener. That worked right up until 10 Sep 2026, when the date it named
   arrived and then receded: the fixture's first game became live, then
   final, and six cases that tap an unstarted card started timing out
   against a locked one. A test fixture pinned to a wall-clock date does
   not fail on the day you change the code, it fails on a day nobody
   touched anything, which is the worst possible time to debug it.

   Anchored to the next Thursday so the Thu-night / Sunday-block /
   Monday-night shape the rest of this file assumes is preserved exactly,
   and every default game is always in the future. Cases that need a
   season already under way pass startISO explicitly, as they always did. */
const nextThu = () => {
  const d = new Date();
  d.setUTCHours(0, 20, 0, 0);
  do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() !== 4);
  return d.getTime();
};
const KICK1 = P.startISO ? Date.parse(P.startISO) : nextThu();
const WEEKMS = 7*24*3600*1000;
const WEEKS_N = P.weeks == null ? 18 : P.weeks;
const GAMES_PER = P.gamesPerWeek == null ? 16 : P.gamesPerWeek;

function buildGames(){
  const out = [];
  for (let w = 1; w <= WEEKS_N; w++) {
    const base = KICK1 + (w-1)*WEEKMS;
    for (let i = 0; i < GAMES_PER; i++) {
      let away = TEAMS[(w*7+i*2) % 32]; const home = TEAMS[(w*7+i*2+1) % 32];
      // An abbreviation the app's 32-entry table has never seen — a rename,
      // a relocation, or plain drift in what ESPN sends.
      if (P.badTeam && i === 0) away = 'ZZZ';
      let off;
      if (i === 0) off = 0;                                   // Thursday night
      else if (i === GAMES_PER-1) off = 4*24*3600*1000 + 15000000; // Monday night
      else if (i < GAMES_PER-4) off = 3*24*3600*1000 + 61200000;   // Sun 1pm ET
      else off = 3*24*3600*1000 + 73800000;                        // Sun late
      const kickoff = base + off;
      /* P.stuck: how many games at the END of each week never receive a
         final status, however long ago they kicked off.

         THE REAL THING THIS MODELS, because it is not hypothetical. A
         game gets postponed and keeps its original kickoff; or one
         scoring run fails; or ESPN is out across a Monday night. The
         game document then sits on "scheduled" with a kickoff in the
         past — and isLive() in the app is Date.now() >= g.kick and
         nothing else, so that game is "live" forever by the only test
         the client has. The generator could not produce this at all: it
         derives finality from the clock, which is exactly the
         assumption under test. */
      const stuck = (P.stuck || 0) > 0 && i >= GAMES_PER - P.stuck;
      const done = !stuck && kickoff + 200*60000 < Date.now();
      out.push({
        id: '2026_W'+w+'_'+away+'_'+home, wk: w, away, home,
        kickoff: ts(kickoff),
        network: NETS[(w+i) % NETS.length],
        spread: (w+i) % 5 === 0 ? '' : (home + ' -' + (((w+i)%13)/2 + 1).toFixed(1)),
        status: done ? 'final' : 'scheduled',
        /* THE WINNER AND THE SCORES HAVE TO AGREE, and for a long time
           they did not. The winner field was (w+i)%2 and the two scores
           were two unrelated hashes, so roughly half the finished games
           in every fixture had the losing team named as the winner: a
           card reading "Final · SEA 13-10" with SEA on 10.

           NOTE FOR ANYONE EDITING THIS FILE: everything from the STUB
           declaration down to its closing backtick is one template
           literal, so a backtick anywhere in here — including inside a
           comment — ends the string and breaks the server with an
           error pointing at a line that looks fine. Four times now.

           Nothing caught it because nothing on the card put the two
           side by side — the old lock band printed max-min, which
           silently "corrected" the incoherence by never naming which
           side had which number. The v1.35.0 head prints the winner's
           score first, so a fixture that contradicts itself now shows
           it, and the first screenshot of the real card is what
           surfaced this.

           A fixture that disagrees with itself cannot tell you whether
           the app is right. So: pick the winner, then make the winner
           the higher score. */
        ...(() => {
          if (!done) return { awayScore: null, homeScore: null, winner: null };
          const hi = 24 + ((w*i*7) % 17);          // 24-40
          const lo = hi - (3 + ((w*i*5) % 18));    // 3-20 behind
          const homeWon = ((w+i) % 2) === 1;
          return { awayScore: homeWon ? lo : hi,
                   homeScore: homeWon ? hi : lo,
                   winner: homeWon ? home : away };
        })(),
      });
    }
  }
  return out;
}
const GAMES = buildGames();
/* Built here rather than in the browser: this is the only place that
   knows which abbreviations the generated schedule used. */
function espnAuto(detail){
  const now = Date.now();
  return GAMES
    /* g.kickoff is a Firestore-shaped stub ({toMillis, seconds}), not a
       string — Date.parse() on it is NaN, every comparison is false, and
       the filter silently returns nothing. That is exactly how this hook
       first "worked" while seeding an empty scoreboard. */
    .filter(g => g.kickoff.toMillis() <= now && g.status !== 'final')
    .map((g, i) => {
      /* TEAM IDS AND A SITUATION, because that is how possession
         arrives. ESPN's situation.possession is a team ID, not an
         abbreviation, so a fixture without ids cannot exercise the
         lookup at all: the app would read undefined, find no match and
         show no football, and the test would pass for the wrong reason.
         The ids here are per-event and arbitrary, exactly as they are in
         the real feed.

         P.espnBall picks who holds it: 'away', 'home', 'none' for a
         live game ESPN sends no situation for (halftime, between
         drives), or 'alt' to alternate down the slate so one fixture
         shows both sides at once. Default is 'home'. */
      const mode = P.espnBall || 'home';
      const who = mode === 'alt' ? (i % 2 ? 'away' : 'home') : mode;
      const ids = { away: '9' + i + '1', home: '9' + i + '2' };
      const c = {
        status: { type: { state: 'in', shortDetail: detail } },
        competitors: [
          { homeAway: 'away', team: { abbreviation: g.away, id: ids.away }, score: '17' },
          { homeAway: 'home', team: { abbreviation: g.home, id: ids.home }, score: '13' } ] };
      /* v1.44.0 P.espnRZ: true for every live game, or a list of slate
         indexes, puts that drive inside the 20 (situation.isRedZone). */
      const rz = P.espnRZ === true || (Array.isArray(P.espnRZ) && P.espnRZ.includes(i));
      if (who === 'away' || who === 'home') c.situation = { possession: ids[who], ...(rz ? { isRedZone: true } : {}) };
      return { competitions: [c] };
    });
}
/* Assigned HERE, not up beside the fetch shim, because GAMES does not
   exist yet at that point — and the whole value of this hook is that it
   is in place before the app's first poll. */
if (P.espn == null && P.espnDetail) window.__espn = espnAuto(P.espnDetail);
const NAMES = ['Monse','Dad','Uncle Ray','Coach K','Sam','Priya','Marcus','Jo','Tay','Ali',
  'Rob','Kim','Nate','Ines','Gus','Val','Otis','Rae','Dex','Mira','Cy','Wren','Bo','Ivy','Zed',
  'Hal','Fern','Ada','Ora','Sol','Tam','Uri','Vex','Wyn','Xan','Yao','Zia','Ari','Bex','Cal'];
function makeRoster() {
  if (!P.playerCount) return P.members || ['Lee','Monse','Dad','Uncle Ray','Coach K','Sam','Priya','Marcus'];
  const out = ['Lee'];
  for (let i = 1; i < P.playerCount; i++) {
    out.push(P.longNames
      ? 'Bartholomew Fitzgerald-Wentworth ' + i
      : NAMES[(i - 1) % NAMES.length] + (i > NAMES.length ? ' ' + i : ''));
  }
  return out;
}
const ROSTER = makeRoster();
const MEMBERS = ROSTER.map((n,i) => ({ uid: 'u_'+i, name: n, ...(P.photos && P.photos['u_'+i] !== undefined ? { photo: P.photos['u_'+i] } : {}) }));
/* v1.72.0 P.formerIdx: roster places that have LEFT. Their picks and
   scores stay (revealed rows, standings), as on the real desk, but their
   member record is gone, so the member reads leave them out. The league
   record's former map (P.pool.former) is what names them. */
const FORMER_IDX = new Set(P.formerIdx || []);
const goneLog = x => { window.__gone = (window.__gone || []).concat([x]);
  try { sessionStorage.setItem('__gone', JSON.stringify(JSON.parse(sessionStorage.getItem('__gone') || '[]').concat([x]))); } catch (e) {} };
const NOW_MEMBERS = () => MEMBERS.filter((m, i) => !FORMER_IDX.has(i));
/* v1.44.0 RIVALS. P.rivals is {uid: [uid,...]} and lands on each member
   document exactly as the real rivals field does. */
if (P.rivals) MEMBERS.forEach(m => { if (P.rivals[m.uid]) m.rivals = P.rivals[m.uid].slice(); });
/* v1.44.0 The automatic pop-ups (Weekly Wrap, rivals walkthrough, the
   hunting-you notice) stay off unless a plan asks for them, so the older
   suites never meet a modal they were not written for. */
try { if (!P.autopop) localStorage.setItem('ps_autopop', 'off'); else localStorage.removeItem('ps_autopop'); } catch (e) {}

/* P.lopsided: FORCE A POOL THAT NEARLY ALL AGREES, BOTH WAYS ROUND.

   The default generator splits every game (i+mi)%2, so consensus is
   always about 50/50 and no segment is ever narrow enough to drop its
   own label. Which means every assertion about the narrow side was
   filtering an empty list, and .every() on nothing is true — two of
   them had been green for months without once seeing the case.

   So this makes ONE member the lone dissenter, and alternates which
   side they are on, so a single fixture produces a narrow segment on
   the left AND one on the right:
     i % 3 === 0  everyone on home but member 0  -> AWAY narrow (left)
     i % 3 === 1  everyone on away but member 0  -> HOME narrow (right)
     otherwise    the ordinary split, untouched
   At 13 members that is 8% against 92%, under the 22% threshold either
   way round.

   Used by BOTH getRevealed and watchRevealed, from this one function,
   because a listener that disagrees with the first read pushes a
   different pool a moment later — the same class of bug P.noRevealed
   already hit here once. */
/* P.unstaked: how many games at the START of each week are PICKED BUT
   NOT RANKED.

   THE STATE THIS EXISTS FOR, and it had no fixture at all. pay(r,n)
   returns 1 for a falsy rank, so an unstaked pick that comes in scores
   ONE point — the same as the lowest rank. The card says "Unstaked" to
   explain the 1, and mutating that word away printed "Rank undefined"
   ... except every fixture staked every pick (the weight was
   (i+mi)%16+1, never zero), so the mutation had nothing to show and the
   assertion could not catch it. Mutation batch 30 surfaced that.

   Zero rather than undefined, because zero is what the app's own
   pick weight is when somebody taps a team and never opens the tray. */
const unstakedGame = i => (P.unstaked || 0) > 0 && i < P.unstaked;

/* ONE WEIGHT RULE FOR BOTH THE READ AND THE LISTENER. The listener used
   the plain (i+mi) rule even under P.promo, so a promo fixture showed one
   pool on the first read and a different one a moment later. The v1.42.0
   accounting oracle reads the first and grades the screen, which is how
   the disagreement surfaced. */
const revWeight = (i, mi, wk) => unstakedGame(i) ? 0
  : P.promo ? ((i*7+mi*13+wk)%16)+1 : (i+mi)%16+1;
const pickFor = (g, i, mi, wk) => {
  /* v1.86.5 P.splits[i]: exactly that many members pick the AWAY side of game i
     (the rest pick home), so a 100-player pool gives exact percentages: 0, 1, 21,
     22 ... for the pool bar's chip rule. Games with no entry fall through. */
  if (P.splits && P.splits[i] != null) return mi < P.splits[i] ? g.away : g.home;
  if (P.lopsided) {
    if (i % 3 === 0) return mi === 0 ? g.away : g.home;
    if (i % 3 === 1) return mi === 0 ? g.home : g.away;
  }
  return P.promo
    ? (((i*2654435761 + mi*40503 + wk*97) >>> 4) % 100 < 62 ? g.home : g.away)
    : ((i+mi)%2 ? g.home : g.away);
};

/* v1.86.5 What's new opens once per player after an update. Every suite written
   before it would find it over the app, so the fixture marks it seen unless a test
   asks for it (P.whatsNew). */
if (!P.whatsNew) { try { localStorage.setItem('ps_wn_2026_12b', '1'); } catch (e) {} }
const nmKey = n => String(n == null ? '' : n).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const PSX = window.PS = {
  SEASON: P.season || '2026', user: { uid: 'u_' + (P.me || 0) },
  /* P.multi (v1.55.1): the league on this phone is whichever ps_pool says,
     as in the real app, so switching leagues can be watched end to end. */
  poolId: ((P.multi || P.follow) && (() => { try { return localStorage.getItem('ps_pool'); } catch (e) { return null; } })()) || 'p_test',
  /* Real Firebase fires onAuthStateChanged the INSTANT this resolves —
     which is several lines before the PIN screen's go() reaches
     joinPool(). That ordering is the whole cause of the "boxes empty and
     it sits there" bug, and a stub whose watchAuth fires once at startup
     cannot express it. Re-fire, the way the SDK does. */
  async signInWithToken(t){
    await call('signInWithToken');
    if (window.__authCb) setTimeout(() => window.__authCb(this.user), 0);
    return this.user;
  },
  /* Under newUser, joinPool takes a beat — as a real network write does.
     Without this the stub resolved joinPool BEFORE the queued auth
     callback ran, which is the lucky ordering and the one that hides the
     bug. Firebase fires onAuthStateChanged locally the moment the token
     is accepted; the join is a round trip to Firestore after it. The
     callback wins that race in the real app, every time, for a new user. */
  async joinPool(c, name){ await call('joinPool'); log.push('joinPool:' + c); if (name !== undefined) log.push('joinName:' + name);
    if (P.newUser) await new Promise(r => setTimeout(r, P.slowJoinMs || 400));
    if (P.joinFail) { const e = new Error(P.joinFail); throw e; }
    /* v1.79.0 plan.taken { name, league }: that league already has this
       name. No name given means the app's default, which is that name. */
    if (P.badName && (name === undefined || nmKey(name) === nmKey(P.badName)))
      ldNo('bad_name');
    if (P.taken && (name === undefined || nmKey(name) === nmKey(P.taken.name)))
      ldNo('player_name_taken', { league: P.taken.league, taken: P.taken.name });
    window.__joined = true;
    /* v1.80.0 the desk's answer the ticket is drawn from */
    this.lastJoin = P.lastJoin === null ? null : { poolId: 'p_test', name: 'Joes Crew', players: 4, seat: 4, by: 'Lee', seats: 40, already: false, ...(P.lastJoin || {}) };
    if (P.follow) { try { localStorage.setItem('ps_pool', 'p_test'); } catch (e) {} this.poolId = 'p_test'; }
    return { id:'p_test', name:"Weekly NFL Pick'em" }; },
  async upsertRoster(x){ await call('upsertRoster'); },
  /* plan.newUser reproduces the ONE ordering that matters and that a
     static flag cannot express: a person who has never joined. Firebase
     fires onAuthStateChanged the instant signInWithToken resolves, which
     is several lines before the PIN screen's go() reaches joinPool() — so
     boot's watchAuth asks for the pool and there genuinely is not one yet.
     Returning null until joinPool has run is exactly what the real
     ensureCurrentPool does for a brand-new player. */
  async ensureCurrentPool(){ await call('ensureCurrentPool');
    if (P.noPool && !(P.follow && (() => { try { return localStorage.getItem('ps_pool'); } catch (e) { return null; } })())) return null;
    if (P.newUser && !window.__joined) return null;
    /* P.pool: extra fields on the league record, e.g. a hand over
       ({ ownerUid, handedAt, handedBy }) for the "You now run" banner. */
    if (P.multi && LD) { const lp = LD.pools.find(x => x.id === this.poolId);
      if (lp) return { id: lp.id, name: lp.name, season: '2026', ownerUid: lp.ownerUid }; }
    /* v1.78.0 P.follow: the league open is whatever leagueOpen last chose
       (a public pool, a league just started). P.pools: the records by id. */
    if (P.follow && this.poolId && P.pools && P.pools[this.poolId]) return Object.assign({ id: this.poolId, season: '2026' }, P.pools[this.poolId]);
    if (P.follow && !this.poolId) return null;
    return Object.assign({ id:'p_test', name:"Weekly NFL Pick'em", season:'2026' }, P.pool || {}); },
  /* v1.72.0 read again when someone leaves; window.__poolNow is the league
     record as it is after that (a test sets it). */
  async getPool(){ log.push('getPool'); return Object.assign({ id:'p_test', name:"Weekly NFL Pick'em", season:'2026' }, P.pool || {}, window.__poolNow || {}); },
  async getAllWeeks(){
    await call('getAllWeeks');
    const by = {}; GAMES.forEach(g => (by[g.wk] ||= []).push(g));
    return Object.keys(by).map(Number).sort((a,b)=>a-b)
      .map(wk => ({ wk, games: by[wk].sort((a,b)=>a.kickoff.toMillis()-b.kickoff.toMillis()) }));
  },
  async getMembers(){ await call('getMembers');
    if (P.notAMember && !window.__joined) { const e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; throw e; }
    if (P.multi && LD) { const lp = LD.pools.find(x => x.id === this.poolId);
      if (lp) return lp.members.map(m => ({ uid: m.uid, name: m.name })); }
    return NOW_MEMBERS(); },
  async getStandings(){ await call('getStandings');
    // Shape score_week.py actually writes: a per-week map plus the sums.
    const done = [...new Set(GAMES.filter(g => g.status === 'final').map(g => g.wk))];
    const rows = MEMBERS.map((m, i) => {
      const weeks = {};
      /* P.recPts / P.recHits let a test state the BANKED record exactly.
         Without them the stub's fabricated 60-115 points and 8-15 hits
         always exceeded anything the small fixtures could compute, so
         the client-ahead branch of weekSum was unreachable and the
         Monday-night staleness bug could not be written down as a
         test. recHits: 0 makes the record deliberately behind. */
      /* v1.77.0 P.stdSkip: finished weeks the scorer has not written yet. */
      done.filter(w => !(P.stdSkip || []).includes(w)).forEach(w => { weeks[String(w)] = {
        pts:  P.recPts  == null ? 60 + ((i*7 + w*11) % 55) : P.recPts,
        hits: P.recHits == null ? 8 + ((i + w) % 8)        : P.recHits,
        mode: 'confidence', perfect: P.noPerfectFlag ? false : (i === 1 && w === 2) };
        /* P.stdWeek: {uid: {wk: {hits, perfect}}} overrides one stored week,
           to write down a record the scorer got wrong (v1.46.1). */
        const o = ((P.stdWeek || {})[m.uid] || {})[w];
        if (o) Object.assign(weeks[String(w)], o); });
      return { uid: m.uid, name: m.name, weeks,
        pts: Object.values(weeks).reduce((a,b)=>a+b.pts,0),
        hits: Object.values(weeks).reduce((a,b)=>a+b.hits,0),
        perfectWeeks: Object.values(weeks).filter(w=>w.perfect).length,
        weekWins: i === 0 ? 2 : (i === 1 ? 1 : 0),
        weekSeconds: i === 2 ? 2 : 0 };
    });
    // The collection also contains score_week.py's nameless "_weeks" doc.
    return [...rows, { uid: '_weeks', 3: { winners: [], pts: 0 } }]; },
  async getScoringMode(){ await call('getScoringMode'); return P.mode || 'confidence'; },
  async myPicks(wk){ await call('myPicks');
    if (P.noPicks) return {};
    const o = {}; GAMES.filter(g=>g.wk===wk).forEach((g,i) => {
      if (i < (P.myPickCount == null ? 16 : P.myPickCount))
        /* P.myPicksRight: weeks in which my every pick is the result (v1.46.1). */
        o[g.id] = (P.myPicksRight || []).includes(wk) && g.winner ? { winner: g.winner, weight: i + 1 }
        : P.promo
          ? { winner: (((i*2654435761 + wk*97) >>> 4) % 100 < 62 ? g.home : g.away),
              weight: unstakedGame(i) ? 0 : ((i*7+wk)%16)+1 }
          : { winner: i%2 ? g.home : g.away,
              weight: unstakedGame(i) ? 0 : i+1 };
    }); return o; },
  /* Rows carry uid AND name, exactly as firebase-init.js returns them.
     The stub used to omit uid, which started mattering the moment the app
     keyed players by uid instead of by display name: a stub answering in a
     shape the real data layer never produces makes the whole suite agree
     with itself about something untrue. */
  /* plan.promo — MARKETING SCREENSHOTS ONLY, and opt-in for a reason.

     The default generators alternate strictly by index, which is fine for
     tests (deterministic, easy to assert) and useless for a screenshot: it
     makes half the pool go 16/16 and the other half 0/16, which looks like
     a broken app rather than a real week. promo swaps in a hashed spread
     that produces plausible 7-to-12-correct rows and a believable spread of
     points. Nothing reads it unless a plan sets it, so every existing
     assertion still sees the old deterministic data. Used by the invite
     screenshots; see the note at the top of shots.mjs. */
  async getRevealed(wk){ await call('getRevealed');
    if (P.noRevealed) return [];
    const rows = []; GAMES.filter(g=>g.wk===wk).forEach((g,i) =>
      MEMBERS.forEach((m,mi) => { if (g.kickoff.toMillis() < Date.now() && !(P.sitOut || []).includes(m.uid))
        rows.push({ uid:m.uid, name:m.name, gameId:g.id,
                    winner: pickFor(g, i, mi, wk),
                    weight: revWeight(i, mi, wk) }); }));
    return rows; },
  /* P.tbTotals lets a case state the guesses exactly, by roster index.
     The default 44 + i*3 is deliberately all-distinct, which means it can
     never exercise the case that matters most here: two players on the
     SAME closest guess. Pass a short array to set the first few and leave
     the rest on the default. */
  /* P.noMyTb: every other player has a total in, you do not. v1.43.0 uses
     it for the "picks done, Monday night total still needed" bar. */
  async getTiebreaks(wk){ await call('getTiebreaks');
    return MEMBERS.filter((m,i) => !(P.noMyTb && i===0)).map((m,i0) => { const i = P.noMyTb ? i0+1 : i0; return ({ uid:m.uid, name:m.name,
      total: (P.tbTotals && P.tbTotals[i] != null) ? P.tbTotals[i] : 44 + i*3,
      mine: i===0 }); }); },
  async getArchive(){ await call('getArchive'); return P.archive || []; },
  async savePicks(wk, p){ await call('savePicks'); try{ window.__lastSave = JSON.parse(JSON.stringify(p||{})); }catch(e){} },
  async saveTiebreak(){ await call('saveTiebreak'); },
  /* THESE USED TO LOG AND NOTHING ELSE, which meant the entire live path
     — a score landing mid-Sunday, the Grid recolouring, players moving in
     the Standings — was untestable, and so it was untested. The real
     onSnapshot callbacks fire whenever Firestore pushes; these hand the
     callback out on window so a test can push on demand.

     __weekGames() returns copies of the stub's own season rows for the
     week on screen, so a test mutates a game to final and pushes it back
     exactly as watchWeek would deliver it. */
  watchWeek(wk, cb){
    log.push('watchWeek');
    window.__weekGames = () => GAMES.filter(g => g.wk === wk).map(g => ({ ...g }));
    window.__pushWeek  = (games) => cb(games || window.__weekGames(), wk);
  },
  /* THE BOUND IS MODELLED HERE NOW, and it has to be.

     This used to log a line and hand out __pushRevealed, and nothing
     else. The real watchRevealed bakes "revealAt <= now - CLOCK_SKEW_MS"
     into the query at SUBSCRIBE time, which is the whole
     reason index.html re-subscribes just past each kickoff. A stub that
     ignores the bound cannot tell a correct re-subscribe from one that
     lands too early — and that is exactly the bug that shipped: the
     refresh fired at kickoff+5s, built a bound 115 seconds SHORT of the
     kickoff, revealed nothing, and then scheduled itself for the next
     kickoff days away. Every test passed throughout.

     __revealBounds records each subscription's bound relative to nothing
     in particular; a test compares it against a kickoff. */
  watchRevealed(wk, cb){
    log.push('watchRevealed');
    /* P.noRevealed HAS TO MEAN IT HERE TOO. getRevealed honoured the
       flag and this did not, so a plan asking for a pool with no
       revealed picks got an empty first load and then a full set pushed
       in a moment later by the listener — which is worse than ignoring
       the flag outright, because the screen was briefly right. A test
       written against it (case 59, a finished week nobody scored in)
       saw four players on a perfect 136 and could not explain why. */
    /* A REAL LISTENER ALWAYS ANSWERS ONCE, EVEN WITH NOTHING IN IT.
       Firestore's first snapshot arrives whether or not any document
       matches. This stub only called back when there were rows, which
       never mattered until v1.45.0, where loadWeek takes the listener's
       first snapshot instead of reading the picks a second time: a silent
       stub made an empty week wait out the eight-second fallback. */
    if (P.noRevealed) { setTimeout(() => cb([], wk), 0); window.__pushRevealed = (r) => cb(r || [], wk); return; }
    /* THE MARGIN A QUERY USES, not the safe fallback. This read
       CLOCK_SKEW_MS, which is now only the widened value, so the stub
       revealed two minutes later than the real client does. */
    const bound = Date.now() - PSX.REVEAL_SKEW_MS;
    (window.__revealBounds ||= []).push(bound);
    const due = GAMES.filter(g => g.wk === wk && g.kickoff.toMillis() <= bound);
    const rows = [];
    /* pickFor, not its own copy of the split: a listener that disagreed
       with the first read pushed a different pool a moment later, which
       is exactly the class of bug P.noRevealed already hit here. */
    /* v1.77.0 P.sitOut: uids with no pick this week (the Grid fold). */
    const sit = new Set(P.sitOut || []);
    due.forEach((g,i) => MEMBERS.forEach((m,mi) => sit.has(m.uid) || rows.push({
      uid:m.uid, name:m.name, gameId:g.id,
      winner: pickFor(g, i, mi, wk),
      weight: revWeight(i, mi, wk) })));
    setTimeout(() => cb(rows, wk), 0);
    window.__pushRevealed = (r) => cb(r || rows, wk);
  },
  /* P.oldDataFile: model a phone running the NEW page against the OLD
     firebase-init.js, which has no setRivals at all. */
  ...(P.oldDataFile ? {} : { async setRivals(list){ await call('setRivals');
    window.__rivalWrites = (window.__rivalWrites || []).concat([list.slice()]);
    const me = MEMBERS.find(m => m.uid === 'u_' + (P.me || 0)); if (me) me.rivals = list.slice();
    return list; } }),
  /* v1.64.0 Edit profile. P.failName makes the save refuse. */
  async setMyName(name){ await call('setMyName');
    if (P.failName) throw new Error('That did not go through. Please try again.');
    const v = String(name || '').replace(/\\s+/g, ' ').trim(); if (!v || v.length > 20) throw new Error('Use 1 to 20 characters.');
    if (/shit/i.test(v)) throw new Error('Please choose a different name.');
    window.__nameWrites = (window.__nameWrites || []).concat([v]);
    const me = MEMBERS.find(m => m.uid === 'u_' + (P.me || 0)); if (me) me.name = v;
    return v; },   // v1.69.0 this league only: the sign-up name is left alone
  watchMembers(cb){
    log.push('watchMembers');
    window.__pushMembers = (m) => cb(m || NOW_MEMBERS());
  },
  watchAuth(cb){ log.push('watchAuth'); window.__authCb = cb;
    setTimeout(()=>cb(P.signedOut || window.__out ? null : { uid:'u_' + (P.me || 0) }), 0); },
  async signOut(){ log.push('signOut'); window.__out = true; }, async refreshPushToken(){},
  /* ALERTS HEALTH AND THE ONE-TAP REPAIR.

     alertsHealthy() used to return the bare boolean \`true\` here while the
     real one in firebase-init.js returns {ok:true} / {ok:false, reason}.
     Nothing caught it because nothing called it — the function was dead
     code in the app. The moment the Settings repair banner started reading
     it, this stub would have driven the banner from a shape the app has
     never seen, and the suite would have graded the wrong contract.

     Plan keys:
       alerts    the health object to report, e.g. {ok:false,reason:'permission'}
       pushError message enablePush() should throw instead of succeeding  */
  /* One definition, read by the app's reveal-refresh timer. P.skewMs lets
     a test shrink it so a kickoff can be waited out in seconds.

     CLOCK_SKEW_MS is now the SAFE margin, the one the real firebase-init
     falls back to when a device's clock turns out to be fast. It is no
     longer what a query asks for. */
  CLOCK_SKEW_MS: P.skewMs == null ? 120000 : P.skewMs,
  /* REVEAL_SKEW_MS IS WHAT A QUERY ACTUALLY USES, and the app reads this
     one to schedule its re-subscribe and to record the bound its
     listener was opened with. Modelling it here is not decoration: with
     the stub exporting only CLOCK_SKEW_MS the app would fall back to the
     safe margin under test while production used the fast one, and every
     reveal-timing case would be grading a build nobody runs. */
  REVEAL_SKEW_MS: P.revealSkewMs == null
    ? (P.skewMs == null ? 5000 : P.skewMs) : P.revealSkewMs,
  async alertsHealthy(){ log.push('alertsHealthy');
    return window.__alerts || P.alerts || { ok:true }; },
  async enablePush(){ await call('enablePush');
    if (P.pushError) throw new Error(P.pushError);
    window.__alerts = { ok:true };   // a real grant heals the next check
    return true; },
  /* THE USAGE ROW, RECORDED RATHER THAN SENT. Every call is kept on
     window.__usage so a test can assert the SHAPE as well as the
     timings — above all that no uid, name or email is anywhere in it,
     which is the promise made to the pool and the one thing here that
     cannot be allowed to drift. */
  async recordUsage(row){ log.push('recordUsage');
    (window.__usage ||= []).push(JSON.parse(JSON.stringify(row)));
    if (P.usageError) throw new Error(P.usageError); },
  getBoard(){ return []; }, watchBoard(){}, getShard(){ return null; },
  async getWeek(){ return []; }, async setScoringMode(){},

  /* registerSW KEEPS THE CALLBACK, because the banner at the top of the
     Picks tab is raised through it and a no-op stub made that banner
     untestable. The real swAnnounce() fires on registration when a
     worker is already parked from a previous visit, and again whenever
     a check finds one; both are mirrored here. */
  registerSW(cb){
    if (typeof cb === 'function') {
      window.__swCb = cb;
      if (P.sw === 'waiting') cb(() => { window.__swSkip = true; });
    }
  },

  /* ---- THE SERVICE WORKER, AS THE VERSION CARD SEES IT ----

     A real worker cannot be used here: sw.js is not served by this stub,
     and registering one inside the suite would have it caching and
     intercepting every request the tests make. So the three calls the
     card uses are stubbed, and a plan key drives which of its four
     states is reached.

       P.sw           'none'    no registration at all, so 'Not installed yet'
                      'current' registered and up to date          (default)
                      'waiting' an update is parked and ready
                      'offline' the check itself fails
       P.swVersion    the version string to report. The DEFAULT IS READ
                      OUT OF sw.js ON DISK by the server below, so a test
                      asserting what the card prints is asserting against
                      the real file rather than a number typed twice.

     swCheck() flips 'waiting' on once it has been found, exactly as a
     real registration does: reg.waiting stays set, so a second tap goes
     straight to activating rather than checking again. */
  async swVersion(){ await call('swVersion');
    return (P.sw === 'none') ? null : (P.swVersion || window.__swVersion || null); },
  async swCheck(){ await call('swCheck');
    if (P.sw === 'none' || P.sw === 'offline') return 'unknown';
    if (P.sw === 'waiting') {
      window.__swWaiting = true;
      /* Same as the real swCheck, which calls swAnnounce(): an update
         found from Settings has to surface on the Picks tab too. */
      if (window.__swCb) window.__swCb(() => { window.__swSkip = true; });
      return 'waiting';
    }
    return 'current'; },
  async swActivate(){ await call('swActivate');
    if (!window.__swWaiting) return false;
    /* A real activate ends in controllerchange and a reload. The stub
       stops at "yes, that happened": reloading the page mid-test would
       throw away the very assertions that are about to read it. */
    window.__swActivated = true; return true; },
};

/* ---- THE LEAGUE DESK, STOOD IN FOR (v1.48.0, slice 2c) -------------
   The Owner section and "Start a league" only ever talk to these eight
   PS.league* calls. This stand-in keeps a small league desk in the page
   and is AS STRICT AS worker/league.js about the things the screens
   lean on: a commissioner who runs a league cannot be removed, a league
   can only be handed to one of its own players or to the owner, a league
   name is 3 to 30 plain characters, three leagues each. A stand-in that
   said yes to everything would pass a screen that skips the hand over.

   plan.league: { owner, commissioner, uid, limit,
                  coms:  [{ uid, email }],
                  pools: [{ id, name, code, ownerUid, members: [{ uid, name }] }],
                  fail:  { leagueHandOver: 'not_a_player', ... } }
                  ownerEmail: the owner's own address, which the desk
                              refuses as a commissioner (v1.50.0)
   With no plan.league this person is a player: neither section.
   window.__league is the desk's state, so a test can read what was
   really changed, or change it under the screen's feet. */
const LD = window.__league = P.league ? JSON.parse(JSON.stringify(P.league)) : null;
const LD_ME = (LD && LD.uid) || 'u_000000000000000000000000';
/* The line a person reads comes from firebase-init.js (DESK_SAYS), which
   desk.calls.test.mjs grades. The one refusal a screen check reads word
   for word is given its real words here. */
const LD_SAYS = { is_owner: 'That is the owner account.', try_again: 'That did not go through. Please try again.',
  no_such_code: 'That code does not match a league.', league_full: 'This league is full. Ask your commissioner.',
  removed: 'You were removed from this league. Ask your commissioner to invite you back.',
  no_way_to_reach: 'Alerts are off on your phone and there is no email for you yet. Turn on alerts in Profile, then try again.' };
const ldNo = (code, data) => { throw Object.assign(new Error(LD_SAYS[code] || 'The desk said no: ' + code + '.'),
  { code: code, data: Object.assign({ error: code }, data || {}) }); };
const ldCall = async n => { await call(n);
  if (LD && LD.fail && LD.fail[n]) ldNo(LD.fail[n]); };
const ldOwned = uid => LD.pools.filter(p => p.ownerUid === uid);
const ldIsCom = uid => !!LD && (LD.coms || []).some(c => c.uid === uid);
const ldUid = /^u_[0-9a-f]{24}$/;
Object.assign(PSX, {
  async leagueMe(){ await ldCall('leagueMe');
    if (!LD) return { uid: LD_ME, owner: false, commissioner: false, leagueLimit: 3, maxPlayers: 40, leagues: [] };
    const com = !!LD.owner || !!LD.commissioner || ldIsCom(LD_ME);
    return { uid: LD_ME, owner: !!LD.owner, commissioner: com, leagueLimit: LD.limit || 3, maxPlayers: 40,
      leagues: ldOwned(LD_ME).map(p => ({ id: p.id, name: p.name, code: p.code,
        players: p.unknownSize ? null : p.members.length, member: p.members.some(m => m.uid === LD_ME) })) }; },
  async leagueCommissioners(){ await ldCall('leagueCommissioners');
    if (!LD || !LD.owner) ldNo('forbidden');
    return LD.coms.filter(c => !(LD.ownerEmail && c.email.split('.').join('') === String(LD.ownerEmail).toLowerCase().split('.').join('')))
      .map(c => { const mine = ldOwned(c.uid);
      return { uid: c.uid, email: c.email, leagues: mine.length,
        players: mine.reduce((n, p) => n + p.members.length, 0),
        leagueList: mine.map(p => ({ id: p.id, name: p.name, players: p.members.length }))
          .sort((a, b) => a.name.localeCompare(b.name)) }; })
      .sort((a, b) => a.email.localeCompare(b.email)); },
  async leagueMakeCommissioner(email){ log.push('leagueMakeCommissioner:' + email); await ldCall('leagueMakeCommissioner');
    if (!LD || !LD.owner) ldNo('forbidden');
    const e = String(email || '').trim().toLowerCase();
    if (!/^[^@\\s<>"']+@[^@\\s<>"']+\\.[a-z]{2,}$/.test(e)) ldNo('bad_email');
    /* v1.50.0: the owner is not a commissioner. As the Worker, matched
       the way sign-in matches a Gmail address (dots and +tags ignored). */
    const canon = x => { const at = x.lastIndexOf('@'); const d = x.slice(at + 1);
      return /^(gmail|googlemail)\\.com$/.test(d) ? x.slice(0, at).split('+')[0].replace(/\\./g, '') + '@gmail.com' : x; };
    if (LD.ownerEmail && canon(e) === canon(String(LD.ownerEmail).toLowerCase())) ldNo('is_owner');
    const same = LD.coms.find(c => canon(c.email) === canon(e));
    if (same && same.email !== e) same.email = e;
    const had = same;
    if (had) return { ok: true, uid: had.uid, email: e, already: true };
    const uid = 'u_' + (LD.coms.length + 1).toString(16).padStart(24, 'c');
    LD.coms.push({ uid: uid, email: e });
    return { ok: true, uid: uid, email: e, already: false }; },
  async leagueRemoveCommissioner(uid){ log.push('leagueRemoveCommissioner:' + uid); await ldCall('leagueRemoveCommissioner');
    if (!LD || !LD.owner) ldNo('forbidden');
    if (!ldUid.test(String(uid))) ldNo('bad_request');
    const still = ldOwned(uid);
    if (still.length) ldNo('has_leagues', { leagues: still.map(p => ({ id: p.id, name: p.name })) });
    LD.coms = LD.coms.filter(c => c.uid !== uid);
    return { ok: true }; },
  async leaguePlayers(pool){ log.push('leaguePlayers:' + pool); await ldCall('leaguePlayers');
    if (!LD) ldNo('forbidden');
    const p = LD.pools.find(x => x.id === pool);
    /* v1.49.0: the owner, or whoever runs THAT league. As the Worker. */
    if (!LD.owner && !(p && p.ownerUid === LD_ME)) ldNo('forbidden');
    if (!p) ldNo('no_such_league');
    return { pool: { id: p.id, name: p.name, ownerUid: p.ownerUid },
      players: p.members.filter(m => m.uid !== p.ownerUid).map(m => ({ uid: m.uid, name: m.name }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid)) }; },
  /* v1.54.0 who has picked, as worker/league.js answers it. plan.league
     .progress: { week, games, open, firstLockMin (minutes from now, or
     null), tbOpen, players: [{ uid, name, picked, openLeft, tb }] }.
     window.__league.progress can be changed under the screen's feet. */
  async leagueProgress(pool, wk){ log.push('leagueProgress:' + pool + ':' + wk); await ldCall('leagueProgress');
    if (!LD) ldNo('forbidden');
    const p = LD.pools.find(x => x.id === pool);
    if (!LD.owner && !(p && p.ownerUid === LD_ME)) ldNo('forbidden');
    if (!p) ldNo('no_such_league');
    const g = LD.progress || { games: 0, open: 0, players: [] };
    /* firstLockMin left out: the next kickoff in that week of the stand-in
       schedule, the way the Worker finds it. */
    let first = null;
    if (g.firstLockMin === undefined) {
      const ks = GAMES.filter(x => x.wk === wk).map(x => x.kickoff.toMillis()).filter(t => t > Date.now());
      first = ks.length ? Math.min(...ks) : null;
    } else if (g.firstLockMin !== null) first = Date.now() + g.firstLockMin * 60000;
    return { week: g.week != null ? g.week : wk, games: g.games, open: g.open,
      firstLock: first,
      tbOpen: !!g.tbOpen, players: JSON.parse(JSON.stringify(g.players || [])), nudge: LD.nudge || null }; },
  /* v1.56.0 nudge, as the desk answers: refused within the day, and only
     for whoever runs that league (or the owner). Unfinished = the same
     rule the ticket uses. */
  /* v1.71.0 Report: P.failReport makes the desk refuse with that code. */
  async leagueReport(r){ log.push('leagueReport:' + r.kind); await call('leagueReport');
    if (P.failReport) { const e = new Error(({ too_many: 'You have sent a lot of reports. Try again in an hour.', not_sent: 'That did not send. Please try again.' })[P.failReport] || 'No.'); e.code = P.failReport; throw e; }
    window.__reports = (window.__reports || []).concat([JSON.parse(JSON.stringify(r))]); return { ok: true }; },
  /* v1.72.0 Leave, delete. P.failLeave / P.failDelete refuse with that
     code; P.runsLeagues names leagues for runs_league. Calls land in
     window.__gone so a test can see exactly what was asked. */
  /* kept in sessionStorage too, because both flows end in a reload */
  async leagueLeave(pool){ log.push('leagueLeave:' + pool); await call('leagueLeave');
    goneLog({ leave: pool });
    if (P.failLeave) { const e = new Error(({ runs_it: 'You run this league. Hand it over first, then you can leave it.', not_member: 'You are not in that league any more.' })[P.failLeave] || 'That did not go through. Please try again.'); e.code = P.failLeave; throw e; }
    return { ok: true }; },
  /* v1.73.0 the emailed code. The code is P.code (default 123456);
     P.failDeleteCode refuses the send; P.codeThrottled says one was sent
     a moment ago. Five wrong codes and it is dead. */
  async leagueDeleteCode(){ log.push('leagueDeleteCode'); await call('leagueDeleteCode');
    goneLog({ code: true });
    if (P.failDeleteCode) { const n = P.runsLeagues || [];
      const e = new Error(({ runs_league: 'You run ' + (n.join(' and ') || 'a league') + '. Hand ' + (n.length > 1 ? 'them' : 'it') + ' over first, then come back here.',
        send_failed: 'The email did not send. Please try again.', is_owner: 'The owner account cannot be deleted from the app.' })[P.failDeleteCode] || 'That did not go through. Please try again.');
      e.code = P.failDeleteCode; throw e; }
    window.__codeWrong = 0;
    return { to: 'm\u2022\u2022\u2022@example.com', throttled: !!P.codeThrottled }; },
  async leagueDeleteAccount(code, pool){ log.push('leagueDeleteAccount:' + pool); await call('leagueDeleteAccount');
    goneLog({ del: code, pool });
    const fail = (c, m, data) => { const e = new Error(m); e.code = c; e.data = data || {}; throw e; };
    if (P.failDelete === 'runs_league') { const n = P.runsLeagues || []; fail('runs_league', 'You run ' + (n.join(' and ') || 'a league') + '. Hand ' + (n.length > 1 ? 'them' : 'it') + ' over first, then come back here.'); }
    if (P.failDelete) fail(P.failDelete, 'That did not go through. Please try again.');
    if ((window.__codeWrong || 0) >= 5) fail('code_dead', 'That code has expired or was used up. Send a new code.');
    if (String(code) !== String(P.code || '123456')) { window.__codeWrong = (window.__codeWrong || 0) + 1;
      const left = 5 - window.__codeWrong;
      if (left <= 0) fail('code_dead', 'That code has expired or was used up. Send a new code.');
      fail('wrong_code', 'That code is not right. ' + left + ' ' + (left === 1 ? 'try' : 'tries') + ' left.', { left }); }
    return { ok: true, left: 1 }; },
  async leagueNudge(pool, wk){ log.push('leagueNudge:' + pool + ':' + wk); await ldCall('leagueNudge');
    if (!LD) ldNo('forbidden');
    const p = LD.pools.find(x => x.id === pool);
    if (!LD.owner && !(p && p.ownerUid === LD_ME)) ldNo('forbidden');
    const now = Date.now();
    if (LD.nudge && now < LD.nudge.next) { const e = new Error('You already nudged today. You can nudge again tomorrow.'); e.code = 'too_soon'; e.data = { next: LD.nudge.next }; throw e; }
    const g = LD.progress || { players: [] };
    const n = (g.players || []).filter(x => !(x.picked > 0 && x.openLeft === 0 && !(g.tbOpen && !x.tb))).length;
    LD.nudge = { at: now, wk, n, next: now + 20 * 3600e3 };
    return { ok: true, at: now, n }; },
  /* v1.86.0 Send this to me first: nothing is held, nothing counted here. */
  async leagueNudgeTest(pool, wk){ log.push('leagueNudgeTest:' + pool + ':' + wk); await ldCall('leagueNudgeTest');
    if (!LD) ldNo('forbidden');
    const p = LD.pools.find(x => x.id === pool);
    if (!LD.owner && !(p && p.ownerUid === LD_ME)) ldNo('forbidden');
    return LD.testReply || { ok: true, by: 'push', pushed: 1, devices: 1 }; },
  async leagueNote(pool){ log.push('leagueNote:' + pool); await call('leagueNote'); return P.note || null; },
  async leagueHealth(){ log.push('leagueHealth'); await ldCall('leagueHealth');
    if (!LD || !LD.owner) ldNo('forbidden');
    return { checkedAt: Date.now(), issues: (P.health || []) }; },
  /* v1.77.0 races. P.pool carries public/races/customRaces; this keeps
     the desk's rules (halves, 1-18, 3 at most, public fixed). */
  /* v1.82.0 my picture: plan.photoFail, plan.photoSlowMs */
  async leaguePhoto(photo){ log.push('leaguePhoto:' + (photo == null ? 'none' : String(photo).slice(0, 30))); await call('leaguePhoto');
    if (P.photoSlowMs) await new Promise(r => setTimeout(r, P.photoSlowMs));
    if (P.photoFail) { const e = new Error(P.photoFail); e.code = 'x'; throw e; }
    window.__photo = photo == null ? null : String(photo); window.__acct = window.__photo;
    return { photo: window.__photo, leagues: 1 }; },
  /* v1.83.0 just the glass color: recolors plan.acctPhoto (what the desk keeps) */
  async leagueGlass(glass){ log.push('leagueGlass:' + glass); await call('leagueGlass');
    if (P.photoSlowMs) await new Promise(r => setTimeout(r, P.photoSlowMs));
    if (P.photoFail) { const e = new Error(P.photoFail); e.code = 'x'; throw e; }
    const cur = window.__acct !== undefined ? window.__acct : (P.acctPhoto || null), pic = cur && cur.startsWith('k|') ? cur.slice(2) : (cur || '');
    window.__acct = glass === 'black' ? 'k|' + pic : (pic || null);
    return { photo: window.__acct, leagues: 1 }; },
  /* v1.85.0 remove a player, with undo: plan.removed [{uid,name,at,left}], plan.rmFail/rmCode, plan.rsFail/rsCode/rsAllowOk, plan.rmListFail (until window.__rmListOk), plan.rmSlowMs */
  async leagueRemove(pool, uid){ log.push('leagueRemove:' + pool + ':' + uid); await call('leagueRemove');
    if (P.rmSlowMs) await new Promise(r => setTimeout(r, P.rmSlowMs));
    if (P.rmFail) { const e = new Error(P.rmFail); e.code = P.rmCode || 'x'; throw e; }
    const m = MEMBERS.find(x => x.uid === uid); window.__rmList = (window.__rmList || (P.removed || []).slice());
    window.__rmList.unshift({ uid, name: m ? m.name : 'Player', at: new Date().toISOString(), left: 30 });
    return { uid, name: m ? m.name : '', days: 30 }; },
  async leagueRestore(pool, uid, mode){ log.push('leagueRestore:' + pool + ':' + uid + (mode ? ':' + mode : '')); await call('leagueRestore');
    if (P.rsFail && !(mode === 'allow' && P.rsAllowOk)) { const e = new Error(P.rsFail); e.code = P.rsCode || 'x'; throw e; }
    window.__rmList = (window.__rmList || (P.removed || []).slice()).filter(x => x.uid !== uid);
    return { uid, name: '', already: false, allowed: mode === 'allow' }; },
  async leagueRemoved(pool){ log.push('leagueRemoved:' + pool); await call('leagueRemoved');
    if (P.rmListFail && !window.__rmListOk) { const e = new Error('We could not reach the server.'); e.code = 'unreachable'; throw e; }
    return (window.__rmList || (P.removed || [])).slice(); },
  /* v1.85.0 the note to the league: plan.pool.notice {text, at (ISO or ms)};
     plan.ntFail (message), plan.ntSlowMs. Keeps the desk's checks. */
  async leagueNotice(pool, text){ log.push('leagueNotice:' + pool + ':' + String(text)); await call('leagueNotice');
    if (P.ntSlowMs) await new Promise(r => setTimeout(r, P.ntSlowMs));
    if (P.ntFail) { const e = new Error(P.ntFail); e.code = 'x'; throw e; }
    const t = String(text || '').replace(/\\s+/g, ' ').trim();
    if ([...t].length > 140) { const e = new Error('Keep it to 140 characters.'); e.code = 'too_long'; throw e; }
    if (/\\bdamn\\b/i.test(t)) { const e = new Error('Please reword that. Some of it cannot be posted.'); e.code = 'bad_words'; throw e; }
    const p = P.pool || (P.pool = {});
    const n = t ? { text: t, at: Date.now() } : null;
    if (n) p.notice = { text: n.text, at: new Date(n.at).toISOString() }; else delete p.notice;
    return n; },
  /* v1.81.0 a new join code: plan.newCode { code, error, slowMs } */
  async leagueNewCode(pool){ log.push('leagueNewCode:' + pool); await call('leagueNewCode');
    const N = P.newCode || {};
    if (N.slowMs) await new Promise(r => setTimeout(r, N.slowMs));
    if (N.error) { const e = new Error(N.error); e.code = 'x'; throw e; }
    const code = N.code || 'NEW789';
    const p = P.pool || (P.pool = {}); p.joinCode = code;
    return { pool: String(pool), code }; },
  async leagueRaces(pool, ch){ log.push('leagueRaces:' + pool + ':' + JSON.stringify(ch || {})); await call('leagueRaces');
    const p = P.pool || (P.pool = {});
    if (window.__raceFail) { const e = new Error(window.__raceFail); e.code = 'x'; throw e; }
    if (p.public === true) { const e = new Error('Public pools always have both halves.'); e.code = 'public_fixed'; throw e; }
    const ok = r => r && Number.isInteger(r.from) && Number.isInteger(r.to) && r.from >= 1 && r.to <= 18 && r.from <= r.to;
    const half = r => (r.from === 1 && r.to === 9) || (r.from === 10 && r.to === 18);
    let c = (p.customRaces || []).map(r => ({ from: r.from, to: r.to }));
    const no = (code, m) => { const e = new Error(m); e.code = code; throw e; };
    if (ch.add) { const x = ch.add; if (!ok(x)) no('bad_race', 'bad');
      if (x.from === 1 && x.to === 18) no('is_season', 'season');
      if (half(x) && (p.races === true || ch.on === true)) no('race_exists', 'That race is already there.');
      if (c.some(o => o.from === x.from && o.to === x.to)) no('race_exists', 'That race is already there.');
      if (c.length >= 3) no('race_limit', 'A league can have 3 custom races.');
      c.push({ from: x.from, to: x.to }); }
    if (ch.remove) c = c.filter(o => !(o.from === ch.remove.from && o.to === ch.remove.to));
    const races = typeof ch.on === 'boolean' ? ch.on : p.races === true;
    if (races) c = c.filter(o => !half(o));
    p.races = races; p.customRaces = c;
    return { ok: true, races, customRaces: c.slice() }; },
  async leagueHandOver(pool, toUid){ log.push('leagueHandOver:' + pool + ':' + toUid); await ldCall('leagueHandOver');
    if (!LD) ldNo('forbidden');
    const p = LD.pools.find(x => x.id === pool);
    if (!LD.owner && !(p && p.ownerUid === LD_ME)) ldNo('forbidden');
    if (!ldUid.test(String(toUid))) ldNo('bad_request');
    if (!p) ldNo('no_such_league');
    if (p.ownerUid === toUid) return { ok: true, pool: pool, toUid: toUid, already: true };
    if (!(LD.owner && toUid === LD_ME) && !p.members.some(m => m.uid === toUid)) ldNo('not_a_player');
    p.prevOwnerUid = p.ownerUid; p.handedBy = LD_ME; p.ownerUid = toUid;
    return { ok: true, pool: pool, toUid: toUid, already: false }; },
  async leagueCreate(name){ log.push('leagueCreate:' + name); await ldCall('leagueCreate');
    /* v1.78.0 anyone may start a league: someone the desk knows nothing
       else about gets one too. */
    if (!LD) { const n = String(name || '').trim();
      if (!/^[A-Za-z0-9' ]{3,30}$/.test(n)) ldNo('bad_name');
      return { ok: true, poolId: 'p_new1', code: 'NEW231', name: n }; }
    const n = String(name || '').trim().replace(/\\s+/g, ' ');
    if (!/^[A-Za-z0-9' ]{3,30}$/.test(n)) ldNo('bad_name');
    const mine = ldOwned(LD_ME);
    if (mine.length >= (LD.limit || 3)) ldNo('league_limit');
    if (mine.some(p => p.name.toLowerCase() === n.toLowerCase())) ldNo('name_taken');
    const k = LD.pools.length + 1;
    const made = { id: 'p_new' + k, name: n, code: 'NEW23' + k, ownerUid: LD_ME, members: [{ uid: LD_ME, name: 'Player 1' }] };
    LD.pools.push(made);
    return { ok: true, poolId: made.id, code: made.code, name: n }; },
  /* v1.59.0 plan.mine: { leagues: [{ id, name, players, runs }], more,
       codes: { CODE: { poolId, name, players, already } | { error } },
       slowMs, fail: 'try_again' }. The real desk checks each league
       against its membership record; the stand-in returns what it is told. */
  async leagueMine(){ await call('leagueMine');
    /* v1.78.0 with no plan.mine: a new user's desk cannot be reached (the
       old default pool, as before), anyone else plays in the test pool. */
    if (!P.mine) {
      if (P.multi && LD) return { leagues: LD.pools.filter(p => (p.members || []).some(m => m.uid === LD_ME)).map(p => ({ id: p.id, name: p.name, players: (p.members || []).length, runs: p.ownerUid === LD_ME })), more: false };
      return { leagues: [{ id: 'p_test', name: (P.pool && P.pool.name) || "Weekly NFL Pick'em", players: P.playerCount || null, runs: false }], more: false }; }
    const M = P.mine || {};
    if (M.slowMs) await new Promise(r => setTimeout(r, M.slowMs));
    if (M.againSlowMs && window.__mineAsked) await new Promise(r => setTimeout(r, M.againSlowMs));
    if (M.fail) ldNo(M.fail);
    /* v1.75.1 M.failAgain: the first ask answers, every later one fails. */
    if (M.failAgain && window.__mineAsked >= 1) ldNo('try_again');
    window.__mineAsked = (window.__mineAsked || 0) + 1;
    /* v1.75.1 M.leaguesAfter: what the desk says on every ask after the first
       (a league someone was removed from in between). */
    const L = window.__mineAsked > 1 && M.leaguesAfter ? M.leaguesAfter : M.leagues;
    return { leagues: JSON.parse(JSON.stringify(L || [])), more: !!M.more }; },
  /* v1.75.1 plan.copy: { other: { poolId: { picks: {gameId: {winner, weight}}, tb } },
       failRead: [poolId], failWrite: [poolId], failTb: [poolId], slowMs }.
     copyPlan is a copy of firebase-init.js's, kept identical; copy.data.test.mjs
     grades the real one against the real data layer. Every copy is recorded
     in window.__copies so a test can see exactly what was written where. */
  async leagueWeekMine(pid, wk){ log.push('leagueWeekMine:' + pid); await call('leagueWeekMine');
    const C = P.copy || {};
    if (C.slowMs) await new Promise(r => setTimeout(r, C.slowMs));
    if ((C.failRead || []).includes(pid)) throw new Error('stub failure: leagueWeekMine');
    window.__copyOther ||= JSON.parse(JSON.stringify(C.other || {}));
    const o = window.__copyOther[pid] || { picks: {}, tb: null };
    return { picks: JSON.parse(JSON.stringify(o.picks || {})), tb: o.tb ?? null }; },
  copyPlan(mine, there, games, mode, now = Date.now()) {
    const fill = mode !== 'replace';
    const open = g => g && now < g.kick;
    const byId = Object.fromEntries((games || []).map(g => [g.id, g]));
    const writes = {}, keep = {};
    Object.entries(there.picks || {}).forEach(([id, p]) => { keep[id] = p; });
    let same = 0, change = 0, add = 0;
    for (const [id, p] of Object.entries(mine.picks || {})) {
      const g = byId[id];
      if (!p || p.winner == null || !open(g)) continue;
      const had = there.picks && there.picks[id];
      if (had && fill) continue;
      if (had && had.winner === p.winner && (had.weight ?? null) === (p.weight ?? null)) { same++; continue; }
      writes[id] = { winner: p.winner, weight: p.weight ?? null };
      delete keep[id];
      if (had) change++; else add++;
    }
    const held = new Set(Object.entries(keep).map(([, p]) => p && p.weight).filter(w => Number.isInteger(w)));
    let unranked = 0;
    for (const id of Object.keys(writes)) {
      const w = writes[id].weight;
      if (!Number.isInteger(w)) continue;
      if (held.has(w)) { writes[id].weight = null; unranked++; }
      else held.add(w);
    }
    return { writes, keep, same, change, add, unranked, fill };
  },
  async copyPicksTo(pid, wk, mine, games, tbGame, mode){ log.push('copyPicksTo:' + pid + ':' + mode); await call('copyPicksTo');
    const C = P.copy || {};
    if (C.slowMs) await new Promise(r => setTimeout(r, C.slowMs));
    if (pid === window.PS.poolId) throw new Error('That is the league you are in.');
    const there = await this.leagueWeekMine(pid, wk);
    const plan = this.copyPlan(mine, there, games, mode);
    const failW = (C.failWrite || []).includes(pid);
    const o = window.__copyOther[pid] ||= { picks: {}, tb: null };
    let tb = 'none';
    const tbOpen = tbGame && Date.now() < tbGame.kick;
    if (mine.tb != null && tbGame && !tbOpen) tb = 'locked';
    else if (mine.tb != null && tbOpen && (mode === 'replace' || there.tb == null)) {
      if (there.tb === Number(mine.tb)) tb = 'same';
      else if ((C.failTb || []).includes(pid)) tb = 'failed';
      else { tb = 'copied'; o.tb = Number(mine.tb); }
    } else if (mine.tb != null && there.tb != null) tb = 'kept';
    if (!failW) Object.entries(plan.writes).forEach(([id, p]) => { o.picks[id] = { ...p }; });
    (window.__copies ||= []).push({ pid, wk, mode, writes: failW ? {} : plan.writes, tb });
    const ids = Object.keys(o.picks);
    return { copied: failW ? 0 : Object.keys(plan.writes).length, failed: failW ? Object.keys(plan.writes).length : 0,
      unranked: plan.unranked, same: plan.same, picked: ids.length, ids, tb,
      tbIn: tb === 'copied' || (there.tb != null && tb !== 'failed'), mode: plan.fill ? 'fill' : 'replace' }; },
  /* v1.78.0 plan.pub: { poolId, name, players, seats, startWeek, already }
     or { error }, slowMs. As the real desk, the pool joins this person's list. */
  async leaguePublic(){ await call('leaguePublic');
    const B = P.pub || { poolId: 'p_pub1', name: 'Flea Flicker', players: 31, seats: 40, startWeek: 1 };
    if (B.slowMs) await new Promise(r => setTimeout(r, B.slowMs));
    if (B.error) ldNo(B.error);
    window.__pubJoined = (window.__pubJoined || 0) + 1;
    const M = P.mine; if (M && M.leagues && !M.leagues.some(l => l.id === B.poolId)) M.leagues.push({ id: B.poolId, name: B.name, players: B.players, runs: false, public: true });
    return { poolId: B.poolId, name: B.name, players: B.players == null ? null : B.players, seats: B.seats || 40, startWeek: B.startWeek || 1, already: !!B.already }; },
  async leagueJoinCode(code){ log.push('leagueJoinCode:' + code); await call('leagueJoinCode');
    const M = P.mine || {};
    if (M.joinSlowMs) await new Promise(r => setTimeout(r, M.joinSlowMs));
    const c = String(code || '').replace(/[\s-]/g, '').toUpperCase();
    const hit = (M.codes || {})[c];
    if (!hit) ldNo('no_such_code');
    if (hit.error) ldNo(hit.error);
    if (arguments[1] !== undefined) log.push('joinName:' + arguments[1]);
    /* hit.taken: one name, or several (a second try can be taken too). */
    const tk = [].concat(hit.taken || []), hitName = arguments[1] === undefined ? tk[0] : tk.find(n => nmKey(n) === nmKey(arguments[1]));
    if (hitName) ldNo('player_name_taken', { league: hit.name || '', taken: hitName });
    /* As the real desk: the join is now in this person's index. */
    if (M.leagues && !M.leagues.some(l => l.id === hit.poolId)) M.leagues.push({ id: hit.poolId, name: hit.name || '', players: hit.players == null ? null : hit.players, runs: false });
    return { poolId: hit.poolId, name: hit.name || '', players: hit.players == null ? null : hit.players, already: !!hit.already,
      seat: hit.seat == null ? null : hit.seat, by: hit.by || '', seats: hit.seats || null }; },
  /* The real one stores the league on this phone. The stand-in notes it
     where a reload cannot wipe it, because the screen reloads next. */
  leagueOpen(id){ log.push('leagueOpen:' + id);
    if (!id || typeof id !== 'string') return false;
    if (P.openFails && id !== this.poolId) throw new Error('quota');
    try { sessionStorage.setItem('__opened', id); } catch (e) {}
    if (P.multi || P.follow) { try { localStorage.setItem('ps_pool', id); } catch (e) {} this.poolId = id; }
    return true; },
});
/* v1.78.0 a brand new user in the older suites signs in the old way: an
   app with no league desk to ask (obWhere answers 'default'). */
if (P.newUser && !P.mine) delete PSX.leagueMine;
/* v1.86.6 P.joinWasNew: the membership was made on this visit (a brand new player). */
if (P.joinWasNew != null) PSX.joinWasNew = P.joinWasNew;
`;

const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (c, b, t='application/json') => {
    res.writeHead(c, { 'Content-Type': t, 'Cache-Control': 'no-store' });
    res.end(typeof b === 'string' ? b : JSON.stringify(b));
  };
  if (u.pathname === '/__plan') {
    let b = ''; for await (const c of req) b += c;
    plan = JSON.parse(b || '{}'); return send(200, { ok: true });
  }
  if (u.pathname.startsWith('/api/')) {
    /* v1.84.0 plan.sessionCut: the account was deleted on another phone */
    if (u.pathname === '/api/session') return plan.sessionCut ? send(401, { error: 'signed_out' }) : send(200, { token: 't', uid: 'u_0' });
    return send(200, { ok: true });
  }
  if (u.pathname === '/firebase-init.js') {
    /* THE VERSION COMES OUT OF sw.js, not out of this file. A stub that
       reported a version of its own invention would let the card's test
       pass while the app printed something else entirely. */
    let swver = null;
    try {
      swver = (fs.readFileSync(new URL('../../sw.js', import.meta.url).pathname, 'utf8')
        .match(/const VERSION = '([^']+)'/) || [])[1] || null;
    } catch (_) {}
    /* v1.85.0 plan.leaguesOpen: true (the default here, so every suite
       sees Start a league, public pools and joining), false, or 'default'
       to leave the page's own setting alone (what live ships). */
    const lo = plan.leaguesOpen === 'default' ? '' : `window.__LEAGUES_OPEN__=${plan.leaguesOpen === false ? 'false' : 'true'};\n`;
    return send(200, `window.__plan=${JSON.stringify(plan)};\n` + lo
      + `window.__swVersion=${JSON.stringify(swver)};\n${STUB}`, 'text/javascript');
  }
  if (u.pathname === '/' || u.pathname === '/index.html')
    return send(200, fs.readFileSync(APP, 'utf8'), 'text/html');
  /* v1.70.0 the privacy page and its words, served as they are. LEGAL_FILE
     lets a suite serve a broken copy of legal.js. */
  if (u.pathname === '/legal.js')
    return send(200, fs.readFileSync(process.env.LEGAL_FILE || new URL('../../legal.js', import.meta.url).pathname, 'utf8'), 'text/javascript');
  if (u.pathname === '/privacy.html')
    return send(200, fs.readFileSync(process.env.PRIVACY_FILE || new URL('../../privacy.html', import.meta.url).pathname, 'utf8'), 'text/html');
  send(404, 'nope', 'text/plain');
});
srv.listen(+(process.env.PORT||8098), () => console.log('ready'));
