/* v1.76.0 ITEM 22: worker/live.js writes each score into the week's ONE
   scores document (seasons/{season}/live/{wk}) as well as the game.

   The real scores() against a fake ESPN and a recording Firestore REST:
   what is patched, in what order, with which field mask, and that a
   failure on the scores document can never cost a game its score.

     node scripts/test/livedoc.worker.test.mjs        (NOMUT=1 skips breaks) */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '../../worker/live.js'), 'utf8');

function load(src, tag) {
  src += `\nexport { scores, enc };\nexport function __setQuery(f){ fsQueryImpl = f; }\n`;
  src = src.replace('async function fsQuery(env, parent, collection, where = []) {',
    'let fsQueryImpl = null;\nasync function fsQuery(env, parent, collection, where = []) {\n  if (fsQueryImpl) return fsQueryImpl(env, parent, collection, where);');
  src = src.replace('async function token(env) {', 'async function token(env) { return "tok";');
  const f = path.join(os.tmpdir(), `livedoc.${tag}.${process.pid}.mjs`);
  fs.writeFileSync(f, src);
  return import(f);
}

const now = Date.now();
const G = (id, wk, status, extra = {}) => ({ _id: id, wk, status, kickoff: new Date(now - 30 * 60e3), ...extra });
const ev = (away, home, state, a, h, extra = {}) => ({ competitions: [{ status: { type: { state, name: '', description: '', detail: '', ...extra } },
  competitors: [{ homeAway: 'away', team: { abbreviation: away }, score: a }, { homeAway: 'home', team: { abbreviation: home }, score: h }] }] });

async function run(M, { games, espn, failLive = false, failGame = false, liveDocs = {} }) {
  const calls = [];
  M.__setQuery(async () => games);
  globalThis.fetch = async (url, opts = {}) => {
    url = String(url);
    if (url.startsWith('https://site.api.espn.com')) {
      const wk = +new URL(url).searchParams.get('week');
      return { ok: true, status: 200, json: async () => ({ events: espn[wk] || [] }), text: async () => '' };
    }
    const u = new URL(url);
    const rec = { method: opts.method || 'GET', path: decodeURIComponent(u.pathname.split('/documents/')[1] || ''), mask: u.searchParams.getAll('updateMask.fieldPaths'), body: opts.body ? JSON.parse(opts.body) : null };
    calls.push(rec);
    if (rec.method === 'GET' && rec.path.includes('/live/')) {
      const d = liveDocs[rec.path.split('/').pop()];
      if (!d) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
      return { ok: true, status: 200, json: async () => ({ name: 'projects/p/databases/(default)/documents/' + rec.path, fields: { wk: M.enc(d.wk), games: M.enc(d.games) } }), text: async () => '' };
    }
    if (failLive && rec.path.includes('/live/')) return { ok: false, status: 500, text: async () => 'boom' };
    if (failGame && rec.path.includes('/games/')) return { ok: false, status: 500, text: async () => 'boom' };
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  };
  const out = await M.scores({ SEASON: '2026', SA_JSON: '{}', FIREBASE_PROJECT_ID: 'p' });
  return { out, calls };
}

async function suite(M, Q = false) {
  const res = {};
  const ok = (n, c, x = '') => { res[n] = !!c; if (!Q) console.log((c ? '  ok   ' : '  FAIL ') + n + (!c && x ? '  -> ' + x : '')); };
  const sid = '2026';
  const g1 = `${sid}_W9_KC_BUF`, g2 = `${sid}_W9_DAL_NYG`, g3 = `${sid}_W9_MIA_NE`;

  if (!Q) console.log('\n1. Scores reach the week\'s scores document');
  {
    const { out, calls } = await run(M, {
      games: [G(g1, 9, 'scheduled'), G(g2, 9, 'live', { awayScore: 7, homeScore: 3 }), G(g3, 9, 'live', { awayScore: 10, homeScore: 10 })],
      espn: { 9: [ev('KC', 'BUF', 'in', '7', '0'), ev('DAL', 'NYG', 'post', '24', '17'), ev('MIA', 'NE', 'in', '10', '10')] },
      liveDocs: { 9: { wk: 9, games: { [g2]: { status: 'live', awayScore: 7, homeScore: 3 }, [g3]: { status: 'live', awayScore: 10, homeScore: 10 } } } } });
    const games = calls.filter(c => c.path.includes('/games/'));
    const live = calls.filter(c => c.path.includes('/live/') && c.method === 'PATCH');
    ok('1a two games changed, two game documents patched', out.changed === 2 && games.length === 2, JSON.stringify(out));
    ok('1b one patch of the week\'s scores document, seasons/2026/live/9', live.length === 1 && live[0].method === 'PATCH' && live[0].path.endsWith('seasons/2026/live/9'), JSON.stringify(live.map(c => c.path)));
    const L = live[0] || { mask: [], body: { fields: {} } };
    ok('1c its field mask names only the changed games (so other writers\' games are untouched), plus wk and updatedAt',
      L.mask.sort().join('|') === ['games.`' + g1 + '`', 'games.`' + g2 + '`', 'updatedAt', 'wk'].sort().join('|'), L.mask.join('|'));
    const gf = L.body.fields.games && L.body.fields.games.mapValue.fields || {};
    const e1 = gf[g1] && gf[g1].mapValue.fields, e2 = gf[g2] && gf[g2].mapValue.fields;
    ok('1d a game going live: status live and its score', e1 && e1.status?.stringValue === 'live' && e1.awayScore?.integerValue === '7' && e1.homeScore?.integerValue === '0', JSON.stringify(e1));
    ok('1e a game going final: status final, the score and the winner', e2 && e2.status?.stringValue === 'final' && e2.awayScore?.integerValue === '24' && e2.winner?.stringValue === 'DAL', JSON.stringify(e2));
    ok('1f wk written as a number', L.body.fields.wk && L.body.fields.wk.integerValue === '9');
    ok('1g the game documents are written first, the scores document after them', calls.findIndex(c => c.path.includes('/live/') && c.method === 'PATCH') > calls.map(c => c.path.includes('/games/')).lastIndexOf(true));
  }
  if (!Q) console.log('\n2. Nothing changed, nothing written');
  {
    const { calls } = await run(M, { games: [G(g3, 9, 'live', { awayScore: 10, homeScore: 10 })], espn: { 9: [ev('MIA', 'NE', 'in', '10', '10')] },
      liveDocs: { 9: { wk: 9, games: { [g3]: { status: 'live', awayScore: 10, homeScore: 10 } } } } });
    ok('2a no game changed: no scores document write either', !calls.some(c => c.method === 'PATCH'), JSON.stringify(calls));
    ok('2b only one read of the scores document a run', calls.filter(c => c.method === 'GET' && c.path.includes('/live/')).length === 1, JSON.stringify(calls));
  }
  if (!Q) console.log('\n3. A failure on the scores document costs nothing');
  {
    let threw = false, r = null;
    try { r = await run(M, { failLive: true, games: [G(g1, 9, 'scheduled')], espn: { 9: [ev('KC', 'BUF', 'in', '3', '0')] } }); } catch (e) { threw = true; }
    ok('3a the scores document refused: the run carries on and reports the game changed', !threw && r && r.out.changed === 1, threw ? 'threw' : JSON.stringify(r && r.out));
    const r2 = await run(M, { failGame: true, games: [G(g1, 9, 'scheduled')], espn: { 9: [ev('KC', 'BUF', 'in', '3', '0')] } });
    ok('3b a game write that failed is never claimed in the scores document', !r2.calls.some(c => c.path.includes('/live/') && c.method === 'PATCH' && JSON.stringify(c.body).includes(g1)), JSON.stringify(r2.calls.map(c => c.path)));
  }
  if (!Q) console.log('\n4. Two weeks, one document each; a game back to not started');
  {
    const g8 = `${sid}_W8_SF_SEA`;
    const { calls } = await run(M, { games: [G(g8, 8, 'live', { awayScore: 0, homeScore: 0 }), G(g1, 9, 'live', { awayScore: 3, homeScore: 0 })],
      espn: { 8: [ev('SF', 'SEA', 'post', '21', '20')], 9: [ev('KC', 'BUF', 'pre', '', '')] },
      liveDocs: { 9: { wk: 9, games: { [g1]: { status: 'live', awayScore: 3, homeScore: 0 } } } } });
    const live = calls.filter(c => c.path.includes('/live/') && c.method === 'PATCH');
    ok('4a week 8 and week 9 each get their own document', live.map(c => c.path.split('/').pop()).sort().join() === '8,9', live.map(c => c.path).join());
    const w9 = live.find(c => c.path.endsWith('/9'));
    ok('4b a game ESPN has back as not started: named in the mask with no value, so its entry is removed',
      w9 && w9.mask.includes('games.`' + g1 + '`') && !((w9.body.fields.games.mapValue.fields || {})[g1]), JSON.stringify(w9));
  }
  if (!Q) console.log('\n5. It heals itself (review v1.76.0)');
  {
    // Last minute's write to the scores document failed: the game is FINAL, the document still says live.
    const { calls } = await run(M, { games: [G(g2, 9, 'final', { awayScore: 24, homeScore: 17, winner: 'DAL' }), G(g3, 9, 'live', { awayScore: 10, homeScore: 10 })],
      espn: { 9: [ev('DAL', 'NYG', 'post', '24', '17'), ev('MIA', 'NE', 'in', '10', '10')] },
      liveDocs: { 9: { wk: 9, games: { [g2]: { status: 'live', awayScore: 21, homeScore: 17 }, [g3]: { status: 'live', awayScore: 10, homeScore: 10 } } } } });
    const p = calls.find(c => c.method === 'PATCH' && c.path.includes('/live/'));
    const f = p && p.body.fields.games.mapValue.fields[g2];
    ok('5a nothing changed this minute, but the document is behind a game: that game is written', f && f.mapValue.fields.status.stringValue === 'final', JSON.stringify(p));
    ok('5b and only that game (the matching one is left alone)', p && p.mask.includes('games.`' + g2 + '`') && !p.mask.includes('games.`' + g3 + '`'), p && p.mask.join('|'));
    // Deployed mid-window: no document yet, one game changes: every game in the window goes in.
    const r2 = await run(M, { games: [G(g2, 9, 'final', { awayScore: 24, homeScore: 17, winner: 'DAL' }), G(g3, 9, 'live', { awayScore: 10, homeScore: 10 })],
      espn: { 9: [ev('DAL', 'NYG', 'post', '24', '17'), ev('MIA', 'NE', 'in', '13', '10')] } });
    const p2 = r2.calls.find(c => c.method === 'PATCH' && c.path.includes('/live/'));
    ok('5c no document yet: the first write holds every game in the window, not only the one that changed', p2 && p2.mask.includes('games.`' + g2 + '`') && p2.mask.includes('games.`' + g3 + '`'), p2 && p2.mask.join('|'));
    // No document, and the only change is a game back to not started: no document created.
    const r3 = await run(M, { games: [G(g1, 9, 'live', { awayScore: 3, homeScore: 0 })], espn: { 9: [ev('KC', 'BUF', 'pre', '', '')] } });
    ok('5d never creates the document just to remove an entry (a missing one sends phones to the games)', !r3.calls.some(c => c.method === 'PATCH' && c.path.includes('/live/')), JSON.stringify(r3.calls.map(c => c.method + ' ' + c.path)));
  }
  return res;
}

const base = await suite(await load(SRC, 'base'));
let fail = Object.values(base).filter(v => !v).length;
console.log(`\n${Object.values(base).length - fail} passed, ${fail} failed`);

const BREAKS = [
  ['W1', 'the scores document never written', `      else await fsPatchLive(env, season, wk, fix);`, `      else {}`, ['1b one patch of the week\'s scores document, seasons/2026/live/9']],
  ['W2', 'the mask covers the whole games map (wipes other writers\' games)', `...ids.map(id => 'games.\`' + id + '\`')`, `'games'`, ['1c its field mask names only the changed games (so other writers\' games are untouched), plus wk and updatedAt']],
  ['W3', 'the winner left out', `const LIVE_FIELDS = ['status', 'awayScore', 'homeScore', 'winner'];`, `const LIVE_FIELDS = ['status', 'awayScore', 'homeScore'];`, ['1e a game going final: status final, the score and the winner']],
  ['W4', 'a failed scores document write fails the run', `    } catch (e) { console.log('live doc not updated', wk, String(e)); }`, `    } catch (e) { throw e; }`, ['3a the scores document refused: the run carries on and reports the game changed']],
  ['W5', 'claimed before the game write', `        await fsPatch(env, \`seasons/\${season}/games/\${gid}\`, patch);\n        have[gid] = { ...old, ...patch };`, `        have[gid] = { ...old, ...patch };\n        await fsPatch(env, \`seasons/\${season}/games/\${gid}\`, patch);`, ['3b a game write that failed is never claimed in the scores document']],
  ['W6', 'one document for every week', `\${base(env)}/seasons/\${season}/live/\${wk}?`, `\${base(env)}/seasons/\${season}/live/9?`, ['4a week 8 and week 9 each get their own document']],
  ['W8', 'no healing: only this minute\'s changes', `        if (gid in fix) continue;`, `        continue;`, ['5a nothing changed this minute, but the document is behind a game: that game is written']],
  ['W9', 'a lone removal creates the document', `      if (!doc && Object.values(fix).every(v => v == null)) { /* nothing */ }\n      else await`, `      await`, ['5d never creates the document just to remove an entry (a missing one sends phones to the games)']],
  ['W10', 'healing rewrites matching games too', `        if (!got || LIVE_FIELDS.some(k => (k in want) && got[k] !== want[k])) fix[gid] = want;`, `        fix[gid] = want;`, ['5b and only that game (the matching one is left alone)']],
  ['W7', 'a not-started game keeps its old entry', `  if (!g || (g.status !== 'live' && g.status !== 'final')) return null;`, `  if (!g) return null;`, ['4b a game ESPN has back as not started: named in the mask with no value, so its entry is removed']],
];
if (!process.env.NOMUT && !fail) {
  console.log('\nOn-purpose breaks of worker/live.js');
  let caught = 0;
  for (const [id, what, from, to, want] of BREAKS) {
    if (SRC.split(from).length !== 2) { console.log(`  FAIL ${id} ${what}: line not found once`); fail++; continue; }
    let r = {};
    try { r = await suite(await load(SRC.replace(from, to), id), true); } catch (e) { r = { __crash: String(e) }; }
    const red = want.filter(n => r[n] === false);
    if (red.length === want.length) { caught++; console.log(`  ok   ${id} ${what}: caught`); }
    else { fail++; console.log(`  FAIL ${id} ${what}: NOT caught`); }
  }
  console.log(`\n${caught} of ${BREAKS.length} breaks caught`);
}
process.exit(fail ? 1 : 0);
