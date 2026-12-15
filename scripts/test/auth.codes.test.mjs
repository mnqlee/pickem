/* The one-time sign-in code (v1.52.0). Each section is one of Lee's rules,
   tested end to end through the Worker against the strict CODES fake.
   Setup: worker/auth.js -> /tmp/auth.mjs; codes.js, league.js, push.js ->
   /tmp; a test key at /tmp/test_key.pem (see README).
   AUTH_FILE overrides the auth module path (used by the break runs). */
import fs from 'node:fs';
import { makeCodes } from './codes-fake.mjs';

const KEY = fs.readFileSync('/tmp/test_key.pem', 'utf8');
const SA = JSON.stringify({ client_email: 'sa@t.iam.gserviceaccount.com', private_key: KEY });

let sent = [];
globalThis.fetch = async (url, opt) => {
  if (String(url).includes('resend.com')) {
    const b = JSON.parse(opt.body);
    sent.push({ to: b.to[0], pin: b.subject.split(' ')[0], body: opt.body });
    return { ok: true, status: 200, text: async () => '{}' };
  }
  throw new Error('unexpected fetch ' + url);
};

const worker = (await import(process.env.AUTH_FILE || '/tmp/auth.mjs')).default;

function makeKV() {
  const store = new Map();
  return { store,
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v) { store.set(k, v); },
    async delete(k) { store.delete(k); } };
}
let PINS, SESSIONS, CODES, LIMITS = {};
const env = () => ({ PINS, SESSIONS, CODES, SA_JSON: SA, RESEND_KEY: 'k',
                     FROM_EMAIL: 'a@b.com', APP_ORIGIN: 'https://x.com', ...LIMITS });
const denyFor = pre => ({ limit: async ({ key }) => ({ success: !key.startsWith(pre) }) });
let ipN = 0;
const call = (path, body, hdr = {}) => worker.fetch(new Request('https://x.com' + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.' + (ipN++ % 250), ...hdr },
  body: JSON.stringify(body) }), env());
const ask = e => call('/api/request-code', { email: e });
const verify = (e, code) => call('/api/verify-code', { email: e, code });
const cool = e => PINS.store.delete('rl:' + e);         // skip the 45s resend cooldown
const sessions = () => [...SESSIONS.store.keys()].filter(k => k.startsWith('s:')).length;

let pass = 0, fail = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ok   ' + n); }
  else { fail++; fails.push(n); console.log('  FAIL ' + n + (x ? '  -> ' + x : '')); } };
const reset = () => { PINS = makeKV(); SESSIONS = makeKV(); CODES = makeCodes(); sent = []; LIMITS = {}; };
const E = 'anconalee@yahoo.com';
const pin = () => sent[sent.length - 1].pin;
const other = p => String((+p + 1) % 1000000).padStart(6, '0');
const body = async r => { try { return await r.json(); } catch { return {}; } };

/* The OLD derived code (live v1.50 and before), rebuilt here so we can
   prove it no longer opens anything. */
async function oldPin(email, t = Date.now()) {
  const raw = new TextEncoder().encode('pickem-pin-v1|' + JSON.parse(SA).private_key);
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key,
    new TextEncoder().encode(`${email}|${Math.floor(t / 1000 / 300)}`)));
  const n = ((sig[0] & 0x7f) << 24 | sig[1] << 16 | sig[2] << 8 | sig[3]) % 1000000;
  return String(n).padStart(6, '0');
}

/* ------------------------------------------------------------------ */
console.log('\n1. No code exists until someone asks for one');
reset();
{
  const r = await verify(E, '123456');
  const d = await body(r);
  ok('a guess with no request is refused as dead', r.status === 400 && d.error === 'code_dead', JSON.stringify(d));
  const o = await verify(E, await oldPin(E));
  ok('the old derived code is refused with no request', o.status === 400);
  await ask(E);
  const o2 = await verify(E, await oldPin(E));
  ok('the old derived code is refused even after a request', o2.status === 400 || pin() === await oldPin(E));
  ok('no session was made by any of that', sessions() === 0, String(sessions()));
}

console.log('\n2. A code works once');
reset();
{
  await ask(E);
  const p = pin();
  const a = await verify(E, p);
  ok('first use signs in', a.status === 200, String(a.status));
  const b = await verify(E, p);
  const d = await body(b);
  ok('second use is refused as dead', b.status === 400 && d.error === 'code_dead', JSON.stringify(d));
  ok('exactly one session', sessions() === 1, String(sessions()));
}

console.log('\n3. Five wrong tries kill the code, four do not');
reset();
{
  await ask(E);
  const p = pin();
  const lefts = [];
  for (let i = 0; i < 4; i++) lefts.push((await body(await verify(E, other(p)))).left);
  ok('wrong tries count down 4, 3, 2, 1', lefts.join() === '4,3,2,1', lefts.join());
  ok('after 4 wrong the right code still signs in', (await verify(E, p)).status === 200);
}
reset();
{
  await ask(E);
  const p = pin();
  for (let i = 0; i < 4; i++) await verify(E, other(p));
  const fifth = await body(await verify(E, other(p)));
  ok('the 5th wrong try says the code is dead', fifth.error === 'code_dead', JSON.stringify(fifth));
  const r = await verify(E, p);
  ok('after 5 wrong the right code is refused', r.status === 400 && (await body(r)).error === 'code_dead');
  ok('and the record is gone', CODES.objects.get('id:' + E).store.size === 0);
}

console.log('\n4. Ten minutes, measured from the request');
reset();
{
  const realNow = Date.now;
  let t = 1760000000000;
  globalThis.Date.now = () => t;
  try {
    await ask(E);
    const p = pin();
    t += 9 * 60000 + 59000;
    ok('works at 9:59', (await verify(E, p)).status === 200);
    cool(E); await ask(E);
    const p2 = pin();
    t += 10 * 60000 + 1000;
    const r = await verify(E, p2);
    ok('refused at 10:01', r.status === 400 && (await body(r)).error === 'code_dead');
  } finally { globalThis.Date.now = realNow; }
}

console.log('\n5. Asking again replaces the old code');
reset();
{
  await ask(E);
  const first = pin();
  cool(E); await ask(E);
  const second = pin();
  if (first === second) { cool(E); await ask(E); }    // 1-in-a-million: draw again
  const r = await verify(E, first);
  ok('the earlier code is refused', r.status === 400, String(r.status));
  ok('the newer code signs in', (await verify(E, pin())).status === 200);
}
reset();
{
  await ask(E);
  const p = pin();
  const again = await body(await ask(E));             // inside the 45s cooldown
  ok('a repeat ask inside 45s sends nothing new', again.throttled === true && sent.length === 1);
  ok('and leaves the code in the inbox working', (await verify(E, p)).status === 200);
}

console.log('\n6. Twenty right guesses at once make exactly one session');
reset();
{
  await ask(E);
  const p = pin();
  const rs = await Promise.all(Array.from({ length: 20 }, () => verify(E, p)));
  const wins = rs.filter(r => r.status === 200).length;
  ok('exactly one 200', wins === 1, String(wins));
  ok('exactly one session stored', sessions() === 1, String(sessions()));
}

console.log('\n7. Fifty wrong guesses at once are all counted');
reset();
{
  await ask(E);
  const p = pin();
  const rs = await Promise.all(Array.from({ length: 50 }, (_, i) =>
    verify(E, String((+p + 1 + i) % 1000000).padStart(6, '0'))));
  ok('none of them signed in', rs.every(r => r.status !== 200));
  ok('the right code is refused afterwards (all 50 counted, not 1)', (await verify(E, p)).status === 400);
}
reset();
{
  await ask(E);
  const p = pin();
  await Promise.all(Array.from({ length: 4 }, () => verify(E, other(p))));
  const rec = JSON.parse(CODES.objects.get('id:' + E).store.get('code'));
  ok('four parallel wrong tries count exactly four', rec.wrong === 4, String(rec.wrong));
  ok('and the right code still gets in', (await verify(E, p)).status === 200);
}

console.log('\n8. Codes belong to one address');
reset();
{
  await ask(E);
  const p = pin();
  cool('b@x.com');
  const r = await verify('b@x.com', p);
  ok("A's code does not open B", r.status === 400);
  ok("and B's attempt did not touch A's code", (await verify(E, p)).status === 200);
}
reset();
{
  await ask('lee.smith+pool@gmail.com');
  const r = await verify('LeeSmith@gmail.com', pin());
  ok('gmail dots and +tag reach the same code', r.status === 200, String(r.status));
}
reset();
{
  await ask('lee+x@corp.com');
  const r = await verify('lee@corp.com', pin());
  ok('a non-gmail +tag is a different address', r.status === 400);
}

reset();
{
  // Defence in depth: the same six digits for two addresses hash differently,
  // so one address's stored hash can never stand in for another's.
  const real = crypto.getRandomValues.bind(crypto);
  crypto.getRandomValues = a => { a[0] = 123456; return a; };
  try { await ask(E); await ask('b@x.com'); } finally { crypto.getRandomValues = real; }
  const hA = JSON.parse(CODES.objects.get('id:' + E).store.get('code')).h;
  const hB = JSON.parse(CODES.objects.get('id:b@x.com').store.get('code')).h;
  ok('the same digits hash differently for two addresses', hA !== hB);
}

console.log('\n9. Storage down: refused, no fallback');
reset();
{
  CODES.down = true;
  const r = await ask(E);
  ok('asking answers try_again', r.status === 503 && (await body(r)).error === 'try_again');
  ok('and sends no email', sent.length === 0, String(sent.length));
  CODES.down = false; await ask(E); const p = pin(); CODES.down = true;
  const v = await verify(E, p);
  ok('a right code answers try_again while down', v.status === 503 && (await body(v)).error === 'try_again');
  ok('the old derived code does not get in while down', (await verify(E, await oldPin(E))).status !== 200);
  ok('no session while down', sessions() === 0);
  CODES.down = false;
  ok('the code still works once storage is back', (await verify(E, p)).status === 200);
}

reset();
{
  CODES.refuseIssue = true;
  const r = await ask(E);
  ok('a code the box would not store is never mailed', r.status === 503 && sent.length === 0,
     r.status + ' sent ' + sent.length);
}

console.log('\n10. Leading zeros');
reset();
{
  const real = crypto.getRandomValues.bind(crypto);
  const queue = [4294000000, 4294967295, 42];        // two over the limit, then 42
  crypto.getRandomValues = a => { a[0] = queue.length ? queue.shift() : 7; return a; };
  try { await ask(E); } finally { crypto.getRandomValues = real; }
  ok('values over the limit are redrawn, so the code is 000042', pin() === '000042', pin());
  ok('the email shows all six digits', sent[0].body.includes('000042'));
  ok('000042 signs in', (await verify(E, '000042')).status === 200);
}
reset();
{
  const real = crypto.getRandomValues.bind(crypto);
  crypto.getRandomValues = a => { a[0] = 42; return a; };
  try { await ask(E); } finally { crypto.getRandomValues = real; }
  ok('the number 42 without its zeros is refused', (await verify(E, '42')).status === 400);
}

console.log('\n11. A signed-in player is unaffected');
reset();
{
  await ask(E);
  const v = await verify(E, pin());
  const sid = (v.headers.get('Set-Cookie') || '').match(/ps_session=([^;]+)/)[1];
  cool(E); await ask(E);
  for (let i = 0; i < 6; i++) await verify(E, other(pin()));
  const s = await worker.fetch(new Request('https://x.com/api/session', {
    headers: { Cookie: 'ps_session=' + sid } }), env());
  ok('new requests and wrong guesses do not sign them out', s.status === 200, String(s.status));
}

console.log('\n12. The stored record holds no readable code');
reset();
{
  await ask(E);
  const p = pin();
  const raw = CODES.objects.get('id:' + E).store.get('code');
  ok('the digits are not stored', !raw.includes(p), raw);
  ok('only a 64-character hash is', JSON.parse(raw).h.length === 64);
  ok('nothing in KV holds the code either', ![...PINS.store.values()].some(v => String(v).includes(p)));
}

console.log('\n13. A throttled guesser cannot use up the owner\'s tries');
for (const pre of ['pinip:', 'pin:']) {
  reset();
  await ask(E);
  const p = pin();
  LIMITS = { PINS_LIMITER: denyFor(pre) };
  const rs = [];
  for (let i = 0; i < 10; i++) rs.push((await verify(E, other(p))).status);
  ok(`with ${pre} limited, 10 wrong guesses are refused 429`, rs.every(x => x === 429), rs.join());
  const rec = JSON.parse(CODES.objects.get('id:' + E).store.get('code'));
  ok(`and none of them counted (${pre})`, rec.wrong === 0, String(rec.wrong));
  ok(`and the owner's right code still wins (${pre})`, (await verify(E, p)).status === 200);
}
reset();
{
  await ask(E);
  const p = pin();
  await PINS.put('attip:6.6.6.6', '30');
  const r = await call('/api/verify-code', { email: E, code: other(p) }, { 'CF-Connecting-IP': '6.6.6.6' });
  const rb = await body(r);
  ok('an IP over its lock is refused as locked', r.status === 429 && rb.error === 'locked', r.status + ' ' + JSON.stringify(rb));
  ok('without using a try', JSON.parse(CODES.objects.get('id:' + E).store.get('code')).wrong === 0);
}

console.log('\n14. After a code dies, asking again really sends one');
reset();
{
  await ask(E);
  const p = pin();
  for (let i = 0; i < 5; i++) await verify(E, other(p));     // own typos kill it, inside 45s
  const again = await body(await ask(E));
  ok('the next ask is not told "already on its way"', again.throttled !== true, JSON.stringify(again));
  ok('a new email went out', sent.length === 2, String(sent.length));
  ok('and the new code signs in', (await verify(E, pin())).status === 200);
}
reset();
{
  await ask(E);
  await verify(E, pin());
  const again = await body(await ask(E));
  ok('after signing in, asking again sends a new code', again.throttled !== true && sent.length === 2);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('FAILURES:\n  ' + fails.join('\n  ')); process.exit(1); }
