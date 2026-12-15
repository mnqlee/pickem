/* NOTHING SECRET IN THE REPO OR THE PAGE (security review, v1.50.0).

   Looks at every file git tracks (or, where git is not available, every
   file in the folder that .gitignore does not name) for things that must
   never be committed or served:

     - private keys, service account files, GitHub tokens, Resend and
       Stripe keys, anything that looks like KEY=long-secret
     - the LIVE project's identifiers (FABLE-BRIEF.md rule 3). The pieces
       are joined at run time so this file does not contain them itself.
     - files that must stay ignored are ignored, and are not tracked

   The Firebase web apiKey in firebase-init.js is NOT a secret (Google
   says so: it names the project, the rules are what protect the data),
   so it is allowed, but only the test copy's one.

     node scripts/test/secrets.test.mjs          no packages needed */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let pass = 0, fail = 0;
const ok = (name, cond, note = '') => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };

/* ---- which files ---- */
let files = null, how = 'git';
try { files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64e6 }).split('\0').filter(Boolean); } catch { files = null; }
const SKIP_DIR = /(^|\/)(node_modules|\.git|\.wrangler|\.firebase|__pycache__|Claude outputs|backups)(\/|$)/;
if (!files || !files.length) {
  how = 'folder walk';
  files = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const rel = path.relative(ROOT, path.join(d, e.name)).split(path.sep).join('/');
    if (SKIP_DIR.test(rel)) continue;
    if (e.isDirectory()) walk(path.join(d, e.name)); else files.push(rel); } };
  walk(ROOT);
  // What .gitignore keeps out of the repo is not "in the repo".
  files = files.filter(f => !/(^|\/)(serviceAccount\.json|\.dev\.vars|\.env(\..*)?)$|firebase-adminsdk|-service-account|\.(pem|p12|key|csv|log)$/.test(f));
}
const TEXT = /\.(js|mjs|cjs|json|html|css|md|txt|py|toml|yml|yaml|rules|sh|cmd|bat|ps1|firebaserc|gitignore|example)$|(^|\/)\.[a-z]+rc$|(^|\/)\.gitignore$/i;
const read = f => { try { const p = path.join(ROOT, f); if (fs.statSync(p).size > 3e6) return null; return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const texts = files.filter(f => TEXT.test(f)).map(f => [f, read(f)]).filter(x => x[1] != null);
console.log(`Looking at ${texts.length} text files of ${files.length} (${how}).`);
ok('there is something to look at', texts.length >= 10 && texts.some(([f]) => f === 'index.html'), String(texts.length));

/* ---- secrets ---- */
const J = (...p) => p.join('');
const SECRETS = [
  ['a private key', new RegExp(J('-----BEGIN ', '[A-Z ]*PRIVATE KEY-----'))],
  ['a service account file', new RegExp(J('"private_key"', '\\s*:\\s*"-----'))],
  ['a GitHub token', new RegExp(J('github', '_pat_', '[A-Za-z0-9_]{20,}') + '|' + J('gh', '[pousr]_', '[A-Za-z0-9]{30,}'))],
  ['a Resend key', new RegExp(J('\\bre', '_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}'))],
  ['a Stripe key', new RegExp(J('\\b[sr]k', '_(live|test)_', '[A-Za-z0-9]{16,}') + '|' + J('whsec', '_[A-Za-z0-9]{16,}'))],
  ['an Anthropic key', new RegExp(J('sk', '-ant-', '[A-Za-z0-9_-]{20,}'))],
  ['a secret written out as NAME = value', /\b(ADMIN_KEY|PIN_SECRET|RESEND_KEY|OWNER_EMAILS|SA_JSON|STRIPE_[A-Z_]*SECRET)\s*[:=]\s*["']?(?!\$|<|\{|your|YOUR|xxx|\.\.\.|process\.|env\.|os\.|secrets\.|t["']|["'])[A-Za-z0-9+/_@.-]{12,}/],
];
for (const [what, re] of SECRETS) {
  const hits = texts.filter(([f, t]) => re.test(t)).map(([f]) => f);
  ok(`no file holds ${what}`, hits.length === 0, hits.join(', '));
}

/* ---- the OTHER copy's identifiers must not be in this one ----
   v1.85.0: the same file runs in the test copy and, from the switch-over,
   in the live copy. Which one this is comes from firebase-init.js. */
const dataSrc = read('firebase-init.js') || '';
const IS_LIVE = [...dataSrc.matchAll(/projectId\s*:\s*["']([^"']+)/g)].some(m => m[1] === J('pickem', '-c0d06'));
const THIS_PROJECT = IS_LIVE ? J('pickem', '-c0d06') : 'pickem-c0d06';
const ALLOWED = new Set(IS_LIVE ? ['FABLE-BRIEF.md', '.gitignore'] : ['FABLE-BRIEF.md', '.gitignore', 'make_staging.py']);   // accepted exceptions (Lee, Nov 10 2026)
const LIVE = IS_LIVE ? [
  ['the test project id', J('pickem', '-staging')],
  ['the test sender id', J('7087', '8731', '5809')],
  ['the test join code', J('C3G', 'UC6')],
  ['the test web apiKey', J('AIza', 'SyA8T3')],
  ['the test site', J('staging', '.nflweeklypickem.com')],
  ['the test app id', J('3502c60ea', 'bd0ade5aa7620')],
] : [
  ['the live project id', J('pickem', '-c0d06')],
  ['the live sender id', J('4702', '2258', '2761')],
  ['the live join code', J('REG', '26X')],
  ['the live web apiKey', J('AIza', 'SyB_')],
  ['the live app id', J('1761a27275', 'f7966b62d178')],
];
console.log(IS_LIVE ? 'This is the LIVE copy.' : 'This is the TEST copy.');
for (const [what, needle] of LIVE) {
  const hits = texts.filter(([f, t]) => !ALLOWED.has(f) && t.includes(needle)).map(([f]) => f);
  ok(`${what} appears in no app, script or test file`, hits.length === 0, hits.join(', '));
}

/* ---- what the page and the data file are allowed to carry ---- */
const page = (texts.find(([f]) => f === 'index.html') || [])[1] || '';
const data = (texts.find(([f]) => f === 'firebase-init.js') || [])[1] || '';
const keys = [...(page + data).matchAll(/AIza[0-9A-Za-z_-]{20,}/g)].map(m => m[0]);
ok('the page carries at most one Google web key (the project name tag, not a secret)', new Set(keys).size <= 1, [...new Set(keys)].map(k => k.slice(0, 8) + '...').join(' '));
ok('the page and the data file name this copy\'s project only', [...data.matchAll(/projectId\s*:\s*["']([^"']+)/g)].every(m => m[1] === THIS_PROJECT) && data.includes(THIS_PROJECT), (data.match(/projectId\s*:\s*["'][^"']+/) || [''])[0]);
ok('no email address is written into the page or the data file', !/[A-Za-z0-9._%+-]+@(gmail|yahoo|outlook|hotmail|icloud|aol|proton)\.[a-z.]+/i.test((page + data).replace(/you@email\.com|[a-z.]+@example\.com/gi, '')));
ok('the Worker reads its owner from a secret, never from its own code', !/OWNER_EMAILS\s*=\s*["']/.test((texts.find(([f]) => f === 'worker/league.js') || [])[1] || '') && !/OWNER_EMAILS/.test((texts.find(([f]) => f === 'worker/wrangler.toml') || [])[1] || ''));

/* ---- ignored stays ignored ---- */
const gi = read('.gitignore') || '';
for (const must of ['serviceAccount.json', '.dev.vars', '*.pem', '.env'])
  ok(`.gitignore keeps ${must} out`, gi.split(/\r?\n/).map(l => l.trim()).includes(must), '');
if (how === 'git') {
  const tracked = files.filter(f => /(^|\/)(serviceAccount\.json|\.dev\.vars|\.env)$|firebase-adminsdk|\.pem$/.test(f));
  ok('git is not tracking a key file', tracked.length === 0, tracked.join(', '));
  const big = files.filter(f => /debug\.log$/.test(f));
  ok('git is not tracking a debug log (they can hold request details)', big.length === 0, big.join(', '));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
