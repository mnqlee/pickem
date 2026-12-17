/* THE TRUE READ COUNT: the real index.html AND the real firebase-init.js,
   with only Google's Firebase libraries swapped for an in-memory fake that
   counts documents the way Firestore bills them.

   reads-audit.mjs counts what the app ASKS for, through the test stub. It
   cannot see what the data layer does underneath, and that is where the
   hidden cost was: getRevealed, watchRevealed and getTiebreaks each re-read
   the whole roster to look up names. This one sees everything, because the
   code being measured is the code that ships.

   Billing rules modelled (Firestore pricing): one read per document a query
   or listener returns, a minimum of one read for a query that returns
   nothing, one read per getDoc whether or not the document exists, and a
   listener's first snapshot billed like a query. Writes are not counted.

     node scripts/test/reads-true.mjs            27 players, week 9 live
     PLAYERS=50 node scripts/test/reads-true.mjs
     JSON=1 ...                                   machine-readable total

   Self-contained: serves the page itself, needs no app-serve.mjs. */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASE = 'http://reads.test';
const H = 3600e3, D = 864e5;

/* ---------- the world: a 2026 season, week 9 live ---------- */
/* schedule: 'fresh' writes seasons/2026/meta/schedule the way
   scripts/schedule_doc.py does; 'stale' writes it as of before the live
   games kicked off (what worker/live.js leaves until the next scoring run);
   'none' leaves it out (a pool whose scripts have not run since v1.45.2). */
/* reveals: 'fresh' writes pools/P1/reveals/{wk} for weeks 1-9 the way
   scripts/reveal_doc.py does (through = 90 s ago); 'stale' leaves week 9's
   as of before the 1pm slate kicked off, so those picks must come live;
   'none' leaves them out; 'broken' writes a count that disagrees. */
/* standingsDoc: 'fresh' writes pools/P1/snapshots/standings the way
   scripts/standings_doc.py does (v1.60.0); 'none' leaves it out; 'broken'
   writes a count that disagrees with its rows, which must never be used. */
/* rosterDoc: 'fresh' writes pools/P1/snapshots/roster the way
   scripts/roster_doc.py does (v1.60.0); 'none' leaves it out; 'broken'
   writes a count that disagrees; 'stale' leaves the reader (u_0) out. */
/* v1.76.0 opt:
     liveDoc   'fresh' writes seasons/2026/live/{wk} the way worker/live.js
               and score_week.py do (every game with a score); 'none' leaves
               them out (a Worker not yet updated); 'stale' leaves week 9's
               live games at an older score and a 4pm game it has never seen;
               'broken' writes week 9's for the wrong week.
     archive   the league record's archive field: 'none' (default), 'public',
               'owner', or 'absent' (a league from before v1.76.0).
     revealsX  'fresh' (default) adds held: 0 and the tiebreakers to each
               reveals document; 'old' leaves both out, as before v1.76.0;
               'held' says one pick was held back; 'badtb' miscounts tbs.
     restored  ms: the league record's restoredAt.
     owner     the league's ownerUid (the reader is u_0). */
export function world(players = 27, now = Date.now(), schedule = 'fresh', reveals = 'fresh', standingsDoc = 'fresh', rosterDoc = 'fresh', opt = {}) {
  const { liveDoc = 'fresh', archive = 'none', revealsX = 'fresh', restored = null, owner = 'u_0' } = opt;
  const sizes = [16, 16, 16, 16, 15, 14, 14, 14, 15, 14, 13, 16, 14, 15, 16, 16, 16, 16];
  const teams = ['BUF','MIA','NE','NYJ','BAL','CIN','CLE','PIT','HOU','IND','JAX','TEN','DEN','KC','LV','LAC',
                 'DAL','NYG','PHI','WSH','CHI','DET','GB','MIN','ATL','CAR','NO','TB','ARI','LAR','SF','SEA'];
  // Week 9's Sunday 1pm ET slate kicked off 40 minutes ago.
  const sun9 = now - 40 * 60e3;
  const docs = {};
  const put = (p, v) => { docs[p] = v; };
  const uids = Array.from({ length: players }, (_, i) => 'u_' + i);
  put('pools/P1', { name: "Weekly NFL Pick'em", season: '2026', ownerUid: owner, joinCode: 'ABC123',
    ...(archive !== 'absent' ? { archive } : {}), ...(restored ? { restoredAt: { __ts: restored } } : {}) });
  put('joinCodes/ABC123', { poolId: 'P1' });
  uids.forEach((u, i) => put(`pools/P1/members/${u}`, { name: i ? `Player ${i}` : 'Lee', photo: null, joinedAt: { __ts: now - 60 * D } }));
  const games = [];
  sizes.forEach((n, w) => {
    const wk = w + 1, sun = sun9 + (wk - 9) * 7 * D;
    for (let k = 0; k < n; k++) {
      const kick = k === 0 ? sun - 2.5 * D : k === n - 1 ? sun + 1.3 * D : k === n - 2 ? sun + 0.3 * D : sun + (k % 3) * 3 * H;
      const away = teams[(k * 2 + wk) % 32], home = teams[(k * 2 + 1 + wk) % 32];
      const id = `2026_W${wk}_${away}_${home}`;
      const done = kick + 3.5 * H < now, live = !done && kick <= now;
      const g = { wk, away, home, kickoff: { __ts: kick }, network: 'CBS', spread: `${home} -3`,
        status: done ? 'final' : live ? 'live' : 'scheduled' };
      if (done || live) { g.awayScore = 17 + (k % 5); g.homeScore = 20 + (k % 7); }
      if (done) g.winner = g.homeScore > g.awayScore ? home : away;
      put(`seasons/2026/games/${id}`, g); games.push({ id, ...g, kick });
    }
  });
  if (schedule !== 'none') {
    const rows = games.map(({ kick, ...g }) => {
      const r = { ...g };
      if (schedule === 'stale' && g.wk === 9 && g.status !== 'final') { r.status = 'scheduled'; delete r.awayScore; delete r.homeScore; }
      if (schedule === 'stale' && g.wk === 8) { r.status = 'scheduled'; delete r.awayScore; delete r.homeScore; delete r.winner; }
      return r;
    }).sort((a, b) => (a.wk - b.wk) || (a.kickoff.__ts - b.kickoff.__ts));
    /* 'broken': a document whose count disagrees with its list, which
       must never be trusted. */
    put('seasons/2026/meta/schedule', { games: rows, count: schedule === 'broken' ? rows.length + 5 : rows.length, builtAt: { __ts: now } });
  }
  if (liveDoc !== 'none') {
    for (let wk = 1; wk <= 9; wk++) {
      const gs = {};
      games.filter(g => g.wk === wk && g.status !== 'scheduled').forEach(g => {
        const o = { status: g.status, awayScore: g.awayScore, homeScore: g.homeScore };
        if (g.status === 'final') o.winner = g.winner;
        if (liveDoc === 'stale' && wk === 9 && g.status === 'live') { o.awayScore = 0; o.homeScore = 0; }
        if (liveDoc === 'broken' && wk === 9) { o.awayScore = 99; o.homeScore = 99; }
        gs[g.id] = o;
      });
      put(`seasons/2026/live/${wk}`, { wk: liveDoc === 'broken' && wk === 9 ? 8 : wk, games: gs, updatedAt: { __ts: now } });
    }
  }
  for (const u of uids) {
    for (let wk = 1; wk <= 9; wk++) {
      const gs = games.filter(g => g.wk === wk);
      gs.forEach((g, k) => put(`pools/P1/picks/${u}_${g.id}`, { uid: u, gameId: g.id, wk,
        winner: (k + +u.slice(2)) % 2 ? g.home : g.away, weight: ((k + +u.slice(2)) % gs.length) + 1,
        revealAt: { __ts: g.kick }, updatedAt: { __ts: now - D } }));
      const last = gs[gs.length - 1];
      put(`pools/P1/tiebreaks/${u}_${wk}`, { uid: u, wk, gameId: last.id, total: 40 + (+u.slice(2) % 20), revealAt: { __ts: last.kick } });
    }
    const weeks = {}; for (let wk = 1; wk <= 8; wk++) weeks[wk] = { pts: 60 + (+u.slice(2) * 7 + wk) % 50, correct: 8 };
    put(`pools/P1/standings/${u}`, { pts: Object.values(weeks).reduce((s, w) => s + w.pts, 0), weeks });
  }
  if (rosterDoc !== 'none') {
    const ms = {};
    for (const [k, v] of Object.entries(docs)) if (k.startsWith('pools/P1/members/')) ms[k.slice('pools/P1/members/'.length)] = v;
    if (rosterDoc === 'stale') delete ms.u_0;
    put('pools/P1/snapshots/roster', { v: 1, members: ms, count: Object.keys(ms).length + (rosterDoc === 'broken' ? 1 : 0), builtAt: { __ts: now } });
  }
  if (standingsDoc !== 'none') {
    const rows = {};
    for (const [k, v] of Object.entries(docs)) if (k.startsWith('pools/P1/standings/')) rows[k.slice('pools/P1/standings/'.length)] = v;
    put('pools/P1/snapshots/standings', { v: 1, rows, count: Object.keys(rows).length + (standingsDoc === 'broken' ? 2 : 0), builtAt: { __ts: now } });
  }
  /* 'clash' and 'clash-none': the overlap the merge exists for. Player 2
     cleared a 1pm pick and Player 1 changed one (only possible in real life
     around a moved kickoff), while week 9's document, dated before 1pm,
     still lists the old versions. The live part must win. 'clash-none' is
     the same picks with no document, read the old way, to compare against. */
  const clash = reveals === 'clash' || reveals === 'clash-none';
  let g1 = null;
  if (clash) {
    g1 = games.find(g => g.wk === 9 && g.status === 'live');
    docs[`pools/P1/picks/u_2_${g1.id}`] = { ...docs[`pools/P1/picks/u_2_${g1.id}`], winner: null, weight: null };
    docs[`pools/P1/picks/u_1_${g1.id}`] = { ...docs[`pools/P1/picks/u_1_${g1.id}`], winner: g1.home === docs[`pools/P1/picks/u_1_${g1.id}`].winner ? g1.away : g1.home };
  }
  if (reveals !== 'none' && reveals !== 'clash-none') {
    for (let wk = 1; wk <= 9; wk++) {
      const through = (reveals === 'stale' || reveals === 'clash') && wk === 9 ? sun9 - H : now - 90e3;
      const picks = {}; let count = 0;
      for (const [k, v] of Object.entries(docs)) {
        if (!k.startsWith('pools/P1/picks/') || v.wk !== wk || v.winner == null || v.revealAt.__ts > through) continue;
        (picks[v.uid] ||= {})[v.gameId] = [v.winner, v.weight]; count++;
      }
      if (clash && wk === 9) {
        (picks.u_1 ||= {})[g1.id] = [docs[`pools/P1/picks/u_1_${g1.id}`].winner === g1.home ? g1.away : g1.home, docs[`pools/P1/picks/u_1_${g1.id}`].weight];
        (picks.u_2 ||= {})[g1.id] = [g1.home, 5];
        count = Object.values(picks).reduce((n, gs) => n + Object.keys(gs).length, 0);
      }
      const extra = {};
      if (revealsX !== 'old') {
        const tbs = {};
        for (const [k, v] of Object.entries(docs))
          if (k.startsWith('pools/P1/tiebreaks/') && v.wk === wk && v.revealAt.__ts <= through) tbs[v.uid] = [revealsX === 'badtb' ? 99 : v.total, v.gameId];
        Object.assign(extra, { held: revealsX === 'held' ? 1 : 0, tbs, tbCount: Object.keys(tbs).length + (revealsX === 'badtb' ? 1 : 0) });
      }
      put(`pools/P1/reveals/${wk}`, { wk, through: { __ts: through }, picks, count: reveals === 'broken' ? count + 3 : count, builtAt: { __ts: now }, ...extra });
    }
  }
  return docs;
}

/* ---------- the fake Firebase, served in place of gstatic ---------- */
const FAKE_APP = `export const initializeApp = c => ({ options: c });`;
const FAKE_AUTH = `
const U = { uid: 'u_0', email: 'lee@test.invalid', displayName: 'Lee', photoURL: null };
/* Signed in from the start (Firebase restored the user from its own
   storage) unless the test says this device has no saved sign-in. Like
   the real SDK, listeners hear about a sign-in only when the uid changes. */
const auth = { currentUser: window.__persisted === false ? null : U };
const subs = [];
export const getAuth = () => auth;
export class GoogleAuthProvider {}
export const signInWithPopup = async () => ({ user: U });
export const signInWithRedirect = async () => {};
export const onAuthStateChanged = (a, cb) => { subs.push(cb); setTimeout(() => cb(auth.currentUser), 0); return () => {}; };
export const signOut = async () => { window.__signOuts = (window.__signOuts || 0) + 1; auth.currentUser = null; };
export const signInWithCustomToken = async () => { const was = auth.currentUser; auth.currentUser = U;
  if (!was) setTimeout(() => subs.forEach(f => f(U)), 0); return { user: U }; };`;
const FAKE_FS = `
const log = window.__reads = [];
const store = window.__store;
export class Timestamp {
  constructor(ms) { this._ms = ms; this.seconds = Math.floor(ms / 1000); this.nanoseconds = 0; }
  static fromMillis(ms) { return new Timestamp(ms); }
  static now() { return new Timestamp(Date.now()); }
  static fromDate(d) { return new Timestamp(d.getTime()); }
  toMillis() { return this._ms; } toDate() { return new Date(this._ms); } valueOf() { return this._ms; }
}
const thaw = v => v && typeof v === 'object' ? (v.__ts != null ? new Timestamp(v.__ts)
  : Array.isArray(v) ? v.map(thaw) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, thaw(x)]))) : v;
const ms = v => v && typeof v.toMillis === 'function' ? v.toMillis() : v;
export const initializeFirestore = () => ({});
export const getFirestore = () => ({});
export const doc = (db, ...p) => ({ t: 'doc', path: p.join('/'), id: p[p.length - 1] });
export const collection = (db, ...p) => ({ t: 'col', path: p.join('/') });
export const where = (f, op, v) => ({ f, op, v });
export const query = (c, ...w) => ({ t: 'col', path: c.path, w });
export const serverTimestamp = () => Timestamp.now();
export const arrayUnion = (...x) => ({ __union: x });
const snapOf = (path, data) => ({ id: path.split('/').pop(), ref: { path }, exists: () => data != null, data: () => data == null ? undefined : thaw(data) });
const ops = { '==': (a, b) => a === b, '<=': (a, b) => ms(a) <= ms(b), '<': (a, b) => ms(a) < ms(b), '>': (a, b) => ms(a) > ms(b), '>=': (a, b) => ms(a) >= ms(b) };
function run(q) {
  const depth = q.path.split('/').length + 1;
  const docs = Object.keys(store).filter(k => k.startsWith(q.path + '/') && k.split('/').length === depth)
    .filter(k => (q.w || []).every(c => ops[c.op](thaw(store[k][c.f]), c.v)))
    .map(k => snapOf(k, store[k]));
  return { docs, empty: !docs.length, size: docs.length, forEach: f => docs.forEach(f) };
}
const label = (q, kind) => kind + ' ' + q.path.replace(/P1\\//, '') + (q.w || []).map(c => ' ' + c.f + c.op + (c.v && c.v.toMillis ? 't' : c.v)).join('');
export async function getDoc(r) { log.push({ k: 'getDoc ' + r.path.replace(/P1\\//, '').replace(/u_\\w+/g, 'uid'), n: 1 }); return snapOf(r.path, store[r.path]); }
/* v1.75.1 window.__cacheEmpty: a path whose plain reads answer from an empty
   local cache (offline, never listened to). Server-only reads still see it all. */
export async function getDocs(q) { if (window.__cacheEmpty && q.path.startsWith(window.__cacheEmpty)) { log.push({ k: label(q, 'getDocs'), n: 1 }); return { docs: [], empty: true, size: 0, forEach: () => {} }; }
  const s = run(q); log.push({ k: label(q, 'getDocs'), n: Math.max(1, s.size) }); return s; }
/* v1.75.1 server-only reads. window.__offline makes them fail the way the
   SDK does when it cannot reach the server; window.__tbDenied makes a
   missing own tiebreaker refuse, as the rule does. */
const offline = () => Object.assign(new Error('Failed to get document from server.'), { code: 'unavailable' });
export async function getDocsFromServer(q) { if (window.__offline) throw offline(); const s = run(q); log.push({ k: label(q, 'getDocs'), n: Math.max(1, s.size) }); return s; }
export async function getDocFromServer(r) { if (window.__offline) throw offline();
  if (window.__tbDenied && r.path.includes('/tiebreaks/') && store[r.path] == null) { log.push({ k: 'getDoc ' + r.path.replace(/P1\\//, '').replace(/u_\\w+/g, 'uid'), n: 1 }); throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }); }
  return getDoc(r); }
const subs = [];
window.__fsWrite = (p, v) => { store[p] = v; subs.forEach(f => f()); };
export function onSnapshot(q, cb, err) {
  if ((window.__silent || []).some(x => q.path.endsWith(x))) return () => {};
  /* v1.76.0 window.__deny: listener paths the rules refuse. */
  if ((window.__deny || []).some(x => q.path.includes(x))) { setTimeout(() => err && err(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })), 5); return () => {}; }
  if (q.t !== 'doc') subs.push(() => cb(run(q)));
  else subs.push(() => { log.push({ k: 'listen ' + q.path, n: 1 }); cb(snapOf(q.path, store[q.path])); });
  setTimeout(() => {
    if (q.t === 'doc') { log.push({ k: 'listen ' + q.path, n: 1 }); cb(snapOf(q.path, store[q.path])); return; }
    const s = run(q); log.push({ k: label(q, 'listen'), n: Math.max(1, s.size) }); cb(s);
  }, 5);
  return () => {};
}
export async function setDoc(r, v) {
  // window.__hangWrites (v1.75.1): writes that never reach the server and never answer, as offline.
  if ((window.__hangWrites || []).some(p => r.path.startsWith(p))) return new Promise(() => {});
  // window.__failWrites: paths whose writes are refused, as a rule would.
  if ((window.__failWrites || []).some(p => r.path.startsWith(p))) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
  // window.__failAfter: { path: n } lets n writes to that path through, then refuses.
  const fa = window.__failAfter || {};
  if (r.path in fa) { if (fa[r.path] <= 0) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }); fa[r.path]--; }
  (window.__writes ||= []).push(r.path);
  store[r.path] = { ...(store[r.path] || {}), ...v }; }
/* An update takes dotted paths ('members.u_0.name'), as Firestore does,
   and fails on a document that does not exist. */
const dotted = (cur, v) => { const out = JSON.parse(JSON.stringify(cur || {}));
  for (const [k, x] of Object.entries(v)) { const ps = k.split('.'); let o = out;
    for (let i = 0; i < ps.length - 1; i++) o = (o[ps[i]] && typeof o[ps[i]] === 'object') ? o[ps[i]] : (o[ps[i]] = {});
    o[ps[ps.length - 1]] = x && x.__union ? x : x; }
  return out; };
const refused = p => (window.__failWrites || []).some(x => p.startsWith(x));
export async function updateDoc(r, v) { if (store[r.path] == null) throw Object.assign(new Error('No document to update'), { code: 'not-found' }); store[r.path] = dotted(store[r.path], v); }
export const writeBatch = () => { const o = []; return { set: (r, v) => o.push(['set', r, v]), update: (r, v) => o.push(['update', r, v]),
  commit: async () => {
    for (const [op, r] of o) {
      if (refused(r.path)) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      if (op === 'update' && store[r.path] == null) throw Object.assign(new Error('No document to update'), { code: 'not-found' });
    }
    o.forEach(([op, r, v]) => { (window.__writes ||= []).push(r.path); store[r.path] = op === 'update' ? dotted(store[r.path], v) : { ...(store[r.path] || {}), ...v }; });
    subs.forEach(f => f());
  } }; };`;

/* files: { 'index.html': '/abs/path', 'firebase-init.js': '/abs/path' } swaps
   in another version of the app (the comparison against the old code).
   silent: listener paths that never answer (a stalled or denied query).
   screens: also return the text of Picks, Grid and Standings. */
export async function measure({ schedule = 'fresh', players = 27, wait = 7000, tabs = [], wrapSeen = true, files = {}, silent = [], screens = false, joinLater = null, desk = null, after = null, local = {}, session = 'ok', sessionDelay = 0, reload = false, persisted = true, reloadFiles = null, reveals = 'fresh', extra = null, standingsDoc = 'fresh', rosterDoc = 'fresh', world: wopt = {}, beforeReload = null, init = null } = {}) {
  let served = files;
  /* extra: more documents on top of the usual world, e.g. a second league
     (league.isolation.test.mjs). Times are written { __ts: ms }. */
  const store = { ...world(players, Date.now(), schedule, reveals, standingsDoc, rosterDoc, wopt), ...(extra || {}) };
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.addInitScript(([s, seen, sil, loc, pers]) => {
    window.__store = s; window.__silent = sil; window.__persisted = pers;
    /* What a player could SEE, sampled every 50 ms from the first paint:
       when the sign-up wizard was up, and when the app was. */
    window.__seen = [];
    const t0 = Date.now();
    const look = () => { const ob = document.getElementById('ob'), bt = document.getElementById('boot');
      if (!ob) return;
      const v = (ob.classList.contains('hide') ? '' : 'ob') + (bt && !bt.classList.contains('hide') ? '+boot' : '');
      const last = window.__seen[window.__seen.length - 1];
      if (!last || last[1] !== v) window.__seen.push([Date.now() - t0, v]); };
    setInterval(look, 50); document.addEventListener('DOMContentLoaded', look);
    try { if (!sessionStorage.getItem('__seeded')) { sessionStorage.setItem('__seeded', '1');
      localStorage.setItem('ps_pool', 'P1'); localStorage.setItem('ps_name', 'Lee'); localStorage.setItem('ps_onboarded', '1');
      localStorage.setItem('ps_wn_2026_12b', '1');   // v1.86.5 What's new already seen: a normal open
      for (const [k, v] of Object.entries(loc)) v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); }
      /* A normal open: last week's Weekly Wrap already seen. The first
         open after a week ends also preloads that Wrap, once. */
      if (seen) for (let w = 1; w <= 18; w++) localStorage.setItem('ps_wrap_P1_2026_w' + w, '1'); } catch {}
  }, [store, wrapSeen, silent, local, persisted]);
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  const api = [];
  await page.route('**/*', r => {
    const u = r.request().url();
    const js = body => r.fulfill({ status: 200, contentType: 'text/javascript', body });
    if (u.includes('gstatic.com/firebasejs') && u.endsWith('firebase-app.js')) return js(FAKE_APP);
    if (u.includes('gstatic.com/firebasejs') && u.endsWith('firebase-auth.js')) return js(FAKE_AUTH);
    if (u.includes('gstatic.com/firebasejs') && u.endsWith('firebase-firestore.js')) return js(FAKE_FS);
    if (u.includes('gstatic.com/firebasejs')) return js('export {};');
    if (!u.startsWith(BASE)) return r.abort();
    const p = new URL(u).pathname;
    if (p.startsWith('/api/')) api.push(p);
    if (p === '/api/session') return (async () => { if (sessionDelay) await new Promise(f => setTimeout(f, sessionDelay));
      if (session !== 'ok') return r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"no session"}' });
      return r.fulfill({ status: 200, contentType: 'application/json', body: '{"token":"t","uid":"u_0"}' }); })();
    /* desk: stands in for the league desk (worker/league.js). Called in
       Node with what the page sent; 'abort' drops the connection. */
    if (p.startsWith('/api/league/') && desk) {
      const q = r.request();
      const ans = desk({ path: p, search: new URL(u).search, method: q.method(), body: q.postData(), type: q.headers()['content-type'] || '' });
      if (ans === 'abort') return r.abort();
      /* A desk call this test did not plan for (v1.61.0 asks who-I-am at
         boot) answers 404, which the app treats as any failed ask. */
      if (!ans) return r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not_planned"}' });
      return r.fulfill({ status: ans.status, contentType: 'application/json', body: JSON.stringify(ans.body) });
    }
    if (p.startsWith('/api/')) return r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    const rel = p === '/' ? 'index.html' : p.slice(1);
    const f = served[rel] || path.join(ROOT, rel);
    if (fs.existsSync(f) && fs.statSync(f).isFile())
      return r.fulfill({ status: 200, body: fs.readFileSync(f), contentType: f.endsWith('.js') ? 'text/javascript' : f.endsWith('.html') ? 'text/html' : undefined });
    return r.fulfill({ status: 404, body: '' });
  });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(wait);
  /* reload: the player pulls to refresh. Only the SECOND load is reported,
     with whatever the first one left in localStorage. */
  if (reload) { if (beforeReload) await beforeReload(page); if (reloadFiles) served = reloadFiles; await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(wait); }
  for (const t of tabs) { await page.click(`.tab[data-tab="${t}"]`).catch(() => {}); await page.waitForTimeout(1500); }
  for (const [p, v] of (joinLater || [])) { await page.evaluate(([p, v]) => window.__fsWrite(p, v), [p, v]); await page.waitForTimeout(600); }
  const reads = await page.evaluate(() => (window.__reads || []).slice());
  /* The week strip as the app first drew it: which weeks it believes are
     finished. Built from the schedule alone, before any week is opened
     (opening one re-reads it live and would hide a bad schedule). */
  const strip = await page.evaluate(() => [...document.querySelectorAll('#weeks .wk')].map(b => b.dataset.wk + (b.classList.contains('y') ? ':done' : '')).join(' '));
  /* What the data layer itself returns for this week, names included,
     without going through the app's own name table. */
  const layer = await page.evaluate(async () => { try { return (await PS.getRevealed(9)).map(r => [r.uid, r.name, r.gameId, r.winner, r.weight]); } catch (e) { return String(e); } });
  const txt = async t => { await page.click(`.tab[data-tab="${t}"]`).catch(() => {}); await page.waitForTimeout(700);
    /* v1.77.0 players with no picks fold into "Not playing this week": open it, so every name is read. */
    if (t === 'grid') { const f = await page.$('#gridFold[aria-expanded="false"]'); if (f) { await f.click().catch(() => {}); await page.waitForTimeout(300); } }
    return page.evaluate(v => (document.getElementById('v-' + v) || {}).innerText || '', t); };
  /* grid8: last week's Grid, a finished week the live listeners do not
     cover, so only the schedule read decides what it shows. */
  const grid8 = async () => { await page.click('.tab[data-tab="grid"]').catch(() => {});
    await page.evaluate(() => { const b = document.querySelector('.wk[data-wk="8"]'); if (b) b.click(); });
    await page.waitForTimeout(1500); const t = await page.evaluate(() => (document.getElementById('v-grid') || {}).innerText || '');
    await page.evaluate(() => { const b = document.querySelector('.wk[data-wk="9"]'); if (b) b.click(); }); await page.waitForTimeout(800); return t; };
  const scr = screens ? { picks: await txt('picks'), grid: await txt('grid'), standings: await txt('standings'), grid8: await grid8() } : null;
  const out = await page.evaluate(() => ({ cards: document.querySelectorAll('#slate .card').length,
    grid: document.querySelectorAll('#gridBody tbody tr').length }));
  out.seen = await page.evaluate(() => window.__seen.slice());
  out.api = api.slice();
  out.auth = await page.evaluate(() => ({ signOuts: window.__signOuts || 0, uid: (window.PS && PS.user && PS.user.uid) || null }));
  out.ls = await page.evaluate(() => Object.fromEntries(['ps_onboarded', 'ps_pool', 'ps_name'].map(k => [k, localStorage.getItem(k)])));
  out.obText = await page.evaluate(() => { const o = document.getElementById('ob'); return o && !o.classList.contains('hide') ? o.innerText : ''; });
  out.log = reads; out.screens = scr; out.layer = layer; out.strip = strip;
  /* after: anything else a suite wants to do on the loaded page. */
  if (after) out.after = await after(page);
  await browser.close();
  return { ...out, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const players = +(process.env.PLAYERS || 27);
  const r = await measure({ players, tabs: (process.env.TABS || '').split(',').filter(Boolean), wrapSeen: !process.env.FIRST });
  const by = {};
  for (const e of r.log) { (by[e.k] ||= { calls: 0, n: 0 }); by[e.k].calls++; by[e.k].n += e.n; }
  const total = r.log.reduce((s, e) => s + e.n, 0);
  if (process.env.JSON) { console.log(JSON.stringify({ players, total, by })); process.exit(0); }
  console.log(`\n${process.env.FIRST ? 'First open after a week ends (Weekly Wrap preloads)' : 'A normal app open'}, ${players} players, week 9 live (real data layer, fake Firestore)\n`);
  console.log('  reads  calls  what');
  for (const [k, v] of Object.entries(by).sort((a, b) => b[1].n - a[1].n))
    console.log(`  ${String(v.n).padStart(5)}  ${String(v.calls).padStart(5)}  ${k}`);
  console.log(`\n  ${total} documents read on open   (screen: ${r.cards} cards${r.errors.length ? ', ERRORS: ' + r.errors[0] : ''})`);
}
