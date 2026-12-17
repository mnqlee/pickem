/* v1.76.0 ITEM 22: READS PER OPEN UNDER 10.

   The real index.html and firebase-init.js on the counting fake Firestore
   (reads-true.mjs). Every screen is compared against v1.75.1 in the same
   world, so a read saved can never be a thing shown wrong.

     node scripts/test/reads.cut.test.mjs
     OLD=/path/to/v1.75.1   (folder holding index.html and firebase-init.js;
                             default: the scratch copy)
     NOMUT=1                skip the on-purpose breaks
     ONLY=B3,B7             run only those breaks

   What it holds the data layer to:
     1  a normal open (the app opened again) reads under 10, at 27 and 150
        players, and the same screens as v1.75.1
     2  week scores from one document, laid over the schedule; the games
        themselves whenever that document is missing while games are on,
        refused, or for another week; a final never goes backwards
     3  the reveals document's tiebreakers and `held`; the live reads are
        skipped only when nothing can be in them
     4  the archive read only when the league record says one exists
     6  my picks remembered a week; a restore makes the phone read them whole
     7  the first open after a week ends (the Weekly Wrap) under 11 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { measure } from './reads-true.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OLD = process.env.OLD || '/tmp/claude-0/-home-claude/7c9f2a45-3d15-5048-8556-3566ef5bb702/scratchpad/old1751';
const OLDF = { 'index.html': path.join(OLD, 'index.html'), 'firebase-init.js': path.join(OLD, 'firebase-init.js') };
if (!fs.existsSync(OLDF['firebase-init.js'])) { console.error('OLD copy of v1.75.1 not found at ' + OLD); process.exit(2); }

let pass = 0, fail = 0;
const results = {};
const ok = (n, c, x = '') => { results[n] = !!c; if (!QUIET) console.log((c ? '  ok   ' : '  FAIL ') + n + (!c && x ? '  -> ' + x : '')); c ? pass++ : fail++; };
let QUIET = false;
const total = r => r.log.reduce((s, e) => s + e.n, 0);
const readsOf = (r, re) => r.log.filter(e => re.test(e.k)).reduce((s, e) => s + e.n, 0);
const brief = r => r.log.map(e => e.n + ' ' + e.k).join(' | ');
const W = 5000;
const D = 864e5;

/* The screens a player sees, as text: Picks, Grid, Standings, last week's Grid. */
async function both(opt) {
  const [a, b] = await Promise.all([measure({ wait: W, screens: true, ...opt }), measure({ wait: W, screens: true, ...opt, files: OLDF, reloadFiles: opt.reload ? OLDF : null })]);
  return [a, b];
}
/* v1.77.0 Lee: the tiebreaker strip reads "Jets · 46 points", where
   v1.75.1 read "Jets combined 46". Wording only, so it is evened out
   before the screens are compared. */
const tbW = t => String(t || '').replace(/ · (\d+) points$/gm, ' combined $1');
/* v1.86.5 / v1.91.8 THE TOP OF PICKS WAS REDESIGNED ON PURPOSE (Lee, Dec 16 2026; Fable's
   B3): the ranks bar, the league row and the rivals line (now on Standings). What this
   suite guards is the data on the screens, so Picks is compared from its first day
   heading down: the games themselves. The ranks bar has its own suites. */
const fromDay = t => { const s = String(t || ''); const i = s.search(/^(MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY)\b/m); return i < 0 ? s : s.slice(i); };
const norm = (k, t) => tbW(k === 'picks' ? fromDay(t) : t);
const sameScreens = (a, b) => a.screens && b.screens && ['picks', 'grid', 'standings', 'grid8'].every(k => norm(k, a.screens[k]) === norm(k, b.screens[k]));
const diffScreens = (a, b) => ['picks', 'grid', 'standings', 'grid8'].filter(k => norm(k, a.screens[k]) !== norm(k, b.screens[k])).join(',');

async function suite(files = {}, secs = null) {
  const S = n => !secs || secs.includes(n);
  const F = o => ({ ...o, files: { ...files, ...(o.files || {}) } });
  const M = o => measure({ wait: W, ...F(o) });
  const B = async o => {
    const [a, b] = await Promise.all([measure({ wait: W, screens: true, ...F(o) }), measure({ wait: W, screens: true, ...o, files: OLDF, reloadFiles: o.reload ? OLDF : null })]);
    return [a, b];
  };

  if (S('1')) log('\n1. A normal open: under 10 reads, the same screens as v1.75.1');
  if (S('1')) {
    const [a, b] = await B({ reload: true });
    ok('1a opened again, 27 players, a Sunday with games on: under 10 reads', total(a) < 10, total(a) + ': ' + brief(a));
    ok('1b and every screen matches v1.75.1 (Picks, Grid, Standings, last week)', sameScreens(a, b), diffScreens(a, b));
    ok('1c no errors', !a.errors.length, a.errors[0]);
    ok('1d the week\'s scores from one document, not 15 games', readsOf(a, /seasons\/2026\/games/) === 0 && readsOf(a, /live\/9/) === 1, brief(a));
    ok('1e my member record read once (the name is healed from it, review v1.76.0)', readsOf(a, /members\/uid/) === 1, brief(a));
    ok('1f no archive read (the league record says there is none)', readsOf(a, /archive/) === 0, brief(a));
    ok('1g the reveals document read once, shared by the Grid and the tiebreakers', readsOf(a, /reveals\/9/) === 1, brief(a));
    ok('1h no live tiebreaker or reveal read: nothing can have been revealed since the document', readsOf(a, /tiebreaks wk==/) === 0 && readsOf(a, /listen pools\/picks wk==9 revealAt/) === 0, brief(a));
    const c = await M({ reload: true, players: 150 });
    ok('1i 150 players: still under 10', total(c) < 10, total(c) + ': ' + brief(c));
  }

  if (S('2')) log('\n2. Week scores from one document');
  if (S('2')) {
    /* The schedule document is from before the 1pm games went live, so only
       a live read can show their scores. */
    const [a, b] = await B({ reload: true, schedule: 'stale' });
    ok('2a schedule copy out of date: the scores document brings the live scores (screens match v1.75.1)', sameScreens(a, b), diffScreens(a, b));
    ok('2b and still one read for them', readsOf(a, /seasons\/2026\/games/) === 0, brief(a));
    const [c, d] = await B({ reload: true, schedule: 'stale', world: { liveDoc: 'none' } });
    ok('2c no scores document while games are on (a Worker not yet updated): the games are read instead, screens match', sameScreens(c, d) && readsOf(c, /games wk==9/) >= 14, diffScreens(c, d) + ' ' + brief(c));
    const [e, f] = await B({ reload: true, schedule: 'stale', world: { liveDoc: 'broken' } });
    ok('2d a scores document for another week is never used (no 99-99 on screen), the games are read', sameScreens(e, f) && !/99/.test(e.screens.picks), diffScreens(e, f));
    const [g, h] = await B({ reload: true, schedule: 'stale', init: () => { window.__deny = ['seasons/2026/live']; } });
    ok('2e the scores document refused: the games are read, screens match', sameScreens(g, h), diffScreens(g, h) + ' ' + brief(g));
    /* A final in the schedule copy, the scores document still saying live. */
    const r = await M({ reload: true, screens: true, after: async p => {
      const before = await p.evaluate(() => document.getElementById('slate').innerText);
      // a live score update lands in the scores document
      const st = await p.evaluate(() => window.__store['seasons/2026/live/9']);
      const id = Object.keys(st.games).find(k => st.games[k].status === 'live');
      await p.evaluate(([id]) => { const v = JSON.parse(JSON.stringify(window.__store['seasons/2026/live/9'])); v.games[id] = { status: 'live', awayScore: 77, homeScore: 3 }; window.__fsWrite('seasons/2026/live/9', v); }, [id]);
      await p.waitForTimeout(800);
      const after = await p.evaluate(() => document.getElementById('slate').innerText);
      // a final game, the document wrongly saying live: the final stays
      const fid = Object.keys(st.games).find(k => st.games[k].status === 'final');
      const fin = st.games[fid];
      await p.evaluate(([fid]) => { const v = JSON.parse(JSON.stringify(window.__store['seasons/2026/live/9'])); v.games[fid] = { status: 'live', awayScore: 55, homeScore: 0 }; window.__fsWrite('seasons/2026/live/9', v); }, [fid]);
      await p.waitForTimeout(800);
      const after2 = await p.evaluate(() => document.getElementById('slate').innerText);
      return { before, after, after2, fin };
    } });
    ok('2f a score written to the scores document reaches the screen at once', !/77/.test(r.after.before) && /77/.test(r.after.after), r.after.after.slice(0, 200));
    ok('2g a game the schedule has as final never goes back to live', !/55/.test(r.after.after2), r.after.after2.slice(0, 300));
    /* A week with nothing on and no scores document (the next week). */
    const n = await M({ reload: true, after: async p => {
      await p.evaluate(() => { const b = document.querySelector('.wk[data-wk="10"]'); if (b) b.click(); });
      await p.waitForTimeout(1500);
      return { cards: await p.evaluate(() => document.querySelectorAll('#slate .card').length), reads: await p.evaluate(() => (window.__reads || []).filter(e => /games wk==10|live\/10/.test(e.k)).map(e => e.n + ' ' + e.k)) };
    } });
    ok('2h next week (nothing on, no scores document): its games shown (14), one read, not 14', n.after.cards === 14 && n.after.reads.join() === '1 listen seasons/2026/live/10', JSON.stringify(n.after));
  }

  if (S('3')) log('\n3. The reveals document: tiebreakers and held');
  if (S('3')) {
    const [a, b] = await B({ reload: true, world: { revealsX: 'old' } });
    ok('3a an older reveals document (no tiebreakers, no held): read as before, screens match', sameScreens(a, b) && readsOf(a, /listen pools\/picks wk==9 revealAt/) >= 1 && readsOf(a, /tiebreaks wk==9/) >= 1, diffScreens(a, b) + ' ' + brief(a));
    const c = await M({ reload: true, world: { revealsX: 'held' } });
    ok('3b a pick held back (a flexed game): the live reveal read is made', readsOf(c, /listen pools\/picks wk==9 revealAt/) >= 1, brief(c));
    const [d, e] = await B({ reload: true, reveals: 'stale' });
    ok('3c the document from before the 1pm kickoff: the live part is read and the Grid matches v1.75.1', sameScreens(d, e) && readsOf(d, /listen pools\/picks wk==9 revealAt/) > 1, diffScreens(d, e) + ' ' + brief(d));
    const [f, g] = await B({ reload: true, world: { revealsX: 'badtb' } });
    ok('3d tiebreakers that do not add up are never used (screens match, no 99)', sameScreens(f, g) && !/\b99\b/.test(f.screens.grid8 + f.screens.standings), diffScreens(f, g));
    const tb = await M({ reload: true, after: async p => { await p.click('.tab[data-tab="picks"]').catch(() => {}); await p.waitForTimeout(500);
      return p.evaluate(() => { const i = document.querySelector('#tbIn, input[inputmode="numeric"]'); return i ? i.value : (document.body.innerText.match(/Tiebreaker[^\n]*\n?[^\n]*/) || [''])[0]; }); } });
    const tbOld = await measure({ wait: W, reload: true, files: OLDF, reloadFiles: OLDF, after: async p => { await p.click('.tab[data-tab="picks"]').catch(() => {}); await p.waitForTimeout(500);
      return p.evaluate(() => { const i = document.querySelector('#tbIn, input[inputmode="numeric"]'); return i ? i.value : (document.body.innerText.match(/Tiebreaker[^\n]*\n?[^\n]*/) || [''])[0]; }); } });
    ok('3e my own tiebreaker (not revealed yet) still shows', tb.after && tb.after === tbOld.after && /40/.test(tb.after), JSON.stringify([tb.after, tbOld.after]));
  }

  if (S('4')) log('\n4. The archive');
  if (S('4')) {
    const a = await M({ reload: true, world: { archive: 'absent' } });
    ok('4a a league from before v1.76.0 (no archive field), owner: asked as before (2 reads)', readsOf(a, /archive/) === 2, brief(a));
    const b = await M({ reload: true, world: { archive: 'absent', owner: 'u_9' } });
    ok('4b no archive field, not the owner: the owner-only kind is not asked for (1 read)', readsOf(b, /archive/) === 1, brief(b));
    const arch = { 'pools/P1/archive/pre': { id: 'pre', label: 'Preseason 2026', state: 'public', standings: [{ name: 'Lee', pts: 9 }], weeks: [] } };
    const c = await M({ reload: true, world: { archive: 'public' }, extra: arch, after: async p => p.evaluate(() => !document.getElementById('archOpt').classList.contains('hide')) });
    ok('4c a public archive: one read, and it is shown', readsOf(c, /archive/) === 1 && c.after === true, brief(c) + ' shown=' + c.after);
    const own = { 'pools/P1/archive/pre': { ...arch['pools/P1/archive/pre'], state: 'owner' } };
    const d = await M({ reload: true, world: { archive: 'owner', owner: 'u_9' }, extra: own });
    ok('4d an owner-only archive, not the owner: no read at all', readsOf(d, /archive/) === 0, brief(d));
    const e = await M({ reload: true, world: { archive: 'owner' }, extra: own, after: async p => p.evaluate(() => !document.getElementById('archOpt').classList.contains('hide')) });
    ok('4e an owner-only archive, the owner: one read, and it is shown', readsOf(e, /archive/) === 1 && e.after === true, brief(e) + ' shown=' + e.after);
  }

  if (S('6')) log('\n6. My picks, remembered a week');
  if (S('6')) {
    const age = days => async p => p.evaluate(d => { for (const k of Object.keys(localStorage)) if (k.startsWith('ps_mp_')) { const v = JSON.parse(localStorage.getItem(k)); v.at = Date.now() - d * 864e5; localStorage.setItem(k, JSON.stringify(v)); } }, days);
    const a = await M({ reload: true, beforeReload: age(6) });
    ok('6a picks this phone read six days ago: only what changed is asked for (1 read)', readsOf(a, /pools\/picks uid==/) === 1, brief(a));
    const b = await M({ reload: true, beforeReload: age(8) });
    ok('6b eight days ago: the week read whole again', readsOf(b, /pools\/picks uid==u_0 wk==9$/) === 15, brief(b));
    const stamp = async p => p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('ps_mp_')) { const v = JSON.parse(localStorage.getItem(k)); v.r = 0; localStorage.setItem(k, JSON.stringify(v)); } });
    const c = await M({ reload: true, world: { restored: Date.now() - 3600e3 }, beforeReload: stamp });
    ok('6c the league was restored after this phone remembered its picks: read whole again', readsOf(c, /pools\/picks uid==u_0 wk==9$/) === 15, brief(c));
    const d = await M({ reload: true, world: { restored: Date.now() - 3600e3 } });
    ok('6d and once it has read them after the restore: back to 1 read', readsOf(d, /pools\/picks uid==/) === 1, brief(d));
  }

  if (S('7')) log('\n7. The first open after a week ends (the Weekly Wrap)');
  if (S('7')) {
    const age = async p => p.evaluate(() => { for (let w = 1; w <= 18; w++) localStorage.removeItem('ps_wrap_P1_2026_w' + w); });
    const [a, b] = await B({ reload: true, beforeReload: age });
    ok('7a the Wrap preloads last week: still under 11 reads (was 71)', total(a) < 11, total(a) + ': ' + brief(a));
    ok('7b last week\'s tiebreakers from its reveals document, not one read per player', readsOf(a, /tiebreaks wk==8/) === 0, brief(a));
    ok('7c and every screen matches v1.75.1', sameScreens(a, b), diffScreens(a, b));
  }
}

const log = (...a) => { if (!QUIET) console.log(...a); };
await suite({}, process.env.SECS ? process.env.SECS.split(',') : null);
const base = { ...results };
console.log(`\n${pass} passed, ${fail} failed`);
const firstFail = fail;

/* ---------- on-purpose breaks of firebase-init.js ---------- */
const BREAKS = [
  ['B1', 'the week always read from its games', `  if (!schedWeek(wk)) viaGames();`, `  if (true) viaGames();`, ['1d the week\'s scores from one document, not 15 games']],
  ['B2', 'a scores document can turn a final back to live', `&& ST_RANK[o.status] >= (ST_RANK[g.status] ?? 0)) {`, `) {`, ['2g a game the schedule has as final never goes back to live']],
  ['B3', 'no fallback when the document is missing while games are on', `(gs === null && weekUnderway(rows))`, `false`, ['2c no scores document while games are on (a Worker not yet updated): the games are read instead, screens match']],
  ['B4', 'a document for another week is trusted', `if (Number(v.wk) !== Number(wk) || !gs`, `if (!gs`, ['2d a scores document for another week is never used (no 99-99 on screen), the games are read']],
  ['B5', 'a refused document is not replaced by the games', `    }, () => { if (e.mode === 'doc') viaGames(); });`, `    }, () => {});`, ['2e the scores document refused: the games are read, screens match']],
  ['B6', 'held ignored', `if (!d || d.held !== 0) return false;`, `if (!d) return false;`, ['3b a pick held back (a flexed game): the live reveal read is made']],
  ['B7', 'a kickoff after the document ignored', `(k > d.through && k <= bound)`, `false`, ['3c the document from before the 1pm kickoff: the live part is read and the Grid matches v1.75.1']],
  ['B8', 'tiebreakers trusted without the count', `if (tbs && v.tbCount !== tbs.length) tbs = null;`, ``, ['3d tiebreakers that do not add up are never used (screens match, no 99)']],
  ['B9', 'my own guess never read', `const inDoc = !!(fromDoc && lastGame && fromDoc.tbs.some(t => t.uid === user?.uid && t.gameId === lastGame.id));`, `const inDoc = true;`, ['3e my own tiebreaker (not revealed yet) still shows']],
  ['B10', 'the owner-only archive asked for by anyone', `    if (p && !owner) return null;\n`, ``, ['4b no archive field, not the owner: the owner-only kind is not asked for (1 read)']],
  ['B11', 'the archive field ignored', `  if (hint === 'none') return null;`, ``, ['1f no archive read (the league record says there is none)']],
  ['B13', 'a restore not noticed', `    && (kept.r || 0) === restoredMs();`, ``, ['6c the league was restored after this phone remembered its picks: read whole again']],
  ['B14', 'the reveals document read twice', `  if (m && Date.now() - m.at < REVEAL_MEMO_MS) return m.p;`, ``, ['1g the reveals document read once, shared by the Grid and the tiebreakers']],
  ['B15', 'remembered picks still dropped after a day', `const MP_MAX_AGE = 7 * 24 * 3600e3;`, `const MP_MAX_AGE = 24 * 3600e3;`, ['6a picks this phone read six days ago: only what changed is asked for (1 read)']],
];
if (!process.env.NOMUT && !firstFail) {
  console.log('\nOn-purpose breaks of firebase-init.js (each must turn its check red)');
  const only = (process.env.ONLY || '').split(',').filter(Boolean);
  const src = fs.readFileSync(path.join(ROOT, 'firebase-init.js'), 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cut-'));
  let caught = 0, missed = 0;
  for (const [id, what, from, to, want] of BREAKS) {
    if (only.length && !only.includes(id)) continue;
    if (src.split(from).length !== 2) { console.log(`  FAIL ${id} ${what}: the line to break was not found once`); missed++; continue; }
    const f = path.join(dir, id + '.js'); fs.writeFileSync(f, src.replace(from, to));
    for (const k of Object.keys(results)) delete results[k];
    QUIET = true; const p0 = pass, f0 = fail;
    try { await suite({ 'firebase-init.js': f }, [...new Set(want.map(n => n[0]))]); } catch (e) { results.__crash = String(e); }
    QUIET = false; pass = p0; fail = f0;
    const red = want.filter(n => results[n] === false);
    if (red.length === want.length) { caught++; console.log(`  ok   ${id} ${what}: caught`); }
    else { missed++; console.log(`  FAIL ${id} ${what}: NOT caught (${want.filter(n => results[n] !== false).join('; ')})`); }
  }
  console.log(`\n${caught} breaks caught, ${missed} missed`);
  if (missed) fail += missed;
}
process.exit(fail ? 1 : 0);
