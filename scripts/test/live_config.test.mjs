/* v1.85.0 THE LIVE COPY'S SETTINGS (moving live onto the league build).
   Runs only in the live copy (where worker/wrangler-live.toml exists); in
   the test copy it says so and passes, and staging_config.test.mjs does
   that copy's job. Checks every line that decides where the live Workers
   read, write and route, that the page is the real one (no TEST bar, the
   main pool's code, leagues closed this season) and that nothing points at
   the test copy. Part 2 breaks each file on purpose and the named checks
   must go red.

     node scripts/test/live_config.test.mjs     (NOMUT=1 skips part 2) */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const W = path.join(ROOT, 'worker');
if (!fs.existsSync(path.join(W, 'wrangler-live.toml'))) {
  console.log('This is the test copy (no worker/wrangler-live.toml): nothing to check here.\n\n0 passed, 0 failed');
  process.exit(0);
}
const J = (...p) => p.join('');
const LIVE_CODE = J('REG', '26X');
const LIVE_APP = J('1:4702', '22582761:web:', '1761a27275', 'f7966b62d178');
const LIVE_PROJECT = J('pickem', '-c0d06');
const LIVE_PINS = J('56aa4bf7', 'ae2244ef97000e51d0e0c4e5');
const LIVE_SESSIONS = J('15a1d88c', '2a5045fcacae2f207d09b401');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const FILES = { auth: read('worker/wrangler.toml'), cron: read('worker/wrangler-live.toml'), page: read('index.html'),
  data: read('firebase-init.js'), msw: read('firebase-messaging-sw.js'), manifest: read('manifest.json'),
  rules: read('firestore.rules'), legal: read('legal.js') };

/* Just enough TOML: top-level keys, [vars], [[kv_namespaces]], [[routes]], [[unsafe.bindings]],
   [[durable_objects.bindings]], [[migrations]], [triggers]. Comments ignored. */
function toml(src) {
  const out = { top: {}, vars: {}, kv: [], routes: [], unsafe: [], dobj: [], mig: [], crons: [], raw: src.split('\n').filter(l => !/^\s*#/.test(l)).join('\n') };
  let sec = 'top', cur = null;
  for (const line0 of src.split('\n')) {
    const line = line0.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    let m;
    if ((m = line.match(/^\[\[(.+)\]\]$/))) { sec = m[1]; cur = {};
      ({ kv_namespaces: out.kv, routes: out.routes, 'unsafe.bindings': out.unsafe, 'durable_objects.bindings': out.dobj, migrations: out.mig })[sec]?.push(cur); continue; }
    if ((m = line.match(/^\[(.+)\]$/))) { sec = m[1]; cur = null; continue; }
    if (!(m = line.match(/^([A-Za-z_]+)\s*=\s*(.+)$/))) continue;
    const k = m[1], raw = m[2].trim();
    const v = raw.startsWith('"') ? raw.slice(1, raw.lastIndexOf('"')) : raw.startsWith('[') ? [...raw.matchAll(/"([^"]*)"/g)].map(x => x[1]) : raw;
    if (sec === 'top') out.top[k] = v;
    else if (sec === 'vars') out.vars[k] = v;
    else if (sec === 'triggers' && k === 'crons') out.crons = v;
    else if (cur) cur[k] = v;
  }
  return out;
}

function suite(F) {
  const out = {}, notes = {};
  const ok = (n, c, x = '') => { out[n] = !!c; if (!c) notes[n] = String(x).slice(0, 200); };
  const a = toml(F.auth), l = toml(F.cron);
  ok('sign-in Worker: it is poolsheet-auth', a.top.name === 'poolsheet-auth' && a.top.main === 'auth.js', a.top.name);
  ok('sign-in Worker: the desk writes to the live project', a.vars.GCP_PROJECT === LIVE_PROJECT, a.vars.GCP_PROJECT);
  ok('sign-in Worker: it answers only on nflweeklypickem.com/api/*', a.routes.length === 1 && a.routes[0].pattern === 'nflweeklypickem.com/api/*', JSON.stringify(a.routes));
  ok('sign-in Worker: links in its emails open the live app', a.vars.APP_ORIGIN === 'https://nflweeklypickem.com', a.vars.APP_ORIGIN);
  const kv = Object.fromEntries(a.kv.map(k => [k.binding, k.id]));
  ok('sign-in Worker: the same sessions store as today, so nobody is signed out', kv.SESSIONS === LIVE_SESSIONS, kv.SESSIONS);
  ok('sign-in Worker: the same codes store as today', kv.PINS === LIVE_PINS, kv.PINS);
  ok('sign-in Worker: leagues are closed this season', a.vars.LEAGUES_OPEN === 'false', a.vars.LEAGUES_OPEN);
  ok('sign-in Worker: the 2026 season', a.vars.SEASON === '2026', a.vars.SEASON);
  const rl = Object.fromEntries(a.unsafe.map(u => [u.name, u.namespace_id]));
  ok('sign-in Worker: all three rate limits, on live\'s own counters', rl.PINS_LIMITER === '1001' && rl.SEND_LIMITER === '1002' && !!rl.REPORT_LIMITER && !['2001', '2002', '2003'].includes(rl.REPORT_LIMITER), JSON.stringify(rl));
  ok('sign-in Worker: the one-time code store and its migration', a.dobj.some(d => d.name === 'CODES' && d.class_name === 'CodeBox') && a.mig.some(m => m.tag === 'v1-codes'), JSON.stringify([a.dobj, a.mig]));
  ok('sign-in Worker: no owner address written into the file', !/OWNER_EMAILS\s*=/.test(a.raw));
  ok('scores Worker: it is pickem-live, running live.js, on the live project', l.top.name === 'pickem-live' && l.top.main === 'live.js' && l.vars.GCP_PROJECT === LIVE_PROJECT, JSON.stringify([l.top, l.vars.GCP_PROJECT]));
  ok('scores Worker: reminders only, every five minutes (ESPN blocks Workers)', JSON.stringify(l.crons) === '["*/5 * * * *"]', JSON.stringify(l.crons));
  ok('scores Worker: the same sessions store as sign-in', l.kv.length === 1 && l.kv[0].binding === 'SESSIONS' && l.kv[0].id === LIVE_SESSIONS, JSON.stringify(l.kv));
  ok('scores Worker: it asks GitHub about the live repo only, and holds no token', l.vars.GH_REPO === 'mnqlee/pickem' && !/GH_TOKEN\s*=/.test(l.raw), l.vars.GH_REPO);
  ok('the page: no TEST COPY bar and search engines may index it', !/testCopyBar|TEST COPY/.test(F.page) && !/noindex/.test(F.page) && !/<title>\[TEST\]/.test(F.page));
  ok('the page: a player with no code lands in the live pool', F.page.includes("const DEFAULT_JOIN='" + LIVE_CODE + "';"));
  ok('the page: leagues closed this season', /const LEAGUES_OPEN_DEFAULT=false;/.test(F.page));
  ok('the data file and the push worker name the live project only', [...(F.data + F.msw).matchAll(/projectId:\s*"([^"]+)"/g)].every(m => m[1] === LIVE_PROJECT) && (F.data + F.msw).split(`projectId: "${LIVE_PROJECT}"`).length === 3);
  ok('the app id is live\'s, whole, in the data file and the push worker (alerts need it)', F.data.includes('appId: "' + LIVE_APP + '"') && F.msw.includes('appId: "' + LIVE_APP + '"'), (F.data.match(/appId: "[^"]*"/) || [''])[0]);
  ok('the push key is live\'s', /const VAPID_KEY = "BHd0epdIuyVNZK2ly8EKsZ3QUB/.test(F.data));
  ok('rules: one join code at a time stays readable for the switch-over (the old page signs in that way), never the list', /allow get:   if signedIn\(\);       \/\/ SWITCH-OVER \(Dec 2026\)/.test(F.rules) && /match \/joinCodes\/\{code\} \{[\s\S]*?allow list:  if false;[\s\S]*?allow write: if false;/.test(F.rules));
  ok('privacy text: players write to help@nflweeklypickem.com, a real address', /export const CONTACT = 'help@nflweeklypickem\.com';/.test(F.legal) && !/example\.com/.test(F.legal), (F.legal.match(/CONTACT = [^\n]*/) || [''])[0]);
  ok('the home screen name has no TEST in it', !/TEST/.test(F.manifest) && /"short_name": "Pick/.test(F.manifest), F.manifest.slice(0, 120));
  const staging = [J('pickem', '-staging'), J('staging', '.nflweeklypickem'), J('poolsheet-auth', '-staging'), J('8094ec47', 'f2f9417abc3d62af9c0da6c5'), J('f5506622', 'c3c04d37b2b760aa3416f4bf'), J('AIza', 'SyA8T3'), J('7087', '8731', '5809')];
  const hit = staging.filter(m => Object.values(F).some(t => t.includes(m)));
  ok('nothing in these files points at the test copy', hit.length === 0, hit.join(' '));
  return { out, notes };
}

const BREAKS = [
  ['C1', 'auth', 'the desk writes to the test project', `GCP_PROJECT = "${LIVE_PROJECT}"`, 'GCP_PROJECT = "' + J('pickem', '-staging') + '"', ['sign-in Worker: the desk writes to the live project', 'nothing in these files points at the test copy']],
  ['C2', 'auth', 'a fresh sessions store signs everyone out', `id = "${LIVE_SESSIONS}"`, 'id = "0000000000000000000000000000000a"', ['sign-in Worker: the same sessions store as today, so nobody is signed out']],
  ['C3', 'auth', 'leagues left open', 'LEAGUES_OPEN = "false"', 'LEAGUES_OPEN = "true"', ['sign-in Worker: leagues are closed this season']],
  ['C4', 'auth', 'the code store dropped', 'class_name = "CodeBox"', 'class_name = "Nothing"', ['sign-in Worker: the one-time code store and its migration']],
  ['C5', 'auth', 'the report limiter shares the test copy\'s counter', 'namespace_id = "1003"', 'namespace_id = "2003"', ['sign-in Worker: all three rate limits, on live\'s own counters']],
  ['C6', 'cron', 'the every-minute scores cron comes back', 'crons = ["*/5 * * * *"]', 'crons = ["* * * * *", "*/5 * * * *"]', ['scores Worker: reminders only, every five minutes (ESPN blocks Workers)']],
  ['C7', 'page', 'the page ships with leagues open', 'const LEAGUES_OPEN_DEFAULT=false;', 'const LEAGUES_OPEN_DEFAULT=true;', ['the page: leagues closed this season']],
  ['C8', 'page', 'the wrong main pool', "const DEFAULT_JOIN='" + LIVE_CODE + "';", "const DEFAULT_JOIN='" + J('C3G', 'UC6') + "';", ['the page: a player with no code lands in the live pool']],
  ['C9', 'auth', 'the route answers on the test site', 'pattern = "nflweeklypickem.com/api/*"', 'pattern = "' + J('staging', '.nflweeklypickem.com') + '/api/*"', ['sign-in Worker: it answers only on nflweeklypickem.com/api/*', 'nothing in these files points at the test copy']],
  ['C10', 'rules', 'the old page cannot sign in (strict line shipped too early)', 'allow get:   if signedIn();       // SWITCH-OVER', 'allow get:   if false;       // SWITCH-OVER', ['rules: one join code at a time stays readable for the switch-over (the old page signs in that way), never the list']],
  ['C11', 'legal', 'the stand-in address ships', "export const CONTACT = 'help@nflweeklypickem.com';", "export const CONTACT = 'help@example.com';", ['privacy text: players write to help@nflweeklypickem.com, a real address']],
  ['C12', 'data', 'a half-swapped app id (the test copy\'s hash)', 'appId: "' + LIVE_APP + '"', 'appId: "' + J('1:4702', '22582761:web:', '3502c60ea', 'bd0ade5aa7620') + '"', ['the app id is live\'s, whole, in the data file and the push worker (alerts need it)']],
];

let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
console.log('1. The live copy\'s settings, as they are');
const base = suite(FILES);
for (const [n, g] of Object.entries(base.out)) say(g, n, base.notes[n] || '');
if (!process.env.NOMUT) {
  console.log('\n2. Broken on purpose: the named checks must go red');
  for (const [id, file, what, find, rep, expect] of BREAKS) {
    const hits = FILES[file].split(find).length - 1;
    if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times in ${file}, needs exactly 1`); continue; }
    const r = suite({ ...FILES, [file]: FILES[file].replace(find, rep) }).out;
    const missed = expect.filter(x => r[x] !== false);
    say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
