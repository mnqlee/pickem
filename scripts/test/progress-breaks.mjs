/* Deliberate breaks for "who has picked" (v1.53.0, slice 3), the app and
   reminder halves. Each one swaps a single piece of firebase-init.js or
   worker/live.js in a temp copy and must turn its suite red:
     firebase-init.js  ->  ONLY8=1 node reads.true.test.mjs   (FI = the copy)
     worker/live.js    ->  node reminder-send.test.mjs        (LIVE_FILE = the copy)
   The league desk's breaks live in league.test.mjs (L90 to L98) and the
   rules' in rules/rules.test.mjs (M60 to M67).
   Run from scripts/test:  node progress-breaks.mjs   (about 5 minutes) */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'progress-breaks-'));

const APP = [
  ['cleared picks reported as picked',
    ".filter(([id, p]) => byId[id] && p && p.winner != null).map(([id]) => id);",
    ".filter(([id, p]) => byId[id]).map(([id]) => id);"],
  ['a refused entry fails the save',
    "  saveProgress(wk, ids);\n}",
    "  await saveProgress(wk, ids).then(ok => { if (!ok) throw new Error('x'); });\n}"],
  ['the entry is written on every open',
    "  if (!seen) {\n    saveProgress(wk, Object.keys(out))",
    "  if (true) {\n    saveProgress(wk, Object.keys(out))"],
  ['the entry writes another field',
    "{ [user.uid]: list.join(',') }, { merge: true })",
    "{ [user.uid]: list.join(','), x_other: '' }, { merge: true })"],
  ['no entry on the first open of a week',
    "    saveProgress(wk, Object.keys(out)).then(done => {",
    "    Promise.resolve(false).then(done => {"],
  ['the entry is written before the picks are known to have saved',
    "  if (failed.length) {\n    console.warn('savePicks: rejected', failed);",
    "  saveProgress(wk, Object.entries(picks).filter(([id, p]) => byId[id] && p && p.winner != null).map(([id]) => id));\n  if (failed.length) {\n    console.warn('savePicks: rejected', failed);"],
  ['no shrink before a clearing save',
    "  if (clearing) {\n    saveProgress(wk, Object.entries(picks)",
    "  if (false) {\n    saveProgress(wk, Object.entries(picks)"],
  ['the shrink keeps open games',
    ".filter(([id, p]) => byId[id] && Date.now() >= byId[id].kick && p && p.winner != null)",
    ".filter(([id, p]) => byId[id] && p && p.winner != null)"],
];
const LIVE = [
  ['an incomplete entry is trusted without checking the real picks',
    "          const mine0 = (await realPicks(wk))[uid] || new Set();",
    "          const mine0 = said(wk, uid) || (await realPicks(wk))[uid] || new Set();"],
  ['a complete entry is ignored (every pick read every run)',
    "          if (claim && inSlate.every(g => claim.has(g._id))) continue;",
    ""],
  /* Not listed: "no entry read as no picks". In the reminders it changes
     nothing, because a missing or short entry only ever leads to reading
     the real picks, which decide. (In the desk it matters, see L93.) */
  ['the real picks are read again for every player',
    "      if (realCache[w]) return realCache[w];",
    ""],
  ['cleared picks counted as picks',
    "        if (p.winner == null) continue;\n        (picks[p.uid] ||= new Set()).add(p.gameId);",
    "        (picks[p.uid] ||= new Set()).add(p.gameId);"],
  ['an entry naming other games counts as done',
    "          if (claim && inSlate.every(g => claim.has(g._id))) continue;",
    "          if (claim && claim.size >= inSlate.length) continue;"],
];

const green = (file, env) => {
  try { execFileSync('node', [file], { cwd: path.join(ROOT, 'scripts/test'), env: { ...process.env, ...env }, stdio: 'pipe', timeout: 400000 }); return true; }
  catch { return false; }
};
let caught = 0, total = 0; const missed = [];
const run = (label, srcPath, list, file, key, extra = {}) => {
  // Line endings normalised: worker/live.js is kept with Windows ones.
  const src = fs.readFileSync(srcPath, 'utf8').replace(/\r\n/g, '\n');
  for (const [name, from, to] of list) {
    total++;
    if (src.split(from).length !== 2) { missed.push(name + ' (stale)'); console.log('  STALE  ' + name); continue; }
    const f = path.join(TMP, `${label}-${total}${path.extname(srcPath)}`);
    fs.writeFileSync(f, src.replace(from, to));
    if (green(file, { ...extra, [key]: f })) { missed.push(name); console.log('  MISSED ' + name); }
    else { caught++; console.log('  caught ' + name); }
  }
};
console.log('App (firebase-init.js), graded by reads.true.test.mjs section 8');
run('fi', path.join(ROOT, 'firebase-init.js'), APP, 'reads.true.test.mjs', 'FI', { ONLY8: '1' });
console.log('\nReminders (worker/live.js), graded by reminder-send.test.mjs');
run('live', path.join(ROOT, 'worker/live.js'), LIVE, 'reminder-send.test.mjs', 'LIVE_FILE');
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${caught} of ${total} breaks caught`);
process.exit(missed.length ? 1 : 0);
