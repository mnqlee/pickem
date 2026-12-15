/* Deliberate breaks for the v1.52.0 sign-in code. Each one swaps a single
   piece of worker/codes.js or worker/auth.js in the /tmp copies, runs the
   three auth suites, and must turn at least one of them red. The /tmp
   copies are restored after every case. Run from scripts/test. */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const SRC = { codes: '../../worker/codes.js', auth: '../../worker/auth.js' };
const DST = { codes: '/tmp/codes.js', auth: '/tmp/auth.mjs' };
const B = [
  ['codes', 'expiry ignored', 'now > rec.exp ||', 'false ||'],
  ['codes', 'expiry off by a minute', 'exp: now + CODE_TTL_MS', 'exp: now + CODE_TTL_MS + 60000'],
  ['codes', 'right code not used up', "      await storage.delete('code');\n      return { ok: true };", '      return { ok: true };'],
  ['codes', 'dead after 6 not 5', 'export const CODE_MAX_WRONG = 5;', 'export const CODE_MAX_WRONG = 6;'],
  ['codes', 'wrong tries not saved', "else await storage.put('code', { ...rec, wrong });", 'else {}'],
  ['codes', 'no record treated as wrong not dead', "if (!rec) return { ok: false, dead: true };", "if (!rec) return { ok: false, left: 4 };"],
  ['codes', 'compare always true', 'return d === 0;', 'return true;'],
  ['codes', 'modulo bias (no redraw)', 'if (buf[0] < LIMIT)', 'if (true)'],
  ['codes', 'zeros dropped', ".padStart(6, '0');\n  }", ";\n  }"],
  ['auth', 'box keyed by typed address', 'env.CODES.idFromName(email)', 'env.CODES.idFromName(email + Math.random())'],
  ['auth', 'hash not bound to address', '`${email}|${code}`', '`${code}`'],
  ['auth', 'fallback accept when storage down', "return json({ error: 'try_again' }, 503, cors);\n  }\n  const hit", "res = { ok: true };\n  }\n  const hit"],
  ['auth', 'code mailed before stored', "await box(env, e, 'issue'", "box(env, e, 'issue'"],
  ['auth', 'dead reported as wrong', '    if (dead) {', '    if (false) {'],
  ['codes', 'throttled guesses counted', "if (body.count === false) return { ok: false, uncounted: true };", ''],
  ['auth', 'limiters ignored for counting', 'count: allowed });', 'count: true });'],
  ['auth', 'cooldown kept after code dies', "      await env.PINS.delete(`rl:${e}`).catch(() => {});\n      return json({ error: 'code_dead' }", "      return json({ error: 'code_dead' }"],
  ['auth', 'issue answer ignored', "if (!out || out.ok !== true) throw new Error('code not stored');", ''],
  ['auth', 'cooldown kept after success', "env.PINS.delete(`rl:${e}`).catch(() => {}),", ''],
];
const run = f => { try { execFileSync('node', [f], { stdio: 'pipe', timeout: 120000 }); return true; }
                   catch { return false; } };
let caught = 0; const missed = [];
for (const [which, name, from, to] of B) {
  const src = fs.readFileSync(SRC[which], 'utf8');
  if (!src.includes(from)) { console.log('  STALE ' + name); missed.push(name + ' (stale)'); continue; }
  fs.writeFileSync(DST[which], src.replace(from, to));
  const green = ['auth.codes.test.mjs', 'auth.core.test.mjs', 'auth.stress.test.mjs'].every(run);
  fs.writeFileSync(DST[which], src);
  if (green) { missed.push(name); console.log('  MISSED ' + name); } else { caught++; console.log('  caught ' + name); }
}
console.log(`\n${caught} of ${B.length} breaks caught`);
if (missed.length) process.exit(1);
