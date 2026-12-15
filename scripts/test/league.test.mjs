/* THE LEAGUE DESK: worker/league.js through worker/auth.js (v1.48.0).

   Runs the REAL Worker code. Three things are faked, and each fake is as
   strict as the real thing (a stand-in that accepts anything is how the
   result notifications failed for weeks with green tests):

     Firestore's REST API  only the exact calls the desk makes are
                           understood; anything else THROWS. Commits are
                           all-or-nothing and honour "must not exist".
     Cloudflare KV         a Map.
     Resend                records the sign-in code so the test can sign
                           people in the way a person does.

   No network, no Firebase, no credentials: the service-account key is
   made fresh in memory on every run.

   The Worker files are copied to a fresh temp folder on EVERY run and
   imported from there, so this can never grade a stale copy (the /tmp
   trap in scripts/test/README.md).

     node scripts/test/league.test.mjs
     NOMUT=1 node scripts/test/league.test.mjs     skip part 2

   Part 2 breaks league.js on purpose, one line at a time, in a temp copy,
   and requires the named checks to go red. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.resolve(HERE, '../../worker');
const AUTH_SRC = fs.readFileSync(path.join(WORKER, 'auth.js'), 'utf8');
const LEAGUE_SRC = fs.readFileSync(path.join(WORKER, 'league.js'), 'utf8');
const PUSH_SRC = fs.readFileSync(path.join(WORKER, 'push.js'), 'utf8');
const CODES_SRC = fs.readFileSync(path.join(WORKER, 'codes.js'), 'utf8');   // v1.52.0 one-time codes
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-league-'));

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const SA = JSON.stringify({ client_email: 'sa@test.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
const PROJECT = 'pickem-unit-test';
const ROOT = `projects/${PROJECT}/databases/(default)/documents`;
const API = `https://firestore.googleapis.com/v1/${ROOT}`;

/* The Worker keeps its Google token for an hour, across every world of one
   run, so what it asked Google for is noted here, not per world. */
let SCOPE_SEEN = '';
let n = 0;
async function load(leagueSrc, pushSrc = PUSH_SRC, authSrc = AUTH_SRC) {
  const dir = path.join(TMP, 'v' + (n++));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'auth.mjs'), authSrc.replace("'./league.js'", "'./league.mjs'")
    .replaceAll("'./codes.js'", "'./codes.mjs'"));
  fs.writeFileSync(path.join(dir, 'codes.mjs'), CODES_SRC);
  fs.writeFileSync(path.join(dir, 'league.mjs'), leagueSrc.replace("'./push.js'", "'./push.mjs'"));
  fs.writeFileSync(path.join(dir, 'push.mjs'), pushSrc);
  const auth = await import(pathToFileURL(path.join(dir, 'auth.mjs')).href);
  const league = await import(pathToFileURL(path.join(dir, 'league.mjs')).href);
  const codes = await import(pathToFileURL(path.join(dir, 'codes.mjs')).href);
  return { worker: auth.default, league, handleBox: codes.handleBox };
}

/* ---------- one world: a database, two KVs, a mailbox ---------- */
/* The sign-in code box (v1.52.0): one store per address, one request at a
   time, running the real rules from worker/codes.js. */
function makeCodeBoxes(handleBox) {
  const objs = new Map();
  return { idFromName: n => n, get(id) {
    if (!objs.has(id)) objs.set(id, { m: new Map(), q: Promise.resolve() });
    const o = objs.get(id);
    const storage = { async get(k) { return o.m.has(k) ? JSON.parse(o.m.get(k)) : undefined; },
      async put(k, v) { o.m.set(k, JSON.stringify(v)); }, async delete(k) { o.m.delete(k); } };
    return { fetch(url, init) {
      const run = o.q.then(async () => {
        const out = await handleBox(storage, new URL(url).pathname.slice(1), JSON.parse(init.body || '{}'));
        return { ok: true, status: 200, json: async () => out };
      });
      o.q = run.catch(() => {});
      return run;
    } };
  } };
}
function makeWorld(worker, handleBox) {
  const docs = new Map();            // 'pools/P1' -> typed Firestore fields, exactly as sent
  const kv = () => { const m = new Map(); return { m,
    async get(k) { return m.has(k) ? m.get(k) : null; },
    puts: 0, async put(k, v) { this.puts++; m.set(k, v); }, async delete(k) { m.delete(k); },
    /* As the real KV lists: by prefix, in key order, in pages. */
    async list({ prefix = '', cursor } = {}) { const all = [...m.keys()].filter(k => k.startsWith(prefix)).sort();
      const from = cursor ? +cursor : 0, page = all.slice(from, from + 2);
      return { keys: page.map(name => ({ name })), list_complete: from + 2 >= all.length, cursor: String(from + 2) }; } }; };
  const W = { docs, PINS: kv(), SESSIONS: kv(), sent: [], urls: [], down: false,
              failCommits: 0, commits: 0, pushes: [], fcmDead: [], fcmDown: false, fcmCalls: 0, scope: '', limit: Infinity, used: {}, owner: 'lee@yahoo.com', project: PROJECT };
  /* v1.72.0 WHEN EACH DOCUMENT LAST CHANGED, as Firestore stamps it, so a
     write that must find a document unchanged (currentDocument.updateTime)
     is graded as the real one grades it. W.touch(k) is "someone else wrote
     it in between"; W.onCommit runs once, just before the next commit. */
  const ut = new Map(); let tick = 0;
  const stamp = k => ut.set(k, new Date(Date.UTC(2026, 0, 1) + (++tick)).toISOString());
  const utOf = k => ut.get(k) || '2025-12-31T00:00:00.000Z';
  W.touch = stamp; W.onCommit = null; W.batchGets = 0;
  const res = (status, body) => ({ ok: status >= 200 && status < 300, status,
    json: async () => body, text: async () => JSON.stringify(body) });
  const direct = (parent, col) => [...docs.keys()].filter(k => {
    const pre = parent ? parent.replace(/^\//, '') + '/' : '';
    return k.startsWith(pre + col + '/') && !k.slice((pre + col + '/').length).includes('/');
  });

  W.fetch = async (url, opt = {}) => {
    url = String(url);
    if (url.includes('resend.com')) {
      const b = JSON.parse(opt.body); W.sent.push({ to: b.to[0], pin: b.subject.split(' ')[0], subject: b.subject, text: b.text, html: b.html });
      return res(200, {});
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      if (!/assertion=[\w-]+\.[\w-]+\.[\w-]+/.test(opt.body || '')) throw new Error('token request without a signed assertion');
      /* What the desk asked Google for. The messaging stand-in below
         refuses a token that was not asked for with the messaging scope,
         as the real one does. */
      try { SCOPE_SEEN = JSON.parse(Buffer.from(String(opt.body).split('assertion=')[1].split('.')[1], 'base64url').toString()).scope || ''; } catch { SCOPE_SEEN = ''; }
      return res(200, { access_token: 'tok-' + PROJECT, expires_in: 3600 });
    }
    /* FCM, AS STRICT AS THE REAL ONE about the things that have failed in
       production before: the project in the address, the token and its
       scope, an absolute link, and no field it does not know. */
    if (url.startsWith('https://fcm.googleapis.com/')) {
      W.fcmCalls++;
      if (url !== `https://fcm.googleapis.com/v1/projects/${PROJECT}/messages:send` || opt.method !== 'POST') throw new Error('push to an address FCM does not have: ' + url);
      if ((opt.headers || {}).Authorization !== 'Bearer tok-' + PROJECT) return res(401, { error: { status: 'UNAUTHENTICATED' } });
      if (!/firebase\.messaging/.test(SCOPE_SEEN)) return res(403, { error: { status: 'PERMISSION_DENIED', message: 'insufficient scope' } });
      if (W.fcmDown) return res(503, { error: { status: 'UNAVAILABLE' } });
      const b = JSON.parse(opt.body), m = b.message || {}, wp = m.webpush || {};
      const bad = Object.keys(b).join() !== 'message' || Object.keys(m).some(k => !['token', 'notification', 'webpush'].includes(k))
        || typeof m.token !== 'string' || !m.token || !m.notification || Object.keys(m.notification).some(k => !['title', 'body'].includes(k))
        || typeof m.notification.title !== 'string' || typeof m.notification.body !== 'string'
        || Object.keys(wp).some(k => !['fcm_options', 'headers', 'notification'].includes(k))
        || !/^https:\/\//.test((wp.fcm_options || {}).link || '')
        || Object.values(wp.headers || {}).some(v => typeof v !== 'string');
      if (bad) return res(400, { error: { status: 'INVALID_ARGUMENT', message: 'bad message' } });
      if (W.fcmDead.includes(m.token)) return res(404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } });
      W.pushes.push({ token: m.token, title: m.notification.title, body: m.notification.body, link: wp.fcm_options.link, at: W.commits });
      return res(200, { name: 'projects/x/messages/1' });
    }
    if (!url.startsWith('https://firestore.googleapis.com/v1/')) throw new Error('unexpected fetch ' + url);
    W.urls.push(url);
    if ((opt.headers || {}).Authorization !== 'Bearer tok-' + PROJECT) return res(401, { error: 'no token' });
    if (W.down) return res(503, { error: { status: 'UNAVAILABLE' } });
    const method = opt.method || 'GET';

    if (url === API + ':commit' && method === 'POST') {
      W.commits++;
      if (W.onCommit) { const f = W.onCommit; W.onCommit = null; await f(); }
      const { writes } = JSON.parse(opt.body);
      if (!Array.isArray(writes) || !writes.length) throw new Error('commit with no writes');
      if (W.failCommits > 0) { W.failCommits--; return res(409, { error: { status: 'ALREADY_EXISTS' } }); }
      if (W.failJoins && writes.some(w => w.updateMask && (w.updateMask.fieldPaths || []).join() === 'joins')) return res(500, { error: { status: 'INTERNAL' } });
      if (W.failPlays && writes.some(w => w.update && /\/plays\//.test(w.update.name))) return res(500, { error: { status: 'INTERNAL' } });
      if (W.failRoster && writes.some(w => w.update && /snapshots\/roster$/.test(w.update.name))) return res(404, { error: { status: 'NOT_FOUND' } });
      const key = name => { if (!name.startsWith(ROOT + '/')) throw new Error('write outside this project: ' + name); return name.slice(ROOT.length + 1); };
      for (const w of writes) {                       // every precondition first: all or nothing
        const known = Object.keys(w).every(k => ['update', 'delete', 'currentDocument', 'updateMask', 'updateTransforms'].includes(k));
        if (!known || (!w.update && !w.delete)) throw new Error('commit write of a shape the fake does not know: ' + JSON.stringify(Object.keys(w)));
        if (w.currentDocument) {
          const pre = JSON.stringify(w.currentDocument);
          if (Object.keys(w.currentDocument).join() === 'updateTime') {
            const k = key(w.update ? w.update.name : w.delete);
            if (!docs.has(k) || utOf(k) !== w.currentDocument.updateTime) return res(400, { error: { status: 'FAILED_PRECONDITION', message: 'the stored version does not match the required base version' } });
          } else {
            if (w.delete) throw new Error('a delete with a precondition the fake does not know');
            if (pre !== '{"exists":false}' && pre !== '{"exists":true}') throw new Error('unknown precondition');
            if (pre === '{"exists":false}' && docs.has(key(w.update.name))) return res(409, { error: { status: 'ALREADY_EXISTS' } });
            if (pre === '{"exists":true}' && !docs.has(key(w.update.name))) return res(404, { error: { status: 'NOT_FOUND' } });
          }
        }
        /* A field mask, as Firestore reads it: ONLY the named fields
           change. A field sent outside the mask is a mistake, so it throws. */
        if (w.updateMask) {
          const paths = w.updateMask.fieldPaths;
          if (!w.update || !Array.isArray(paths) || !paths.length || Object.keys(w.updateMask).length !== 1) throw new Error('field mask of a shape the fake does not know');
          /* A nested path ('members.u_x') covers that one key of a map;
             every key sent must be named by the mask, at whatever depth. */
          const sent = []; const walk = (o, pre) => Object.entries(o).forEach(([k, v]) => {
            const fp = pre ? pre + '.' + k : k;
            if (paths.includes(fp)) sent.push(fp); else if (v && v.mapValue) walk(v.mapValue.fields || {}, fp); else sent.push('!' + fp); });
          walk(w.update.fields, '');
          const extra = sent.filter(f => f.startsWith('!')).map(f => f.slice(1));
          if (extra.length) throw new Error('field sent outside the mask: ' + extra.join(','));
          if (paths.some(f => f.split('.').some(x => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(x)))) throw new Error('a field path Firestore would need quoted: ' + paths.join());
        }
      }
      for (const w of writes) {
        if (w.delete) { docs.delete(key(w.delete)); ut.delete(key(w.delete)); continue; }
        else {
          for (const v of Object.values(w.update.fields)) if (!v || typeof v !== 'object' || Object.keys(v).length !== 1 || !/Value$/.test(Object.keys(v)[0])) throw new Error('untyped field in a write');
          if (w.updateMask) {
            const cur = JSON.parse(JSON.stringify(docs.get(key(w.update.name)) || {}));
            for (const f of w.updateMask.fieldPaths) {
              const ps = f.split('.'); let src = w.update.fields, dst = cur;
              for (let i = 0; i < ps.length - 1; i++) {
                src = src && src[ps[i]] && src[ps[i]].mapValue ? src[ps[i]].mapValue.fields : null;
                if (!dst[ps[i]] || !dst[ps[i]].mapValue) dst[ps[i]] = { mapValue: { fields: {} } };
                dst = dst[ps[i]].mapValue.fields || (dst[ps[i]].mapValue.fields = {});
              }
              const last = ps[ps.length - 1];
              if (src && last in src) dst[last] = src[last]; else delete dst[last];
            }
            docs.set(key(w.update.name), cur);
          } else docs.set(key(w.update.name), w.update.fields);   // no mask: the WHOLE document is replaced
          stamp(key(w.update.name));
          for (const t of w.updateTransforms || []) {
            if (!t.increment || !('integerValue' in t.increment) || t.fieldPath.includes('.')) throw new Error('a transform the fake does not know');
            const cur = docs.get(key(w.update.name));
            const was = cur[t.fieldPath] && 'integerValue' in cur[t.fieldPath] ? +cur[t.fieldPath].integerValue : 0;
            cur[t.fieldPath] = { integerValue: String(was + +t.increment.integerValue) };
          }
        }
      }
      return res(200, { writeResults: writes.map(() => ({})) });
    }
    let m;
    if ((m = url.match(/^(.*):(runQuery|runAggregationQuery)$/)) && method === 'POST' && m[1].startsWith(API)) {
      const parent = m[1].slice(API.length), body = JSON.parse(opt.body);
      const sq = m[2] === 'runQuery' ? body.structuredQuery : body.structuredAggregationQuery.structuredQuery;
      if (!sq || sq.from.length !== 1 || Object.keys(sq).some(k => !['from', 'where'].includes(k))) throw new Error('query of a shape the fake does not know');
      const filters = !sq.where ? [] : sq.where.fieldFilter ? [sq.where]
        : (sq.where.compositeFilter.op === 'AND' ? sq.where.compositeFilter.filters : (() => { throw new Error('only AND'); })());
      const hits = direct(parent, sq.from[0].collectionId).filter(k => filters.every(f => {
        if (f.fieldFilter.op !== 'EQUAL') throw new Error('only EQUAL filters are understood');
        return JSON.stringify(docs.get(k)[f.fieldFilter.field.fieldPath]) === JSON.stringify(f.fieldFilter.value);
      }));
      if (m[2] === 'runAggregationQuery') {
        if (JSON.stringify(body.structuredAggregationQuery.aggregations) !== '[{"alias":"n","count":{}}]') throw new Error('unknown aggregation');
        return res(200, [{ result: { aggregateFields: { n: { integerValue: String(hits.length) } } } }]);
      }
      return res(200, hits.length ? hits.map(k => ({ document: { name: `${ROOT}/${k}`, fields: docs.get(k) } })) : [{ readTime: 'now' }]);
    }
    if (method === 'GET' && url.startsWith(API + '/')) {
      const k = url.slice(API.length + 1);
      if (/[?:]/.test(k)) throw new Error('GET of a shape the fake does not know: ' + k);
      return docs.has(k) ? res(200, { name: `${ROOT}/${k}`, fields: docs.get(k), updateTime: utOf(k) }) : res(404, { error: { status: 'NOT_FOUND' } });
    }
    /* v1.72.0 batchGet: found or missing, in no promised order (real
       Firestore streams them as they come), so the order is shuffled. */
    if (url === API + ':batchGet' && method === 'POST') {
      W.batchGets++;
      /* v1.85.0 W.onBatchGet runs once, just before the next batch read: "someone wrote in between two reads". */
      if (W.onBatchGet) { const f = W.onBatchGet; W.onBatchGet = null; f(); }
      const b = JSON.parse(opt.body);
      if (Object.keys(b).join() !== 'documents' || !Array.isArray(b.documents) || !b.documents.length) throw new Error('batchGet of a shape the fake does not know');
      const out = b.documents.map(n => { if (!n.startsWith(ROOT + '/')) throw new Error('read outside this project: ' + n);
        const k = n.slice(ROOT.length + 1);
        return docs.has(k) ? { found: { name: n, fields: docs.get(k), updateTime: utOf(k) }, readTime: 'now' } : { missing: n, readTime: 'now' }; });
      return res(200, out.reverse());
    }
    throw new Error(`Firestore call the fake does not know: ${method} ${url}`);
  };

  W.CODES = makeCodeBoxes(handleBox);
  W.env = () => ({ PINS: W.PINS, SESSIONS: W.SESSIONS, CODES: W.CODES, SA_JSON: SA, RESEND_KEY: 't',
    FROM_EMAIL: 'a@b.com', APP_ORIGIN: 'https://x.com', GCP_PROJECT: W.project, SEASON: '2026',
    ...(W.owner ? { OWNER_EMAILS: W.owner } : {}),
    ...(W.leaguesOpen !== undefined ? { LEAGUES_OPEN: W.leaguesOpen } : {}),
    PINS_LIMITER: { limit: async ({ key }) => { W.used[key] = (W.used[key] || 0) + 1; return { success: W.used[key] <= W.limit }; } },
    /* v1.71.0 the report burst guard: refuses when W.repLimit says so. */
    REPORT_LIMITER: { limit: async ({ key }) => ({ success: !(W.repLimit != null && W.repLimit <= 0) }) } });
  W.call = async (method, route, cookie, body, headers = {}) => {
    globalThis.fetch = W.fetch;
    const r = await worker.fetch(new Request('https://x.com' + route, { method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) }), W.env());
    let data = null; try { data = await r.json(); } catch {}
    return { status: r.status, data };
  };
  /** Sign in the way a person does: ask for a code, read the email, type it. */
  W.signIn = async email => {
    globalThis.fetch = W.fetch;
    const post = (p, b) => worker.fetch(new Request('https://x.com' + p, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }), W.env());
    await post('/api/request-code', { email });
    const pin = W.sent[W.sent.length - 1].pin;
    const r = await post('/api/verify-code', { email, code: pin });
    const d = await r.json();
    return { cookie: (r.headers.get('Set-Cookie') || '').split(';')[0], uid: d.uid };
  };
  W.str = (k, f) => { const d = docs.get(k); return d && d[f] ? Object.values(d[f])[0] : undefined; };
  const typed = v => v === null || v === undefined ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v }
    : Number.isInteger(v) ? { integerValue: String(v) } : v instanceof Date ? { timestampValue: v.toISOString() }
    : Array.isArray(v) ? { arrayValue: { values: v.map(typed) } }
    : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([a, x]) => [a, typed(x)])) } }
    : { stringValue: String(v) };
  W.put = (k, o) => { docs.set(k, Object.fromEntries(Object.entries(o).map(([a, v]) => [a, typed(v)]))); W.touch(k); };
  return W;
}

/* ---------- the checks. Returns { name: true|false } ---------- */
async function suite({ worker, league, handleBox }) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('duplicate check name: ' + name); out[name] = !!cond; if (!cond && note) notes[name] = note; };
  const world = () => makeWorld(worker, handleBox);
  const J = JSON.stringify;

  { // 1. the front door
    const W = world(); const lee = await W.signIn('lee@yahoo.com');
    for (const [m, r] of [['GET', '/me'], ['GET', '/commissioners'], ['POST', '/commissioners'], ['POST', '/commissioners/remove'], ['GET', '/players?pool=P1'], ['POST', '/handover'], ['POST', '/create'], ['POST', '/join']]) {
      const a = await W.call(m, '/api/league' + r, null, m === 'POST' ? {} : undefined);
      ok(`signed out: ${m} ${r} answers 401`, a.status === 401, a.status);
    }
    ok('signed out: nothing was read from the database', W.urls.length === 0, W.urls.length);
    ok('an unknown desk address answers 404', (await W.call('GET', '/api/league/nope', lee.cookie)).status === 404);
    ok('GET on a POST-only address answers 405', (await W.call('GET', '/api/league/create', lee.cookie)).status === 405);
    ok('POST to /me answers 405', (await W.call('POST', '/api/league/me', lee.cookie, {})).status === 405);
    const plain = await W.call('POST', '/api/league/join', lee.cookie, J({ code: 'ABC234', name: 'Lee' }), { 'Content-Type': 'text/plain' });
    ok('a POST that is not application/json answers 400 (no cross-site button presses)', plain.status === 400, plain.status);
    ok('a made-up cookie answers 401', (await W.call('GET', '/api/league/me', 'ps_session=not-a-real-one')).status === 401);
    const old = await worker.fetch(new Request('https://x.com/api/session', { headers: { Cookie: lee.cookie } }), W.env());
    ok('the sign-in Worker itself still answers /api/session', old.status === 200, old.status);
    W.project = ''; const nc = await W.call('GET', '/api/league/me', lee.cookie);
    ok('with no project configured it answers 500 and reads nothing', nc.status === 500 && W.urls.length === 0, nc.status);
  }

  { // 2. who is the owner
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const ann = await W.signIn('ann@yahoo.com');
    const me = await W.call('GET', '/api/league/me', lee.cookie);
    ok('the owner address is the owner', me.status === 200 && me.data.owner === true, J(me.data));
    ok('the owner may start leagues without being made a commissioner', me.data.commissioner === true);
    ok('/me reports the limits (3 leagues, 40 players)', me.data.leagueLimit === 3 && me.data.maxPlayers === 40, J(me.data));
    const am = await W.call('GET', '/api/league/me', ann.cookie);
    ok('anybody else is not the owner', am.data.owner === false && am.data.commissioner === false, J(am.data));
    ok('a non-owner cannot list commissioners', (await W.call('GET', '/api/league/commissioners', ann.cookie)).status === 403);
    const add = await W.call('POST', '/api/league/commissioners', ann.cookie, { email: 'ann@yahoo.com' });
    ok('a non-owner cannot make a commissioner (not even themselves)', add.status === 403 && ![...W.docs.keys()].some(k => k.startsWith('commissioners/')), add.status);
    ok('a non-owner cannot remove a commissioner', (await W.call('POST', '/api/league/commissioners/remove', ann.cookie, { uid: lee.uid })).status === 403);

    const W2 = world(); W2.owner = ''; const l2 = await W2.signIn('lee@yahoo.com');
    const m2 = await W2.call('GET', '/api/league/me', l2.cookie);
    ok('with no owner secret set, NOBODY is the owner', m2.data.owner === false, J(m2.data));
    ok('with no owner secret set, the owner screen is closed', (await W2.call('GET', '/api/league/commissioners', l2.cookie)).status === 403);

    const W3 = world(); W3.owner = 'someone@else.com, Lee.Smith@gmail.com'; const l3 = await W3.signIn('leesmith@gmail.com');
    ok('the owner secret may hold several addresses, and Gmail dots do not matter', (await W3.call('GET', '/api/league/me', l3.cookie)).data.owner === true);
  }

  { // 3. making and removing commissioners
    const W = world(); const lee = await W.signIn('lee@yahoo.com');
    ok('a malformed address is refused', (await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'not an email' })).status === 400);
    const add = await W.call('POST', '/api/league/commissioners', lee.cookie, { email: ' Craig.Jones@Gmail.com ' });
    ok('Make commissioner answers ok', add.status === 200 && add.data.ok === true && add.data.already === false, J(add.data));
    const craig = await W.signIn('craigjones@gmail.com');
    ok('the record is filed under the SAME uid that address gets when it signs in', add.data.uid === craig.uid && W.docs.has('commissioners/' + craig.uid), add.data.uid + ' vs ' + craig.uid);
    ok('it works before the person has ever signed in (made first, signed in after)', (await W.call('GET', '/api/league/me', craig.cookie)).data.commissioner === true);
    ok('the record says who added them', W.str('commissioners/' + craig.uid, 'addedBy') === lee.uid);
    const when = W.str('commissioners/' + craig.uid, 'addedAt');
    const again = await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'craigjones@gmail.com' });
    ok('making the same person twice says "already" and rewrites nothing', again.data.already === true && W.str('commissioners/' + craig.uid, 'addedAt') === when, J(again.data));
    await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'bob@yahoo.com' });
    const list = await W.call('GET', '/api/league/commissioners', lee.cookie);
    ok('the owner sees the list, sorted by address', list.status === 200 && J(list.data.commissioners.map(c => c.email)) === J(['bob@yahoo.com', 'craigjones@gmail.com']), J(list.data));
    ok('a new commissioner shows no league yet', list.data.commissioners[0].leagues === 0 && list.data.commissioners[0].players === 0);
    ok('remove refuses a uid of the wrong shape', (await W.call('POST', '/api/league/commissioners/remove', lee.cookie, { uid: '../pools/x' })).status === 400);
    const rm = await W.call('POST', '/api/league/commissioners/remove', lee.cookie, { uid: craig.uid });
    ok('Remove takes the record away', rm.status === 200 && !W.docs.has('commissioners/' + craig.uid));
    /* v1.78.0 (Lee, Dec 3 2026): anyone signed in can start a league. */
    ok('a removed commissioner can still start a league, like anyone', (await W.call('POST', '/api/league/create', craig.cookie, { name: 'Sunday Crew', displayName: 'Craig' })).status === 200);
  }

  { // 4. starting a league
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const craig = await W.signIn('craig@yahoo.com'); const ann = await W.signIn('ann@yahoo.com');
    await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'craig@yahoo.com' });
    const yes = await W.call('POST', '/api/league/create', ann.cookie, { name: 'Sunday Crew', displayName: 'Ann' });
    ok('v1.78.0 anyone signed in can start a league, not only a commissioner', yes.status === 200 && !!yes.data.poolId && !W.docs.has('commissioners/' + ann.uid), J(yes.data));
    const before = W.docs.size;
    for (const [why, name] of [['two characters', 'ab'], ['31 characters', 'L'.repeat(31)], ['a symbol', 'Sunday <b>Crew</b>'], ['an emoji', 'Sunday Crew \u{1F3C8}'], ['a blocked word', 'The Shit Show'], ['a disguised blocked word', 'Sh1t Show'], ['not text', 12345]]) {
      const r = await W.call('POST', '/api/league/create', craig.cookie, { name, displayName: 'Craig' });
      ok(`a league name with ${why} is refused`, r.status === 400 && r.data.error === 'bad_name', J(r.data));
    }
    ok('a blocked display name is refused', (await W.call('POST', '/api/league/create', craig.cookie, { name: 'Sunday Crew', displayName: 'F.u.c.k You' })).data.error === 'bad_display_name');
    ok('none of those refusals wrote anything', W.docs.size === before);

    const mk = await W.call('POST', '/api/league/create', craig.cookie, { name: '  Sunday   Crew ', displayName: 'Craig' });
    const id = mk.data.poolId, code = mk.data.code;
    ok('Create league answers with an id and a code', mk.status === 200 && !!id && !!code, J(mk.data));
    ok('the code is six characters with no I, O, 0 or 1', /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(code || ''), code);
    ok('the name is stored tidied', W.str('pools/' + id, 'name') === 'Sunday Crew', W.str('pools/' + id, 'name'));
    ok('the pool records its season, owner, code and 40 player limit',
      W.str('pools/' + id, 'season') === '2026' && W.str('pools/' + id, 'ownerUid') === craig.uid && W.str('pools/' + id, 'joinCode') === code && W.str('pools/' + id, 'maxPlayers') === '40');
    ok('the code points at the pool', W.str('joinCodes/' + code, 'poolId') === id);
    ok('the commissioner is a member of their own league from the first moment',
      W.str(`pools/${id}/members/${craig.uid}`, 'name') === 'Craig' && W.str(`pools/${id}/members/${craig.uid}`, 'code') === code);
    ok('the member record has the four fields the rules allow, no more',
      J(Object.keys(W.docs.get(`pools/${id}/members/${craig.uid}`) || {}).sort()) === J(['code', 'joinedAt', 'name', 'photo']));
    ok('the alerts roster document exists', W.docs.has(`pools/${id}/private/roster`));
    ok('all four records went in ONE all-or-nothing write', W.commits === 3, W.commits);   // 1 commissioner + Ann's league + this one

    const dup = await W.call('POST', '/api/league/create', craig.cookie, { name: 'sunday crew', displayName: 'Craig' });
    ok('the same name twice (any capitals) is refused', dup.status === 409 && dup.data.error === 'name_taken', J(dup.data));
    await W.call('POST', '/api/league/create', craig.cookie, { name: 'League Two', displayName: 'Craig' });
    const third = await W.call('POST', '/api/league/create', craig.cookie, { name: 'League Three', displayName: 'Craig' });
    ok('a third league is allowed', third.status === 200);
    const pools = () => [...W.docs.keys()].filter(k => /^pools\/[^/]+$/.test(k)).length;
    const fourth = await W.call('POST', '/api/league/create', craig.cookie, { name: 'League Four', displayName: 'Craig' });
    ok('a fourth league is refused: three per person', fourth.status === 409 && fourth.data.error === 'league_limit' && pools() === 4, J(fourth.data) + ' pools ' + pools());   // Ann's one and Craig's three
    const me = await W.call('GET', '/api/league/me', craig.cookie);
    ok('/me lists my three leagues with their codes and player counts', me.data.leagues.length === 3 && me.data.leagues.every(l => l.players === 1 && /^.{6}$/.test(l.code)), J(me.data.leagues));
    const list = await W.call('GET', '/api/league/commissioners', lee.cookie);
    ok('the owner list shows 3 leagues and 3 players for that commissioner', list.data.commissioners[0].leagues === 3 && list.data.commissioners[0].players === 3, J(list.data));

    const W2 = world(); const l2 = await W2.signIn('lee@yahoo.com');
    W2.failCommits = 1;
    const retry = await W2.call('POST', '/api/league/create', l2.cookie, { name: 'Retry League', displayName: 'Lee' });
    ok('a code that is already taken is retried with a new one', retry.status === 200 && W2.commits === 2, retry.status + ' commits ' + W2.commits);
    const W3 = world(); const l3 = await W3.signIn('lee@yahoo.com');
    W3.failCommits = 99;
    const dead = await W3.call('POST', '/api/league/create', l3.cookie, { name: 'Never League', displayName: 'Lee' });
    ok('if it can never be written it gives up cleanly and leaves NOTHING behind', dead.status === 503 && W3.docs.size === 0 && W3.commits === 4, dead.status + ' docs ' + W3.docs.size);
    const W4 = world(); const l4 = await W4.signIn('lee@yahoo.com'); W4.limit = 0;
    ok('league creation is rate limited per person', (await W4.call('POST', '/api/league/create', l4.cookie, { name: 'Fast League', displayName: 'Lee' })).status === 429);
  }

  { // 5. joining
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const bob = await W.signIn('bob@yahoo.com'); const cy = await W.signIn('cy@yahoo.com'); const dee = await W.signIn('dee@yahoo.com');
    const mk = await W.call('POST', '/api/league/create', lee.cookie, { name: 'Family Pool', displayName: 'Lee' });
    const id = mk.data.poolId, code = mk.data.code, mem = u => `pools/${id}/members/${u}`;
    const fp = f => { if (!f) return undefined; const k = Object.keys(f)[0], v = f[k];
      return k === 'mapValue' ? Object.fromEntries(Object.entries(v.fields || {}).map(([x, y]) => [x, fp(y)])) : k === 'integerValue' ? +v : v; };
    const seats = pid => fp((W.docs.get('pools/' + pid) || {}).seats) || {};
    ok('a code of the wrong shape is refused', (await W.call('POST', '/api/league/join', bob.cookie, { code: 'a/b', name: 'Bob' })).status === 400);
    ok('a code that matches no league answers 404', (await W.call('POST', '/api/league/join', bob.cookie, { code: 'ZZZZZZ', name: 'Bob' })).status === 404);
    ok('a blocked name is refused', (await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'a$$hole' })).data.error === 'bad_name');
    ok('a 41 character name is refused', (await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'B'.repeat(41) })).data.error === 'bad_name');
    ok('none of those refusals created a membership', !W.docs.has(mem(bob.uid)));
    const j = await W.call('POST', '/api/league/join', bob.cookie, { code: ' ' + code.toLowerCase() + ' ', name: ' Bob ' });
    ok('joining with the code works (any capitals, stray spaces)', j.status === 200 && j.data.poolId === id && j.data.already === false, J(j.data));
    ok('the membership is the shape the app has always written', W.str(mem(bob.uid), 'name') === 'Bob' && W.str(mem(bob.uid), 'code') === code
      && 'nullValue' in W.docs.get(mem(bob.uid)).photo && 'timestampValue' in W.docs.get(mem(bob.uid)).joinedAt);
    const j2 = await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'Robert' });
    ok('tapping the invite again says "already" and does not rename you', j2.data.already === true && W.str(mem(bob.uid), 'name') === 'Bob', J(j2.data));
    /* v1.86.0 (review) someone who left and joins again is no longer a former player. */
    const formerNow = () => Object.keys((((W.docs.get('pools/' + id) || {}).former || {}).mapValue || {}).fields || {});
    const dj00 = await W.call('POST', '/api/league/join', dee.cookie, { code, name: 'Dee' });
    const lv = await W.call('POST', '/api/league/leave', dee.cookie, { pool: id });
    const wasF = formerNow().includes(dee.uid);
    const dj0 = await W.call('POST', '/api/league/join', dee.cookie, { code, name: 'Dee' });
    ok('a player who left and joined again is no longer listed as a former player', wasF && dj0.status === 200 && !formerNow().includes(dee.uid) && W.docs.has(mem(dee.uid)), J([dj00.status, lv.status, lv.data, wasF, dj0.status, dj0.data, formerNow()]));
    /* v1.86.0 (Fable, finding 6): a player already in is let back in whatever name the phone sends. */
    const j3 = await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'a$$hole' });
    const j4 = await W.call('POST', '/api/league/join', bob.cookie, { code });
    ok('a player already in is let back in even if the name sent is refused or missing, and keeps their name', j3.status === 200 && j3.data.already === true && j4.status === 200 && j4.data.already === true && W.str(mem(bob.uid), 'name') === 'Bob', J([j3.data, j4.data]));

    W.put(`pools/${id}/private/removed`, { [cy.uid]: new Date() });
    const rj = await W.call('POST', '/api/league/join', cy.cookie, { code, name: 'Cy' });
    ok('a removed player cannot rejoin with the same code', rj.status === 403 && rj.data.error === 'removed' && !W.docs.has(mem(cy.uid)), J(rj.data));
    ok('somebody else is unaffected by that removal', (await W.call('POST', '/api/league/join', dee.cookie, { code, name: 'Dee' })).status === 200);

    W.put('pools/SMALL', { name: 'Small', season: '2026', joinCode: 'SMALL2', ownerUid: lee.uid, maxPlayers: 2 });
    W.put('joinCodes/SMALL2', { poolId: 'SMALL' });
    W.put('pools/SMALL/members/' + lee.uid, { name: 'Lee', code: 'SMALL2' });
    ok('a league below its limit lets the next player in', (await W.call('POST', '/api/league/join', bob.cookie, { code: 'SMALL2', name: 'Bob' })).status === 200);
    const full = await W.call('POST', '/api/league/join', dee.cookie, { code: 'SMALL2', name: 'Dee' });
    ok('a full league refuses the next player', full.status === 409 && full.data.error === 'league_full' && !W.docs.has('pools/SMALL/members/' + dee.uid), J(full.data));
    /* v1.84.0 (Fable's review) the last seat taken by someone else in between: counted again, refused */
    { const ed = await W.signIn('ed@yahoo.com'), fay = await W.signIn('fay@yahoo.com'), gil = await W.signIn('gil@yahoo.com');
      W.put('pools/LAST', { name: 'Last', season: '2026', joinCode: 'LAST23', ownerUid: lee.uid, maxPlayers: 2 });
      W.put('joinCodes/LAST23', { poolId: 'LAST' });
      W.put('pools/LAST/members/' + lee.uid, { name: 'Lee', code: 'LAST23' });
      W.onCommit = () => { W.put('pools/LAST/members/' + fay.uid, { name: 'Fay', code: 'LAST23' }); W.touch('pools/LAST'); };
      const race = await W.call('POST', '/api/league/join', ed.cookie, { code: 'LAST23', name: 'Ed' });
      ok('cap: someone takes the last seat in between, and the next join is refused, not squeezed in', race.status === 409 && race.data.error === 'league_full' && !W.docs.has('pools/LAST/members/' + ed.uid)
        && [...W.docs.keys()].filter(k => /^pools\/LAST\/members\//.test(k)).length === 2, J(race));
      W.put('pools/ROOM', { name: 'Room', season: '2026', joinCode: 'ROOM23', ownerUid: lee.uid, maxPlayers: 5 });
      W.put('joinCodes/ROOM23', { poolId: 'ROOM' });
      W.put('pools/ROOM/members/' + lee.uid, { name: 'Lee', code: 'ROOM23' });
      W.onCommit = () => { W.touch('pools/ROOM'); };
      const again = await W.call('POST', '/api/league/join', gil.cookie, { code: 'ROOM23', name: 'Gil' });
      ok('cap: a league changed in between, with room left, is counted again and the join goes through', again.status === 200 && W.docs.has('pools/ROOM/members/' + gil.uid) && again.data.seat === 2, J(again)); }
    /* v1.77.0 review: the main pool and older leagues carry no maxPlayers. */
    W.put('pools/OLD', { name: 'Old', season: '2026', joinCode: 'OLDC23', ownerUid: lee.uid });
    W.put('joinCodes/OLDC23', { poolId: 'OLD' });
    for (let i = 0; i < 40; i++) W.put('pools/OLD/members/u_old' + i, { name: 'P' + i });
    const in41 = await W.call('POST', '/api/league/join', bob.cookie, { code: 'OLDC23', name: 'Bob' });
    for (let i = 41; i < 60; i++) W.put('pools/OLD/members/u_old' + i, { name: 'P' + i });
    const no61 = await W.call('POST', '/api/league/join', dee.cookie, { code: 'OLDC23', name: 'Dee' });
    ok('a league with no limit of its own keeps the old 60 (41st in, 61st refused)', in41.status === 200 && no61.status === 409 && no61.data.max === 60, J([in41.data, no61.data]));
    ok('seats: a league from before seats gets them in join order, written down at the next join', seats('OLD').u_old0 === 1 && seats('OLD').u_old1 === 2 && seats('OLD').u_old10 === 3 && in41.data.seat === 41 && seats('OLD')[bob.uid] === 41, J([in41.data.seat, seats('OLD').u_old0, seats('OLD').u_old10]));
    const back = await W.call('POST', '/api/league/join', bob.cookie, { code: 'SMALL2', name: 'Bob' });
    ok('someone already in a full league is still let back in', back.status === 200 && back.data.already === true, J(back.data));

    W.put('pools/OLD', { name: 'Old', season: '2026', joinCode: 'NEWER2', ownerUid: lee.uid });
    W.put('joinCodes/STALE2', { poolId: 'OLD' });
    ok('a code the league no longer uses (it was reset) answers 404', (await W.call('POST', '/api/league/join', dee.cookie, { code: 'STALE2', name: 'Dee' })).status === 404);

    /* v1.79.0 one name per league: a second "Bob" is asked for a last initial. */
    const eve = await W.signIn('eve@yahoo.com');
    const dupe = await W.call('POST', '/api/league/join', eve.cookie, { code, name: 'bob.' });
    ok('names: a name already in the league is refused, with the league name', dupe.status === 409 && dupe.data.error === 'player_name_taken' && dupe.data.league === 'Family Pool' && !W.docs.has(mem(eve.uid)), J(dupe.data));
    ok('names: capitals and spaces do not get around it', (await W.call('POST', '/api/league/join', eve.cookie, { code, name: '  BOB ' })).data.error === 'player_name_taken');
    const bobS = await W.call('POST', '/api/league/join', eve.cookie, { code, name: 'Bob S.' });
    ok('names: with a last initial they are let in', bobS.status === 200 && W.str(mem(eve.uid), 'name') === 'Bob S.', J(bobS.data));
    const other = await W.call('POST', '/api/league/create', dee.cookie, { name: 'Work Pool', displayName: 'Dee' });
    const fred = await W.signIn('fred@yahoo.com');
    const inOther = await W.call('POST', '/api/league/join', fred.cookie, { code: other.data.code, name: 'Bob' });
    ok('names: the same name in a different league is fine', inOther.status === 200 && inOther.data.already === false, J(inOther.data));
    const again = await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'Bob' });
    ok('names: the real Bob tapping the invite again is still "already"', again.status === 200 && again.data.already === true, J(again.data));
    ok('names: nameKey ignores case, dots and extra spaces', league.nameKey(' Bob. ') === 'bob' && league.nameKey('BOB  S') === 'bob s' && league.nameKey('Bo-b') !== 'bob');
    ok('names: accents fold and other alphabets count', league.nameKey('José') === league.nameKey('jose') && league.nameKey('Мария 2') !== league.nameKey('Иван 2') && league.nameKey('Jos') !== league.nameKey('José'));
    /* v1.80.0 seats: yours for the season, on the league record */
    ok('seats: whoever starts the league has seat 1, then each join the next', J([seats(id)[lee.uid], seats(id)[bob.uid], seats(id)[dee.uid], seats(id)[eve.uid]]) === J([1, 2, 3, 4]), J(seats(id)));
    ok('seats: the join answer gives the seat, who runs it and the seats there are', j.data.seat === 2 && j.data.by === 'Lee' && j.data.seats === 40, J(j.data));
    ok('seats: the member record keeps its fields (the rules allow no more)', J(Object.keys(W.docs.get(mem(eve.uid)) || {}).sort()) === J(['code', 'joinedAt', 'name', 'photo']), J(Object.keys(W.docs.get(mem(eve.uid)) || {})));
    ok('seats: tapping the invite again gives the same seat', again.data.seat === 2, J(again.data));
    W.docs.delete(mem(bob.uid));
    const gus = await W.signIn('gus@yahoo.com');
    const g1 = await W.call('POST', '/api/league/join', gus.cookie, { code, name: 'Gus' });
    ok('seats: someone leaving frees their seat for the next one, nobody else moves', g1.data.seat === 2 && seats(id)[dee.uid] === 3 && seats(id)[eve.uid] === 4 && seats(id)[lee.uid] === 1, J([g1.data, seats(id)]));

    W.down = true;
    const out1 = await W.call('POST', '/api/league/join', dee.cookie, { code, name: 'Dee' });
    ok('a database outage answers 500, never "no such code"', out1.status === 500, out1.status + ' ' + J(out1.data));
    W.down = false;
    ok('every database call named this copy\'s own project and no other', W.urls.length > 10 && W.urls.every(u => u.includes(`/projects/${PROJECT}/`)));
    const W2 = world(); const b2 = await W2.signIn('bob@yahoo.com'); W2.limit = 0;
    ok('guessing codes is rate limited per person', (await W2.call('POST', '/api/league/join', b2.cookie, { code: 'ABC234', name: 'Bob' })).status === 429);
  }

  { // 5b. the leagues I play in (v1.59.0)
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const bob = await W.signIn('bob@yahoo.com'); const cy = await W.signIn('cy@yahoo.com');
    const a = await W.call('POST', '/api/league/create', lee.cookie, { name: 'Family Pool', displayName: 'Lee' });
    const b = await W.call('POST', '/api/league/create', lee.cookie, { name: 'Sunday Crew', displayName: 'Lee' });
    const A = a.data.poolId, B = b.data.poolId;
    ok('mine: starting a league puts it in my list, in the same single write', W.docs.has(`plays/${lee.uid}/leagues/${A}`) && W.commits === 2, W.commits);
    ok('mine: signed out answers 401', (await W.call('GET', '/api/league/mine', null)).status === 401);
    const j = await W.call('POST', '/api/league/join', bob.cookie, { code: a.data.code, name: 'Bob' });
    ok('mine: a join answers with the league name and the new head count', j.data.name === 'Family Pool' && j.data.players === 2, J(j.data));
    await W.call('POST', '/api/league/join', bob.cookie, { code: b.data.code, name: 'Bob' });
    const m1 = await W.call('GET', `/api/league/mine?current=${B}`, bob.cookie);
    const L = m1.data && m1.data.leagues || [];
    ok('mine: a player in two leagues sees both, the open one first', L.length === 2 && L[0].id === B && (L[1] || {}).id === A, J(m1.data));
    ok('mine: each carries its name, head count, and whether I run it, nothing else',
      !!L[1] && L[1].name === 'Family Pool' && L[1].players === 2 && L[1].runs === false && J(Object.keys(L[1]).sort()) === J(['id', 'name', 'players', 'runs']), J(L[1]));
    const ml = await W.call('GET', '/api/league/mine', lee.cookie);
    ok('mine: the commissioner sees the leagues they started, marked as theirs', ml.data.leagues.length === 2 && ml.data.leagues.every(l => l.runs === true), J(ml.data));
    // removed from A: the index still names it, the membership is gone
    W.docs.delete(`pools/${A}/members/${bob.uid}`);
    const m2 = await W.call('GET', '/api/league/mine', bob.cookie);
    ok('mine: a league I was removed from drops out even though the index still names it', m2.data.leagues.length === 1 && m2.data.leagues[0].id === B, J(m2.data));
    ok('mine: and its index entry is removed so it stops taking a place', !W.docs.has(`plays/${bob.uid}/leagues/${A}`));
    // an old season
    W.put('pools/OLD25', { name: 'Last Year', season: '2025', joinCode: 'OLD252', ownerUid: lee.uid });
    W.put(`pools/OLD25/members/${bob.uid}`, { name: 'Bob', code: 'OLD252' });
    W.put(`plays/${bob.uid}/leagues/OLD25`, { season: '2026', at: new Date() });   // the index is out of date; the league record decides
    ok('mine: last season\'s league is not listed', !(await W.call('GET', '/api/league/mine', bob.cookie)).data.leagues.some(l => l.id === 'OLD25'));
    // healing: a member with no index entry (joined before v1.59.0)
    W.put('pools/HEAL01', { name: 'Old Crew', season: '2026', joinCode: 'HEAL02', ownerUid: lee.uid });
    W.put(`pools/HEAL01/members/${cy.uid}`, { name: 'Cy', code: 'HEAL02' });
    ok('mine: before healing, a player with no index sees nothing', (await W.call('GET', '/api/league/mine', cy.cookie)).data.leagues.length === 0);
    const h = await W.call('GET', '/api/league/mine?current=HEAL01', cy.cookie);
    ok('mine: the league the app has open is checked and listed', h.data.leagues.length === 1 && h.data.leagues[0].name === 'Old Crew', J(h.data));
    ok('mine: and from then on it is in the index', W.docs.has(`plays/${cy.uid}/leagues/HEAL01`));
    const n = await W.call('GET', `/api/league/mine?current=${A}`, cy.cookie);
    ok('mine: naming a league I am not in shows nothing and writes nothing', !n.data.leagues.some(l => l.id === A) && !W.docs.has(`plays/${cy.uid}/leagues/${A}`), J(n.data));
    ok('mine: a current id of the wrong shape is ignored', (await W.call('GET', '/api/league/mine?current=../../x', cy.cookie)).status === 200);
    // the index failing never fails a join
    W.failPlays = true;
    const d = await W.signIn('dee@yahoo.com');
    const jd = await W.call('POST', '/api/league/join', d.cookie, { code: a.data.code, name: 'Dee' });
    W.failPlays = false;
    ok('mine: if the index cannot be written the join still succeeds', jd.status === 200 && W.docs.has(`pools/${A}/members/${d.uid}`) && !W.docs.has(`plays/${d.uid}/leagues/${A}`), jd.status + ' ' + J(jd.data));
    ok('mine: tapping the invite again writes the missing index entry', (await W.call('POST', '/api/league/join', d.cookie, { code: a.data.code, name: 'Dee' })).data.already === true && W.docs.has(`plays/${d.uid}/leagues/${A}`));
    // the cap
    for (let i = 13; i >= 0; i--) { W.put(`pools/CAP${i}AA`, { name: 'Cap ' + i, season: '2026', ownerUid: lee.uid }); W.put(`pools/CAP${i}AA/members/${cy.uid}`, { name: 'Cy' }); W.put(`plays/${cy.uid}/leagues/CAP${i}AA`, { season: '2026', at: new Date(Date.now() - i * 1000) }); }
    W.urls.length = 0;
    const cap = await W.call('GET', '/api/league/mine', cy.cookie);
    ok('mine: at most 12 leagues are looked up, and it says there are more', cap.data.leagues.length === 12 && cap.data.more === true, cap.data.leagues.length + ' ' + cap.data.more);
    ok('mine: that stays inside the free plan\'s 50 calls', W.urls.length <= 1 + 12 * 3 + 2, W.urls.length);
    ok('mine: the twelve kept are the most recently joined', !cap.data.leagues.some(l => l.id === 'CAP12AA' || l.id === 'CAP13AA') && cap.data.leagues.some(l => l.id === 'CAP0AA'), J(cap.data.leagues.map(l => l.id)));
    const W9 = world(); const z = await W9.signIn('zed@yahoo.com'); W9.limit = 0;
    ok('mine: asking is rate limited per person', (await W9.call('GET', '/api/league/mine', z.cookie)).status === 429);
  }
  { // 5c. the one-document roster (v1.60.0, read fix step 6)
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const bob = await W.signIn('bob@yahoo.com'); const cy = await W.signIn('cy@yahoo.com');
    const raw = k => W.docs.get(k);
    const R = id => { const d = raw(`pools/${id}/snapshots/roster`); return d ? { count: d.count && +d.count.integerValue, v: d.v && +d.v.integerValue, members: d.members && d.members.mapValue.fields || {} } : null; };
    const mk = await W.call('POST', '/api/league/create', lee.cookie, { name: 'Family Pool', displayName: 'Lee' });
    const id = mk.data.poolId, code = mk.data.code;
    const r0 = R(id);
    ok('roster: a new league starts with the commissioner in it, count 1', r0 && r0.v === 1 && r0.count === 1 && Object.keys(r0.members).join() === lee.uid, J(r0));
    ok('roster: the commissioner entry is their member record, field for field', r0 && r0.members[lee.uid] && J(r0.members[lee.uid].mapValue.fields) === J(raw(`pools/${id}/members/${lee.uid}`)), J(r0 && r0.members[lee.uid]));
    const c0 = W.commits;
    await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'Bob' });
    const r1 = R(id) || { members: {} };
    ok('roster: a join adds the player, count 2', r1.count === 2 && !!r1.members[bob.uid] && !!r1.members[lee.uid], J(r1));
    ok('roster: the new entry is their member record, field for field', !!r1.members[bob.uid] && J(r1.members[bob.uid].mapValue.fields) === J(raw(`pools/${id}/members/${bob.uid}`)));
    ok('roster: in the same write that made them a member', W.commits - c0 === 3, W.commits - c0);   // member+roster+seats (v1.84.0 one write), joins notice, plays index
    await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'Robert' });
    const R2 = () => R(id) || { members: {} };
    ok('roster: tapping the invite again changes nothing in it', R2().count === 2 && W.str(`pools/${id}/members/${bob.uid}`, 'name') === 'Bob');
    W.put(`pools/${id}/private/removed`, { [cy.uid]: new Date() });
    await W.call('POST', '/api/league/join', cy.cookie, { code, name: 'Cy' });
    ok('roster: a refused join leaves it alone', R2().count === 2 && !R2().members[cy.uid]);
    W.put(`pools/${id}/private/removed`, {});
    W.failRoster = true;
    const j = await W.call('POST', '/api/league/join', cy.cookie, { code, name: 'Cy' });
    W.failRoster = false;
    ok('roster: if it cannot be written the player still joins', j.status === 200 && W.docs.has(`pools/${id}/members/${cy.uid}`), j.status + ' ' + J(j.data));
    ok('roster: and the copy is deleted, never left short with a count that adds up', !W.docs.has(`pools/${id}/snapshots/roster`));
    // a league built before v1.60.0 has no roster document: joining must not make a partial one
    W.put('pools/OLDLG', { name: 'Old', season: '2026', joinCode: 'OLDLG2', ownerUid: lee.uid });
    W.put('joinCodes/OLDLG2', { poolId: 'OLDLG' });
    const d = await W.signIn('dee@yahoo.com');
    const jo = await W.call('POST', '/api/league/join', d.cookie, { code: 'OLDLG2', name: 'Dee' });
    ok('roster: a league with no roster document still joins, and none is half made', jo.status === 200 && !W.docs.has('pools/OLDLG/snapshots/roster'), J(jo.data));
  }
  { // 7. "Who takes over?": the players list, hand over, and removal that waits for it (v1.48.0)
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const craig = await W.signIn('craig@yahoo.com');
    const bob = await W.signIn('bob@yahoo.com'); const ava = await W.signIn('ava@yahoo.com'); const dee = await W.signIn('dee@yahoo.com');
    await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'craig@yahoo.com' });
    const mk = await W.call('POST', '/api/league/create', craig.cookie, { name: 'Sunday Crew', displayName: 'Craig' });
    const id = mk.data.poolId, code = mk.data.code, P = 'pools/' + id;
    await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'Bob' });
    await W.call('POST', '/api/league/join', ava.cookie, { code, name: 'Ava' });
    const members = () => [...W.docs.keys()].filter(k => k.startsWith(P + '/members/')).length;

    /* v1.49.0: the person who RUNS the league may do both (section 8).
       A player in it, or a stranger, still may not. */
    const np = await W.call('GET', '/api/league/players?pool=' + id, bob.cookie);
    const np2 = await W.call('GET', '/api/league/players?pool=' + id, dee.cookie);
    ok("a player cannot list a league's players, in their own league or any other", np.status === 403 && np2.status === 403, np.status + ' ' + np2.status);
    const nh = await W.call('POST', '/api/league/handover', bob.cookie, { pool: id, toUid: bob.uid });
    const nh2 = await W.call('POST', '/api/league/handover', dee.cookie, { pool: id, toUid: ava.uid });
    ok('a player cannot hand a league over, to themselves or anyone', nh.status === 403 && nh2.status === 403 && W.str(P, 'ownerUid') === craig.uid, nh.status + ' ' + nh2.status);

    ok('players: a league id of the wrong shape answers 400', (await W.call('GET', '/api/league/players?pool=a/b', lee.cookie)).status === 400);
    ok('players: a league that does not exist answers 404', (await W.call('GET', '/api/league/players?pool=NOPE', lee.cookie)).status === 404);
    const pl = await W.call('GET', '/api/league/players?pool=' + id, lee.cookie);
    /* A break elsewhere (no league was made) must turn these red, not stop the run. */
    pl.data = { pool: {}, players: [], ...(pl.data || {}) };
    ok('players: the list is by name and names the league', pl.status === 200 && pl.data.pool.name === 'Sunday Crew' && J(pl.data.players.map(p => p.name)) === J(['Ava', 'Bob']), J(pl.data));
    ok('players: whoever runs the league now is not offered as their own replacement', !pl.data.players.some(p => p.uid === craig.uid), J(pl.data.players));
    ok('players: the list carries a uid and a name, nothing else', pl.data.players.length === 2 && pl.data.players.every(p => J(Object.keys(p).sort()) === J(['name', 'uid'])), J(pl.data.players));

    const list0 = await W.call('GET', '/api/league/commissioners', lee.cookie);
    ok('the owner list names each league a commissioner runs, with its players', J((list0.data.commissioners[0] || {}).leagueList) === J([{ id, name: 'Sunday Crew', players: 3 }]), J(list0.data));

    const rm0 = await W.call('POST', '/api/league/commissioners/remove', lee.cookie, { uid: craig.uid });
    ok('a commissioner who runs a league cannot be removed', rm0.status === 409 && rm0.data.error === 'has_leagues' && W.docs.has('commissioners/' + craig.uid), J(rm0.data));
    ok('the refusal names the league that needs somebody', J(rm0.data.leagues) === J([{ id, name: 'Sunday Crew' }]), J(rm0.data));

    ok('hand over: a uid of the wrong shape answers 400', (await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: '../x' })).status === 400);
    ok('hand over: a league id of the wrong shape answers 400', (await W.call('POST', '/api/league/handover', lee.cookie, { pool: 'a/b', toUid: bob.uid })).status === 400);
    ok('hand over: a league that does not exist answers 404 and creates nothing', (await W.call('POST', '/api/league/handover', lee.cookie, { pool: 'NOPE', toUid: bob.uid })).status === 404 && !W.docs.has('pools/NOPE'));
    const stranger = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: dee.uid });
    ok('a league cannot be handed to someone who is not in it', stranger.status === 409 && stranger.data.error === 'not_a_player' && W.str(P, 'ownerUid') === craig.uid, J(stranger.data));

    W.down = true;
    const outage = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: bob.uid });
    W.down = false;
    ok('hand over: a database outage answers 500 and changes nothing', outage.status === 500 && W.str(P, 'ownerUid') === craig.uid, outage.status);

    const before = members();
    const ho = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: bob.uid });
    ok('handing a league to one of its players works', ho.status === 200 && ho.data.ok === true && ho.data.already === false && W.str(P, 'ownerUid') === bob.uid, J(ho.data));
    ok('the league records who ran it before, and when', W.str(P, 'prevOwnerUid') === craig.uid && 'timestampValue' in (W.docs.get(P).handedAt || {}), J(W.docs.get(P)));
    ok('the league keeps its name, code, season and limit', W.str(P, 'name') === 'Sunday Crew' && W.str(P, 'joinCode') === code && W.str(P, 'season') === '2026' && W.str(P, 'maxPlayers') === '40', J(W.docs.get(P)));
    ok('nobody joins or leaves in a hand over (the old commissioner still plays)', members() === before && W.docs.has(`${P}/members/${craig.uid}`), members());
    ok('the person who takes over is NOT made a commissioner', !W.docs.has('commissioners/' + bob.uid));
    const when = W.str(P, 'handedAt');
    const ho2 = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: bob.uid });
    ok('handing to the same person twice says "already" and changes nothing', ho2.data.already === true && W.str(P, 'prevOwnerUid') === craig.uid && W.str(P, 'handedAt') === when, J(ho2.data));
    const pl2 = await W.call('GET', '/api/league/players?pool=' + id, lee.cookie);
    ok('after a hand over the old commissioner is in the players list and the new one is not', J((pl2.data.players || []).map(p => p.name)) === J(['Ava', 'Craig']), J(pl2.data.players));
    const rm1 = await W.call('POST', '/api/league/commissioners/remove', lee.cookie, { uid: craig.uid });
    ok('once the league is handed over, the commissioner can be removed', rm1.status === 200 && !W.docs.has('commissioners/' + craig.uid), J(rm1.data));

    // "You, for now": the owner holds a league he does not play in.
    const mine = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: lee.uid });
    ok('the owner can take a league himself without playing in it', mine.status === 200 && W.str(P, 'ownerUid') === lee.uid && !W.docs.has(`${P}/members/${lee.uid}`) && members() === before, J(mine.data));
    const own = await W.call('POST', '/api/league/create', lee.cookie, { name: 'Family Pool', displayName: 'Lee' });
    const me = await W.call('GET', '/api/league/me', lee.cookie);
    const held = (me.data.leagues || []).find(l => l.id === id), played = (me.data.leagues || []).find(l => l.id === own.data.poolId);
    ok('/me says the owner does not play in a league he holds, and does play in one he started', !!held && held.member === false && !!played && played.member === true, J(me.data.leagues));
    const back = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: ava.uid });
    ok('a league the owner holds can be handed on to a player later', back.status === 200 && W.str(P, 'ownerUid') === ava.uid && W.str(P, 'prevOwnerUid') === lee.uid, J(back.data));

    // Two leagues: removal waits for both.
    const W2 = world(); const l2 = await W2.signIn('lee@yahoo.com'); const c2 = await W2.signIn('craig@yahoo.com'); const b2 = await W2.signIn('bob@yahoo.com');
    await W2.call('POST', '/api/league/commissioners', l2.cookie, { email: 'craig@yahoo.com' });
    const a1 = await W2.call('POST', '/api/league/create', c2.cookie, { name: 'League One', displayName: 'Craig' });
    const a2 = await W2.call('POST', '/api/league/create', c2.cookie, { name: 'League Two', displayName: 'Craig' });
    await W2.call('POST', '/api/league/join', b2.cookie, { code: a1.data.code, name: 'Bob' });
    await W2.call('POST', '/api/league/handover', l2.cookie, { pool: a1.data.poolId, toUid: b2.uid });
    const half = await W2.call('POST', '/api/league/commissioners/remove', l2.cookie, { uid: c2.uid });
    ok('with two leagues, removal waits until BOTH are handed over', half.status === 409 && J((half.data.leagues || []).map(l => l.name)) === J(['League Two']) && W2.docs.has('commissioners/' + c2.uid), J(half.data));
    await W2.call('POST', '/api/league/handover', l2.cookie, { pool: a2.data.poolId, toUid: l2.uid });
    ok('and goes through once both are', (await W2.call('POST', '/api/league/commissioners/remove', l2.cookie, { uid: c2.uid })).status === 200 && !W2.docs.has('commissioners/' + c2.uid));
  }

  { // 8. A commissioner hands over their OWN league (v1.49.0, slice 2d)
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const craig = await W.signIn('craig@yahoo.com');
    const dan = await W.signIn('dan@yahoo.com'); const bob = await W.signIn('bob@yahoo.com');
    const ava = await W.signIn('ava@yahoo.com'); const dee = await W.signIn('dee@yahoo.com');
    await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'craig@yahoo.com' });
    await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'dan@yahoo.com' });
    const mk = await W.call('POST', '/api/league/create', craig.cookie, { name: 'Sunday Crew', displayName: 'Craig' });
    const other = await W.call('POST', '/api/league/create', dan.cookie, { name: 'Dans League', displayName: 'Dan' });
    const id = mk.data.poolId, code = mk.data.code, P = 'pools/' + id, OID = other.data.poolId;
    await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'Bob' });
    await W.call('POST', '/api/league/join', ava.cookie, { code, name: 'Ava' });
    await W.call('POST', '/api/league/join', dee.cookie, { code: other.data.code, name: 'Dee' });

    const plain = await W.call('GET', '/api/league/me', ava.cookie);
    ok('/me for a player who runs nothing: not a commissioner, no leagues', plain.status === 200 && plain.data.commissioner === false && J(plain.data.leagues) === J([]), J(plain.data));

    const pl = await W.call('GET', '/api/league/players?pool=' + id, craig.cookie);
    ok('2d: the person who runs a league can list its players, without themselves', pl.status === 200 && J(((pl.data || {}).players || []).map(p => p.name)) === J(['Ava', 'Bob']), pl.status + ' ' + J(pl.data));
    const cross = await W.call('GET', '/api/league/players?pool=' + OID, craig.cookie);
    ok("2d: a commissioner cannot list the players of somebody else's league", cross.status === 403, cross.status);
    const crossH = await W.call('POST', '/api/league/handover', craig.cookie, { pool: OID, toUid: dee.uid });
    const crossMe = await W.call('POST', '/api/league/handover', craig.cookie, { pool: OID, toUid: craig.uid });
    ok("2d: a commissioner cannot hand over somebody else's league, to its player or to themselves", crossH.status === 403 && crossMe.status === 403 && W.str('pools/' + OID, 'ownerUid') === dan.uid, crossH.status + ' ' + crossMe.status);
    const ghostP = await W.call('GET', '/api/league/players?pool=NOPE', craig.cookie);
    const ghostH = await W.call('POST', '/api/league/handover', craig.cookie, { pool: 'NOPE', toUid: bob.uid });
    const badP = await W.call('GET', '/api/league/players?pool=a/b', craig.cookie);
    const badH = await W.call('POST', '/api/league/handover', craig.cookie, { pool: id, toUid: '../x' });
    ok('2d: a league that does not exist reads the same as one that is not yours (forbidden), so ids cannot be probed', ghostP.status === 403 && ghostH.status === 403 && badP.status === 403 && badH.status === 403 && !W.docs.has('pools/NOPE'), [ghostP.status, ghostH.status, badP.status, badH.status].join());

    const stranger = await W.call('POST', '/api/league/handover', craig.cookie, { pool: id, toUid: dee.uid });
    const toOwner = await W.call('POST', '/api/league/handover', craig.cookie, { pool: id, toUid: lee.uid });
    ok('2d: a commissioner can only hand their league to a player in it (not a stranger, not the owner)', stranger.status === 409 && stranger.data.error === 'not_a_player' && toOwner.status === 409 && W.str(P, 'ownerUid') === craig.uid, stranger.status + ' ' + toOwner.status);
    const same = await W.call('POST', '/api/league/handover', craig.cookie, { pool: id, toUid: craig.uid });
    ok('2d: handing a league to yourself says "already" and changes nothing', same.status === 200 && same.data.already === true && W.str(P, 'ownerUid') === craig.uid && !W.docs.get(P).handedAt, J(same.data));

    W.limit = 0;
    const lim = await W.call('POST', '/api/league/handover', craig.cookie, { pool: id, toUid: bob.uid });
    W.limit = Infinity;
    ok('2d: hand overs by a commissioner are rate limited', lim.status === 429 && W.str(P, 'ownerUid') === craig.uid, lim.status + ' ' + J(lim.data));

    const members = () => [...W.docs.keys()].filter(k => k.startsWith(P + '/members/')).length;
    const before = members();
    const ho = await W.call('POST', '/api/league/handover', craig.cookie, { pool: id, toUid: bob.uid });
    ok('2d: a commissioner hands their own league to one of its players', ho.status === 200 && ho.data.ok === true && ho.data.already === false && W.str(P, 'ownerUid') === bob.uid && W.str(P, 'prevOwnerUid') === craig.uid, J(ho.data));
    ok('2d: the league records who pressed the button', W.str(P, 'handedBy') === craig.uid && 'timestampValue' in (W.docs.get(P).handedAt || {}), J(W.docs.get(P)));
    ok('2d: the league keeps its name, code and season, and nobody joins or leaves', W.str(P, 'name') === 'Sunday Crew' && W.str(P, 'joinCode') === code && W.str(P, 'season') === '2026' && members() === before);
    ok('2d: the person who handed over stays a commissioner and a player', W.docs.has('commissioners/' + craig.uid) && W.docs.has(`${P}/members/${craig.uid}`)
      && (await W.call('POST', '/api/league/create', craig.cookie, { name: 'Craigs Second', displayName: 'Craig' })).status === 200);
    const gone = await W.call('GET', '/api/league/players?pool=' + id, craig.cookie);
    const gone2 = await W.call('POST', '/api/league/handover', craig.cookie, { pool: id, toUid: ava.uid });
    ok('2d: after handing over they no longer run it (cannot list or hand it again)', gone.status === 403 && gone2.status === 403 && W.str(P, 'ownerUid') === bob.uid, gone.status + ' ' + gone2.status);

    const me = await W.call('GET', '/api/league/me', bob.cookie);
    const row = ((me.data || {}).leagues || [])[0] || {};
    ok('2d: /me tells the new person they run that league, though they are not a commissioner', me.data.commissioner === false && me.data.owner === false && (me.data.leagues || []).length === 1 && row.id === id && row.name === 'Sunday Crew' && row.member === true && row.players === 3 && row.code === code, J(me.data));
    ok('2d: the new person is not made a commissioner by it', !W.docs.has('commissioners/' + bob.uid));
    const pl2 = await W.call('GET', '/api/league/players?pool=' + id, bob.cookie);
    const on = await W.call('POST', '/api/league/handover', bob.cookie, { pool: id, toUid: ava.uid });
    ok('2d: the new person can list the players and hand it on in turn', pl2.status === 200 && J(((pl2.data || {}).players || []).map(p => p.name)) === J(['Ava', 'Craig']) && on.status === 200 && W.str(P, 'ownerUid') === ava.uid && W.str(P, 'prevOwnerUid') === bob.uid && W.str(P, 'handedBy') === bob.uid, pl2.status + ' ' + J(on.data));
    W.limit = 0;
    const byOwner = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: craig.uid });
    W.limit = Infinity;
    ok('2d: the owner still hands over any league, is not rate limited, and is recorded as who did it', byOwner.status === 200 && W.str(P, 'ownerUid') === craig.uid && W.str(P, 'handedBy') === lee.uid, J(byOwner.data));
  }

  { // 9. The new person is told with a notification (v1.49.1)
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const craig = await W.signIn('craig@yahoo.com');
    const bob = await W.signIn('bob@yahoo.com'); const ava = await W.signIn('ava@yahoo.com');
    await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'craig@yahoo.com' });
    const mk = await W.call('POST', '/api/league/create', craig.cookie, { name: "Lee's <b>Crew</b>", displayName: 'Craig' });
    const mk2 = mk.status === 200 ? mk : await W.call('POST', '/api/league/create', craig.cookie, { name: 'Sunday Crew', displayName: 'Craig' });
    const id = mk2.data.poolId, code = mk2.data.code, P = 'pools/' + id, NAME = W.str(P, 'name');
    await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'Bob' });
    await W.call('POST', '/api/league/join', ava.cookie, { code, name: 'Ava' });
    const roster = extra => W.put(P + '/private/roster', { [craig.uid]: { name: 'Craig', tokens: ['tok-craig'] },
      [bob.uid]: { name: 'Bob', tokens: ['tok-bob-phone', 'tok-bob-ipad', 'tok-bob-phone'], prefs: { results: false } },
      [ava.uid]: { name: 'Ava', tokens: [] }, ...extra });
    roster();

    W.pushes.length = 0; W.fcmCalls = 0;
    const before = W.commits;
    const ho = await W.call('POST', '/api/league/handover', craig.cookie, { pool: id, toUid: bob.uid });
    ok('push: a hand over sends one notification to each of the new person\'s phones, once each', ho.status === 200 && J(W.pushes.map(p => p.token).sort()) === J(['tok-bob-ipad', 'tok-bob-phone']) && ho.data.pushed === 2, J(W.pushes) + ' ' + J(ho.data));
    ok('push: it says "You now run (league)" and where the tools are', W.pushes.length > 0 && W.pushes.every(p => p.title === 'You now run ' + NAME && p.body === 'Your league tools are in the League tab.'), J(W.pushes[0]));
    ok('push: it opens this copy of the app, by a full address', W.pushes.length > 0 && W.pushes.every(p => p.link === 'https://x.com/index.html'), J(W.pushes[0]));
    ok('push: it is sent after the league has changed hands, never before', W.pushes.length > 0 && W.pushes.every(p => p.at === before + 1) && W.str(P, 'ownerUid') === bob.uid, J(W.pushes.map(p => p.at)) + ' ' + before);
    ok('push: nobody else is notified (not the old commissioner, not other players)', !W.pushes.some(p => p.token === 'tok-craig'));
    ok('push: the desk asked Google for the messaging scope as well as the database', /auth\/datastore/.test(SCOPE_SEEN) && /auth\/firebase\.messaging/.test(SCOPE_SEEN), SCOPE_SEEN);

    W.pushes.length = 0;
    const none = await W.call('POST', '/api/league/handover', bob.cookie, { pool: id, toUid: ava.uid });
    ok('push: a new person with alerts off gets none, and the hand over still works', none.status === 200 && none.data.pushed === 0 && W.pushes.length === 0 && W.str(P, 'ownerUid') === ava.uid, J(none.data));

    roster({ [lee.uid]: { name: 'Lee', tokens: ['tok-lee'] } });
    W.pushes.length = 0;
    const self = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: lee.uid });
    ok('push: the owner taking a league himself ("You, for now") is not notified about his own tap', self.status === 200 && self.data.pushed === 0 && W.pushes.length === 0 && W.str(P, 'ownerUid') === lee.uid, J(self.data) + J(W.pushes));
    const again = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: lee.uid });
    ok('push: a repeat hand over ("already") sends nothing', again.data.already === true && W.pushes.length === 0);

    W.fcmDown = true; W.pushes.length = 0;
    const down = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: bob.uid });
    W.fcmDown = false;
    ok('push: when the notification cannot be sent the hand over still goes through and says 200', down.status === 200 && down.data.ok === true && down.data.pushed === 0 && W.str(P, 'ownerUid') === bob.uid, down.status + ' ' + J(down.data));

    W.fcmDead = ['tok-craig']; W.pushes.length = 0;
    roster({ [craig.uid]: { name: 'Craig', tokens: ['tok-craig', 'tok-craig-new'] } });
    const dead = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: craig.uid });
    W.fcmDead = [];
    ok('push: a dead phone registration does not stop the others or the hand over', dead.status === 200 && dead.data.pushed === 1 && J(W.pushes.map(p => p.token)) === J(['tok-craig-new']), J(dead.data));

    W.docs.delete(P + '/private/roster'); W.pushes.length = 0;
    const noRoster = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: bob.uid });
    ok('push: a league with no alerts roster at all hands over fine', noRoster.status === 200 && noRoster.data.pushed === 0 && W.str(P, 'ownerUid') === bob.uid, J(noRoster.data));

    W.put(P + '/private/roster', { [ava.uid]: { name: 'Ava', tokens: Array.from({ length: 25 }, (_, i) => 'tok-ava-' + i).concat([7, '', null]) } });
    W.pushes.length = 0;
    const many = await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: ava.uid });
    ok('push: at most ten phones, and nothing that is not a registration is sent', many.status === 200 && W.pushes.length === 10 && W.pushes.every(p => /^tok-ava-\d+$/.test(p.token)), String(W.pushes.length));
    ok('push: every push went to this copy\'s own project', W.fcmCalls > 0);
  }

  { // 10. Lee's testing fixes (v1.50.0): the address as typed, the owner is not a commissioner, "joined" notices
    const plain = f => { if (!f) return undefined; const k = Object.keys(f)[0], v = f[k];
      return k === 'arrayValue' ? (v.values || []).map(plain) : k === 'mapValue' ? Object.fromEntries(Object.entries(v.fields || {}).map(([a, b]) => [a, plain(b)]))
        : k === 'integerValue' ? +v : k === 'nullValue' ? null : v; };
    const W = world(); W.owner = 'lee.owner@gmail.com';
    const lee = await W.signIn('leeowner@gmail.com');
    const conn = await W.signIn('leeanconaconnect@gmail.com');
    const mk = await W.call('POST', '/api/league/commissioners', lee.cookie, { email: '  Lee.Ancona.Connect@Gmail.com ' });
    const C = 'commissioners/' + conn.uid;
    ok('email: a Gmail address typed with dots is stored and answered as typed', mk.status === 200 && mk.data.email === 'lee.ancona.connect@gmail.com' && W.str(C, 'email') === 'lee.ancona.connect@gmail.com', J(mk.data) + ' ' + W.str(C, 'email'));
    ok('email: with or without the dots it is still the same person (the uid sign-in gives)', mk.status === 200 && mk.data.uid === conn.uid && W.docs.has(C), J(mk.data));
    const list1 = await W.call('GET', '/api/league/commissioners', lee.cookie);
    ok('email: the commissioner list shows the address as typed', J((list1.data.commissioners || []).map(c => c.email)) === J(['lee.ancona.connect@gmail.com']), J(list1.data));
    // What v1.49 stored: the address without its dots. Typing it again, properly, repairs it.
    const stamp = J((W.docs.get(C) || {}).addedAt);
    W.put(C, { email: 'leeanconaconnect@gmail.com', addedAt: new Date(1e12), addedBy: lee.uid });
    const stamp2 = J(W.docs.get(C).addedAt);
    const re = await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'lee.ancona.connect@gmail.com' });
    ok('email: a record kept without its dots is corrected when the address is typed again', re.status === 200 && re.data.already === true && W.str(C, 'email') === 'lee.ancona.connect@gmail.com', J(re.data) + ' ' + W.str(C, 'email'));
    ok('email: correcting it changes the address and nothing else on the record', J((W.docs.get(C) || {}).addedAt) === stamp2 && W.str(C, 'addedBy') === lee.uid && Object.keys(W.docs.get(C) || {}).sort().join() === 'addedAt,addedBy,email' && !!stamp);
    const before = W.commits;
    const same = await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'lee.ancona.connect@gmail.com' });
    ok('email: typing the same address again writes nothing new', same.data.already === true && W.commits === before + 1 && W.str(C, 'email') === 'lee.ancona.connect@gmail.com', String(W.commits - before));

    const n0 = W.docs.size;
    const own = await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'lee.owner@gmail.com' });
    const own2 = await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'LeeOwner+picks@googlemail.com' });
    ok('owner: typing the owner address into Make commissioner is refused as the owner account', own.status === 409 && own.data.error === 'is_owner' && W.docs.size === n0, own.status + ' ' + J(own.data));
    ok('owner: the same inbox spelled another way is refused too', own2.status === 409 && own2.data.error === 'is_owner' && W.docs.size === n0, own2.status + ' ' + J(own2.data));
    // A record made for the owner before the desk refused it (what Lee has on the test copy today).
    W.put('commissioners/' + lee.uid, { email: 'lee.owner@gmail.com', addedAt: new Date(), addedBy: lee.uid });
    const list2 = await W.call('GET', '/api/league/commissioners', lee.cookie);
    ok('owner: the owner is never in the commissioner list, even with an old record', list2.status === 200 && J((list2.data.commissioners || []).map(c => c.email)) === J(['lee.ancona.connect@gmail.com']), J(list2.data));
    W.put('commissioners/' + lee.uid, { email: 'leeowner@gmail.com', addedAt: new Date(), addedBy: lee.uid });
    const list3 = await W.call('GET', '/api/league/commissioners', lee.cookie);
    ok('owner: nor when that old record holds the address without its dots', J((list3.data.commissioners || []).map(c => c.email)) === J(['lee.ancona.connect@gmail.com']), J(list3.data));
    const meO = await W.call('GET', '/api/league/me', lee.cookie);
    ok('owner: he keeps every power (still the owner, still may start a league)', meO.data.owner === true && meO.data.commissioner === true);

    /* "(name) joined (league)" */
    const made = await W.call('POST', '/api/league/create', conn.cookie, { name: 'Sunday Crew', displayName: 'Connie' });
    const id = made.data.poolId, code = made.data.code, P = 'pools/' + id;
    const bob = await W.signIn('bob@yahoo.com'), ava = await W.signIn('ava@yahoo.com');
    W.put(P + '/private/roster', { [conn.uid]: { name: 'Connie', tokens: ['tok-conn', 'tok-conn-2', 'tok-conn'] },
      [bob.uid]: { name: 'Bob', tokens: ['tok-bob'] }, [ava.uid]: { name: 'Ava', tokens: ['tok-ava'] } });
    const keep = J(['name', 'season', 'joinCode', 'ownerUid', 'maxPlayers', 'via'].map(f => W.str(P, f)));
    W.pushes.length = 0; const c0 = W.commits;
    const j1 = await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'Bob <i>B</i>' });
    const joins1 = plain((W.docs.get(P) || {}).joins) || [];
    ok('join notice: the league record remembers who joined (uid, name, when) and nothing else about them', j1.status === 200 && joins1.length === 1 && joins1[0].uid === bob.uid && joins1[0].name === 'Bob <i>B</i>' && !isNaN(Date.parse(joins1[0].at)) && Object.keys(joins1[0]).sort().join() === 'at,name,uid', J(joins1));
    ok('join notice: writing it leaves the rest of the league record alone', J(['name', 'season', 'joinCode', 'ownerUid', 'maxPlayers', 'via'].map(f => W.str(P, f))) === keep && W.docs.has(P + '/members/' + bob.uid), keep);
    ok('join notice: the commissioner gets one notification per phone, once each', J(W.pushes.map(p => p.token).sort()) === J(['tok-conn', 'tok-conn-2']), J(W.pushes.map(p => p.token)));
    ok('join notice: it says "(name) joined (league)" and how many players are in', W.pushes.length > 0 && W.pushes.every(p => p.title === 'Bob <i>B</i> joined Sunday Crew' && p.body === '2 players are in.'), J(W.pushes[0]));
    ok('join notice: it is sent after the player is in, never before', W.pushes.length > 0 && W.pushes.every(p => p.at === c0 + 2) && W.docs.has(P + '/members/' + bob.uid), J(W.pushes.map(p => p.at)) + ' ' + c0);
    ok('join notice: commissioner only (not the person joining, not other players)', W.pushes.length > 0 && !W.pushes.some(p => /tok-bob|tok-ava/.test(p.token)), J(W.pushes.map(p => p.token)));

    W.pushes.length = 0;
    const twice = await W.call('POST', '/api/league/join', bob.cookie, { code, name: 'Bob' });
    ok('join notice: tapping the invite again says nothing and records nothing', twice.data.already === true && W.pushes.length === 0 && (plain(W.docs.get(P).joins) || []).length === 1, J(twice.data));

    W.fcmDown = true; W.pushes.length = 0;
    const j2 = await W.call('POST', '/api/league/join', ava.cookie, { code, name: 'Ava' });
    W.fcmDown = false;
    ok('join notice: when the notification cannot be sent the player still joins, and the record still has them', j2.status === 200 && j2.data.ok === true && W.docs.has(P + '/members/' + ava.uid) && J((plain(W.docs.get(P).joins) || []).map(x => x.name)) === J(['Bob <i>B</i>', 'Ava']), j2.status + ' ' + J(j2.data));

    W.failJoins = true; W.pushes.length = 0;
    const dd = await W.signIn('dee@yahoo.com');
    const j2b = await W.call('POST', '/api/league/join', dd.cookie, { code, name: 'Dee' });
    W.failJoins = false;
    ok('join notice: if the record of the join cannot be written the player is still in and is told so', j2b.status === 200 && j2b.data.ok === true && W.docs.has(P + '/members/' + dd.uid), j2b.status + ' ' + J(j2b.data));

    W.docs.delete(P + '/private/roster'); W.pushes.length = 0;
    const cy = await W.signIn('cy@yahoo.com');
    const j3 = await W.call('POST', '/api/league/join', cy.cookie, { code, name: 'Cy' });
    ok('join notice: a league with no alerts roster still takes the player and records the join', j3.status === 200 && W.pushes.length === 0 && J((plain(W.docs.get(P).joins) || []).map(x => x.name)) === J(['Bob <i>B</i>', 'Ava', 'Cy']), J(j3.data));

    // The owner holds the league "for now" without playing in it, then joins it himself.
    W.put(P + '/private/roster', { [lee.uid]: { name: 'Lee', tokens: ['tok-lee'] }, [conn.uid]: { name: 'Connie', tokens: ['tok-conn'] } });
    await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: lee.uid });
    W.pushes.length = 0;
    const j4 = await W.call('POST', '/api/league/join', lee.cookie, { code, name: 'Lee' });
    ok('join notice: the person who runs the league is not notified about joining it himself', j4.status === 200 && W.docs.has(P + '/members/' + lee.uid) && W.pushes.length === 0, J(W.pushes));

    /* Emails: only the owner is ever shown an address (security review, v1.50.0). */
    await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: conn.uid });
    const seenBy = async (who, label) => { const a = [await W.call('GET', '/api/league/me', who.cookie), await W.call('GET', '/api/league/players?pool=' + id, who.cookie), await W.call('GET', '/api/league/commissioners', who.cookie)];
      return { text: J(a.map(x => x.data)), codes: a.map(x => x.status).join() }; };
    const asCom = await seenBy(conn), asPlayer = await seenBy(bob);
    ok('emails: a commissioner is never sent an email address, not even their own', !/@/.test(asCom.text) && asCom.codes === '200,200,403', asCom.codes + ' ' + asCom.text.slice(0, 300));
    ok('emails: a player is never sent an email address', !/@/.test(asPlayer.text) && asPlayer.codes === '200,403,403', asPlayer.codes + ' ' + asPlayer.text.slice(0, 300));
    ok('emails: the league record, the memberships and the join list hold no email address', ![...W.docs.entries()].some(([k, v]) => k.startsWith('pools/') && /@/.test(J(v))), [...W.docs.entries()].filter(([k, v]) => k.startsWith('pools/') && /@/.test(J(v))).map(x => x[0]).join());
    await W.call('POST', '/api/league/handover', lee.cookie, { pool: id, toUid: lee.uid });
    W.pushes.length = 0;

    for (let i = 0; i < 9; i++) { const u = await W.signIn(`p${i}@yahoo.com`); await W.call('POST', '/api/league/join', u.cookie, { code, name: 'P' + i }); }
    const all = plain(W.docs.get(P).joins) || [];
    ok('join notice: only the last ten joins are kept on the league record', all.length === 10 && all[9].name === 'P8' && all[0].name !== 'Bob <i>B</i>', all.length + ' ' + J(all.map(x => x.name)));
    ok('join notice: the newest notification counts everyone', W.pushes.length > 0 && W.pushes[W.pushes.length - 1].body === '15 players are in.' && W.pushes[W.pushes.length - 1].token === 'tok-lee', J(W.pushes[W.pushes.length - 1]));

    W.put(P, { ...Object.fromEntries(Object.keys(W.docs.get(P) || {}).map(k => [k, plain((W.docs.get(P) || {})[k])])), maxPlayers: 15, joins: [] });
    W.pushes.length = 0;
    const late = await W.signIn('late@yahoo.com');
    const full = await W.call('POST', '/api/league/join', late.cookie, { code, name: 'Late' });
    ok('join notice: a refused join (league full) tells nobody and records nothing', full.status === 409 && W.pushes.length === 0 && (plain(W.docs.get(P).joins) || []).length === 0, full.status + ' ' + J(full.data));
  }

  { // 6. the word filter on its own
    const { cleanWords, validLeagueName, validPlayerName } = league;
    ok('filter: an ordinary name passes', cleanWords('Sunday Crew') && cleanWords('Lubbylubbs') && cleanWords('Dick Butkus Fan Club'));
    ok('filter: "Class of 99" and "Assassins" pass (whole words only for short ones)', cleanWords('Class of 99') && cleanWords('The Assassins') && cleanWords('Cockburn Family'));
    ok('filter: a short blocked word on its own is refused', !cleanWords('Kick Ass') && !cleanWords('ASS'));
    ok('filter: dots, spaces and look-alike characters do not hide a word', !cleanWords('f.u.c.k') && !cleanWords('sh1t') && !cleanWords('b!tch') && !cleanWords('F U C K'));
    ok('filter: the worst words split after their first letter or two are refused (audit finding 2)', ['n igger', 'ni gger', 'n i gger', 'fa ggot', 'hi tler', 'b itch', 'w hore', 'p ussy'].every(n => !cleanWords(n)));
    ok('filter: and initials before ordinary surnames still pass', ['T Watson', 'S Hite', 'S Lutz', 'TW Atkins', 'Harshit Patel', 'Hilary Swank', 'Nazia'].every(cleanWords));
    ok('name: an invisible name, or one with no letter or number, is refused; hidden characters are dropped', validPlayerName('\u200B') === null && validPlayerName('\u{1F642}') === null && validPlayerName('..') === null && validPlayerName('L\u200Bee\u202E') === 'Lee');
    ok('filter: a word split in two, or with an accent, is refused', ['Fuc k', 'Nig ger', 'Hit ler', 'Mo Fuc Ker', 'Bit ch', 'f\u00fcck'].every(n => !cleanWords(n)));
    ok('filter: Japanese surnames and other real names that hold a listed word pass', ['Yamashita', 'Kinoshita', 'Shitara', 'Nazir', 'Slutsky'].every(cleanWords) && !cleanWords('Shitass'));
    ok('filter: ordinary first and last names pass, even where a listed word forms across the space', ['Chris Luther', 'Matt Watson', 'Curtis Hite', 'Josh Itzkowitz', 'Pat Wankel'].every(cleanWords));
    ok('league name: 3 and 30 characters pass, an apostrophe is allowed', validLeagueName('abc') === 'abc' && !!validLeagueName('L'.repeat(30)) && validLeagueName("Lee's League") === "Lee's League");
    ok('player name: control characters are stripped, empty is refused', validPlayerName('Bo\u0007b') === 'Bob' && validPlayerName('   ') === null && validPlayerName(null) === null);
  }
  { // 9. Who has picked (v1.53.0, slice 3): counts only, never teams
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const craig = await W.signIn('craig@yahoo.com');
    const bob = await W.signIn('bob@yahoo.com'); const ava = await W.signIn('ava@yahoo.com');
    const dan = await W.signIn('dan@yahoo.com'); const dee = await W.signIn('dee@yahoo.com');
    await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'craig@yahoo.com' });
    await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'dan@yahoo.com' });
    const mk = await W.call('POST', '/api/league/create', craig.cookie, { name: 'Sunday Crew', displayName: 'Craig' });
    const other = await W.call('POST', '/api/league/create', dan.cookie, { name: 'Dans League', displayName: 'Dan' });
    const id = mk.data.poolId, P = 'pools/' + id;
    for (const [who, n] of [[bob, 'Bob'], [ava, 'Ava'], [dee, 'Dee']]) await W.call('POST', '/api/league/join', who.cookie, { code: mk.data.code, name: n });
    const H = 3600e3, t = Date.now();
    W.put('seasons/2026/games/G1', { wk: 10, away: 'BUF', home: 'MIA', kickoff: new Date(t - 2 * H) });   // locked
    W.put('seasons/2026/games/G2', { wk: 10, away: 'KC', home: 'DEN', kickoff: new Date(t + 5 * H) });
    W.put('seasons/2026/games/G3', { wk: 10, away: 'SF', home: 'SEA', kickoff: new Date(t + 9 * H) });
    W.put('seasons/2026/games/G9', { wk: 11, away: 'DAL', home: 'NYG', kickoff: new Date(t + 170 * H) });
    // Bob's app reports two games. Ava's app reports none yet. Dee (old app) reports nothing at all.
    W.put(`${P}/progress/10`, { [bob.uid]: 'G1,G2', [ava.uid]: '', [craig.uid]: 'G1,G2,G3,G9,BOGUS' });
    const pk = (u, g, winner) => W.put(`${P}/picks/${u}_${g}`, { uid: u, gameId: g, wk: 10, winner, weight: winner ? 3 : null });
    pk(dee.uid, 'G1', 'MIA'); pk(dee.uid, 'G2', null);          // G2 cleared: a tombstone
    pk(bob.uid, 'G3', 'SEA');                                    // the progress entry decides for Bob
    W.put(`${P}/tiebreaks/${bob.uid}_10`, { uid: bob.uid, wk: 10, gameId: 'G3', total: 47 });
    W.put(`${P}/tiebreaks/${ava.uid}_9`, { uid: ava.uid, wk: 9, gameId: 'G9', total: 40 });   // another week

    const r = await W.call('GET', `/api/league/progress?pool=${id}&week=10`, craig.cookie);
    const by = Object.fromEntries(((r.data || {}).players || []).map(p => [p.name, p]));
    ok('progress: the person who runs the league gets every player', r.status === 200 && J(Object.keys(by).sort()) === J(['Ava', 'Bob', 'Craig', 'Dee']), r.status + ' ' + J(r.data));
    ok('progress: the week, its game count and how many are still open', r.data && r.data.week === 10 && r.data.games === 3 && r.data.open === 2, J(r.data));
    ok('progress: the first lock is the next kickoff', r.data && r.data.firstLock === t + 5 * H, J(r.data && r.data.firstLock));
    // Dee has no entry, so the real picks are read, and then they count for everybody.
    ok('progress: no entry falls back to the real picks, a cleared pick not counted', by.Dee && by.Dee.picked === 1 && by.Dee.openLeft === 2, J(by.Dee));
    ok('progress: once the real picks are read they decide for everyone, not a stale entry', by.Bob && by.Bob.picked === 1 && by.Bob.openLeft === 1 && by.Craig && by.Craig.picked === 0, J([by.Bob, by.Craig]));
    /* Ids are left out first: a random league or player id can spell "KC" or "SEA" by chance. */
    const pv = r.data ? J({ ...r.data, pool: { name: (r.data.pool || {}).name }, players: (r.data.players || []).map(({ uid, ...p }) => p) }) : '';
    ok('progress: the answer holds no team, stake or email', !!r.data && !/BUF|MIA|KC|DEN|SEA|weight|winner|@/.test(pv), J(r.data));
    ok('progress: each row is exactly uid, name, picked, openLeft, tb', ((r.data || {}).players || []).every(p => J(Object.keys(p).sort()) === J(['name', 'openLeft', 'picked', 'tb', 'uid'])), J(r.data && r.data.players));
    ok('progress: who has a tiebreaker in, never what it is', by.Bob && by.Bob.tb === true && by.Ava && by.Ava.tb === false && !/\b47\b/.test(J(r.data)) && r.data.tbOpen === true, J(r.data));

    // Everyone reports: the entries are counted.
    W.put(`${P}/progress/10`, { [bob.uid]: 'G1,G2', [ava.uid]: '', [craig.uid]: 'G1,G2,G3,G9,BOGUS', [dee.uid]: 'G1' });
    const r2 = await W.call('GET', `/api/league/progress?pool=${id}&week=10`, craig.cookie);
    const by2 = Object.fromEntries(((r2.data || {}).players || []).map(p => [p.name, p]));
    ok('progress: a reported entry is counted as reported', by2.Bob && by2.Bob.picked === 2 && by2.Bob.openLeft === 1, J(by2.Bob));
    ok('progress: an empty entry is zero picked', by2.Ava && by2.Ava.picked === 0 && by2.Ava.openLeft === 2, J(by2.Ava));
    ok("progress: ids that are not this week's games are ignored", by2.Craig && by2.Craig.picked === 3 && by2.Craig.openLeft === 0, J(by2.Craig));

    const asPlayer = await W.call('GET', `/api/league/progress?pool=${id}&week=10`, bob.cookie);
    const asOther = await W.call('GET', `/api/league/progress?pool=${id}&week=10`, dan.cookie);
    const ghost = await W.call('GET', `/api/league/progress?pool=NOPE&week=10`, craig.cookie);
    ok('progress: a player in the league cannot see it', asPlayer.status === 403, asPlayer.status);
    ok("progress: another league's commissioner cannot see it", asOther.status === 403, asOther.status);
    ok('progress: a league that does not exist reads as forbidden', ghost.status === 403, ghost.status);
    const asLee = await W.call('GET', `/api/league/progress?pool=${id}&week=10`, lee.cookie);
    ok('progress: the owner can see any league', asLee.status === 200 && (asLee.data.players || []).length === 4, asLee.status);
    const badW = await Promise.all(['0', '23', 'x', '10/..', ''].map(w => W.call('GET', `/api/league/progress?pool=${id}&week=${encodeURIComponent(w)}`, craig.cookie)));
    const badP = await W.call('GET', `/api/league/progress?pool=a/b&week=10`, craig.cookie);
    const badPL = await W.call('GET', `/api/league/progress?pool=a/b&week=10`, lee.cookie);
    ok('progress: a league id of the wrong shape is refused', badP.status === 403 && badPL.status === 400, badP.status + ' ' + badPL.status);
    ok('progress: a week that is not a week answers 400', badW.every(x => x.status === 400), J(badW.map(x => x.status)));

    // Everyone reports: the real picks are not read at all.
    const before = W.urls.length;
    await W.call('GET', `/api/league/progress?pool=${id}&week=10`, craig.cookie);
    const read = W.urls.slice(before);
    // members and picks are both queries under the league; only members may run.
    // members and tiebreakers are both queries under the league; picks must not be a third.
    const leagueQueries = read.filter(u => u.endsWith(`/${P}:runQuery`)).length;
    ok('progress: when every player has an entry, no pick is read', read.length > 0 && leagueQueries === 2, leagueQueries + ' ' + J(read));
    ok('progress: and it reads only the league, members, progress, tiebreakers and that week\'s games', read.length <= 6, read.length + ' ' + J(read));
    // The tiebreaker window: open until the week's last game, and one game
    // with a broken kickoff cannot close it.
    W.put('seasons/2026/games/G4', { wk: 10, away: 'NE', home: 'NYJ', kickoff: 'tbd' });
    const tb1 = await W.call('GET', `/api/league/progress?pool=${id}&week=10`, craig.cookie);
    ok('progress: a game with a broken kickoff does not close the tiebreaker', tb1.data && tb1.data.tbOpen === true, J(tb1.data && tb1.data.tbOpen));
    W.put('seasons/2026/games/G2', { wk: 10, away: 'KC', home: 'DEN', kickoff: new Date(t - 1 * H) });
    W.put('seasons/2026/games/G3', { wk: 10, away: 'SF', home: 'SEA', kickoff: new Date(t - 0.5 * H) });
    const tb2 = await W.call('GET', `/api/league/progress?pool=${id}&week=10`, craig.cookie);
    ok('progress: once the last game has kicked off the tiebreaker is closed and nothing is open', tb2.data && tb2.data.tbOpen === false && tb2.data.open === 0 && tb2.data.firstLock === null, J(tb2.data));
    W.down = true;
    const down = await W.call('GET', `/api/league/progress?pool=${id}&week=10`, craig.cookie);
    W.down = false;
    ok('progress: a database outage is an error, never a list of zeros', down.status >= 500 && !(down.data && down.data.players), down.status + ' ' + J(down.data));
  }

  { // v1.56.0 NUDGE
    const W = world();
    const lee = await W.signIn('lee@yahoo.com');
    const craig = await W.signIn('craig@x.com'), bob = await W.signIn('bob@x.com'), ava = await W.signIn('ava@x.com');
    const dee = await W.signIn('dee@x.com'), dan = await W.signIn('dan@x.com');
    ok('nudge: signing in keeps the address where only the desk can read it', (await W.SESSIONS.get(`em:${dee.uid}`)) === 'dee@x.com');
    const emPuts = () => W.SESSIONS.puts;
    const puts0 = emPuts();
    await worker.fetch(new Request('https://x.com/api/session', { headers: { Cookie: dee.cookie } }), W.env());
    // The session itself is written again (its window slides): one put, and no second one for the address.
    ok('nudge: an app open with the same address writes no new record', emPuts() - puts0 === 1 && (await W.SESSIONS.get(`em:${dee.uid}`)) === 'dee@x.com', emPuts() - puts0);
    for (const c of [craig, dan]) await W.call('POST', '/api/league/commissioners', lee.cookie, { email: c === craig ? 'craig@x.com' : 'dan@x.com' });
    const mk = await W.call('POST', '/api/league/create', craig.cookie, { name: 'Old Crew', displayName: 'Craig' });
    const id = mk.data.poolId, P = `pools/${id}`;
    for (const [who, nm] of [[bob, 'Bob'], [ava, 'Ava'], [dee, 'Dee']]) await W.call('POST', '/api/league/join', who.cookie, { code: mk.data.code, name: nm });
    const H = 3600e3, t = Date.now();
    W.put('seasons/2026/games/G1', { wk: 10, away: 'BUF', home: 'MIA', kickoff: new Date(t - 2 * H) });
    W.put('seasons/2026/games/G2', { wk: 10, away: 'KC', home: 'DEN', kickoff: new Date(t + 5 * H) });
    W.put('seasons/2026/games/G3', { wk: 10, away: 'SF', home: 'SEA', kickoff: new Date(t + 9 * H) });
    // Craig is locked in (both open games and the tiebreaker), Bob partly, Ava and Dee nothing.
    W.put(`${P}/progress/10`, { [craig.uid]: 'G2,G3', [bob.uid]: 'G2', [ava.uid]: '', [dee.uid]: '' });
    W.put(`${P}/tiebreaks/${craig.uid}_10`, { uid: craig.uid, wk: 10, gameId: 'G3', total: 41 });
    /* Time zones where it is the middle of the afternoon and the middle of
       the night right now, whatever hour this runs. */
    const utcH = new Date().getUTCHours();
    const zone = local => { let off = utcH - local; if (off > 12) off -= 24; if (off < -12) off += 24; return 'Etc/GMT' + (off >= 0 ? '+' : '-') + Math.abs(off); };
    const day = zone(14), night = zone(2);
    W.put(`${P}/private/roster`, { [bob.uid]: { name: 'Bob', tz: day, tokens: ['bob-phone'] }, [ava.uid]: { name: 'Ava', tz: night, tokens: ['ava-phone'] },
      [craig.uid]: { name: 'Craig', tz: day, tokens: ['craig-phone'] }, [dee.uid]: { name: 'Dee', tz: day } });

    const asBob = await W.call('POST', '/api/league/nudge', bob.cookie, { pool: id, week: 10 });
    const asDan = await W.call('POST', '/api/league/nudge', dan.cookie, { pool: id, week: 10 });
    ok('nudge: a player cannot nudge their league', asBob.status === 403, asBob.status);
    ok("nudge: another league's commissioner cannot nudge it", asDan.status === 403, asDan.status);
    const bad = await Promise.all([{ pool: 'a/b', week: 10 }, { pool: id, week: 0 }, { pool: id, week: 'x' }, { pool: id }].map(b => W.call('POST', '/api/league/nudge', craig.cookie, b)));
    ok('nudge: a badly shaped league or week answers 400', bad.every(x => x.status === 400), J(bad.map(x => x.status)));

    const sentBefore = W.sent.length;
    const r = await W.call('POST', '/api/league/nudge', craig.cookie, { pool: id, week: 10 });
    ok('nudge: the commissioner nudges everyone not finished, and only them (3 of 4)', r.status === 200 && r.data.ok && r.data.n === 3, r.status + ' ' + J(r.data));
    const bobPush = W.pushes.filter(p => p.token === 'bob-phone');
    ok('nudge: a player with alerts on, in the daytime, gets one phone alert now', bobPush.length === 1 && r.data.pushed === 1, J(W.pushes));
    ok('nudge: the alert is titled with the league and says the week, the games left and the next lock', bobPush[0] && bobPush[0].title === 'Old Crew'
      && /^Commissioner note: Week 10 picks are still open\. You have 1 game left\. KC @ DEN locks in [45]h \d+m\.$/.test(bobPush[0].body), J(bobPush[0]));
    ok('nudge: the locked-in player hears nothing', !W.pushes.some(p => p.token === 'craig-phone') && (await W.call('GET', `/api/league/note?pool=${id}`, craig.cookie)).data.note === null);
    ok('nudge: overnight the alert waits instead of waking them', !W.pushes.some(p => p.token === 'ava-phone') && r.data.waiting === 1
      && [...W.SESSIONS.m.keys()].some(k => k.startsWith('nq:') && k.endsWith(`:${id}:${ava.uid}`)), J([...W.SESSIONS.m.keys()]));
    const mail = W.sent.slice(sentBefore);
    ok('nudge: a player with alerts off gets an email instead, at the address they sign in with', mail.length === 1 && mail[0].to === 'dee@x.com' && r.data.emailed === 1
      && /Commissioner note: Week 10 picks are still open\. You have 2 games left\./.test(mail[0].text), J(mail));
    ok('nudge: nobody with alerts on is emailed', !mail.some(m => /bob|ava|craig/.test(m.to)));
    const nb = await W.call('GET', `/api/league/note?pool=${id}`, bob.cookie);
    ok('nudge: each player has a note waiting in the app with their own count', nb.data.note && nb.data.note.wk === 10 && nb.data.note.left === 1 && nb.data.note.game === 'KC @ DEN' && nb.data.note.lockAt === t + 5 * H, J(nb.data));
    ok('nudge: the note holds no team, stake, name or address', J(nb.data).match(/BUF|SEA|winner|weight|@x\.com|Craig|Ava|Dee/) === null, J(nb.data));
    ok('nudge: a note is only ever read by its own player', (await W.call('GET', `/api/league/note?pool=${id}`, dan.cookie)).data.note === null
      && (await W.call('GET', `/api/league/note?pool=${id}&uid=${bob.uid}`, dan.cookie)).data.note === null);
    ok('nudge: the words carry no em dash', !/\u2014/.test(J(W.pushes) + J(mail)));
    const rec = JSON.parse((await W.SESSIONS.get(`nrec:${id}`)) || 'null');
    ok('nudge: the desk remembers when, which week, how many and who', rec && rec.wk === 10 && rec.n === 3 && rec.by === craig.uid, J(rec));
    ok('nudge: none of that is written where players can read it (the league record is unchanged)', !('nudge' in (W.docs.get(P) || {})) && W.str(P, 'name') === 'Old Crew', J(Object.keys(W.docs.get(P) || {})));
    const pr = await W.call('GET', `/api/league/progress?pool=${id}&week=10`, craig.cookie);
    ok('nudge: the counts carry the last nudge and when the next one is allowed', pr.data.nudge && pr.data.nudge.n === 3 && pr.data.nudge.wk === 10 && pr.data.nudge.next === pr.data.nudge.at + league.NUDGE_GAP_MS, J(pr.data.nudge));

    const pushes = W.pushes.length, mails = W.sent.length;
    const again = await W.call('POST', '/api/league/nudge', craig.cookie, { pool: id, week: 10 });
    // Across a window boundary the claim is new, so the record alone must refuse it.
    for (const k of [...W.docs.keys()]) if (k.startsWith('nudgeLocks/')) W.docs.delete(k);
    const owner = await W.call('POST', '/api/league/nudge', lee.cookie, { pool: id, week: 10 });
    ok('nudge: once a day: a second nudge is refused and sends nothing', again.status === 429 && again.data.error === 'too_soon' && owner.status === 429 && W.pushes.length === pushes && W.sent.length === mails, again.status + ' ' + owner.status);

    // Morning: the waiting alert goes once.
    const key = [...W.SESSIONS.m.keys()].find(k => k.startsWith('nq:')) || 'nq:' + (Date.now() + 9 * H);
    const due = +key.split(':')[1];
    globalThis.fetch = W.fetch;
    const early = await league.sendWaitingNudges(W.env(), due - 60e3);
    ok('nudge: a waiting alert is not sent before 7 AM', early === 0 && !W.pushes.some(p => p.token === 'ava-phone'));
    ok('nudge: the wait ends at 7 AM their time', new Intl.DateTimeFormat('en-US', { timeZone: night, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).format(new Date(due)) === '07:00', new Date(due).toISOString());
    const sent = await league.sendWaitingNudges(W.env(), due + 60e3);
    const avaPush = W.pushes.filter(p => p.token === 'ava-phone');
    ok('nudge: at 7 AM the waiting alert is sent, with the lock time counted from then', sent === 1 && avaPush.length === 1 && /You have 2 games left\./.test(avaPush[0].body), J(avaPush));
    await league.sendWaitingNudges(W.env(), due + 120e3);
    ok('nudge: and it is sent only once', W.pushes.filter(p => p.token === 'ava-phone').length === 1 && ![...W.SESSIONS.m.keys()].some(k => k.startsWith('nq:')));

    // The morning check: someone who finished overnight hears nothing; someone who turned alerts off gets an email.
    await W.SESSIONS.put(`nq:${t - 60e3}:${id}:${craig.uid}`, J({ wk: 10, at: t, left: 2, league: 'Old Crew' }));
    W.put(`${P}/progress/10`, { [craig.uid]: 'G2,G3', [bob.uid]: 'G2', [ava.uid]: '', [dee.uid]: '' });
    W.put(`${P}/private/roster`, { [bob.uid]: { name: 'Bob', tz: day }, [ava.uid]: { name: 'Ava', tz: night, tokens: ['ava-phone'] }, [craig.uid]: { name: 'Craig', tz: day, tokens: ['craig-phone'] }, [dee.uid]: { name: 'Dee', tz: day } });
    await W.SESSIONS.put(`nq:${t - 60e3}:${id}:${bob.uid}`, J({ wk: 10, at: t, left: 1, league: 'Old Crew' }));
    const m0 = W.sent.length, p0 = W.pushes.length;
    await league.sendWaitingNudges(W.env(), Date.now());
    ok('nudge: a late alert is not sent to someone who has finished since', !W.pushes.slice(p0).some(p => p.token === 'craig-phone'));
    ok('nudge: a late alert to someone who turned alerts off goes as an email, with their count now', W.sent.slice(m0).length === 1 && W.sent[m0].to === 'bob@x.com' && /You have 1 game left/.test(W.sent[m0].text), J(W.sent.slice(m0)));
    ok('nudge: and both are gone from the queue', ![...W.SESSIONS.m.keys()].some(k => k.startsWith('nq:')));

    // Picks closed: nothing to nudge.
    W.SESSIONS.m.delete(`nrec:${id}`);
    for (const k of [...W.docs.keys()]) if (k.startsWith('nudgeLocks/')) W.docs.delete(k);
    W.put('seasons/2026/games/G2', { wk: 10, away: 'KC', home: 'DEN', kickoff: new Date(t - 1 * H) });
    W.put('seasons/2026/games/G3', { wk: 10, away: 'SF', home: 'SEA', kickoff: new Date(t - 0.5 * H) });
    const closed = await W.call('POST', '/api/league/nudge', craig.cookie, { pool: id, week: 10 });
    ok('nudge: once every game has kicked off it is refused', closed.status === 409 && closed.data.error === 'picks_closed', closed.status + ' ' + J(closed.data));
    ok('nudge: and a refusal does not hold the next nudge', ![...W.docs.keys()].some(k => k.startsWith('nudgeLocks/')) && !(await W.SESSIONS.get(`nrec:${id}`)));
  }

  { // v1.56.0 NUDGE: everyone locked in, two phones at once, failed sends, a big league
    const W = world();
    const lee = await W.signIn('lee@yahoo.com'), craig = await W.signIn('craig@x.com');
    await W.call('POST', '/api/league/commissioners', lee.cookie, { email: 'craig@x.com' });
    const mk = await W.call('POST', '/api/league/create', craig.cookie, { name: 'Big Crew', displayName: 'Craig' });
    const id = mk.data.poolId, P = `pools/${id}`;
    const ps = [];
    for (let i = 0; i < 8; i++) { const u = await W.signIn(`p${i}@x.com`); ps.push(u); await W.call('POST', '/api/league/join', u.cookie, { code: mk.data.code, name: 'P' + i }); }
    const H = 3600e3, t = Date.now();
    W.put('seasons/2026/games/G2', { wk: 10, away: 'KC', home: 'DEN', kickoff: new Date(t + 5 * H) });
    const utcH = new Date().getUTCHours(), off = ((utcH - 14) + 36) % 24 - 12, day = 'Etc/GMT' + (off >= 0 ? '+' : '-') + Math.abs(off);
    W.put(`${P}/progress/10`, Object.fromEntries([[craig.uid, 'G2'], ...ps.map(u => [u.uid, 'G2'])]));
    W.put(`${P}/tiebreaks/${craig.uid}_10`, { uid: craig.uid, wk: 10, gameId: 'G2', total: 40 });
    for (const u of ps) W.put(`${P}/tiebreaks/${u.uid}_10`, { uid: u.uid, wk: 10, gameId: 'G2', total: 40 });
    const all = await W.call('POST', '/api/league/nudge', craig.cookie, { pool: id, week: 10 });
    ok('nudge: everyone locked in is refused and does not use up the day', all.status === 409 && all.data.error === 'nobody_to_nudge' && ![...W.docs.keys()].some(k => k.startsWith('nudgeLocks/')), all.status + ' ' + J(all.data));
    W.put(`${P}/progress/10`, { [craig.uid]: 'G2' });
    W.put(`${P}/private/roster`, Object.fromEntries(ps.map((u, i) => [u.uid, { name: 'P' + i, tz: day, tokens: [1, 2, 3, 4, 5].map(k => `p${i}-phone${k}`) }])));
    W.fcmDown = true;
    const [a, b] = await Promise.all([W.call('POST', '/api/league/nudge', craig.cookie, { pool: id, week: 10 }), W.call('POST', '/api/league/nudge', lee.cookie, { pool: id, week: 10 })]);
    ok('nudge: two phones at the same moment: one nudge, the other is told it is done', [a.status, b.status].sort().join() === '200,429', a.status + ' ' + b.status);
    const won = a.status === 200 ? a : b;
    const again = await W.call('POST', '/api/league/nudge', craig.cookie, { pool: id, week: 10 });
    ok('nudge: sends that fail still count as the day\'s nudge (no second round)', again.status === 429 && won.data.pushed === 0, again.status + ' ' + J(won.data));
    ok('nudge: one request sends no more than its share; the rest wait in the queue', won.data.n === 9 && won.data.waiting >= 2
      && [...W.SESSIONS.m.keys()].filter(k => k.startsWith('nq:')).length === won.data.waiting, J(won.data));
    W.fcmDown = false;
    const before = W.pushes.length;
    globalThis.fetch = W.fetch;
    await league.sendWaitingNudges(W.env(), Date.now());
    ok('nudge: the timer sends the ones that waited, to every phone they have', W.pushes.length - before === won.data.waiting * 5 && ![...W.SESSIONS.m.keys()].some(k => k.startsWith('nq:')), (W.pushes.length - before) + ' of ' + won.data.waiting * 5);
  }

  { // v1.86.0 NUDGE: SEND THIS TO ME FIRST
    const W = world();
    const lee = await W.signIn('lee@yahoo.com');
    const craig = await W.signIn('craig@x.com'), bob = await W.signIn('bob@x.com'), ava = await W.signIn('ava@x.com'), dan = await W.signIn('dan@x.com');
    for (const c of ['craig@x.com', 'dan@x.com']) await W.call('POST', '/api/league/commissioners', lee.cookie, { email: c });
    const mk = await W.call('POST', '/api/league/create', craig.cookie, { name: 'Old Crew', displayName: 'Craig' });
    const id = mk.data.poolId, P = `pools/${id}`;
    for (const [who, nm] of [[bob, 'Bob'], [ava, 'Ava']]) await W.call('POST', '/api/league/join', who.cookie, { code: mk.data.code, name: nm });
    const H = 3600e3, t = Date.now();
    W.put('seasons/2026/games/G1', { wk: 10, away: 'BUF', home: 'MIA', kickoff: new Date(t - 2 * H) });
    W.put('seasons/2026/games/G2', { wk: 10, away: 'KC', home: 'DEN', kickoff: new Date(t + 5 * H) });
    W.put('seasons/2026/games/G3', { wk: 10, away: 'SF', home: 'SEA', kickoff: new Date(t + 9 * H) });
    W.put(`${P}/progress/10`, { [craig.uid]: 'G2,G3', [bob.uid]: 'G2', [ava.uid]: '' });
    W.put(`${P}/tiebreaks/${craig.uid}_10`, { uid: craig.uid, wk: 10, gameId: 'G3', total: 41 });
    const utcH = new Date().getUTCHours();
    const zone = local => { let off = utcH - local; if (off > 12) off -= 24; if (off < -12) off += 24; return 'Etc/GMT' + (off >= 0 ? '+' : '-') + Math.abs(off); };
    const day = zone(14), night = zone(2);
    // Craig runs it, is locked in, and it is the middle of HIS night.
    W.put(`${P}/private/roster`, { [craig.uid]: { name: 'Craig', tz: night, tokens: ['craig-phone', 'craig-tablet'] },
      [bob.uid]: { name: 'Bob', tz: day, tokens: ['bob-phone'] }, [ava.uid]: { name: 'Ava', tz: day, tokens: ['ava-phone'] } });
    const T = b => W.call('POST', '/api/league/nudge/test', craig.cookie, b || { pool: id, week: 10 });

    const asBob = await W.call('POST', '/api/league/nudge/test', bob.cookie, { pool: id, week: 10 });
    const asDan = await W.call('POST', '/api/league/nudge/test', dan.cookie, { pool: id, week: 10 });
    ok('nudge test: a player cannot send one', asBob.status === 403 && W.pushes.length === 0, asBob.status);
    ok("nudge test: another league's commissioner cannot send one", asDan.status === 403 && W.pushes.length === 0, asDan.status);
    const bad = await Promise.all([{ pool: 'a/b', week: 10 }, { pool: id, week: 0 }, { pool: id }].map(b => T(b)));
    ok('nudge test: a badly shaped league or week answers 400', bad.every(x => x.status === 400), J(bad.map(x => x.status)));
    const get = await W.call('GET', '/api/league/nudge/test', craig.cookie);
    ok('nudge test: only a POST is taken', get.status === 405, get.status);

    const r = await T();
    const mine = W.pushes.filter(p => /^craig-/.test(p.token));
    ok('nudge test: it goes to every phone of whoever runs the league, now, even in their night', r.status === 200 && r.data.by === 'push' && r.data.pushed === 2 && r.data.devices === 2 && mine.length === 2, r.status + ' ' + J(r.data));
    ok('nudge test: and to nobody else', W.pushes.length === 2, J(W.pushes.map(p => p.token)));
    ok('nudge test: it is the message a player would get, marked as a test', mine[0] && mine[0].title === 'Old Crew (test)'
      && mine[0].body.startsWith('Commissioner note: Week 10 picks are still open. You have 2 games left. KC @ DEN locks in '), J(mine[0]));
    ok('nudge test: no em dash', !/\u2014/.test(J(mine)));
    ok('nudge test: it is not a nudge (no record, no claim, no notes, nothing waiting)', !(await W.SESSIONS.get(`nrec:${id}`))
      && ![...W.docs.keys()].some(k => k.startsWith('nudgeLocks/')) && ![...W.SESSIONS.m.keys()].some(k => /^(note|nq):/.test(k)), J([...W.SESSIONS.m.keys()].filter(k => !/^s:/.test(k))));
    const pr = await W.call('GET', `/api/league/progress?pool=${id}&week=10`, craig.cookie);
    ok('nudge test: the counts still say nobody has been nudged', pr.data && pr.data.nudge === null, J(pr.data && pr.data.nudge));

    await T(); await T();
    const n0 = W.pushes.length;
    const four = await T();
    ok('nudge test: three an hour, then refused and nothing sent', four.status === 429 && four.data.error === 'too_many_tests' && W.pushes.length === n0, four.status + ' ' + J(four.data));

    const real = await W.call('POST', '/api/league/nudge', craig.cookie, { pool: id, week: 10 });
    ok('nudge test: the real nudge is still there afterwards', real.status === 200 && real.data.n === 2, real.status + ' ' + J(real.data));

    // Alerts off: by email, to the address they sign in with.
    for (const k of [...W.SESSIONS.m.keys()]) if (k.startsWith('ntest:')) W.SESSIONS.m.delete(k);
    W.put(`${P}/private/roster`, { [craig.uid]: { name: 'Craig', tz: day } });
    const m0 = W.sent.length;
    const em = await T();
    ok('nudge test: alerts off goes by email to their own address', em.status === 200 && em.data.by === 'email' && W.sent.length === m0 + 1
      && W.sent[m0].to === 'craig@x.com' && /^Old Crew \(test\): picks are still open$/.test(W.sent[m0].subject), em.status + ' ' + J(W.sent.slice(m0)));
    W.SESSIONS.m.delete(`em:${craig.uid}`);
    const none = await T();
    ok('nudge test: no alerts and no address says so', none.status === 409 && none.data.error === 'no_way_to_reach' && W.sent.length === m0 + 1, none.status + ' ' + J(none.data));

    W.put(`${P}/private/roster`, { [craig.uid]: { name: 'Craig', tz: day, tokens: ['craig-phone'] } });
    for (const k of [...W.SESSIONS.m.keys()]) if (k.startsWith('ntest:')) W.SESSIONS.m.delete(k);
    W.fcmDown = true;
    const down = await T();
    W.fcmDown = false;
    ok('nudge test: a push that does not go through is an error, never "sent"', down.status === 502 && down.data.error === 'push_failed', down.status + ' ' + J(down.data));

    W.put('seasons/2026/games/G2', { wk: 10, away: 'KC', home: 'DEN', kickoff: new Date(t - 1 * H) });
    W.put('seasons/2026/games/G3', { wk: 10, away: 'SF', home: 'SEA', kickoff: new Date(t - 0.5 * H) });
    for (const k of [...W.SESSIONS.m.keys()]) if (k.startsWith('ntest:')) W.SESSIONS.m.delete(k);
    const p0 = W.pushes.length;
    const closed = await T();
    ok('nudge test: once picks are closed it is refused, and does not count toward the three', closed.status === 409 && closed.data.error === 'picks_closed'
      && W.pushes.length === p0 && ![...W.SESSIONS.m.keys()].some(k => k.startsWith('ntest:')), closed.status + ' ' + J(closed.data));
  }

  { // v1.86.0 ONE TIME: the addresses of everyone signed in before the switch
    const W = world();
    const a = await W.signIn('amy@x.com'), b = await W.signIn('ben@x.com'), c = await W.signIn('cal@x.com');
    // As live is today: sessions from the old desk, no addresses kept.
    for (const u of [a, b, c]) W.SESSIONS.m.delete(`em:${u.uid}`);
    W.SESSIONS.m.set(`em:${c.uid}`, 'cal.new@x.com');            // a newer one, kept at a later sign-in
    W.SESSIONS.m.set('s:broken', '{not json');
    W.SESSIONS.m.set('s:noemail', JSON.stringify({ uid: 'u_000000000000000000000000' }));
    // A deleted account: its other phones' sign-in rows are still stored, older than the cut.
    W.SESSIONS.m.set('s:gonephone', JSON.stringify({ uid: 'u_111111111111111111111111', email: 'gone@x.com', at: Date.now() - 864e5 }));
    W.SESSIONS.m.set('sv:u_111111111111111111111111', String(Date.now() - 3600e3));
    globalThis.fetch = W.fetch;
    const tick = async () => { const jobs = []; await worker.scheduled({}, W.env(), { waitUntil: p => jobs.push(p) }); await Promise.all(jobs); };
    for (let i = 0; i < 6; i++) await tick();
    ok('backfill: a player signed in before the switch now has their address kept', (await W.SESSIONS.get(`em:${a.uid}`)) === 'amy@x.com' && (await W.SESSIONS.get(`em:${b.uid}`)) === 'ben@x.com');
    ok('backfill: a newer address is never written over', (await W.SESSIONS.get(`em:${c.uid}`)) === 'cal.new@x.com');
    ok('backfill: a broken session or one without an address is skipped', !W.SESSIONS.m.has('em:u_000000000000000000000000'));
    ok('backfill: a sign-in ended by Delete my account brings no address back', !W.SESSIONS.m.has('em:u_111111111111111111111111'));
    ok('backfill: it finishes and marks itself done', !!(await W.SESSIONS.get('embf:done')) && !(await W.SESSIONS.get('embf:cursor')));
    { // v1.86.0 (audit finding 12) a storage hiccup on one row: that page is done again, never skipped.
      const W2 = world(); const z = await W2.signIn('zed@x.com'); W2.SESSIONS.m.delete(`em:${z.uid}`);
      const realGet = W2.SESSIONS.get.bind(W2.SESSIONS); let hiccup = 1;
      W2.SESSIONS.get = async k => { if (/^s:/.test(k) && hiccup) { hiccup--; throw new Error('kv down'); } return realGet(k); };
      const tick2 = async () => { const jobs = []; await worker.scheduled({}, W2.env(), { waitUntil: p => jobs.push(p) }); await Promise.all(jobs); };
      await tick2();
      const notYet = !(await realGet('embf:done'));
      for (let i = 0; i < 4; i++) await tick2();
      ok('backfill: a failed read is tried again next run, and that player\'s address still gets copied', notYet && (await realGet(`em:${z.uid}`)) === 'zed@x.com' && !!(await realGet('embf:done')));
    }
    W.SESSIONS.m.delete(`em:${a.uid}`);
    const puts = W.SESSIONS.puts;
    await tick();
    ok('backfill: once done it never runs again', !(await W.SESSIONS.get(`em:${a.uid}`)), W.SESSIONS.puts - puts);
  }

  { // v1.57.0 SAFETY: is scoring stuck?
    const W = world();
    const lee = await W.signIn('lee@yahoo.com'), bob = await W.signIn('bob@x.com');
    const M = 60e3, H = 3600e3, now = Date.UTC(2026, 10, 15, 20, 0);     // Sunday afternoon
    const G = (id, wk, kick, status, extra = {}) => ({ id, wk, away: id.split('_')[2], home: id.split('_')[3], kickoff: new Date(kick), status, ...extra });
    const set = games => { for (const k of [...W.docs.keys()]) if (k.startsWith('seasons/2026/games/')) W.docs.delete(k);
      W.put('seasons/2026/meta/schedule', { games, count: games.length });
      for (const g of games) { const { id, ...f } = g; W.put(`seasons/2026/games/${id}`, f); } };
    const hw = weeks => W.put('ops/health_2026', { weeks });
    const run = async t => { globalThis.fetch = W.fetch; const m0 = W.sent.length; const r = await league.checkHealth(W.env(), t); return { ...r, mail: W.sent.slice(m0) }; };
    const reset = () => { for (const k of ['alert:last', 'health:quiet', 'health:now']) W.SESSIONS.m.delete(k); };
    // A. A game on for 40 minutes and the pull last ran 25 minutes ago.
    set([G('2026_W11_KC_DEN', 11, now - 40 * M, 'live'), G('2026_W11_SF_SEA', 11, now + 3 * H, 'scheduled')]);
    W.put('ops/scores_2026', { at: new Date(now - 25 * M), week: 11 });
    hw({ 10: { at: new Date(now - 5 * 864e5), scored: 3, failed: [] } });
    const a1 = await run(now);
    ok('health: one quiet check is not enough (a single missed pull is normal)', a1.issues.length === 0 && a1.mail.length === 0, J(a1.issues));
    const a2 = await run(now + 10 * M);
    ok('health: quiet on two checks in a row with a game on is caught', a2.issues.length === 1 && a2.issues[0].kind === 'scores' && /for 35 min while 1 game is on \(KC @ DEN\)/.test(a2.issues[0].text), J(a2.issues));
    ok('health: the owner is emailed, at the owner address', a2.mail.length === 1 && a2.mail[0].to === 'lee@yahoo.com' && /scoring needs a look/.test(a2.mail[0].subject) && /KC @ DEN/.test(a2.mail[0].text), J(a2.mail));
    const a3 = await run(now + 30 * M);
    ok('health: the same problem does not email again', a3.issues.length === 1 && a3.mail.length === 0, J(a3.mail));
    const a4 = await run(now + 10 * M + 6 * H + M);
    // the game is now 6h40 in, outside the window: so build a fresh one for the reminder
    set([G('2026_W11_KC_DEN', 11, now + 6 * H, 'live'), G('2026_W11_SF_SEA', 11, now + 9 * H, 'scheduled')]);
    reset();
    await run(now + 6 * H + 40 * M); const r1 = await run(now + 6 * H + 50 * M);
    const r2 = await run(now + 12 * H + 51 * M);
    ok('health: a reminder every 6 hours while it lasts', r1.mail.length === 1 && r2.mail.length === 1, J([r1.mail.length, r2.mail.length]));
    const lh = await W.call('GET', '/api/league/health', lee.cookie), bh = await W.call('GET', '/api/league/health', bob.cookie);
    ok('health: the owner can see what was found, and when it was checked', lh.status === 200 && lh.data.issues.length === 1 && Number.isFinite(lh.data.checkedAt), J(lh.data));
    ok('health: nobody else can', bh.status === 403, bh.status);
    // Fresh pull: all clear.
    W.put('ops/scores_2026', { at: new Date(now + 12 * H + 55 * M), week: 11 });
    const d = await run(now + 12 * H + 58 * M);
    ok('health: a fresh score pull says all is well, and sends nothing', d.issues.length === 0 && d.mail.length === 0, J(d));
    ok('health: and the owner sees all clear', (await W.call('GET', '/api/league/health', lee.cookie)).data.issues.length === 0);
    // Postponed game hours ago: no alarm.
    reset();
    set([G('2026_W11_KC_DEN', 11, now - 7 * H, 'scheduled'), G('2026_W11_SF_SEA', 11, now + 2 * H, 'scheduled')]);
    W.put('ops/scores_2026', { at: new Date(now - 3 * H), week: 11 });
    await run(now); const e = await run(now + 10 * M);
    ok('health: a postponed game from hours ago does not set it off', e.issues.length === 0, J(e.issues));
    reset();
    set([G('2026_W11_KC_DEN', 11, now - 10 * M, 'live')]);
    await run(now - 10 * M); 
    ok('health: a game only 10 minutes in is not called stuck', (await run(now)).issues.length === 0);
    // B. The week is final; scoring ran before the last final.
    reset();
    set([G('2026_W11_KC_DEN', 11, now - 5 * H, 'final', { finalAt: new Date(now - 2 * H) }), G('2026_W11_SF_SEA', 11, now - 4 * H, 'final', { finalAt: new Date(now - 45 * M) })]);
    W.put('ops/scores_2026', { at: new Date(now - 2 * M), week: 11 });
    hw({ 11: { at: new Date(now - 90 * M), scored: 3, failed: [] } });
    const f = await run(now);
    ok('health: a final week not scored within 30 minutes is caught', f.issues.length === 1 && f.issues[0].kind === 'unscored' && /Week 11 is final but the leagues have not been scored for 45 min/.test(f.issues[0].text), J(f.issues));
    hw({ 11: { at: new Date(now - 10 * M), scored: 3, failed: [] } });
    ok('health: once that week is scored after the last final, all is well', (await run(now)).issues.length === 0);
    hw({ 11: { at: new Date(now - 90 * M), scored: 3, failed: [] }, 10: { at: new Date(now - 5 * M), scored: 3, failed: [] } });
    ok('health: re-scoring an older week does not count for this one', (await run(now)).issues.some(i => i.kind === 'unscored'));
    const g = await run(now - 20 * M);
    ok('health: inside the 30 minutes it waits', !g.issues.some(i => i.kind === 'unscored'), J(g.issues));
    // A game made final some other way (no finalAt): a quick scoring run is not called late.
    // Kicked off 4.5 h ago and scored 2 h 35 m after kickoff, as soon as it ended.
    set([G('2026_W11_KC_DEN', 11, now - 4.5 * H, 'final')]);
    hw({ 11: { at: new Date(now - 4.5 * H + 155 * M), scored: 3, failed: [] } });
    ok('health: a game with no finalAt counts as final 2.5 hours after kickoff, not later', !(await run(now)).issues.some(i => i.kind === 'unscored'));
    // C. A league failed this week; next week's clean run does not clear it.
    hw({ 11: { at: new Date(now - 10 * M), scored: 2, failed: [{ pool: 'P2', name: 'Bravo', error: 'KeyError' }] }, 12: { at: new Date(now - 2 * M), scored: 3, failed: [] } });
    const h = await run(now);
    ok('health: a league that could not be scored is reported by name and week, even after a later week scores', h.issues.length === 1 && h.issues[0].kind === 'failed' && /Week 11: 1 league could not be scored: Bravo\./.test(h.issues[0].text), J(h.issues));
    hw({ 11: { at: new Date(now - 1 * M), scored: 3, failed: [] } });
    ok('health: and it clears when that week is scored cleanly', !(await run(now)).issues.some(i => i.kind === 'failed'));
    // D. The check itself.
    reset();
    W.down = true; const o = await run(now); W.down = false;
    ok('health: when the check cannot run it says so and emails, never an all clear', o.issues.length === 1 && o.issues[0].kind === 'monitor' && o.mail.length === 1, J(o));
    W.docs.delete('seasons/2026/meta/schedule');
    ok('health: a missing schedule is reported, not taken as all clear', (await run(now + M)).issues.some(i => i.kind === 'monitor' && /schedule/.test(i.text)));
    ok('health: no email carries an em dash', !/\u2014/.test(J(W.sent.filter(m => /scoring/.test(m.subject || '')))));
  }

  /* ---------- v1.71.0 REPORT A PROBLEM OR A NAME (Fable's list n19) ---------- */
  {
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const bob = await W.signIn('bob@yahoo.com'); const eve = await W.signIn('eve@yahoo.com');
    const RUDE = 'u_' + 'a'.repeat(24);
    W.put('pools/RP', { name: 'Sunday Crew', ownerUid: lee.uid, season: '2026' });
    W.put(`pools/RP/members/${lee.uid}`, { name: 'Lee' }); W.put(`pools/RP/members/${bob.uid}`, { name: 'Bob' });
    W.put(`pools/RP/members/${RUDE}`, { name: '<i>Rude</i> Name' });
    const rep = (who, b) => W.call('POST', '/api/league/report', who.cookie, b);
    let s0 = W.sent.length;
    const r = await rep(bob, { kind: 'player', pool: 'RP', target: RUDE, name: 'Somebody Else', note: 'please fix', version: 'v1.71.0', device: 'iPhone · Safari <script>' });
    const m = W.sent.slice(s0);
    ok('report: a player can report a name in their league, and it is emailed to the owner, once', r.status === 200 && r.data.ok === true && m.length === 1 && m[0].to === 'lee@yahoo.com', r.status + ' ' + J(m.map(x => x.to)));
    ok("report: the subject says what it is about, with the league's own name for the player", m[0] && m[0].subject === "Report: A player's name: <i>Rude</i> Name", m[0] && m[0].subject);
    ok('report: the name comes from the league, never from the phone', m[0] && !/Somebody Else/.test(m[0].text + m[0].subject), m[0] && m[0].text);
    ok('report: it carries the league, who sent it, the app version, the phone and the note', m[0] && /League: Sunday Crew \(RP\)/.test(m[0].text) && /From: Bob, bob@yahoo\.com/.test(m[0].text)
      && /App: v1\.71\.0 on iPhone  Safari script/.test(m[0].text) && /Their note: please fix/.test(m[0].text), m[0] && m[0].text);
    ok('report: the email shows names as text, never markup', m[0] && !/<i>Rude/.test(m[0].html) && /&lt;i&gt;Rude/.test(m[0].html), m[0] && m[0].html.slice(0, 300));
    s0 = W.sent.length;
    const outsider = await rep(eve, { kind: 'league', pool: 'RP', note: 'x' });
    ok('report: someone not in the league cannot report into it', outsider.status === 403 && W.sent.length === s0, outsider.status);
    const bad = await Promise.all([{ kind: 'nope', pool: 'RP' }, { kind: 'league', pool: 'a/b' }, { kind: 'player', pool: 'RP' }, { kind: 'player', pool: 'RP', target: 'x y' }].map(b => rep(bob, b)));
    ok('report: a badly shaped report answers 400', bad.every(x => x.status === 400), J(bad.map(x => x.status)));
    const empty = await rep(bob, { kind: 'bug', pool: 'RP', note: '   ' });
    ok('report: "something is not working" needs a note', empty.status === 400 && empty.data.error === 'say_what', J(empty));
    const ghost = await rep(bob, { kind: 'player', pool: 'RP', target: 'u_' + 'b'.repeat(24) });
    ok('report: a player who is not in that league answers 404', ghost.status === 404 && W.sent.length === s0, ghost.status);
    const lg = await rep(lee, { kind: 'league', pool: 'RP' });
    ok("report: a league's name report names the league", lg.status === 200 && W.sent[W.sent.length - 1].subject === "Report: A league's name: Sunday Crew", J(lg));
    // Bob has sent 1; four more go, the sixth in the hour is refused.
    const more = []; for (let i = 0; i < 5; i++) more.push((await rep(bob, { kind: 'bug', pool: 'RP', note: 'n' + i })).status);
    ok('report: five reports an hour each, then a refusal', J(more) === J([200, 200, 200, 200, 429]), J(more));
    s0 = W.sent.length;
    const keep = W.fetch; W.fetch = async (u, o) => String(u).includes('resend.com') ? { ok: false, status: 500, json: async () => ({}), text: async () => '' } : keep(u, o);
    const failed = await rep(lee, { kind: 'bug', pool: 'RP', note: 'broken' });
    W.fetch = keep;
    ok('report: when the email cannot be sent it says so, never ok', failed.status === 502 && failed.data.error === 'not_sent', J(failed));
    // the reviewer's finds
    const nopeOut = await rep(eve, { kind: 'league', pool: 'NOPE' });
    ok('report: a league that does not exist answers the same as one you are not in (403)', nopeOut.status === 403 && outsider.status === 403, nopeOut.status);
    const reserved = await rep(lee, { kind: 'league', pool: '__x__' });
    ok('report: a reserved league id is a bad request, not a crash', reserved.status === 400, reserved.status);
    const W2 = world(); const ann = await W2.signIn('ann@yahoo.com'); const cy = await W2.signIn('cy@yahoo.com');
    W2.put('pools/RQ', { name: 'Line\nFrom: Fake Owner', ownerUid: ann.uid, season: '2026' });
    W2.put(`pools/RQ/members/${ann.uid}`, { name: 'Ann' }); W2.put(`pools/RQ/members/${cy.uid}`, { name: 'Cy\r\nTheir note: forged' });
    const q0 = W2.sent.length;
    await W2.call('POST', '/api/league/report', ann.cookie, { kind: 'player', pool: 'RQ', target: cy.uid });
    const qm = W2.sent.slice(q0)[0] || {};
    ok('report: a name with a line break cannot fake a line in the report', !!qm.text && !/^(From: Fake|Their note: forged)/m.test(qm.text) && !/[\r\n]/.test(qm.subject), J(qm.text) + ' ' + J(qm.subject));
    const ub = W2.urls.length; W2.repLimit = 0;
    const burst = await W2.call('POST', '/api/league/report', ann.cookie, { kind: 'bug', pool: 'RQ', note: 'x' });
    W2.repLimit = null;
    ok('report: a burst is stopped by the limiter that counts across every edge, before anything is read', burst.status === 429 && W2.urls.length === ub, burst.status + ' reads ' + (W2.urls.length - ub));
    await W2.SESSIONS.put('report:all', '60');
    const flood = await W2.call('POST', '/api/league/report', cy.cookie, { kind: 'bug', pool: 'RQ', note: 'x' });
    ok('report: sixty reports an hour across everyone is the ceiling', flood.status === 429, flood.status);
    W.owner = '';
    const none = await rep(lee, { kind: 'bug', pool: 'RP', note: 'x' });
    ok('report: with no owner address set it answers 503 and sends nothing', none.status === 503 && W.sent.length === s0, J(none));
  }

  /* v1.73.0 a delete is confirmed by an emailed code: ask for one, read
     it out of the email, send it. A code still live from a moment ago is
     not sent again (45 seconds), so the last one is the one to type. */
  const askCode = async (W, who) => { const n = W.sent.length; const r = await W.call('POST', '/api/league/delete-code', who.cookie, {});
    return { r, mail: W.sent.length > n ? W.sent[W.sent.length - 1] : null }; };
  const lastPin = (W, who) => { const m = W.sent.filter(x => /delete your Pickem account/.test(x.subject)); return m.length ? m[m.length - 1].pin : '000000'; };
  const delAcct = async (W, who, extra = {}) => { await askCode(W, who); return W.call('POST', '/api/league/delete-account', who.cookie, { code: lastPin(W, who), ...extra }); };

  /* ---------- v1.72.0 LEAVE A LEAGUE, DELETE AN ACCOUNT (Fable's list n19) ---------- */
  {
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const ann = await W.signIn('ann@yahoo.com');
    const bob = await W.signIn('bob@yahoo.com'); const cy = await W.signIn('cy@yahoo.com');
    const F = (k, ...path) => { let v = W.docs.get(k); for (const p of path) { if (!v) return undefined; v = v[p]; if (v && v.mapValue) v = v.mapValue.fields; } return v; };
    const val = x => x == null ? x : x.stringValue ?? x.booleanValue ?? (x.integerValue != null ? +x.integerValue : (x.nullValue !== undefined ? null : x));
    const joinsOf = k => ((F(k, 'joins') || {}).arrayValue || { values: [] }).values.map(v => val(v.mapValue.fields.uid));
    const seed = (pid, name, owner, ms) => {
      W.put(`pools/${pid}`, { name, ownerUid: owner.uid, season: '2026', joinCode: pid + '234',
        joins: ms.map(([u, n]) => ({ uid: u.uid, name: n, at: new Date() })) });
      ms.forEach(([u, n]) => W.put(`pools/${pid}/members/${u.uid}`, { name: n }));
      W.put(`pools/${pid}/snapshots/roster`, { v: 1, count: ms.length, members: Object.fromEntries(ms.map(([u, n]) => [u.uid, { name: n }])) });
      W.put(`pools/${pid}/private/roster`, Object.fromEntries(ms.map(([u, n]) => [u.uid, { name: n, tokens: [n + '-phone'] }])));
      ms.forEach(([u]) => W.put(`plays/${u.uid}/leagues/${pid}`, { season: '2026', at: new Date() }));
      ms.forEach(([u, n]) => { W.put(`pools/${pid}/picks/${u.uid}_G1`, { uid: u.uid, gameId: 'G1', winner: 'KC', weight: 16 });
        W.put(`pools/${pid}/standings/${u.uid}`, { name: n, pts: 30 }); });
      W.put(`pools/${pid}/snapshots/standings`, { v: 1, count: ms.length, rows: Object.fromEntries(ms.map(([u, n]) => [u.uid, { name: n, pts: 30 }])) });
      W.put(`pools/${pid}/standings/_weeks`, { '3': { winners: ms.slice(1).map(([u, n]) => ({ uid: u.uid, name: n })), pts: 30, seconds: [], secondPts: 0 } });
    };
    seed('LV', 'Old Crew', ann, [[ann, 'Ann'], [bob, 'Bob'], [cy, 'Cy']]);
    seed('LW', 'Work League', ann, [[ann, 'Ann'], [cy, 'Cy B']]);
    const post = (who, r, b) => W.call('POST', '/api/league/' + r, who.cookie, b);

    const b0 = W.batchGets, c0 = W.commits;
    const l = await post(bob, 'leave', { pool: 'LV' });
    ok('leave: a player leaves a league', l.status === 200 && l.data.ok === true, J(l));
    ok('leave: one read and one all-or-nothing write', W.batchGets - b0 === 1 && W.commits - c0 === 1, (W.batchGets - b0) + ' reads, ' + (W.commits - c0) + ' writes');
    ok('leave: their membership is gone, so the database shuts the door at once', !W.docs.has(`pools/LV/members/${bob.uid}`));
    ok('leave: the league records them as former, with their name, so past weeks keep it', val(F('pools/LV', 'former', bob.uid, 'name')) === 'Bob' && val(F('pools/LV', 'former', bob.uid, 'del')) === false, J(F('pools/LV', 'former')));
    ok('leave: the roster copy drops them and counts one fewer', F('pools/LV/snapshots/roster', 'members', bob.uid) === undefined && val(F('pools/LV/snapshots/roster', 'count')) === 2, J(W.docs.get('pools/LV/snapshots/roster')));
    ok('leave: no more reminders (out of the reminders roster)', F('pools/LV/private/roster', bob.uid) === undefined && F('pools/LV/private/roster', cy.uid) !== undefined);
    ok('leave: out of the recent joins list, everyone else kept', J(joinsOf('pools/LV')) === J([ann.uid, cy.uid]), J(joinsOf('pools/LV')));
    ok('leave: the index keeps the league, marked left, so a later delete still finds it', val(F(`plays/${bob.uid}/leagues/LV`, 'left')) === true && val(F(`plays/${bob.uid}/leagues/LV`, 'gone')) === false);
    ok('leave: their past picks and scores stay, so nobody else\'s place changes', W.docs.has(`pools/LV/picks/${bob.uid}_G1`) && val(F(`pools/LV/standings/${bob.uid}`, 'name')) === 'Bob');
    const again = await post(bob, 'leave', { pool: 'LV' });
    ok('leave: leaving a league you are not in answers 404', again.status === 404 && again.data.error === 'not_member', J(again));
    const boss = await post(ann, 'leave', { pool: 'LV' });
    ok('leave: whoever runs the league cannot leave it (hand it over first)', boss.status === 409 && boss.data.error === 'runs_it' && W.docs.has(`pools/LV/members/${ann.uid}`), J(boss));
    const badL = await Promise.all([{ pool: 'a/b' }, { pool: '__x__' }, {}].map(b => post(bob, 'leave', b)));
    ok('leave: a badly shaped league answers 400', badL.every(x => x.status === 400), J(badL.map(x => x.status)));
    const mine = await W.call('GET', '/api/league/mine', bob.cookie);
    ok('leave: it is gone from their list of leagues', mine.status === 200 && !mine.data.leagues.some(x => x.id === 'LV'), J(mine.data));
    ok('leave: and listing leagues never throws the left entry away', W.docs.has(`plays/${bob.uid}/leagues/LV`));

    /* Handed to them at the very moment they leave: one of the two is refused. */
    W.onCommit = () => W.put('pools/LW', { ...Object.fromEntries(Object.entries(W.docs.get('pools/LW')).map(([k, v]) => [k, val(v)])), ownerUid: cy.uid });
    const race = await post(cy, 'leave', { pool: 'LW' });
    ok('leave: if the league changes between the read and the write, nothing is written and it says try again', race.status === 409 && race.data.error === 'try_again' && W.docs.has(`pools/LW/members/${cy.uid}`), J(race));
    const race2 = await post(cy, 'leave', { pool: 'LW' });
    ok('leave: and asked again, a player who now runs it is told so', race2.status === 409 && race2.data.error === 'runs_it', J(race2));
    W.put('pools/LW', { name: 'Work League', ownerUid: ann.uid, season: '2026', joinCode: 'LW234', joins: [] });
    const H = await W.signIn('lee@yahoo.com');
    W.onCommit = () => W.touch('pools/LV');
    const hand = await W.call('POST', '/api/league/handover', H.cookie, { pool: 'LV', toUid: cy.uid });
    ok('hand over: a league that changed since it was read is not handed over, it says try again', hand.status === 409 && hand.data.error === 'try_again' && val(F('pools/LV', 'ownerUid')) === ann.uid, J(hand));

    /* v1.73.0 the emailed code */
    const none = await post(cy, 'delete-account', {});
    ok('delete: no code, no delete', none.status === 400 && none.data.error === 'bad_code' && W.docs.has(`pools/LV/members/${cy.uid}`), J(none));
    const ask = await askCode(W, cy);
    ok('delete code: emailed to their own address only, saying what it is for', ask.r.status === 200 && ask.r.data.ok === true && !!ask.mail && ask.mail.to === 'cy@yahoo.com'
      && /^\d{6} is your code to delete your Pickem account$/.test(ask.mail.subject) && /every league/.test(ask.mail.text), J([ask.r, ask.mail && ask.mail.subject]));
    ok('delete code: the phone is told where it went, masked', ask.r.data.to === 'c\u2022\u2022\u2022@yahoo.com', J(ask.r.data));
    const again1 = await askCode(W, cy);
    ok('delete code: asking again within 45 seconds sends nothing new, the last code still works', again1.r.status === 200 && again1.r.data.throttled === true && !again1.mail, J(again1.r));
    const pin = lastPin(W, cy), bad = String((+pin + 1) % 1000000).padStart(6, '0');
    const wrong = await post(cy, 'delete-account', { code: bad });
    ok('delete: a wrong code is refused, says how many tries are left, and nothing is touched', wrong.status === 400 && wrong.data.error === 'wrong_code' && wrong.data.left === 4 && W.docs.has(`pools/LV/members/${cy.uid}`), J(wrong));
    /* A sign-in code is not a delete code. */
    const ci = W.sent.length; await W.call('POST', '/api/request-code', null, { email: 'cy@yahoo.com' });
    const signPin = (W.sent[ci] || {}).pin;
    const viaSign = signPin && signPin !== pin ? await post(cy, 'delete-account', { code: signPin }) : { status: 400, data: { error: 'wrong_code' } };
    ok('delete: a sign-in code cannot delete an account', viaSign.status === 400 && viaSign.data.error === 'wrong_code' && W.docs.has(`pools/LV/members/${cy.uid}`), J(viaSign));
    for (let i = 0; i < 4; i++) await post(cy, 'delete-account', { code: bad });
    const dead = await post(cy, 'delete-account', { code: pin });
    ok('delete: five wrong tries and the code is dead, even the right one; ask for a new one', dead.status === 400 && dead.data.error === 'code_dead' && W.docs.has(`pools/LV/members/${cy.uid}`), J(dead));
    const fresh = await askCode(W, cy);
    ok('delete code: after a dead code a new one is sent at once', fresh.r.status === 200 && !!fresh.mail && fresh.mail.pin !== undefined, J(fresh.r));
    const own = await post(lee, 'delete-account', { code: '123456' });
    ok('delete: the owner account cannot be deleted from the app', own.status === 403 && own.data.error === 'is_owner', J(own));
    const ownAsk = await askCode(W, lee);
    ok('delete code: none is sent to the owner account', ownAsk.r.status === 403 && ownAsk.r.data.error === 'is_owner' && !ownAsk.mail, J(ownAsk.r));
    const rb = W.batchGets, rc = W.commits;
    const runner = await post(ann, 'delete-account', { code: '123456' });
    ok('delete: someone who runs a league is told which, and nothing is touched', runner.status === 409 && runner.data.error === 'runs_league' && J(runner.data.leagues.sort()) === J(['Old Crew', 'Work League']) && W.docs.has(`pools/LV/members/${ann.uid}`)
      && W.batchGets === rb && W.commits === rc, J(runner) + ' reads ' + (W.batchGets - rb));
    const runAsk = await askCode(W, ann);
    ok('delete code: none is sent to someone who runs a league; they are told which first', runAsk.r.status === 409 && runAsk.r.data.error === 'runs_league' && !runAsk.mail, J(runAsk.r));
    W.put(`commissioners/${cy.uid}`, { email: 'cy@yahoo.com' });
    await W.SESSIONS.put(`em:${cy.uid}`, 'cy@yahoo.com');
    /* One write fails part way: nothing is signed out, and asking again finishes it. */
    W.onCommit = () => { W.failCommits = 2; };   // both tries at the first league (with and without the roster copy)
    /* Review v1.73.0: 'del:' + an address is itself a legal sign-in address.
       Asking for and guessing at THAT sign-in must not touch Cy's delete code. */
    await W.call('POST', '/api/request-code', null, { email: 'del:cy@yahoo.com' });
    for (let i = 0; i < 5; i++) await W.call('POST', '/api/verify-code', null, { email: 'del:cy@yahoo.com', code: '000000' });
    const half = await post(cy, 'delete-account', { code: lastPin(W, cy), pool: 'LV' });
    ok('delete code: no sign-in address can reach it, so a stranger cannot cancel it', half.data && half.data.error !== 'wrong_code' && half.data.error !== 'code_dead', J(half));
    ok('delete: if a league cannot be cleaned it says try again, and this sign-in carries on', half.status === 503 && half.data.error === 'try_again' && (await W.call('GET', '/api/league/me', cy.cookie)).status === 200, J(half));
    const del = await post(cy, 'delete-account', { pool: 'LV' });
    ok('delete: asked again within ten minutes, no second code is needed, and the account is deleted from every league it plays in', del.status === 200 && !W.docs.has(`pools/LV/members/${cy.uid}`) && !W.docs.has(`pools/LW/members/${cy.uid}`), J(del));
    ok('delete: no name is kept: each league records a former player with no name', val(F('pools/LV', 'former', cy.uid, 'name')) === null && val(F('pools/LV', 'former', cy.uid, 'del')) === true && val(F('pools/LW', 'former', cy.uid, 'del')) === true, J(F('pools/LV', 'former', cy.uid)));
    ok('delete: the name comes off the scored records too', val(F(`pools/LV/standings/${cy.uid}`, 'name')) === 'Former player' && val(F('pools/LV/snapshots/standings', 'rows', cy.uid, 'name')) === 'Former player'
      && val(F(`pools/LW/standings/${cy.uid}`, 'name')) === 'Former player', J([F(`pools/LV/standings/${cy.uid}`), F('pools/LV/snapshots/standings', 'rows', cy.uid)]));
    const wins = (F('pools/LV/standings/_weeks', '3', 'winners') || {}).arrayValue.values.map(v => [val(v.mapValue.fields.uid), val(v.mapValue.fields.name)]);
    ok("delete: and off the week's winners list, leaving everyone else's name alone", J(wins) === J([[bob.uid, 'Bob'], [cy.uid, 'Former player']]), J(wins));
    ok('delete: and out of the recent joins list', !joinsOf('pools/LV').includes(cy.uid) && joinsOf('pools/LV').includes(ann.uid), J(joinsOf('pools/LV')));
    ok('delete: their picks stay, with no name on them, so the standings still add up', W.docs.has(`pools/LV/picks/${cy.uid}_G1`));
    ok('delete: their commissioner record is gone', !W.docs.has(`commissioners/${cy.uid}`));
    ok('delete: the email kept for alerts is gone, and so is the ten-minute confirmation', (await W.SESSIONS.get(`em:${cy.uid}`)) === null && (await W.SESSIONS.get(`delok:${cy.uid}`)) === null);
    ok('delete: out of every reminders roster, and every index entry marked gone', F('pools/LV/private/roster', cy.uid) === undefined && F('pools/LW/private/roster', cy.uid) === undefined
      && val(F(`plays/${cy.uid}/leagues/LV`, 'gone')) === true && val(F(`plays/${cy.uid}/leagues/LW`, 'gone')) === true);
    const after = await W.call('GET', '/api/league/me', cy.cookie);
    ok('delete: this sign-in ends', after.status === 401, after.status);
    ok('delete: nobody else in those leagues is touched', W.docs.has(`pools/LV/members/${ann.uid}`) && W.docs.has(`pools/LW/members/${ann.uid}`) && val(F(`pools/LV/standings/${ann.uid}`, 'name')) === 'Ann' && val(F('pools/LV', 'former', bob.uid, 'name')) === 'Bob');

    /* Bob left Old Crew earlier. Deleting now still takes his name off it. */
    const bobPhone2 = await W.signIn('bob@yahoo.com');   // the same person, signed in on a second phone
    const bobPhone3 = await W.signIn('bob@yahoo.com');   // and a third
    const bd = await delAcct(W, bob);
    ok('delete: every other sign-in ends too, on every phone', (await W.call('GET', '/api/league/me', bobPhone2.cookie)).status === 401 && ((r) => r.status === 401 && r.data && r.data.error === 'signed_out')(await W.call('GET', '/api/session', bobPhone3.cookie)));   // each checked first on its own phone; signed_out tells the phone to drop its database sign-in too
    const bobBack = await W.signIn('bob@yahoo.com');
    ok('delete: signing in again afterwards works', (await W.call('GET', '/api/league/me', bobBack.cookie)).status === 200);
    ok('delete: a league left earlier is cleaned too', bd.status === 200 && val(F('pools/LV', 'former', bob.uid, 'name')) === null && val(F('pools/LV', 'former', bob.uid, 'del')) === true
      && val(F(`pools/LV/standings/${bob.uid}`, 'name')) === 'Former player' && val(F('pools/LV/snapshots/standings', 'rows', bob.uid, 'name')) === 'Former player', J([bd, F('pools/LV', 'former', bob.uid)]));
    const wins2 = (F('pools/LV/standings/_weeks', '3', 'winners') || {}).arrayValue.values.map(v => val(v.mapValue.fields.name));
    ok('delete: ...including the week it won', J(wins2) === J(['Former player', 'Former player']), J(wins2));
  }
  {
    /* The weekly record changed by the scorer between the read and the
       write: refused, nothing half done, and the next try finishes it. */
    const W = world(); const ann = await W.signIn('ann@yahoo.com'); const dee = await W.signIn('dee@yahoo.com');
    W.put('pools/LX', { name: 'X', ownerUid: ann.uid, season: '2026' });
    W.put(`pools/LX/members/${dee.uid}`, { name: 'Dee' });
    W.put(`pools/LX/standings/${dee.uid}`, { name: 'Dee', pts: 9 });
    W.put('pools/LX/standings/_weeks', { '1': { winners: [{ uid: dee.uid, name: 'Dee' }], seconds: [], pts: 9, secondPts: 0 } });
    W.put(`plays/${dee.uid}/leagues/LX`, { season: '2026', at: new Date() });
    W.onCommit = () => W.touch('pools/LX/standings/_weeks');
    const r1 = await delAcct(W, dee);
    ok('delete: a weekly record the scorer just wrote is not overwritten, and nothing is half done', r1.status === 503 && W.docs.has(`pools/LX/members/${dee.uid}`) && W.docs.get(`pools/LX/standings/${dee.uid}`).name.stringValue === 'Dee', J(r1));
    const r2 = await delAcct(W, dee);
    ok('delete: and the next try finishes it', r2.status === 200 && !W.docs.has(`pools/LX/members/${dee.uid}`), J(r2));

    /* Sixteen leagues: fifteen per tap, so one tap stays inside the Worker's call limit, and the next tap does the rest. */
    const W2 = world(); const own = await W2.signIn('own@yahoo.com'); const eve = await W2.signIn('eve@yahoo.com');
    for (let i = 0; i < 16; i++) { const p = 'LM' + String(i).padStart(2, '0');
      W2.put(`pools/${p}`, { name: p, ownerUid: own.uid, season: '2026' }); W2.put(`pools/${p}/members/${eve.uid}`, { name: 'Eve' });
      W2.put(`plays/${eve.uid}/leagues/${p}`, { season: '2026', at: new Date() }); }
    const u0 = W2.urls.length;
    const m1 = await delAcct(W2, eve);
    const calls = W2.urls.length - u0;
    ok('delete: fifteen leagues a tap, well inside the call limit, then it asks for another tap', m1.status === 503 && m1.data.left === 15 && calls < 45, J(m1) + ' calls ' + calls);
    const m2 = await delAcct(W2, eve);
    ok('delete: the next tap does only what is left, and finishes', m2.status === 200 && m2.data.left === 1 && [...W2.docs.keys()].filter(k => /\/members\//.test(k) && k.endsWith(eve.uid)).length === 0, J(m2));

    /* Sixteen index entries with nothing of theirs left behind them (the
       leagues are gone) and one real one: each tap moves on, never loops. */
    const W4 = world(); const own4 = await W4.signIn('own@yahoo.com'); const gil = await W4.signIn('gil@yahoo.com');
    for (let i = 0; i < 16; i++) W4.put(`plays/${gil.uid}/leagues/GN${String(i).padStart(2, '0')}`, { season: '2026', at: new Date() });
    W4.put('pools/GZ', { name: 'Z', ownerUid: own4.uid, season: '2026' }); W4.put(`pools/GZ/members/${gil.uid}`, { name: 'Gil' });
    W4.put(`plays/${gil.uid}/leagues/GZ`, { season: '2026', at: new Date() });
    const g1 = await delAcct(W4, gil);
    const g2 = await delAcct(W4, gil);
    ok('delete: index entries with nothing behind them are marked done, so the next tap finishes', g1.status === 503 && g2.status === 200 && !W4.docs.has(`pools/GZ/members/${gil.uid}`), J([g1, g2]));

    /* A league started for them while the delete ran. */
    const W3 = world(); const own3 = await W3.signIn('own@yahoo.com'); const fay = await W3.signIn('fay@yahoo.com');
    W3.put('pools/LY', { name: 'Y', ownerUid: own3.uid, season: '2026' }); W3.put(`pools/LY/members/${fay.uid}`, { name: 'Fay' });
    W3.put(`plays/${fay.uid}/leagues/LY`, { season: '2026', at: new Date() });
    W3.onCommit = () => { W3.put('pools/LZ', { name: 'Fresh', ownerUid: fay.uid, season: '2026' }); W3.put('pools/LZ/members/u_' + 'e'.repeat(24), { name: 'Eve' }); };
    const late = await delAcct(W3, fay);
    /* v1.78.0 review: a league only they play in never blocks it; it is closed. */
    const W5 = world(); const sol = await W5.signIn('sol@yahoo.com');
    W5.put('pools/SO', { name: 'Just Me', ownerUid: sol.uid, season: '2026', joinCode: 'SOLO23' }); W5.put('joinCodes/SOLO23', { poolId: 'SO' });
    W5.put(`pools/SO/members/${sol.uid}`, { name: 'Sol' }); W5.put(`plays/${sol.uid}/leagues/SO`, { season: '2026', at: new Date() });
    W5.put('pools/SE', { name: 'Nobody Came', ownerUid: sol.uid, season: '2026', joinCode: 'EMPT23' }); W5.put('joinCodes/EMPT23', { poolId: 'SE' });
    const solAsk = await W5.call('POST', '/api/league/delete-code', sol.cookie, {});
    ok('delete code: a league only they play in does not stop it', solAsk.status === 200, J(solAsk.data));
    const solGo = await delAcct(W5, sol);
    ok('delete: leagues only they played in are closed: nobody runs them, their codes stop working, and they are out', solGo.status === 200
      && W5.str('pools/SO', 'ownerUid') === '' && W5.str('pools/SE', 'ownerUid') === '' && !W5.docs.has('joinCodes/SOLO23') && !W5.docs.has('joinCodes/EMPT23') && !W5.docs.has(`pools/SO/members/${sol.uid}`), J(solGo));
    ok('delete: a league they came to run while it ran stops the delete, and they stay signed in', late.status === 409 && late.data.error === 'runs_league' && J(late.data.leagues) === J(['Fresh'])
      && (await W3.call('GET', '/api/league/me', fay.cookie)).status === 200, J(late));
  }


  { // v1.84.0 (Fable's review) a public pool's last seat, taken by someone else in between
    const plain = f => { if (!f) return undefined; const k = Object.keys(f)[0], v = f[k];
      return k === 'mapValue' ? Object.fromEntries(Object.entries(v.fields || {}).map(([a, b]) => [a, plain(b)])) : k === 'integerValue' ? +v : k === 'nullValue' ? null : v; };
    const W = world(); const D = 864e5, now = Date.now(), kick = w => new Date(now + ((w - 5) * 7 + 2) * D);
    W.put('seasons/2026/meta/schedule', { games: Array.from({ length: 18 }, (_, i) => ({ id: 'G' + (i + 1), wk: i + 1, kickoff: kick(i + 1) })) });
    const ann = await W.signIn('ann@yahoo.com'), bob = await W.signIn('bob@yahoo.com'), ed = await W.signIn('ed@yahoo.com');
    W.put('pools/PUB2', { name: 'Two Seat', season: '2026', public: true, joinCode: 'PUBTWO', ownerUid: '', maxPlayers: 2, joinUntil: kick(7), createdAt: new Date(now - D) });
    W.put('pools/PUB2/members/' + ann.uid, { name: 'Ann', code: 'PUBTWO' });
    W.onCommit = () => { W.put('pools/PUB2/members/' + bob.uid, { name: 'Bob', code: 'PUBTWO' }); W.touch('pools/PUB2'); };
    const r = await W.call('POST', '/api/league/public', ed.cookie, { name: 'Ed' });
    const inTwo = [...W.docs.keys()].filter(k => /^pools\/PUB2\/members\//.test(k)).length;
    ok('public cap: the last seat taken in between sends the next player to a new pool, never a third seat in a pool of two', r.status === 200 && r.data.poolId !== 'PUB2' && inTwo === 2 && !W.docs.has('pools/PUB2/members/' + ed.uid), J(r) + ' ' + inTwo);
    const newPool = r.data.poolId;
    ok('public cap: every join moves joinRev, so a join always changes the league record (a seat rewritten to itself would not)', plain((W.docs.get('pools/' + newPool) || {}).joinRev) === 1, J(W.docs.get('pools/' + newPool)));
    /* already in a pool, but the index lost it: found in the count, never a second pool */
    W.docs.delete(`plays/${ed.uid}/leagues/${newPool}`);
    { const d = W.docs.get('pools/' + newPool); if (d) { d.maxPlayers = { integerValue: '1' }; W.touch('pools/' + newPool); } }   // and that pool is now full, with them in it
    const pools0 = [...W.docs.keys()].filter(k => /^pools\/[^/]+$/.test(k)).length;
    const again = await W.call('POST', '/api/league/public', ed.cookie, { name: 'Ed' });
    ok('public cap: someone already in a pool is told so, never seated in a second one', again.status === 200 && again.data.poolId === newPool && again.data.already === true && [...W.docs.keys()].filter(k => /^pools\/[^/]+$/.test(k)).length === pools0, J(again));
    /* a pool with room that stays busy: try again, never spill into a new pool */
    const fay = await W.signIn('fay@yahoo.com');
    W.put('pools/PUB2', { name: 'Two Seat', season: '2026', public: true, joinCode: 'PUBTWO', ownerUid: '', maxPlayers: 9, joinUntil: kick(7), createdAt: new Date(now - D) });
    const busy = () => { W.touch('pools/PUB2'); W.onCommit = busy; }; W.onCommit = busy;
    const pools1 = [...W.docs.keys()].filter(k => /^pools\/[^/]+$/.test(k)).length;
    const b = await W.call('POST', '/api/league/public', fay.cookie, { name: 'Fay' });
    W.onCommit = null;
    ok('public cap: a pool with room that stays busy answers try again, and no new pool is made', b.status === 503 && b.data.error === 'try_again' && [...W.docs.keys()].filter(k => /^pools\/[^/]+$/.test(k)).length === pools1, J(b));
  }

  { // v1.78.0 public pools
    const plain = f => { if (!f) return undefined; const k = Object.keys(f)[0], v = f[k];
      return k === 'arrayValue' ? (v.values || []).map(plain) : k === 'mapValue' ? Object.fromEntries(Object.entries(v.fields || {}).map(([a, b]) => [a, plain(b)]))
        : k === 'integerValue' ? +v : k === 'nullValue' ? null : v; };
    const W = world();
    const D = 864e5, now = Date.now();
    /* Week 5 is next: weeks 1 to 4 have been played. */
    const kick = w => new Date(now + ((w - 5) * 7 + 2) * D);
    W.put('seasons/2026/meta/schedule', { games: Array.from({ length: 18 }, (_, i) => ({ id: 'G' + (i + 1), wk: i + 1, kickoff: kick(i + 1) })) });
    const P = (path, f) => plain((W.docs.get(path) || {})[f]);
    const pub = (who, name) => W.call('POST', '/api/league/public', who.cookie, { name });
    const pools = () => [...W.docs.keys()].filter(k => /^pools\/[^/]+$/.test(k) && P(k, 'public') === true);
    const ann = await W.signIn('ann@yahoo.com'), bob = await W.signIn('bob@yahoo.com');
    ok('public: signed out answers 401', (await W.call('POST', '/api/league/public', null, { name: 'Ann' })).status === 401);
    ok('public: a name that cannot be used is refused, and nothing is made', (await pub(ann, 'F.u.c.k')).status === 400 && pools().length === 0);
    const a1 = await pub(ann, 'Ann');
    const id = a1.data.poolId, at = 'pools/' + id;
    ok('public: a first player gets a new pool with a football name', a1.status === 200 && league.PUBLIC_NAMES.includes(a1.data.name) && P(at, 'name') === a1.data.name, J(a1.data));
    ok('public: the pool is public, both half-season races on, 40 seats, nobody running it', P(at, 'public') === true && P(at, 'races') === true && P(at, 'maxPlayers') === 40 && P(at, 'ownerUid') === '' && J(P(at, 'customRaces')) === '[]', J(W.docs.get(at)));
    ok('public: it starts this week and takes players until Week 7 kicks off', P(at, 'startWeek') === 5 && +new Date(P(at, 'joinUntil')) === +kick(7), P(at, 'startWeek') + ' ' + P(at, 'joinUntil'));
    ok('public: the answer says the seats, the week and that it is new', a1.data.players === 1 && a1.data.seats === 40 && a1.data.startWeek === 5 && a1.data.already === false, J(a1.data));
    ok('public: they are a member, in the roster copy, and the index says public', P(`${at}/members/${ann.uid}`, 'name') === 'Ann' && P(`${at}/snapshots/roster`, 'count') === 1
      && P(`plays/${ann.uid}/leagues/${id}`, 'public') === true, J(W.docs.get(`plays/${ann.uid}/leagues/${id}`)));
    const a2 = await pub(ann, 'Ann');
    ok('public: asking again gives the same pool, and nothing new is made', a2.data.poolId === id && a2.data.already === true && pools().length === 1, J(a2.data));
    const b1 = await pub(bob, 'Bob');
    ok('public: the next player is seated in the same pool', b1.data.poolId === id && b1.data.players === 2 && b1.data.already === false, J(b1.data));
    const ann2 = await W.signIn('ann2@yahoo.com');
    const dupP = await pub(ann2, 'ann');
    ok('public: a pool that already has the name is passed over', dupP.status === 200 && dupP.data.poolId !== id && !W.docs.has(`${at}/members/${ann2.uid}`), J(dupP.data));
    if (dupP.data.poolId && dupP.data.poolId !== id) { W.docs.delete(`pools/${dupP.data.poolId}/members/${ann2.uid}`); W.docs.delete(`pools/${dupP.data.poolId}`); W.docs.delete(`plays/${ann2.uid}/leagues/${dupP.data.poolId}`); }
    /* In the pool already, but the index lost it: their own name must not push them out. */
    W.put(`${at}/members/${ann2.uid}`, { name: 'Ann2', code: P(at, 'joinCode') });
    const self = await pub(ann2, 'Ann2');
    ok('public: your own name never counts against you', self.data.poolId === id && self.data.already === true && pools().length === 1, J(self.data));
    W.docs.delete(`${at}/members/${ann2.uid}`); W.docs.delete(`plays/${ann2.uid}/leagues/${id}`);
    ok('public: nobody is told about a join (nobody runs it)', W.docs.has(at) && !W.docs.get(at).joins && W.pushes.length === 0, J((W.docs.get(at) || {}).joins));
    const mine = await W.call('GET', '/api/league/mine', bob.cookie);
    ok('public: Your leagues marks it as a public pool', J((mine.data.leagues || []).map(l => [l.id, l.public === true])) === J([[id, true]]), J(mine.data));
    ok('public: its races cannot be changed by anyone', (await W.call('POST', '/api/league/races', bob.cookie, { pool: id, on: false })).data.error !== undefined);
    const own = await W.signIn('lee@yahoo.com');
    const ho = await W.call('POST', '/api/league/handover', own.cookie, { pool: id, toUid: bob.uid });
    ok('public: not even the owner can hand a public pool to someone to run', ho.status === 409 && ho.data.error === 'public_fixed' && P(at, 'ownerUid') === '', J(ho.data));
    // full: 40 seats
    for (let i = 0; i < 38; i++) W.put(`${at}/members/u_fill${i}`, { name: 'P' + i });
    const cy = await W.signIn('cy@yahoo.com');
    const c1 = await pub(cy, 'Cy');
    ok('public: a full pool is passed over and a second pool is made, with another name', c1.data.poolId !== id && pools().length === 2 && c1.data.name !== a1.data.name && league.PUBLIC_NAMES.includes(c1.data.name), J(c1.data));
    const a3 = await pub(ann, 'Ann');
    ok('public: a player in a full pool asking again keeps their seat, and no other pool is made', a3.data.poolId === id && a3.data.already === true && pools().length === 2, J(a3.data));
    ok('public: a public pool\'s code lets nobody in (seats go through /public and its rules)', (await W.call('POST', '/api/league/join', (await W.signIn('dee@yahoo.com')).cookie, { code: P(at, 'joinCode'), name: 'Dee' })).data.error === 'public_pool');
    const back = await W.call('POST', '/api/league/join', ann.cookie, { code: P(at, 'joinCode'), name: 'Ann' });
    ok('public: someone already in it is told so, as with any code', back.status === 200 && back.data.already === true, J(back.data));
    // closed: past two weeks
    const id2 = c1.data.poolId;
    W.put('pools/' + id2, { ...Object.fromEntries(Object.keys(W.docs.get('pools/' + id2) || {}).map(k => [k, plain((W.docs.get('pools/' + id2) || {})[k])])), joinUntil: new Date(now - D) });
    const ed = await W.signIn('ed@yahoo.com');
    const e1 = await pub(ed, 'Ed');
    ok('public: a pool two weeks in takes nobody new; a late start pool is made', e1.data.poolId !== id2 && e1.data.poolId !== id && pools().length === 3, J(e1.data));
    // removed and left
    const id3 = e1.data.poolId;
    W.put(`pools/${id3}/private/removed`, { [(await W.signIn('fay@yahoo.com')).uid]: true });
    const fay = await W.signIn('fay@yahoo.com');
    const f1 = await pub(fay, 'Fay');
    ok('public: someone removed from a pool is not put back into it', f1.data.poolId !== id3 && pools().length === 4, J(f1.data));
    const gil = await W.signIn('gil@yahoo.com');
    const id4 = f1.data.poolId;
    const pd4 = Object.fromEntries(Object.keys(W.docs.get('pools/' + id4) || {}).map(k => [k, plain((W.docs.get('pools/' + id4) || {})[k])]));
    W.put('pools/' + id4, { ...pd4, former: { [gil.uid]: { name: 'Gil', at: new Date(), del: false } } });
    W.put('pools/' + id3, { ...Object.fromEntries(Object.keys(W.docs.get('pools/' + id3) || {}).map(k => [k, plain((W.docs.get('pools/' + id3) || {})[k])])), former: { [gil.uid]: { name: 'Gil', at: new Date(), del: false } } });
    const g1 = await pub(gil, 'Gil');
    ok('public: someone who left a pool is seated in another one', ![id3, id4].includes(g1.data.poolId) && pools().length === 5, J(g1.data));
    // the helpers
    ok('public: names run out into II, III', league.publicName(league.PUBLIC_NAMES) .endsWith(' II') && league.publicName([...league.PUBLIC_NAMES, ...league.PUBLIC_NAMES.map(n => n + ' II')]).endsWith(' III'));
    ok('public: the one name left is the one given', league.publicName(league.PUBLIC_NAMES.filter(n => n !== 'Hard Count')) === 'Hard Count');
    ok('public: no schedule means the week after, open a week', (() => { const u = league.publicUntil([], now); return u.startWeek === 18 && +u.until === now + 7 * D; })());
    const late = league.publicUntil(Array.from({ length: 18 }, (_, i) => ({ wk: i + 1, kickoff: kick(i + 1 - 13) })), now);   // Week 18 next
    ok('public: near the end, a pool stays open a week past the last kickoff', late.startWeek === 18 && +late.until === +kick(5) + 7 * D, J(late));
  }

  { // v1.77.0 races: the half-season switch and custom races
    const plain = f => { if (!f) return undefined; const k = Object.keys(f)[0], v = f[k];
      return k === 'arrayValue' ? (v.values || []).map(plain) : k === 'mapValue' ? Object.fromEntries(Object.entries(v.fields || {}).map(([a, b]) => [a, plain(b)]))
        : k === 'integerValue' ? +v : k === 'nullValue' ? null : v; };
    const W = world(); const own = await W.signIn('own@yahoo.com'); const pat = await W.signIn('pat@yahoo.com'); const lee = await W.signIn('lee@yahoo.com');
    W.put('pools/RC', { name: 'Race Crew', season: '2026', joinCode: 'RACE23', ownerUid: own.uid, maxPlayers: 40 });
    W.put('pools/PUB', { name: 'Blitz Club', season: '2026', joinCode: 'BLITZ2', ownerUid: own.uid, public: true });
    const R = (who, body) => W.call('POST', '/api/league/races', who.cookie, { pool: 'RC', ...body });
    const F = f => plain((W.docs.get('pools/RC') || {})[f]);
    const before = J(['name', 'joinCode', 'ownerUid', 'maxPlayers'].map(f => W.str('pools/RC', f)));
    const on = await R(own, { on: true });
    ok('races: the person who runs a league turns the halves on', on.status === 200 && on.data.races === true && F('races') === true && J(F('customRaces')) === '[]', J(on));
    ok('races: and nothing else on the league record changes', J(['name', 'joinCode', 'ownerUid', 'maxPlayers'].map(f => W.str('pools/RC', f))) === before);
    const add = await R(own, { add: { from: 5, to: 12 } });
    ok('races: adds a custom race', add.status === 200 && J(add.data.customRaces) === J([{ from: 5, to: 12 }]) && J(F('customRaces')) === J([{ from: 5, to: 12 }]), J(add));
    ok('races: a player who does not run it is refused', (await R(pat, { add: { from: 2, to: 3 } })).status === 403 && J(F('customRaces')) === J([{ from: 5, to: 12 }]));
    ok('races: the owner may', (await R(lee, { add: { from: 2, to: 3 } })).status === 200);
    const half = await R(own, { add: { from: 10, to: 18 } });
    ok('races: a half that is on is refused as already there', half.status === 409 && half.data.error === 'race_exists', J(half));
    const dup = await R(own, { add: { from: 5, to: 12 } });
    ok('races: a duplicate is refused', dup.status === 409 && dup.data.error === 'race_exists', J(dup));
    const ssn = await R(own, { add: { from: 1, to: 18 } });
    ok('races: Weeks 1-18 is the season, refused', ssn.status === 409 && ssn.data.error === 'is_season', J(ssn));
    for (const bad of [{ from: 0, to: 4 }, { from: 3, to: 19 }, { from: 9, to: 4 }, { from: 2.5, to: 4 }, { from: '2', to: 4 }, 'x'])
      ok(`races: a bad range is refused ${J(bad)}`, ((r) => r.status === 400 && r.data.error === 'bad_race')(await R(own, { add: bad })), J(bad));
    ok('races: a third custom race is fine', (await R(own, { add: { from: 13, to: 16 } })).status === 200 && F('customRaces').length === 3);
    const four = await R(own, { add: { from: 14, to: 17 } });
    ok('races: never a fourth', four.status === 409 && four.data.error === 'race_limit' && four.data.limit === 3 && F('customRaces').length === 3, J(four));
    const rm = await R(own, { remove: { from: 2, to: 3 } });
    ok('races: removes one', rm.status === 200 && J(F('customRaces')) === J([{ from: 5, to: 12 }, { from: 13, to: 16 }]), J(rm));
    const off = await R(own, { on: false });
    ok('races: turns the halves off and keeps the custom races', off.status === 200 && F('races') === false && F('customRaces').length === 2, J(off));
    ok('races: with the halves off, Weeks 1-9 may be added as a custom race', (await R(own, { add: { from: 1, to: 9 } })).status === 200 && F('customRaces').length === 3);
    ok('races: halves off and Weeks 10-18 added in one request is fine', (await R(own, { on: false, remove: { from: 1, to: 9 } })).status === 200 && (await R(own, { on: false, add: { from: 10, to: 18 } })).status === 200 && F('customRaces').length === 3);
    await R(own, { remove: { from: 10, to: 18 } }); await R(own, { add: { from: 1, to: 9 } });
    const on2 = await R(own, { on: true });
    ok('races: turning the halves on drops a custom race that matches one', on2.status === 200 && J(F('customRaces')) === J([{ from: 5, to: 12 }, { from: 13, to: 16 }]), J(on2));
    ok('races: an empty request is refused', (await R(own, {})).status === 400);
    ok('races: a bad pool id is refused', (await W.call('POST', '/api/league/races', own.cookie, { pool: '../x', on: true })).status === 400);
    ok('races: an unknown league answers 404', (await W.call('POST', '/api/league/races', own.cookie, { pool: 'NOPE', on: true })).status === 404);
    const pub = await W.call('POST', '/api/league/races', own.cookie, { pool: 'PUB', on: false });
    ok('races: a public pool cannot be changed', pub.status === 409 && pub.data.error === 'public_fixed' && plain(W.docs.get('pools/PUB').races) === undefined, J(pub));
    W.onCommit = () => W.touch('pools/RC');
    const st = await R(own, { add: { from: 3, to: 4 } });
    ok('races: a league changed in between answers try again and writes nothing', st.status === 409 && st.data.error === 'try_again' && F('customRaces').length === 2, J(st));
    ok('races: signed out answers 401', (await W.call('POST', '/api/league/races', null, { pool: 'RC', on: true })).status === 401);
  }

  { // v1.82.0 photos: one per account, through the desk
    const W = world(); const ann = await W.signIn('ann@yahoo.com'), bob = await W.signIn('bob@yahoo.com'), cy = await W.signIn('cy@yahoo.com');
    const m1 = await W.call('POST', '/api/league/create', bob.cookie, { name: 'One Crew', displayName: 'Bob' });
    const m2 = await W.call('POST', '/api/league/create', bob.cookie, { name: 'Two Crew', displayName: 'Bob' });
    const m3 = await W.call('POST', '/api/league/create', cy.cookie, { name: 'Three Crew', displayName: 'Cy' });
    await W.call('POST', '/api/league/join', ann.cookie, { code: m1.data.code, name: 'Ann' });
    await W.call('POST', '/api/league/join', ann.cookie, { code: m2.data.code, name: 'Annie' });
    const p1 = m1.data.poolId, p2 = m2.data.poolId, p3 = m3.data.poolId;
    W.put(`pools/${p1}/snapshots/roster`, { v: 1, count: 2, members: { [bob.uid]: { name: 'Bob' }, [ann.uid]: { name: 'Ann' } } });
    const fp = f => { if (!f) return undefined; const k = Object.keys(f)[0], v = f[k];
      return k === 'mapValue' ? Object.fromEntries(Object.entries(v.fields || {}).map(([x, y]) => [x, fp(y)])) : k === 'nullValue' ? null : v; };
    const PH = path => fp((W.docs.get(path) || {}).photo);
    const P = (who, photo, extra = {}) => W.call('POST', '/api/league/photo', who && who.cookie, { photo, ...extra });
    ok('photo: signed out answers 401', (await P(null, 'av:trophy')).status === 401);
    for (const bad of ['javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,' + 'A'.repeat(6001), 'av:nfl', 'av:Trophy', 'av:star', 'k|av:nfl', 'kk|', 'k|k|', 'K|av:helmet', 'k|data:image/svg+xml;base64,PHN2Zz4=', 42, { x: 1 }, 'data:image/jpeg;base64,AA"><img src=x>'])
      ok(`photo: refused ${String(JSON.stringify(bad)).slice(0, 40)}`, ((r) => r.status === 400 && r.data.error === 'bad_photo')(await P(ann, bad)), String(bad).slice(0, 40));
    ok('photo: none of those wrote anything', PH(`pools/${p1}/members/${ann.uid}`) === null && !W.docs.has(`plays/${ann.uid}`));
    const r = await P(ann, 'av:trophy');
    ok('photo: an avatar goes on every league they play in', r.status === 200 && r.data.leagues === 2 && PH(`pools/${p1}/members/${ann.uid}`) === 'av:trophy' && PH(`pools/${p2}/members/${ann.uid}`) === 'av:trophy', JSON.stringify(r.data));
    const ros = fp((W.docs.get(`pools/${p1}/snapshots/roster`) || {}).members) || {};
    ok('photo: the roster copy gets it in their entry only, names kept', (ros[ann.uid] || {}).photo === 'av:trophy' && (ros[ann.uid] || {}).name === 'Ann' && (ros[bob.uid] || {}).photo === undefined && (ros[bob.uid] || {}).name === 'Bob', JSON.stringify(ros));
    ok('photo: nobody else is touched', PH(`pools/${p1}/members/${bob.uid}`) === null);
    ok('photo: a member record still has only the fields the rules allow', JSON.stringify(Object.keys(W.docs.get(`pools/${p1}/members/${ann.uid}`) || {}).sort()) === JSON.stringify(['code', 'joinedAt', 'name', 'photo']));
    const jpg = 'data:image/jpeg;base64,' + 'QUJD'.repeat(100);
    ok('photo: a small JPEG is taken', (await P(ann, jpg)).status === 200 && PH(`pools/${p2}/members/${ann.uid}`) === jpg);
    ok('photo: it is kept for leagues they join later', PH(`plays/${ann.uid}`) === jpg);
    await W.call('POST', '/api/league/join', ann.cookie, { code: m3.data.code, name: 'Ann' });
    ok('photo: a new league starts with it', PH(`pools/${p3}/members/${ann.uid}`) === jpg);
    const m4 = await W.call('POST', '/api/league/create', ann.cookie, { name: 'Ann Crew', displayName: 'Ann' });
    const r4 = fp((W.docs.get(`pools/${m4.data.poolId}/snapshots/roster`) || {}).members) || {};
    ok('photo: a league they start has it too, roster copy and all', m4.status === 200 && PH(`pools/${m4.data.poolId}/members/${ann.uid}`) === jpg && (r4[ann.uid] || {}).photo === jpg, J(m4) + J(r4));
    W.put(`plays/${ann.uid}/leagues/${p2}`, { season: '2026', left: true });
    ok('photo: taking it off clears it, and a league they left is not touched', (await P(ann, null)).status === 200 && PH(`pools/${p1}/members/${ann.uid}`) === null && PH(`pools/${p2}/members/${ann.uid}`) === jpg && PH(`plays/${ann.uid}`) === null);
    W.limit = 0;
    ok('photo: changes are rate limited per person', (await P(ann, 'av:shield')).status === 429);
  }

  { // v1.84.0 (Fable's review) a rename goes through the desk and its word filter
    const W = world(); const ann = await W.signIn('ann@yahoo.com'), bob = await W.signIn('bob@yahoo.com'), cy = await W.signIn('cy@yahoo.com');
    const mk = await W.call('POST', '/api/league/create', bob.cookie, { name: 'Name Crew', displayName: 'Bob' });
    const pid = (mk.data && mk.data.poolId) || 'NONE';
    await W.call('POST', '/api/league/join', ann.cookie, { code: (mk.data && mk.data.code) || 'NONE00', name: 'Ann' });
    W.put(`pools/${pid}/private/roster`, { [ann.uid]: { name: 'Ann', tz: 'America/New_York', tokens: ['t1'] }, [bob.uid]: { name: 'Bob', tz: 'UTC' } });
    const fp = f => { if (!f) return undefined; const k = Object.keys(f)[0], v = f[k];
      return k === 'mapValue' ? Object.fromEntries(Object.entries(v.fields || {}).map(([x, y]) => [x, fp(y)])) : k === 'arrayValue' ? (v.values || []).map(fp) : k === 'nullValue' ? null : v; };
    const N = (who, name, pool = pid) => W.call('POST', '/api/league/name', who && who.cookie, { pool, name });
    ok('name: signed out answers 401', (await N(null, 'Annie')).status === 401);
    ok('name: someone not in the league is refused', ((r) => r.status === 403 && r.data.error === 'not_member')(await N(cy, 'Cyrus')));
    const bad = await N(ann, 'F.u.c.k');
    ok('name: the word filter runs on a rename, and nothing is written', bad.status === 400 && bad.data.error === 'bad_player_name' && fp((W.docs.get(`pools/${pid}/members/${ann.uid}`) || {}).name) === 'Ann', J(bad));
    ok('name: control characters and 41 characters are refused', (await N(ann, 'N'.repeat(41))).status === 400 && (await N(ann, '   ')).status === 400);
    const taken = await N(ann, 'bob');
    ok('name: a name another player here already has is refused', taken.status === 409 && taken.data.error === 'player_name_taken', J(taken));
    const good = await N(ann, '  Annie   B ');
    const ros = fp((W.docs.get(`pools/${pid}/snapshots/roster`) || {}).members) || {}, pr = fp({ mapValue: { fields: W.docs.get(`pools/${pid}/private/roster`) } });
    ok('name: a clean rename lands on the member record, tidied', good.status === 200 && good.data.name === 'Annie B' && fp((W.docs.get(`pools/${pid}/members/${ann.uid}`) || {}).name) === 'Annie B', J(good));
    ok('name: and on the roster copy, the rest of the entry kept', (ros[ann.uid] || {}).name === 'Annie B' && (ros[ann.uid] || {}).code !== undefined && (ros[bob.uid] || {}).name === 'Bob', J(ros));
    ok('name: and on the reminders roster, tokens and time zone kept', (pr[ann.uid] || {}).name === 'Annie B' && J((pr[ann.uid] || {}).tokens) === J(['t1']) && (pr[ann.uid] || {}).tz === 'America/New_York' && (pr[bob.uid] || {}).name === 'Bob', J(pr));
    ok('name: the member record keeps only the fields the rules allow', JSON.stringify(Object.keys(W.docs.get(`pools/${pid}/members/${ann.uid}`) || {}).sort()) === JSON.stringify(['code', 'joinedAt', 'name', 'photo']));
    const c0 = W.commits;
    ok('name: the same name again changes nothing', (await N(ann, 'Annie B')).status === 200 && W.commits === c0);
    W.limit = 0;
    ok('name: renames are rate limited per person', (await N(ann, 'Annie C')).status === 429);
  }

  { // v1.82.0 photos, after review: real size, public pools, retries, delete
    const W = world(); const ann = await W.signIn('ann@yahoo.com'), bob = await W.signIn('bob@yahoo.com');
    const m1 = await W.call('POST', '/api/league/create', bob.cookie, { name: 'One Crew', displayName: 'Bob' });
    await W.call('POST', '/api/league/join', ann.cookie, { code: m1.data.code, name: 'Ann' });
    const p1 = m1.data.poolId;
    const fp = f => { if (!f) return undefined; const k = Object.keys(f)[0], v = f[k];
      return k === 'mapValue' ? Object.fromEntries(Object.entries(v.fields || {}).map(([x, y]) => [x, fp(y)])) : k === 'nullValue' ? null : v; };
    const PH = path => fp((W.docs.get(path) || {}).photo);
    const P = (who, photo, extra = {}) => W.call('POST', '/api/league/photo', who && who.cookie, { photo, ...extra });
    const big = 'data:image/jpeg;base64,' + 'QUJD'.repeat(1490);              // 5,983 characters, what a 96px photo can come to
    const rb = await P(ann, big);
    ok('photo: a full-size picture goes through the desk', rb.status === 200 && PH(`pools/${p1}/members/${ann.uid}`) === big, J(rb));
    const pad = await W.call('POST', '/api/league/races', bob.cookie, { pool: p1, on: true, pad: 'x'.repeat(5000) });
    ok('photo: every other route still refuses a body over 4096', pad.status === 400 && pad.data.error === 'bad_request', J(pad));
    const huge = await W.call('POST', '/api/league/photo', ann.cookie, JSON.stringify({ photo: 'av:shield', pad: 'x'.repeat(9000) }));
    ok('photo: even this route refuses a body over 8192', huge.status === 400 && huge.data.error === 'bad_request', J(huge));
    const decl = await W.call('POST', '/api/league/photo', ann.cookie, { photo: 'av:shield' }, { 'Content-Length': '9000' });
    ok('readJson: a declared length over the cap is refused before reading', decl.status === 400 && decl.data.error === 'bad_request' && PH(`plays/${ann.uid}`) === big, J(decl));
    /* Kept, but the roster copy vanished before the write: read again, save. */
    W.put(`pools/${p1}/snapshots/roster`, { v: 1, count: 2, members: { [bob.uid]: { name: 'Bob' }, [ann.uid]: { name: 'Ann' } } });
    W.onCommit = () => { W.docs.delete(`pools/${p1}/snapshots/roster`); };
    const rr = await P(ann, 'av:helmet');
    ok('photo: a roster copy dropped in between is read again and the picture saves', rr.status === 200 && PH(`pools/${p1}/members/${ann.uid}`) === 'av:helmet' && !W.docs.has(`pools/${p1}/snapshots/roster`), J(rr));
    W.put(`pools/${p1}/snapshots/roster`, { v: 1, count: 2, members: { [bob.uid]: { name: 'Bob' }, [ann.uid]: { name: 'Ann' } } });
    W.failRoster = true;
    const rf = await P(ann, 'av:shield');
    W.failRoster = false;
    ok('photo: a write that keeps failing answers try again, and nothing is half saved', rf.status === 503 && rf.data.error === 'try_again' && PH(`pools/${p1}/members/${ann.uid}`) === 'av:helmet' && PH(`plays/${ann.uid}`) === 'av:helmet', J(rf));
    /* A public pool: strangers play there, so an avatar shows, a photo never does. */
    W.put(`pools/PUBX`, { name: 'Open Crew', public: true, season: '2026', joinCode: '', ownerUid: '' });
    W.put(`pools/PUBX/members/${ann.uid}`, { name: 'Ann', photo: null, joinedAt: new Date(), code: '' });
    W.put(`plays/${ann.uid}/leagues/PUBX`, { season: '2026', public: true });
    await P(ann, big);
    ok('photo: a public pool gets no photo, a private one does', PH(`pools/PUBX/members/${ann.uid}`) === null && PH(`pools/${p1}/members/${ann.uid}`) === big && PH(`plays/${ann.uid}`) === big);
    W.limit = 99;
    await P(ann, 'av:trophy');
    ok('photo: a public pool does show an avatar', PH(`pools/PUBX/members/${ann.uid}`) === 'av:trophy');
    /* v1.83.0 black glass: "k|" in front, on its own or with a picture */
    const kb = await P(ann, 'k|');
    ok('photo: black glass with initials is kept everywhere', kb.status === 200 && kb.data.photo === 'k|' && PH(`plays/${ann.uid}`) === 'k|' && PH(`pools/${p1}/members/${ann.uid}`) === 'k|' && PH(`pools/PUBX/members/${ann.uid}`) === 'k|', J(kb));
    await P(ann, 'k|av:helmet');
    ok('photo: black glass with an avatar is kept, in a public pool too', PH(`pools/${p1}/members/${ann.uid}`) === 'k|av:helmet' && PH(`pools/PUBX/members/${ann.uid}`) === 'k|av:helmet');
    await P(ann, 'k|' + big);
    ok('photo: a photo on black glass stays out of a public pool, the black glass does not', PH(`pools/PUBX/members/${ann.uid}`) === 'k|' && PH(`pools/${p1}/members/${ann.uid}`) === 'k|' + big);
    ok('photo: the "k|" counts toward the size cap', (await P(ann, 'k|data:image/jpeg;base64,' + 'A'.repeat(5976))).status === 400 && (await P(ann, 'k|data:image/jpeg;base64,' + 'A'.repeat(5975))).status === 200);
    /* v1.83.0 just the color: the desk recolors the picture it keeps */
    const G = (who, glass) => W.call('POST', '/api/league/photo', who.cookie, { glass, pool: p1 });
    await P(ann, 'k|' + big);
    const gr = await G(ann, 'red');
    ok('glass: a color change alone keeps the photo the desk has, everywhere', gr.status === 200 && gr.data.photo === big && PH(`plays/${ann.uid}`) === big && PH(`pools/${p1}/members/${ann.uid}`) === big && PH(`pools/PUBX/members/${ann.uid}`) === null, J(gr.data));
    const gb = await G(ann, 'black');
    ok('glass: and back to black, the photo still kept, the public pool only the color', gb.data.photo === 'k|' + big && PH(`pools/PUBX/members/${ann.uid}`) === 'k|', J(gb.data).slice(0, 80));
    ok('glass: anything but red or black, with no picture, is refused', (await G(ann, 'purple')).status === 400 && PH(`plays/${ann.uid}`) === 'k|' + big);
    const bg = await G(bob, 'black');
    ok('glass: someone with no picture kept gets black glass with initials', bg.status === 200 && bg.data.photo === 'k|', J(bg.data));
    await P(ann, big);
    ok('photo: photoIn keeps photos out of public pools only', league.photoIn({ public: true }, big) === null && league.photoIn({ public: true }, 'av:shield') === 'av:shield' && league.photoIn({ public: true }, 'k|' + big) === 'k|' && league.photoIn({ public: true }, 'k|av:flag') === 'k|av:flag' && league.photoIn({}, 'k|' + big) === 'k|' + big
      && league.photoIn({}, big) === big && league.photoIn({ public: false }, big) === big && league.photoIn({ public: true }, null) === null);
    { const D = 864e5, now = Date.now(), kick = w => new Date(now + ((w - 5) * 7 + 2) * D);
      W.put('seasons/2026/meta/schedule', { games: Array.from({ length: 18 }, (_, i) => ({ id: 'G' + (i + 1), wk: i + 1, kickoff: kick(i + 1) })) }); }
    await P(bob, big);
    const pj = await W.call('POST', '/api/league/public', bob.cookie, { name: 'Bob' });
    ok('photo: joining a public pool brings an avatar, never a photo', pj.status === 200 && W.docs.has(`pools/${pj.data.poolId}/members/${bob.uid}`) && PH(`pools/${pj.data.poolId}/members/${bob.uid}`) === null && PH(`plays/${bob.uid}`) === big, J(pj));
    /* Deleting the account takes the kept picture with it. */
    await W.call('POST', '/api/league/leave', ann.cookie, { pool: 'PUBX' });
    await P(ann, big);
    await askCode(W, ann);
    const del = await W.call('POST', '/api/league/delete-account', ann.cookie, { code: lastPin(W, ann) });
    ok('photo: deleting the account clears the kept picture', del.status === 200 && W.docs.has(`plays/${ann.uid}`) && PH(`plays/${ann.uid}`) === undefined && !W.docs.has(`pools/${p1}/members/${ann.uid}`), J(del) + ' ' + J(W.docs.get(`plays/${ann.uid}`)));
  }

  { // v1.81.0 a new join code: the old one stops at once
    const W = world(); const lee = await W.signIn('lee@yahoo.com'), own = await W.signIn('ann@yahoo.com'), bob = await W.signIn('bob@yahoo.com'), dee = await W.signIn('dee@yahoo.com');
    const mk = await W.call('POST', '/api/league/create', own.cookie, { name: 'Code Crew', displayName: 'Ann' });
    const id = mk.data.poolId, c1 = mk.data.code;
    await W.call('POST', '/api/league/join', bob.cookie, { code: c1, name: 'Bob' });
    const N = (who, pool) => W.call('POST', '/api/league/code', who && who.cookie, { pool });
    ok('code: signed out answers 401', (await N(null, id)).status === 401);
    const no = await N(bob, id);
    ok('code: a player who does not run it is refused, and the code still works', no.status === 403 && W.str('pools/' + id, 'joinCode') === c1 && W.docs.has('joinCodes/' + c1), J(no));
    const c0 = W.commits;
    const r = await N(own, id), c2 = r.data.code;
    ok('code: whoever runs it gets a new code', r.status === 200 && /^[A-Z0-9]{6}$/.test(c2 || '') && c2 !== c1, J(r.data));
    ok('code: the league points at it, and the new code points at the league', W.str('pools/' + id, 'joinCode') === c2 && W.str('joinCodes/' + c2, 'poolId') === id, J([W.str('pools/' + id, 'joinCode'), W.str('joinCodes/' + c2, 'poolId')]));
    ok('code: the old code is gone, in the same single write', !W.docs.has('joinCodes/' + c1) && W.commits - c0 === 1, W.commits - c0);
    ok('code: nobody is taken out: Bob is still in', W.docs.has(`pools/${id}/members/${bob.uid}`) && W.str('pools/' + id, 'name') === 'Code Crew');
    const old = await W.call('POST', '/api/league/join', dee.cookie, { code: c1, name: 'Dee' });
    ok('code: the old code lets nobody in', old.status === 404 && !W.docs.has(`pools/${id}/members/${dee.uid}`), J(old));
    ok('code: the new code does', (await W.call('POST', '/api/league/join', dee.cookie, { code: c2, name: 'Dee' })).status === 200);
    ok('code: the owner may too', (await N(lee, id)).status === 200);
    ok('code: a bad pool id is refused', (await N(own, '../x')).status === 400);
    ok('code: an unknown league answers 404', (await N(own, 'NOPE')).status === 404);
    W.put('pools/PUB', { name: 'Blitz Club', season: '2026', joinCode: 'BLITZ2', ownerUid: own.uid, public: true, via: 'public' });
    W.put('joinCodes/BLITZ2', { poolId: 'PUB' });
    const pub = await N(own, 'PUB');
    ok('code: a public pool has no code to hand out', pub.status === 409 && pub.data.error === 'code_fixed' && W.docs.has('joinCodes/BLITZ2'), J(pub));
    W.put('pools/MAIN', { name: 'Weekly NFL Pick\'em', season: '2026', joinCode: 'MAIN26', ownerUid: own.uid });
    W.put('joinCodes/MAIN26', { poolId: 'MAIN' });
    const main = await N(own, 'MAIN');
    ok('code: the main pool keeps its code (the app falls back to it)', main.status === 409 && main.data.error === 'code_fixed' && W.str('pools/MAIN', 'joinCode') === 'MAIN26' && W.docs.has('joinCodes/MAIN26'), J(main));
    const now = W.str('pools/' + id, 'joinCode');
    W.onCommit = () => W.touch('pools/' + id);
    const st = await N(own, id);
    ok('code: a league changed in between answers try again and changes nothing', st.status === 409 && st.data.error === 'try_again' && W.str('pools/' + id, 'joinCode') === now && W.docs.has('joinCodes/' + now), J(st));
    W.onCommit = null;
    W.failCommits = 1;
    const again = await N(own, id);
    ok('code: a code already taken is retried with another', again.status === 200 && again.data.code !== now && W.str('pools/' + id, 'joinCode') === again.data.code, J(again.data));
    W.limit = 0;
    ok('code: making codes is rate limited per person', (await N(own, id)).status === 429);
  }

  { // v1.85.0 remove a player, with undo (ROADMAP slice 4c)
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const own = await W.signIn('own@yahoo.com');
    const bob = await W.signIn('bob@yahoo.com'); const cy = await W.signIn('cy@yahoo.com'); const pat = await W.signIn('pat@yahoo.com'); const dee = await W.signIn('dee@yahoo.com');
    W.owner = 'lee@yahoo.com';
    const F = (k, ...path) => { let v = W.docs.get(k); for (const p of path) { if (!v) return undefined; v = v[p]; if (v && v.mapValue) v = v.mapValue.fields; } return v; };
    const val = x => x == null ? x : x.stringValue ?? x.booleanValue ?? x.timestampValue ?? (x.integerValue != null ? +x.integerValue : (x.nullValue !== undefined ? null : x));
    const ms = [[own, 'Own'], [bob, 'Bob'], [cy, 'Cy'], [pat, 'Pat']];
    const joined = new Date(Date.now() - 20 * 864e5);
    W.put('pools/RM', { name: 'Remove Crew', ownerUid: own.uid, season: '2026', joinCode: 'RMV234', maxPlayers: 40, seats: { [bob.uid]: 7 } });
    W.put('joinCodes/RMV234', { poolId: 'RM' });
    ms.forEach(([u, n]) => W.put(`pools/RM/members/${u.uid}`, { name: n, joinedAt: joined, code: 'RMV234', ...(n === 'Bob' ? { photo: 'av:helmet' } : {}) }));
    W.put('pools/RM/snapshots/roster', { v: 1, count: 4, members: Object.fromEntries(ms.map(([u, n]) => [u.uid, { name: n }])) });
    W.put('pools/RM/private/roster', Object.fromEntries(ms.map(([u, n]) => [u.uid, { name: n, tokens: [n + '-phone'] }])));
    ms.forEach(([u, n]) => { W.put(`plays/${u.uid}/leagues/RM`, { season: '2026', at: new Date() }); W.put(`pools/RM/standings/${u.uid}`, { name: n, pts: 30 }); });
    W.put(`pools/RM/picks/${bob.uid}_G1`, { uid: bob.uid, gameId: 'G1', winner: 'KC', weight: 16 });
    const post = (who, r, b) => W.call('POST', '/api/league/' + r, who && who.cookie, b);
    const RMV = (who, uid, pool = 'RM') => post(who, 'remove', { pool, uid });
    const RS = (who, uid, mode) => post(who, 'restore', { pool: 'RM', uid, ...(mode ? { mode } : {}) });
    const LIST = who => W.call('GET', '/api/league/removed?pool=RM', who.cookie);

    const no = await RMV(pat, bob.uid);
    ok('remove: a player who does not run the league is refused, nothing changes', no.status === 403 && W.docs.has(`pools/RM/members/${bob.uid}`), J(no));
    const r1 = await RMV(own, bob.uid);
    ok('remove: whoever runs the league removes a player', r1.status === 200 && r1.data.ok === true && r1.data.name === 'Bob' && r1.data.days === 30 && r1.data.uid === bob.uid, J(r1));
    ok('remove: their membership is gone, so the database shuts the door at once', !W.docs.has(`pools/RM/members/${bob.uid}`));
    ok('remove: the league records them as former, so their past weeks keep their name', val(F('pools/RM', 'former', bob.uid, 'name')) === 'Bob' && val(F('pools/RM', 'former', bob.uid, 'del')) === false);
    ok('remove: a private note keeps what Undo needs (name, joined, code, picture, seat, who and when)', val(F('pools/RM/private/removed', bob.uid, 'name')) === 'Bob' && val(F('pools/RM/private/removed', bob.uid, 'by')) === own.uid
      && val(F('pools/RM/private/removed', bob.uid, 'code')) === 'RMV234' && val(F('pools/RM/private/removed', bob.uid, 'photo')) === 'av:helmet' && val(F('pools/RM/private/removed', bob.uid, 'seat')) === 7
      && val(F('pools/RM/private/removed', bob.uid, 'joinedAt')) === joined.toISOString() && !!val(F('pools/RM/private/removed', bob.uid, 'at')), J(F('pools/RM/private/removed', bob.uid)));
    ok('remove: off the roster copy, one fewer', F('pools/RM/snapshots/roster', 'members', bob.uid) === undefined && val(F('pools/RM/snapshots/roster', 'count')) === 3);
    ok('remove: their reminders stop', F('pools/RM/private/roster', bob.uid) === undefined && F('pools/RM/private/roster', cy.uid) !== undefined);
    ok('remove: their index marks the league left', val(F(`plays/${bob.uid}/leagues/RM`, 'left')) === true);
    ok('remove: their picks and points stay on the board', W.docs.has(`pools/RM/picks/${bob.uid}_G1`) && val(F(`pools/RM/standings/${bob.uid}`, 'name')) === 'Bob');
    const back = await post(bob, 'join', { code: 'RMV234', name: 'Bob' });
    ok('remove: the join code no longer lets them back in', back.status === 403 && back.data.error === 'removed' && !W.docs.has(`pools/RM/members/${bob.uid}`), J(back));
    const me = await RMV(own, own.uid);
    ok('remove: you cannot remove yourself', me.status === 409 && me.data.error === 'is_you' && W.docs.has(`pools/RM/members/${own.uid}`), J(me));
    const boss = await RMV(lee, own.uid);
    ok('remove: nobody can remove the person who runs it, not even the owner', boss.status === 409 && boss.data.error === 'runs_it' && W.docs.has(`pools/RM/members/${own.uid}`), J(boss));
    const gone = await RMV(own, bob.uid);
    ok('remove: someone not in the league answers not_member', gone.status === 404 && gone.data.error === 'not_member', J(gone));
    const badR = await Promise.all([{ pool: 'a/b', uid: cy.uid }, { pool: '__x__', uid: cy.uid }, { pool: 'RM', uid: 'x' }, { pool: 'RM' }, {}].map(b => post(own, 'remove', b)));
    ok('remove: a badly shaped request answers 400', badR.every(x => x.status === 400), J(badR.map(x => x.status)));
    ok('remove: an unknown league answers 404', (await RMV(own, cy.uid, 'NOPE')).status === 404);
    ok('remove: signed out answers 401', (await RMV(null, cy.uid)).status === 401);
    const L1 = await LIST(own);
    ok('removed: whoever runs it sees who was removed, with the days left to undo', L1.status === 200 && L1.data.removed.length === 1 && L1.data.removed[0].uid === bob.uid && L1.data.removed[0].name === 'Bob' && L1.data.removed[0].left === 30, J(L1.data));
    ok('removed: a player does not', (await LIST(pat)).status === 403);

    const u1 = await RS(own, bob.uid);
    ok('undo: puts them back', u1.status === 200 && u1.data.ok === true && u1.data.name === 'Bob' && !u1.data.already, J(u1));
    ok('undo: the membership is exactly as it was (name, joined, code, picture)', val(F(`pools/RM/members/${bob.uid}`, 'name')) === 'Bob' && val(F(`pools/RM/members/${bob.uid}`, 'joinedAt')) === joined.toISOString()
      && val(F(`pools/RM/members/${bob.uid}`, 'code')) === 'RMV234' && val(F(`pools/RM/members/${bob.uid}`, 'photo')) === 'av:helmet', J(W.docs.get(`pools/RM/members/${bob.uid}`)));
    ok('undo: no longer a former player, and off the removed list', F('pools/RM', 'former', bob.uid) === undefined && F('pools/RM/private/removed', bob.uid) === undefined);
    ok('undo: back on the roster copy, counted again', val(F('pools/RM/snapshots/roster', 'members', bob.uid, 'name')) === 'Bob' && val(F('pools/RM/snapshots/roster', 'count')) === 4);
    ok('undo: their index has the league again', val(F(`plays/${bob.uid}/leagues/RM`, 'left')) !== true);
    const u2 = await RS(own, bob.uid);
    ok('undo: twice answers not_removed', u2.status === 404 && u2.data.error === 'not_removed', J(u2));
    ok('undo: a player who does not run it is refused', (await RMV(own, cy.uid)).status === 200 && (await RS(pat, cy.uid)).status === 403 && !W.docs.has(`pools/RM/members/${cy.uid}`));
    /* Someone took Cy's name while Cy was out. */
    W.put(`pools/RM/members/${dee.uid}`, { name: 'Cy', joinedAt: new Date(), code: 'RMV234' });
    const nt = await RS(own, cy.uid);
    ok('undo: a name taken in the meantime is refused, nothing written', nt.status === 409 && nt.data.error === 'player_name_taken' && !W.docs.has(`pools/RM/members/${cy.uid}`) && F('pools/RM/private/removed', cy.uid) !== undefined, J(nt));
    W.docs.delete(`pools/RM/members/${dee.uid}`);
    W.put('pools/RM', { name: 'Remove Crew', ownerUid: own.uid, season: '2026', joinCode: 'RMV234', maxPlayers: 3, former: { [cy.uid]: { name: 'Cy', at: new Date(), del: false } } });
    const full = await RS(own, cy.uid);
    ok('undo: a league that filled up in the meantime is refused', full.status === 409 && full.data.error === 'league_full' && !W.docs.has(`pools/RM/members/${cy.uid}`), J(full));
    W.put('pools/RM', { name: 'Remove Crew', ownerUid: own.uid, season: '2026', joinCode: 'RMV234', maxPlayers: 40, former: { [cy.uid]: { name: 'Cy', at: new Date(), del: false } } });
    W.onCommit = () => { W.onCommit = null; W.touch('pools/RM'); };
    const st = await RS(own, cy.uid);
    ok('undo: a league changed in between is read again and the undo still lands', st.status === 200 && W.docs.has(`pools/RM/members/${cy.uid}`), J(st));
    /* Past 30 days: no Undo, only Let back in. */
    W.put('pools/RM/private/removed', { [pat.uid]: { name: 'Pat', at: new Date(Date.now() - 31 * 864e5), by: own.uid, code: 'RMV234' } });
    W.docs.delete(`pools/RM/members/${pat.uid}`);
    const late = await RS(own, pat.uid);
    ok('undo: after 30 days it answers too_late, nothing written', late.status === 410 && late.data.error === 'too_late' && !W.docs.has(`pools/RM/members/${pat.uid}`) && F('pools/RM/private/removed', pat.uid) !== undefined, J(late));
    ok('removed: someone past 30 days shows 0 days left', ((await LIST(own)).data.removed.find(x => x.uid === pat.uid) || {}).left === 0);
    ok('let back in: still blocked until then', (await post(pat, 'join', { code: 'RMV234', name: 'Pat' })).data.error === 'removed');
    const al = await RS(own, pat.uid, 'allow');
    ok('let back in: clears the block, and does not put them back itself', al.status === 200 && al.data.allowed === true && F('pools/RM/private/removed', pat.uid) === undefined && !W.docs.has(`pools/RM/members/${pat.uid}`), J(al));
    const pj = await post(pat, 'join', { code: 'RMV234', name: 'Pat' });
    ok('let back in: then the code works for them, as a fresh join', pj.status === 200 && W.docs.has(`pools/RM/members/${pat.uid}`), J(pj));
    /* Already back (joined again some other way): Undo just tidies the list. */
    W.put('pools/RM/private/removed', { [pat.uid]: { name: 'Pat', at: new Date(), by: own.uid, code: 'RMV234' } });
    const al2 = await RS(own, pat.uid);
    ok('undo: someone already back answers already, and the list is tidied', al2.status === 200 && al2.data.already === true && F('pools/RM/private/removed', pat.uid) === undefined, J(al2));
    /* v1.86.0 (Fable, finding 7): removed, then the account deleted. */
    const rd = await RMV(own, cy.uid);
    const kept = F('pools/RM/private/removed', cy.uid);
    const dl = await delAcct(W, cy);
    const after = F('pools/RM/private/removed', cy.uid);
    const afterKeys = after && typeof after === 'object' ? Object.keys(after).sort().join(',') : String(after);
    ok('removed then deleted: their name, picture and phones kept for Undo are gone too (only a bare mark stays)', rd.status === 200 && !!kept && dl.status === 200 && afterKeys === 'at,gone', J([rd.status, dl.status, dl.data, !!kept, afterKeys]));
    const cy2 = await W.signIn('cy@yahoo.com');
    const rj = await post(cy2, 'join', { code: 'RMV234', name: 'Cy' });
    ok('removed then deleted: signing up again with the same address does not get them back in with the code', rj.status === 403 && rj.data.error === 'removed' && !W.docs.has(`pools/RM/members/${cy.uid}`), J([rj.status, rj.data]));
    ok('removed then deleted: the Removed list no longer names them', !((await LIST(own)).data.removed || []).some(x => x.uid === cy.uid));
    // Even if the note were still there (a list read just before the delete), Undo refuses.
    W.put('pools/RM/private/removed', { [cy.uid]: { name: 'Cy', at: new Date(), by: own.uid, code: 'RMV234', rost: { tokens: ['Cy-phone'] } } });
    const cyBack = await RS(own, cy.uid);
    ok('removed then deleted: Undo never brings a deleted account back', cyBack.status === 404 && !W.docs.has(`pools/RM/members/${cy.uid}`), J([cyBack.status, cyBack.data]));
    W.limit = 0;
    ok('remove: rate limited per person', (await RMV(own, dee.uid)).status === 429);
    ok('undo: rate limited per person', (await RS(own, cy.uid)).status === 429);
  }

  { // v1.85.0 leagues closed on live this season (LEAGUES_OPEN = "false")
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const ann = await W.signIn('ann@yahoo.com'); const bob = await W.signIn('bob@yahoo.com');
    W.put('pools/MAIN', { name: 'Weekly NFL Pick\'em', season: '2026', joinCode: 'MAIN23', ownerUid: lee.uid });
    W.put('joinCodes/MAIN23', { poolId: 'MAIN' });
    { const D = 864e5, now = Date.now(), kick = w => new Date(now + ((w - 5) * 7 + 2) * D);
      W.put('seasons/2026/meta/schedule', { games: Array.from({ length: 18 }, (_, i) => ({ id: 'G' + (i + 1), wk: i + 1, kickoff: kick(i + 1) })) }); }
    W.leaguesOpen = 'false';
    const c1 = await W.call('POST', '/api/league/create', ann.cookie, { name: 'Ann Crew', displayName: 'Ann' });
    ok('closed: nobody can start a league', c1.status === 403 && c1.data.error === 'leagues_closed' && ![...W.docs.keys()].some(k => /^pools\/[^/]+$/.test(k) && k !== 'pools/MAIN'), J(c1));
    const c2 = await W.call('POST', '/api/league/create', lee.cookie, { name: 'Lee Crew', displayName: 'Lee' });
    ok('closed: not even the owner', c2.status === 403 && c2.data.error === 'leagues_closed', J(c2));
    const p1 = await W.call('POST', '/api/league/public', ann.cookie, { name: 'Ann' });
    ok('closed: nobody is seated in a public pool', p1.status === 403 && p1.data.error === 'leagues_closed' && ![...W.docs.keys()].some(k => /^plays\//.test(k) && k.includes(ann.uid)), J(p1));
    const j1 = await W.call('POST', '/api/league/join', bob.cookie, { code: 'MAIN23', name: 'Bob' });
    ok('closed: joining the one pool with its code still works', j1.status === 200 && W.docs.has(`pools/MAIN/members/${bob.uid}`), J(j1));
    const closedToo = [];
    for (const v of ['0', ' False ', 'off']) { W.leaguesOpen = v; closedToo.push((await W.call('POST', '/api/league/create', ann.cookie, { name: 'Ann Crew', displayName: 'Ann' })).status); }
    ok('closed: "0", " False " and "off" mean closed too (audit finding 5)', closedToo.every(x => x === 403), J(closedToo));
    W.leaguesOpen = 'true';
    const c3 = await W.call('POST', '/api/league/create', ann.cookie, { name: 'Ann Crew', displayName: 'Ann' });
    ok('open again: anyone can start a league', c3.status === 200 && !!c3.data.poolId, J(c3));
    W.leaguesOpen = undefined;
    const c4 = await W.call('POST', '/api/league/create', bob.cookie, { name: 'Bob Crew', displayName: 'Bob' });
    ok('no setting at all means open (the test copy)', c4.status === 200, J(c4));
  }

  { // v1.85.0 review: Undo puts back the seat, the reminders and the picture they have now
    const W = world(); const own = await W.signIn('own@yahoo.com'); const bob = await W.signIn('bob@yahoo.com'); const eve = await W.signIn('eve@yahoo.com'); const cy = await W.signIn('cy@yahoo.com');
    const F = (k, ...path) => { let v = W.docs.get(k); for (const p of path) { if (!v) return undefined; v = v[p]; if (v && v.mapValue) v = v.mapValue.fields; } return v; };
    const val = x => x == null ? x : x.stringValue ?? x.booleanValue ?? x.timestampValue ?? (x.integerValue != null ? +x.integerValue : (x.nullValue !== undefined ? null : x));
    const t0 = new Date(Date.now() - 30 * 864e5);
    W.put('pools/RS', { name: 'Seat Crew', ownerUid: own.uid, season: '2026', joinCode: 'RSV234', maxPlayers: 40, seats: { [own.uid]: 1, [bob.uid]: 2, [cy.uid]: 3 } });
    W.put('joinCodes/RSV234', { poolId: 'RS' });
    [[own, 'Own'], [bob, 'Bob'], [cy, 'Cy']].forEach(([u, n], i) => { W.put(`pools/RS/members/${u.uid}`, { name: n, joinedAt: new Date(+t0 + i * 1000), code: 'RSV234', photo: n === 'Bob' ? 'av:flag' : null }); W.put(`plays/${u.uid}/leagues/RS`, { season: '2026', at: new Date() }); });
    W.put('pools/RS/private/roster', { [own.uid]: { name: 'Own', tokens: ['own-phone'] }, [bob.uid]: { name: 'Bob', tokens: ['bob-phone'], tz: 'America/Chicago', remind: { sun: true } }, [cy.uid]: { name: 'Cy', tokens: ['cy-phone'] } });
    const post = (who, r, b) => W.call('POST', '/api/league/' + r, who.cookie, b);
    const rm = await post(own, 'remove', { pool: 'RS', uid: bob.uid });
    ok('undo+: the removed note keeps their reminder settings and phones', rm.status === 200 && J(((F('pools/RS/private/removed', bob.uid, 'rost', 'tokens') || {}).arrayValue || {}).values) === J([{ stringValue: 'bob-phone' }]) && val(F('pools/RS/private/removed', bob.uid, 'rost', 'tz')) === 'America/Chicago', J(F('pools/RS/private/removed', bob.uid)));
    W.put(`plays/${bob.uid}`, { photo: 'av:trophy' });
    const ej = await post(eve, 'join', { code: 'RSV234', name: 'Eve' });
    ok('undo+: while they are out a newcomer takes the lowest free seat, theirs', ej.status === 200 && val(F('pools/RS', 'seats', eve.uid)) === 2, J([ej, F('pools/RS', 'seats')]));
    const u = await post(own, 'restore', { pool: 'RS', uid: bob.uid });
    const seats = Object.fromEntries(Object.entries(F('pools/RS', 'seats') || {}).map(([k, v]) => [k, val(v)]));
    ok('undo+: back with the next free seat, never sharing one', u.status === 200 && u.data.seat === 4 && seats[bob.uid] === 4 && seats[eve.uid] === 2 && new Set(Object.values(seats)).size === Object.keys(seats).length, J([u.data, seats]));
    ok('undo+: their reminders and phones are back', J(((F('pools/RS/private/roster', bob.uid, 'tokens') || {}).arrayValue || {}).values) === J([{ stringValue: 'bob-phone' }]) && val(F('pools/RS/private/roster', bob.uid, 'tz')) === 'America/Chicago' && val(F('pools/RS/private/roster', bob.uid, 'remind', 'sun')) === true, J(F('pools/RS/private/roster', bob.uid)));
    ok('undo+: with the picture they have now, not the one they had', val(F(`pools/RS/members/${bob.uid}`, 'photo')) === 'av:trophy', J(F(`pools/RS/members/${bob.uid}`, 'photo')));
    await post(own, 'remove', { pool: 'RS', uid: cy.uid });
    const u2 = await post(own, 'restore', { pool: 'RS', uid: cy.uid });
    ok('undo+: a seat nobody took is theirs again', u2.status === 200 && u2.data.seat === 3 && val(F('pools/RS', 'seats', cy.uid)) === 3, J(u2.data));
    /* Handed over between the check and the write: the old commissioner's tap is refused. */
    W.onBatchGet = () => W.put('pools/RS', { name: 'Seat Crew', ownerUid: eve.uid, season: '2026', joinCode: 'RSV234', maxPlayers: 40 });
    const late = await post(own, 'remove', { pool: 'RS', uid: cy.uid });
    ok('undo+: a league handed over between the check and the write refuses the remove', late.status === 403 && W.docs.has(`pools/RS/members/${cy.uid}`), J(late));
    /* An undo whose first write loses a race reads the league again: handed over by then, it is refused. */
    W.put('pools/RS', { name: 'Seat Crew', ownerUid: own.uid, season: '2026', joinCode: 'RSV234', maxPlayers: 40 });
    await post(own, 'remove', { pool: 'RS', uid: cy.uid });
    W.onCommit = () => { W.onCommit = null; W.put('pools/RS', { name: 'Seat Crew', ownerUid: eve.uid, season: '2026', joinCode: 'RSV234', maxPlayers: 40 }); };
    const lr = await post(own, 'restore', { pool: 'RS', uid: cy.uid });
    ok('undo+: a league handed over while an undo retries refuses it', lr.status === 403 && !W.docs.has(`pools/RS/members/${cy.uid}`), J(lr));
  }

  { // v1.85.0 the commissioner's note to the league (ROADMAP slice 4d)
    const W = world(); const lee = await W.signIn('lee@yahoo.com'); const own = await W.signIn('own@yahoo.com'); const pat = await W.signIn('pat@yahoo.com');
    W.owner = 'lee@yahoo.com';
    const F = (k, ...path) => { let v = W.docs.get(k); for (const p of path) { if (!v) return undefined; v = v[p]; if (v && v.mapValue) v = v.mapValue.fields; } return v; };
    const val = x => x == null ? x : x.stringValue ?? x.booleanValue ?? x.timestampValue ?? (x.integerValue != null ? +x.integerValue : (x.nullValue !== undefined ? null : x));
    W.put('pools/NT', { name: 'Note Crew', ownerUid: own.uid, season: '2026', joinCode: 'NOTE23', maxPlayers: 40 });
    const N = (who, text, pool = 'NT') => W.call('POST', '/api/league/notice', who && who.cookie, { pool, text });
    const before = J(['name', 'joinCode', 'ownerUid', 'maxPlayers'].map(f => W.str('pools/NT', f)));
    const n1 = await N(own, '  Dues by week 3.\n\n Venmo   Lee.  ');
    ok('notice: whoever runs the league posts a note, tidied to one line', n1.status === 200 && n1.data.notice.text === 'Dues by week 3. Venmo Lee.' && val(F('pools/NT', 'notice', 'text')) === 'Dues by week 3. Venmo Lee.', J(n1));
    ok('notice: it records who and when, and says when', val(F('pools/NT', 'notice', 'by')) === own.uid && /^\d{4}-\d\d-\d\dT/.test(val(F('pools/NT', 'notice', 'at')) || '') && /^\d{4}-\d\d-\d\dT/.test(n1.data.notice.at) && n1.data.days === 7, J(F('pools/NT', 'notice')));
    ok('notice: nothing else on the league record changes', J(['name', 'joinCode', 'ownerUid', 'maxPlayers'].map(f => W.str('pools/NT', f))) === before);
    const no = await N(pat, 'I run this now');
    ok('notice: a player who does not run it is refused', no.status === 403 && val(F('pools/NT', 'notice', 'text')) === 'Dues by week 3. Venmo Lee.', J(no));
    ok('notice: the owner may', (await N(lee, 'From Lee')).status === 200 && val(F('pools/NT', 'notice', 'text')) === 'From Lee' && val(F('pools/NT', 'notice', 'by')) === lee.uid);
    ok('notice: 140 characters is fine', (await N(own, 'x'.repeat(140))).status === 200);
    const long = await N(own, 'y'.repeat(141));
    ok('notice: 141 is refused as too long, nothing changes', long.status === 400 && long.data.error === 'too_long' && long.data.max === 140 && val(F('pools/NT', 'notice', 'text')) === 'x'.repeat(140), J(long));
    ok('notice: 140 emoji count as 140, not 280', (await N(own, '\u{1F3C8}'.repeat(140))).status === 200 && (await N(own, '\u{1F3C8}'.repeat(141))).status === 400);
    const bidi = await N(own, 'Go\u202E team\u200B now\u0007');
    ok('notice: hidden direction and control characters are dropped', bidi.status === 200 && bidi.data.notice.text === 'Go team now', J(bidi.data));
    const fine = ['Please finish it by Thursday', 'Who reads this?', 'Cash it in, dues by week 3', 'Push it to Sunday', 'The pen is on the fridge', 'Ask a therapist after week 5', 'Class of 99 reunion', 'Assess your picks!'];
    const fr = []; for (const t of fine) fr.push((await N(own, t)).status);
    ok('notice: everyday sentences are fine, even with a listed word hiding across two words', fr.every(x => x === 200), J(fine.map((t, i) => t + ' ' + fr[i])));
    const nasty = ['f.u.c.k this', 'f u c k it', 'what the sh!t', 'bullshit week', 'kiss my ass', 'a$$hole'];
    const nr = []; for (const t of nasty) nr.push((await N(own, t)).data.error);
    ok('notice: disguised words are still caught', nr.every(x => x === 'bad_words'), J(nasty.map((t, i) => t + ' ' + nr[i])));
    /* v1.86.0 (audit finding 9) a word split after its first letter or two. */
    const split = ['fu ck you', 'nig ger', 'n igger here', 'hi tler'];
    const sr = []; for (const t of split) sr.push((await N(own, t)).data.error);
    ok('notice: a word split after its first letters is still caught', sr.every(x => x === 'bad_words'), J(split.map((t, i) => t + ' ' + sr[i])));
    await N(own, 'Go team now');
    const bad = await N(own, 'Pay up you b1tch');
    ok('notice: the same word list as names: refused, nothing changes', bad.status === 400 && bad.data.error === 'bad_words' && val(F('pools/NT', 'notice', 'text')) === 'Go team now', J(bad));
    for (const t of [null, 5, { a: 1 }, ['x']])
      ok(`notice: text that is not words is refused ${J(t)}`, ((r) => r.status === 400 && r.data.error === 'bad_request')(await N(own, t)));
    const down = await N(own, '   ');
    ok('notice: an empty note takes it down', down.status === 200 && down.data.notice === null && F('pools/NT', 'notice') === undefined && W.str('pools/NT', 'name') === 'Note Crew', J(down));
    ok('notice: taking down a note that is not there is fine', (await N(own, '')).status === 200);
    ok('notice: a bad pool id is refused', (await N(own, 'hi', '../x')).status === 400 && (await N(own, 'hi', '__x__')).status === 400);
    ok('notice: an unknown league answers 404', (await N(own, 'hi', 'NOPE')).status === 404);
    ok('notice: signed out answers 401', (await N(null, 'hi')).status === 401);
    W.onCommit = () => W.touch('pools/NT');
    const st = await N(own, 'Raced');
    ok('notice: a league changed in between answers try again and writes nothing', st.status === 409 && st.data.error === 'try_again' && F('pools/NT', 'notice') === undefined, J(st));
    W.onCommit = null;
    ok('notice: league members can read it on the league record they already read', league.NOTICE_MAX === 140 && league.NOTICE_DAYS === 7);
    W.limit = 0;
    ok('notice: rate limited per person', (await N(own, 'Again')).status === 429 && F('pools/NT', 'notice') === undefined);
  }
  return { out, notes };
}

/* ---------- on-purpose breaks: [id, what, find, replace, checks that must go red] ---------- */
const MUTATIONS = [
  /* v1.82.0 photos */
  ['FT1', 'any picture is taken', "  return /^data:image\\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(pic) ? p : undefined;", "  return p;",
    ['photo: refused "data:image/svg+xml;base64,PHN2Zz4="', 'photo: refused "javascript:alert(1)"']],
  ['FT2', 'no size cap', "  if (p.length > PHOTO_MAX) return undefined;\n", "",
    ['photo: refused "data:image/jpeg;base64,AAAAAAAAAAAAAAAA']],
  ['FT3', 'any avatar name', "AVATARS.includes(pic.slice(3)) ? p : undefined;", "p;",
    ['photo: refused "av:nfl"']],
  ['FT4', 'only the league open', "  const todo = ids.slice(0, 12);", "  const todo = ids.slice(0, 1);",
    ['photo: an avatar goes on every league they play in']],
  ['FT5', 'the roster copy is missed', "      w.push({ path: `pools/${pid}/snapshots/roster`, merge: true, mask: [`members.${me.uid}.photo`]", "      w.slice(0, 0).push({ path: `pools/${pid}/snapshots/roster`, merge: true, mask: [`members.${me.uid}.photo`]",
    ['photo: the roster copy gets it in their entry only, names kept']],
  ['FT6', 'the whole roster entry replaced', "mask: [`members.${me.uid}.photo`], data: { members: { [me.uid]: { photo: shown } } } });", "mask: [`members.${me.uid}`], data: { members: { [me.uid]: { photo: shown } } } });",
    ['photo: the roster copy gets it in their entry only, names kept']],
  ['FT7', 'not kept for later leagues', "  try { const top = await fsGet(env, `plays/${me.uid}`); photo = photoIn(pool, cleanPhoto(top && top.photo)); } catch (e) { photo = null; }", "",
    ['photo: a new league starts with it']],
  ['FT8', 'a league they left gets it', "!r.left && String(r.season || season) === season", "String(r.season || season) === season",
    ['photo: taking it off clears it, and a league they left is not touched']],
  ['FT10', 'the photo route keeps the 4096 cap', "route === '/photo' ? PHOTO_BODY : 4096", "4096",
    ['photo: a full-size picture goes through the desk']],
  ['FT11', 'every route gets the bigger cap', "route === '/photo' ? PHOTO_BODY : 4096", "PHOTO_BODY",
    ['photo: every other route still refuses a body over 4096']],
  ['FT12', 'no retry after a stale write', "read again\n    catch (e) { if (e.code !== 'stale' && !/NOT_FOUND/.test(String(e && e.message))) throw e; }", "read again\n    catch (e) { throw e; }",
    ['photo: a roster copy dropped in between is read again and the picture saves']],
  ['FT13', 'photos copied into public pools', "      const shown = photoIn(pool, photo);", "      const shown = photo;",
    ['photo: a public pool gets no photo, a private one does']],
  ['FT14', 'a public pool gets nothing at all', "  return pic.startsWith('data:') ? (k ? 'k|' : null) : photo;", "  return k ? 'k|' : null;",
    ['photo: a public pool does show an avatar']],
  ['FT15', 'delete account keeps the picture', "    if (top && top.photo != null) await fsCommit(env, [{ path: `plays/${me.uid}`, merge: true, mask: ['photo'], data: {} }]); }", "  }",
    ['photo: deleting the account clears the kept picture']],
  ['FT16', 'a public pool join copies the photo', "photo = photoIn(pool, cleanPhoto(top && top.photo)); }", "photo = cleanPhoto(top && top.photo) || null; }",
    ['photo: joining a public pool brings an avatar, never a photo']],
  ['FT17', 'a league they start has no picture', "data: { name: displayName, photo, joinedAt: now, code } },", "data: { name: displayName, photo: null, joinedAt: now, code } },",
    ['photo: a league they start has it too, roster copy and all']],
  ['FT18', 'black glass is not understood', "  const k = p.startsWith('k|'), pic = k ? p.slice(2) : p;\n  if (pic === '')", "  const k = false, pic = p;\n  if (pic === '')",
    ['photo: black glass with initials is kept everywhere']],
  ['FT19', 'a public pool loses the black glass', "  return pic.startsWith('data:') ? (k ? 'k|' : null) : photo;", "  return pic.startsWith('data:') ? null : photo;",
    ['photo: a photo on black glass stays out of a public pool, the black glass does not']],
  ['FT20', 'the size cap ignores the glass', "  if (p.length > PHOTO_MAX) return undefined;\n  const k", "  const k",
    ['photo: the "k|" counts toward the size cap']],
  ['FT21', 'a color change throws the kept photo away', "    photo = body.glass === 'black' ? 'k|' + pic : (pic || null);", "    photo = body.glass === 'black' ? 'k|' : null;",
    ['glass: a color change alone keeps the photo the desk has, everywhere']],
  ['CAP1', 'the seat count is not guarded', " ...(pool._ut ? { ifTime: pool._ut } : {}) };", " };",
    ['cap: someone takes the last seat in between, and the next join is refused, not squeezed in']],
  ['CAP2', 'no second count after a stale write', "      if (tries >= 3) return J({ error: 'try_again' }, 503);\n      pool = await fsGet(env, `pools/${pid}`);", "      return J({ error: 'try_again' }, 503);\n      pool = await fsGet(env, `pools/${pid}`);",
    ['cap: a league changed in between, with room left, is counted again and the join goes through']],
  ['NA1', 'a rename skips the word filter', "  const name = validPlayerName(body.name);\n  if (!name) return J({ error: 'bad_player_name' }, 400);", "  const name = String(body.name || '').trim();\n  if (!name) return J({ error: 'bad_player_name' }, 400);",
    ['name: the word filter runs on a rename, and nothing is written']],
  ['NA2', 'a rename may copy another player', "    if (await nameTaken(env, pid, name, me.uid)) return J({ error: 'player_name_taken', taken: name }, 409);\n", "",
    ['name: a name another player here already has is refused']],
  ['NA3', 'a rename misses the roster copy', "      w.push({ path: `pools/${pid}/snapshots/roster`, merge: true, mask: [`members.${me.uid}.name`]", "      w.slice(0, 0).push({ path: `pools/${pid}/snapshots/roster`, merge: true, mask: [`members.${me.uid}.name`]",
    ['name: and on the roster copy, the rest of the entry kept']],
  ['NA4', 'a rename misses the reminders roster', "      w.push({ path: `pools/${pid}/private/roster`, merge: true, mask: [`${me.uid}.name`]", "      w.slice(0, 0).push({ path: `pools/${pid}/private/roster`, merge: true, mask: [`${me.uid}.name`]",
    ['name: and on the reminders roster, tokens and time zone kept']],
  ['NA5', 'anyone may rename in any league', "    if (!mem) return J({ error: 'not_member' }, 403);\n    if (String(mem.name", "    if (String(mem.name",
    ['name: someone not in the league is refused']],
  ['NA6', 'no rate limit on renames', "  if (!(await h.rateOk(env.PINS_LIMITER, `name:${me.uid}`))) return J({ error: 'too_many' }, 429);\n", "",
    ['name: renames are rate limited per person']],
  ['FT9', 'no rate limit', "  if (!(await h.rateOk(env.PINS_LIMITER, `photo:${me.uid}`))) return J({ error: 'too_many' }, 429);\n", "",
    ['photo: changes are rate limited per person']],
  /* v1.81.0 a new join code */
  ['CD1', 'anyone may make a new code', "  if (!me.owner && pool.ownerUid !== me.uid) return J({ error: 'forbidden' }, 403);\n  /* A public pool has no code", "  /* A public pool has no code",
    ['code: a player who does not run it is refused, and the code still works']],
  ['CD8', 'the main pool gets a new code', "  if (pool.public === true || !pool.via) return J({ error: 'code_fixed' }, 409);", "  if (pool.public === true) return J({ error: 'code_fixed' }, 409);",
    ['code: the main pool keeps its code (the app falls back to it)']],
  ['CD2', 'the old code keeps working', "    if (/^[A-Z0-9]{4,12}$/.test(old)) w.push({ path: `joinCodes/${old}`, delete: true });\n", "",
    ['code: the old code is gone, in the same single write']],
  ['CD3', 'the league keeps the old code', "      { path: `pools/${pid}`, merge: true, mask: ['joinCode'], data: { joinCode: code }, ifTime: pool._ut || undefined },\n", "",
    ['code: the league points at it, and the new code points at the league']],
  ['CD4', 'a public pool gets a code', "  if (pool.public === true || !pool.via) return J({ error: 'code_fixed' }, 409);", "  if (!pool.via) return J({ error: 'code_fixed' }, 409);",
    ['code: a public pool has no code to hand out']],
  ['CD5', 'no stale check', "data: { joinCode: code }, ifTime: pool._ut || undefined },", "data: { joinCode: code } },",
    ['code: a league changed in between answers try again and changes nothing']],
  ['CD6', 'a taken code gives up', "      if (!(await fsCommit(env, w))) continue;          // that code is taken: another one", "      if (!(await fsCommit(env, w))) return J({ error: 'try_again' }, 503);",
    ['code: a code already taken is retried with another']],
  ['CD7', 'no rate limit', "  if (!(await h.rateOk(env.PINS_LIMITER, `code:${me.uid}`))) return J({ error: 'too_many' }, 429);\n", "",
    ['code: making codes is rate limited per person']],
  /* v1.80.0 seats */
  ['ST1', 'the seat counts players instead of finding a free one', "  let n = 1; while (used.has(n)) n++;\n  return n;", "  return used.size + 1;",
    ['seats: someone leaving frees their seat for the next one, nobody else moves']],
  ['ST2', 'seats are never written down', "  try { fresh = await fsCommit(env, [...join, seatsWrite]); }", "  try { fresh = await fsCommit(env, join); }",
    ['seats: whoever starts the league has seat 1, then each join the next']],
  ['ST3', 'old members keep moving', "  const fix = others.filter(m => map[m._id] !== had[m._id]).map(m => m._id);", "  const fix = [];",
    ['seats: a league from before seats gets them in join order, written down at the next join']],
  ['ST4', 'no seat in the answer', "      seat: r.seat, by: boss ? String(boss.name || '') : '', seats: cap });", "      by: boss ? String(boss.name || '') : '', seats: cap });",
    ['seats: the join answer gives the seat, who runs it and the seats there are']],
  ['ST5', 'the seat goes on the member record', "  const mem = { name, photo, joinedAt: at, code };\n  const join", "  const mem = { name, photo, joinedAt: at, code, seat };\n  const join",
    ['seats: the member record keeps its fields (the rules allow no more)']],
  /* v1.79.0 one name per league */
  ['NM1', 'a second Bob is let in', "    if (await nameTaken(env, pid, name, me.uid, rows))\n      return J({ error: 'player_name_taken'", "    if (false)\n      return J({ error: 'player_name_taken'",
    ['names: a name already in the league is refused, with the league name']],
  ['NM2', 'the compare is exact', "  const want = nameKey(name);", "  const want = String(name);",
    ['names: capitals and spaces do not get around it', 'names: a name already in the league is refused, with the league name']],
  ['NM6', 'only plain letters count', ".replace(/[^\\p{L}\\p{N}]+/gu, ' ').trim();", ".replace(/[^a-z0-9]+/g, ' ').trim();",
    ['names: accents fold and other alphabets count']],
  ['NM4', 'names checked across every league', "  if (!rows) rows = await fsQuery(env, `/pools/${pid}`, 'members');\n  return rows", "  if (!rows) rows = await fsQuery(env, `/pools/${pid}`, 'members');\n  rows = [...rows, { _id: 'x', name: 'Bob' }];\n  return rows",
    ['names: the same name in a different league is fine']],
  ['NM5', 'public pools ignore names', "      if (await nameTaken(env, pid, name, me.uid, rows)) break;\n", "",
    ['public: a pool that already has the name is passed over']],
  /* v1.78.0 public pools */
  ['QP1', 'a pool two weeks in still takes players', "  const open = all.filter(p => +new Date(p.joinUntil || 0) > now && ", "  const open = all.filter(p => true && ",
    ['public: a pool two weeks in takes nobody new; a late start pool is made']],
  ['QP2', 'the seats are not counted', "      if (count >= cap) break;\n", "",
    ['public: a full pool is passed over and a second pool is made, with another name']],
  ['QP4', 'removed players are seated again', "    if (removed && removed[me.uid]) continue;\n", "",
    ['public: someone removed from a pool is not put back into it']],
  ['QP5', 'a name already used is used again', "    const free = PUBLIC_NAMES.map(n => n + ROMAN[round]).filter(n => !taken.has(n.toLowerCase()));", "    const free = PUBLIC_NAMES.map(n => n + ROMAN[round]);",
    /* the one name left can come up by chance even when the filter is gone, so only the run-out check is named */
    ['public: names run out into II, III']],
  ['QP6', 'a public join notice', "  if (fresh && pool.public !== true) {", "  if (fresh) {",
    ['public: nobody is told about a join (nobody runs it)']],
  ['QP7', 'public pools without the halves', "public: true, races: true, customRaces: [],", "public: true, races: false, customRaces: [],",
    ['public: the pool is public, both half-season races on, 40 seats, nobody running it']],
  ['QP8', 'the index forgets it is public', "    ...(pool && pool.public === true ? { public: true } : {}) } }]); }", "    } }]); }",
    ['public: they are a member, in the roster copy, and the index says public']],
  ['QP9', 'Your leagues does not say public', ", ...(pool.public === true ? { public: true } : {}) };", " };",
    ['public: Your leagues marks it as a public pool']],
  ['QP10', 'a former player seated again', " && !(p.former && p.former[me.uid]))", ")",
    ['public: someone who left a pool is seated in another one']],
  ['QP12', 'a public pool can be handed over', "  if (pool.public === true) return J({ error: 'public_fixed' }, 409);   // v1.78.0 nobody runs a public pool\n", "",
    ['public: not even the owner can hand a public pool to someone to run']],
  ['QP11', 'open too long', "const starts = weekStarts(games), w = weekNow(games, now), end = w + PUBLIC_OPEN_WEEKS;", "const starts = weekStarts(games), w = weekNow(games, now), end = w + PUBLIC_OPEN_WEEKS + 1;",
    ['public: it starts this week and takes players until Week 7 kicks off']],
  /* v1.77.0 races */
  ['RC1', 'anyone may change the races', "  if (!me.owner && pool.ownerUid !== me.uid) return J({ error: 'forbidden' }, 403);\n  if (pool.public === true) return J({ error: 'public_fixed' }, 409);\n  const hasOn", "  if (pool.public === true) return J({ error: 'public_fixed' }, 409);\n  const hasOn",
    ['races: a player who does not run it is refused']],
  ['RC2', 'public pools can be changed', "  if (pool.public === true) return J({ error: 'public_fixed' }, 409);\n  const hasOn", "  const hasOn",
    ['races: a public pool cannot be changed']],
  ['RC3', 'no limit of three', "    if (custom.length >= MAX_CUSTOM_RACES) return J({ error: 'race_limit', limit: MAX_CUSTOM_RACES }, 409);\n", "",
    ['races: never a fourth']],
  ['RC4', 'Weeks 1-18 accepted', "    if (x.from === 1 && x.to === SEASON_WEEKS) return J({ error: 'is_season' }, 409);\n", "",
    ['races: Weeks 1-18 is the season, refused']],
  ['RC5', 'duplicates accepted', "    if (custom.some(o => o.from === x.from && o.to === x.to)) return J({ error: 'race_exists' }, 409);\n", "",
    ['races: a duplicate is refused']],
  ['RC6', 'no stale check', "data: { races, customRaces: custom }, ifTime: pool._ut || undefined }]);", "data: { races, customRaces: custom } }]);",
    ['races: a league changed in between answers try again and writes nothing']],
  ['RC7', 'the whole record rewritten', "  await fsCommit(env, [{ path: `pools/${pid}`, merge: true, mask: ['races', 'customRaces'],", "  await fsCommit(env, [{ path: `pools/${pid}`,",
    ['races: and nothing else on the league record changes']],
  ['RC8', 'turning halves on keeps a matching custom race', "  if (races) custom = custom.filter(o => !isHalf(o));\n", "",
    ['races: turning the halves on drops a custom race that matches one']],
  ['RC9', 'a half is refused even with the halves going off', "    if (isHalf(x) && (hasOn ? body.on : pool.races === true)) return", "    if (isHalf(x) && (pool.races === true || body.on === true || body.on === false)) return",
    ['races: halves off and Weeks 10-18 added in one request is fine']],
  /* v1.72.0 leave and delete */
  ['LD1', 'leave: the membership stays', "  if (mem) w.push({ path: `${P}/members/${uid}`, delete: true });", "",
    ['leave: their membership is gone, so the database shuts the door at once']],
  ['LD2', 'leave: no former record', "data: { former: { [uid]: { name, at, del: !!del } },", "data: { former: {},",
    ['leave: the league records them as former, with their name, so past weeks keep it']],
  ['LD3', 'leave: still reminded', "  if (pr && Object.prototype.hasOwnProperty.call(pr, uid)) w.push({ path: `${P}/private/roster`, merge: true, mask: [uid], data: {} });", "",
    ['leave: no more reminders (out of the reminders roster)']],
  ['LD4', 'leave: the owner can walk away', "  if (pool.ownerUid === uid) return 'owner';", "",
    ['leave: whoever runs the league cannot leave it (hand it over first)']],
  ['LD5', 'delete: any code will do', "    if (c !== 'ok') return J({ error: 'wrong_code', left: c && c.left != null ? c.left : null }, 400);", "",
    ['delete: a wrong code is refused, says how many tries are left, and nothing is touched', 'delete: a sign-in code cannot delete an account']],
  ['LD30', 'delete: no code needed at all', "  if (!(await env.SESSIONS.get(okKey))) {", "  if (false) {",
    ['delete: no code, no delete']],
  ['LD31', 'delete: a right code is not remembered, so a retry needs another', "await env.SESSIONS.put(okKey, '1', { expirationTtl: 600 });", "0;",
    ['delete: asked again within ten minutes, no second code is needed, and the account is deleted from every league it plays in']],
  ['LD32', 'delete code: sent to the owner account', "async function deleteCode(req, env, me, h, J) {\n  if (me.owner) return J({ error: 'is_owner' }, 403);", "async function deleteCode(req, env, me, h, J) {",
    ['delete code: none is sent to the owner account']],
  ['LD33', 'delete code: sent to someone who runs a league', "  const runs = (await runsOthers(env, me.uid)).filter(p => !p.solo);\n  if (runs.length) return J({ error: 'runs_league', leagues: runs.map(p => String(p.name || '')) }, 409);\n  const r = await h.deleteCodeSend", "  const r = await h.deleteCodeSend",
    ['delete code: none is sent to someone who runs a league; they are told which first']],
  ['LD34', 'delete code: the full address goes back to the phone', "  return J({ ok: true, to: maskEmail(me.email), throttled: !!r.throttled });", "  return J({ ok: true, to: me.email, throttled: !!r.throttled });",
    ['delete code: the phone is told where it went, masked']],
  ['LD35', 'delete: the ten-minute confirmation outlives the account', "  await env.SESSIONS.delete(okKey);", "",
    ['delete: the email kept for alerts is gone, and so is the ten-minute confirmation']],
  ['DA9', 'auth: a body without a length is never measured', "const t = await req.text(); if (t.length > max) return null; return JSON.parse(t);", "return await req.json();",
    ['photo: even this route refuses a body over 8192', 'photo: every other route still refuses a body over 4096']],
  ['DA10', 'auth: the length header is ignored', "  if (len > max) return null;\n", "",
    ['readJson: a declared length over the cap is refused before reading']],
  /* v1.84.0 NM3, QP3 and L10 are gone: the "already in?" backstop in the
     member count (CAP5) now covers what each of them broke, so breaking
     one alone changes nothing a player can see. */
  ['CAP4', 'a join can leave the league record as it was', "    inc: { joinRev: 1 }, ...(pool._ut", "    ...(pool._ut",
    ['public cap: every join moves joinRev, so a join always changes the league record (a seat rewritten to itself would not)']],
  ['CAP5', 'someone already in is seated in a second public pool', "      if (rows.some(m => m._id === me.uid)) return say(pid, pool, count, true,", "      if (false) return say(pid, pool, count, true,",
    ['public cap: someone already in a pool is told so, never seated in a second one']],
  ['CAP6', 'a busy pool spills into a new one', "    if (tries >= 3) return J({ error: 'try_again' }, 503);\n  }", "  }",
    ['public cap: a pool with room that stays busy answers try again, and no new pool is made']],
  ['DA13', 'auth: a cut sign-in says no_session', "    return json({ error: 'signed_out' }, 401,", "    return json({ error: 'no_session' }, 401,",
    ['delete: every other sign-in ends too, on every phone']],
  ['CAP3', 'a public pool join gives up on a stale write', "        if (e.code !== 'stale') throw e;      // someone else got in first", "        throw e;      // someone else got in first",
    ['public cap: the last seat taken in between sends the next player to a new pool, never a third seat in a pool of two']],
  ['LS1', 'the league desk ignores the sign-out cut', "  if (h.signedOutBefore && await h.signedOutBefore(env, s.uid, s.at)) { try { await env.SESSIONS.delete(`s:${sid}`); } catch (e) {} return null; }\n", "",
    ['delete: every other sign-in ends too, on every phone']],
  ['SO1', 'deleting the account leaves other sign-ins alive', "  await env.SESSIONS.put(`sv:${me.uid}`, String(Date.now()), { expirationTtl: (h.SESSION_TTL || 90 * 24 * 3600) + 86400 });\n", "",
    ['delete: every other sign-in ends too, on every phone']],
  ['DA12', 'auth: the silent sign-in ignores the cut', "  if (await signedOutBefore(env, uid, at)) {\n    await env.SESSIONS.delete", "  if (false) {\n    await env.SESSIONS.delete",
    ['delete: every other sign-in ends too, on every phone']],
  ['DA1', 'auth: delete codes share the sign-in box', "const delBox = email => 'del ' + email;\nconst delHash = (env, email, code) => codeHash(env, 'del|' + email, code);", "const delBox = email => email;\nconst delHash = (env, email, code) => codeHash(env, email, code);",
    ['delete: a sign-in code cannot delete an account']],
  ['DA2', 'auth: no 45-second hold on delete codes', "  if (await env.PINS.get(`rldel:${e}`)) return { ok: true, throttled: true };   // the last one is still live", "",
    ['delete code: asking again within 45 seconds sends nothing new, the last code still works']],
  ['DA3', 'auth: a dead code reads as a wrong one', "  if ((res && res.dead) || left === 0) { await env.PINS.delete(`rldel:${e}`).catch(() => {}); return 'dead'; }", "",
    ['delete: five wrong tries and the code is dead, even the right one; ask for a new one']],
  ['DA4', 'auth: after a dead code no new one comes for 45 seconds', "  if ((res && res.dead) || left === 0) { await env.PINS.delete(`rldel:${e}`).catch(() => {}); return 'dead'; }", "  if ((res && res.dead) || left === 0) { return 'dead'; }",
    ['delete code: after a dead code a new one is sent at once']],
  ['DA6', 'auth: the delete box can be named by a sign-in address', "const delBox = email => 'del ' + email;", "const delBox = email => 'del:' + email;",
    ['delete code: no sign-in address can reach it, so a stranger cannot cancel it']],
  ['DA5', 'auth: the email does not say what the code is for', "      subject: `${pin} is your code to delete your Pickem account`,", "      subject: `${pin} is your Pickem code`,",
    ['delete code: emailed to their own address only, saying what it is for']],
  ['QD1', 'every league they run blocks it, even one only they play in', "    const solo = n === 0 || (n === 1 && !!(await fsGet(env, `pools/${p._id}/members/${uid}`)));", "    const solo = false;",
    ['delete code: a league only they play in does not stop it', 'delete: leagues only they played in are closed: nobody runs them, their codes stop working, and they are out']],
  ['QD2', 'a closed league keeps its code', "  if (p.joinCode) w.push({ path: `joinCodes/${p.joinCode}`, delete: true });\n", "",
    ['delete: leagues only they played in are closed: nobody runs them, their codes stop working, and they are out']],
  ['QP13', 'a code into a public pool', "  if (pool.public === true && !(await fsGet(env, `pools/${pid}/members/${me.uid}`))) return J({ error: 'public_pool' }, 409);\n", "",
    ["public: a public pool's code lets nobody in (seats go through /public and its rules)"]],
  ['LD6', 'delete: a league runner is deleted', "  let runs = await runsNow();\n  if (runs.length) return J({ error: 'runs_league', leagues: runs.map(p => String(p.name || '')) }, 409);", "  let runs = await runsNow();",
    ['delete: someone who runs a league is told which, and nothing is touched']],
  ['LD7', 'delete: the name is kept', "    try { r = await leaveOne(env, me.uid, pid, true); }", "    try { r = await leaveOne(env, me.uid, pid, false); }",
    ['delete: no name is kept: each league records a former player with no name']],
  ['LD8', 'delete: scored records keep the name', "    if (st && st.name !== FP) w.push({ path: `${P}/standings/${uid}`, merge: true, mask: ['name'], data: { name: FP } });", "",
    ['delete: the name comes off the scored records too']],
  ['LD10', 'delete: the winners list keeps the name', "      const fix = l => Array.isArray(l) ? l.map(x => x && x.uid === uid ? { ...x, name: FP } : x) : l;", "      const fix = l => l;",
    ["delete: and off the week's winners list, leaving everyone else's name alone"]],
  ['LD11', 'delete: the owner account can be deleted', "async function deleteAccount(req, env, me, body, h, J) {\n  if (me.owner) return J({ error: 'is_owner' }, 403);", "async function deleteAccount(req, env, me, body, h, J) {",
    ['delete: the owner account cannot be deleted from the app']],
  ['LD12', 'leave: the index entry is thrown away', "  w.push({ path: playsPath(uid, pid), data: { season: String(pool.season || env.SEASON || '2026'), at: new Date(), left: true, gone: !!del } });", "  w.push({ path: playsPath(uid, pid), delete: true });",
    ['leave: the index keeps the league, marked left, so a later delete still finds it', 'delete: a league left earlier is cleaned too']],
  ['LD13', 'delete: a league left earlier is skipped', "  if (!mem && !(del && (was || named))) return 'none';", "  if (!mem) return 'none';",
    ['delete: a league left earlier is cleaned too']],
  ['LD14', 'leave: the joins list keeps them', "  const inJoins = joins.some(j => j && j.uid === uid);", "  const inJoins = false;",
    ['leave: out of the recent joins list, everyone else kept', 'delete: and out of the recent joins list']],
  ['LD15', 'delete: the alert email is kept', "  await env.SESSIONS.delete(`em:${me.uid}`);", "",
    ['delete: the email kept for alerts is gone, and so is the ten-minute confirmation']],
  ['LD16', 'leave: the league is written over whatever changed', "  const w = [{ path: P, merge: true, ifTime: pool._ut,", "  const w = [{ path: P, merge: true,",
    ['leave: if the league changes between the read and the write, nothing is written and it says try again']],
  ['LD17', 'hand over: written over whatever changed', "    await fsCommit(env, [{ path: `pools/${pid}`, merge: true, ifTime: pool._ut,", "    await fsCommit(env, [{ path: `pools/${pid}`, merge: true,",
    ['hand over: a league that changed since it was read is not handed over, it says try again']],
  ['LD18', 'delete: a failed league is ignored', "  if (failed || todo.length > DELETE_PER_CALL) return J({ error: 'try_again', left }, 503);", "  if (todo.length > DELETE_PER_CALL) return J({ error: 'try_again', left }, 503);",
    ['delete: if a league cannot be cleaned it says try again, and this sign-in carries on']],
  ['LD19', 'delete: the weekly record is written over the scorer', "w.push({ path: `${P}/standings/_weeks`, ifTime: wk._ut, data: { ...rest, ...patch } });", "w.push({ path: `${P}/standings/_weeks`, data: { ...rest, ...patch } });",
    ['delete: a weekly record the scorer just wrote is not overwritten, and nothing is half done']],
  ['LD20', 'delete: no limit per tap', "  for (const pid of todo.slice(0, DELETE_PER_CALL)) {", "  for (const pid of todo) {",
    ['delete: fifteen leagues a tap, well inside the call limit, then it asks for another tap']],
  ['LD21', 'delete: cleaned leagues done again', "  const ids = rows.filter(r => !r.gone).map(r => r._id);", "  const ids = rows.map(r => r._id);",
    ['delete: the next tap does only what is left, and finishes']],
  ['LD22', 'delete: no second look for a league they came to run', "  runs = await runsNow();\n  if (runs.length) return J({ error: 'runs_league', leagues: runs.map(p => String(p.name || '')) }, 409);\n  if (failed", "  if (failed",
    ['delete: a league they came to run while it ran stops the delete, and they stay signed in']],
  ['LD23', 'mine: left entries are listed and thrown away', "  const rows = (await fsQuery(env, `/plays/${me.uid}`, 'leagues')).filter(r => !r.left);", "  const rows = await fsQuery(env, `/plays/${me.uid}`, 'leagues');",
    ['leave: and listing leagues never throws the left entry away']],
  ['LD25', 'delete: an entry with nothing behind it is never marked done', "    if (r === 'none') { try {", "    if (false) { try {",
    ['delete: index entries with nothing behind them are marked done, so the next tap finishes']],
  ['LD24', 'leave: one read per document', "  const [pool, mem, rs, pr, st, ss, wk, rmv] = await fsGetMany(env, paths);", "  const [pool, mem, rs, pr, st, ss, wk, rmv] = await Promise.all(paths.map(x => fsGet(env, x)));",
    ['leave: one read and one all-or-nothing write']],
  /* v1.71.0 report */
  ['RP1', 'report: anyone can report into any league', "  if (!mine && p.ownerUid !== me.uid && !me.owner) return J({ error: 'forbidden' }, 403);", "",
    ['report: someone not in the league cannot report into it']],
  ['RP2', 'report: the name is taken from the phone', "    who = oneLine(m.name) || 'Player';", "    who = oneLine(body.name || m.name) || 'Player';",
    ['report: the name comes from the league, never from the phone']],
  ['RP3', 'report: no limit', "  if (n >= REPORTS_PER_HOUR) return J({ error: 'too_many' }, 429);", "",
    ['report: five reports an hour each, then a refusal']],
  ['RP4', 'report: the email is markup', "<p style=\"margin:0 0 6px;font-size:14px;line-height:1.45\">${esc(l)}</p>", "<p style=\"margin:0 0 6px;font-size:14px;line-height:1.45\">${l}</p>",
    ['report: the email shows names as text, never markup']],
  ['RP5', 'report: a failed send says ok', "    if (!r.ok) return J({ error: 'not_sent' }, 502);", "",
    ['report: when the email cannot be sent it says so, never ok']],
  ['RP7', 'report: no burst guard', "  if (!(await h.rateOk(env.REPORT_LIMITER, `report:${me.uid}`))) return J({ error: 'too_many' }, 429);", "",
    ['report: a burst is stopped by the limiter that counts across every edge, before anything is read']],
  ['RP8', 'report: names keep their line breaks', "    who = oneLine(m.name) || 'Player';", "    who = String(m.name || 'Player');",
    ['report: a name with a line break cannot fake a line in the report']],
  ['RP9', 'report: a missing league answers differently', "  if (!p) return J({ error: me.owner ? 'not_found' : 'forbidden' }, me.owner ? 404 : 403);", "  if (!p) return J({ error: 'not_found' }, 404);",
    ['report: a league that does not exist answers the same as one you are not in (403)']],
  ['RP10', 'report: no ceiling for everyone', "  if (all >= REPORTS_ALL_PER_HOUR) return J({ error: 'too_many' }, 429);", "",
    ['report: sixty reports an hour across everyone is the ceiling']],
  ['RP11', 'report: reserved ids crash', " || /^__.*__$/.test(pool)) return J({ error: 'bad_request' }, 400);", ") return J({ error: 'bad_request' }, 400);",
    ['report: a reserved league id is a bad request, not a crash']],
  ['RP6', 'report: an empty problem is sent', "  if (kind === 'bug' && !note) return J({ error: 'say_what' }, 400);", "",
    ['report: "something is not working" needs a note']],
  /* v1.60.0 the one-document roster */
  ['R1', 'roster: a new league has none', "      { path: `pools/${id}/snapshots/roster`, data: { v: 1, count: 1, builtAt: now,", "      { path: `pools/${id}/snapshots/rosterX`, data: { v: 1, count: 1, builtAt: now,",
    ['roster: a new league starts with the commissioner in it, count 1']],
  ['R2', 'roster: a join is not added', "  if (withRoster) join.push({ path: rosterAt,", "  if (false) join.push({ path: rosterAt,",
    ['roster: a join adds the player, count 2']],
  ['R3', 'roster: the count is not kept', "data: { members: { [me.uid]: mem } }, inc: { count: 1 } });", "data: { members: { [me.uid]: mem } } });",
    ['roster: a join adds the player, count 2']],
  ['R4', 'roster: a join replaces the whole document', "  if (withRoster) join.push({ path: rosterAt, merge: true, mask: [`members.${me.uid}`],", "  if (withRoster) join.push({ path: rosterAt,",
    ['roster: a join adds the player, count 2']],
  ['R5', 'roster: a roster failure fails the join', "    if (!withRoster) throw e;\n", "    throw e;\n",
    ['roster: if it cannot be written the player still joins']],
  ['R7', 'roster: a failed roster write leaves a short copy', "    fresh = await fsCommit(env, [join[0], seatsWrite, { path: rosterAt, delete: true }]);", "    fresh = await fsCommit(env, [join[0], seatsWrite]);",
    ['roster: and the copy is deleted, never left short with a count that adds up']],
  ['R6', 'roster: written as a separate step', "  try { fresh = await fsCommit(env, [...join, seatsWrite]); }", "  try { fresh = await fsCommit(env, join.slice(0, 1)); await fsCommit(env, [...join.slice(1), seatsWrite]); }",
    ['roster: in the same write that made them a member']],
  /* v1.59.0 the leagues I play in */
  ['M1', 'mine: starting a league is not indexed', "      { path: playsPath(me.uid, id), data: { season, at: now } },\n", "",
    ['mine: starting a league puts it in my list, in the same single write', 'mine: the commissioner sees the leagues they started, marked as theirs']],
  ['M2', 'mine: joining is not indexed', "    catch (e) { console.log('join notice failed', String(e)); }\n  }\n  await keepPlays(env, me.uid, pid, pool);", "    catch (e) { console.log('join notice failed', String(e)); }\n  }",
    ['mine: a player in two leagues sees both, the open one first']],
  ['M3', 'mine: the index is trusted without checking membership', "      if (!pool || !member || String(pool.season || '') !== season) {", "      if (!pool || String(pool.season || '') !== season) {",
    ['mine: a league I was removed from drops out even though the index still names it', 'mine: naming a league I am not in shows nothing and writes nothing']],
  ['M4', 'mine: any season is shown', "      if (!pool || !member || String(pool.season || '') !== season) {", "      if (!pool || !member) {",
    ["mine: last season's league is not listed"]],
  ['M5', 'mine: the open league is never healed', "  if (curOk && !indexed.has(cur)) ids.unshift(cur);\n", "",
    ['mine: the league the app has open is checked and listed', 'mine: and from then on it is in the index']],
  ['M6', 'mine: an index failure fails the join', "  catch (e) { console.log('plays index write failed', String(e)); }", "  catch (e) { throw e; }",
    ['mine: if the index cannot be written the join still succeeds']],
  ['M7', 'mine: no cap', "look = all.slice(0, PLAYS_SHOWN);", "look = all;",
    ['mine: at most 12 leagues are looked up, and it says there are more']],
  ['M8', 'mine: the whole league record is handed out', "      return { id, name: String(pool.name || ''), players:", "      return { ...pool, id, name: String(pool.name || ''), players:",
    ['mine: each carries its name, head count, and whether I run it, nothing else']],
  ['M10', 'mine: stale entries are kept forever', "  if (stale.length) { try {", "  if (false) { try {",
    ['mine: and its index entry is removed so it stops taking a place']],
  ['M11', 'mine: not the most recent twelve', "    .sort((a, b) => (+new Date(b.at || 0)) - (+new Date(a.at || 0))).map(r => r._id);", "    .map(r => r._id);",
    ['mine: the twelve kept are the most recently joined']],
  ['M12', 'mine: no rate limit', "  if (h && !(await h.rateOk(env.PINS_LIMITER, `mine:${me.uid}`))) return { error: 'too_many' };", "",
    ['mine: asking is rate limited per person']],
  ['M9', 'mine: the already-in path skips the index', "    await keepPlays(env, me.uid, pid, pool);\n    return J({ ok: true, poolId: pid, already: true,", "    return J({ ok: true, poolId: pid, already: true,",
    ['mine: tapping the invite again writes the missing index entry']],
  /* v1.57.0 is scoring stuck? */
  ['H1', 'health: the score pull is never checked', "  const quiet = on.length && !(now - beatAt <= STALE.quiet);", "  const quiet = false;",
    ['health: quiet on two checks in a row with a game on is caught']],
  ['H2', 'health: one missed pull emails', "  if (quiet && since && now - since >= STALE.quiet - 60e3) {", "  if (quiet) {",
    ['health: one quiet check is not enough (a single missed pull is normal)']],
  ['H3', 'health: postponed games ring all day', " && now - k < STALE.window; });", "; });",
    ['health: a postponed game from hours ago does not set it off']],
  ['H4', 'health: anyone can read it', "    if (me.owner !== true) return J({ error: 'forbidden' }, 403);\n    let h = null;", "    let h = null;",
    ['health: nobody else can']],
  ['H5', 'health: an unscored week is never noticed', "    if (now - last > STALE.scored && !(scoredAt >= last))", "    if (false)",
    ['health: a final week not scored within 30 minutes is caught']],
  ['H6', 'health: failed leagues are not reported', "    if (failed.length && now - ms(r.at) < STALE.keep)", "    if (false)",
    ['health: a league that could not be scored is reported by name and week, even after a later week scores']],
  ['H7', 'health: a game just started is called stuck', "g.status !== 'final' && now - k > STALE.kicked &&", "g.status !== 'final' &&",
    ['health: a game only 10 minutes in is not called stuck']],
  ['H8', 'health: an email every ten minutes', "    if (!sent || sent.key !== key || now - sent.at >= STALE.remind) {", "    if (true) {",
    ['health: the same problem does not email again']],
  ['H9', 'health: a missing finalAt guesses late', "ms(g.kickoff) + STALE.shortest));", "ms(g.kickoff) + 3.5 * 3600e3));",
    ['health: a game with no finalAt counts as final 2.5 hours after kickoff, not later']],
  ['H10', 'health: a broken check reads as all clear', "    issues = [{ kind: 'monitor', text: `The scoring check could not run", "    issues = []; void [{ kind: 'monitor', text: `The scoring check could not run",
    ['health: when the check cannot run it says so and emails, never an all clear']],
  ['H11', 'health: any week scoring counts for every week', "    const scoredAt = weeks[wk] ? ms(weeks[wk].at) : NaN;", "    const scoredAt = Math.max(...Object.values(weeks).map(x => ms(x.at)));",
    ['health: re-scoring an older week does not count for this one']],
  /* v1.56.0 nudge. */
  ['N1', 'nudge: everyone is nudged, finished or not', "  const who = w.players.filter(p => unfinished(p, w.tbOpen));\n  if (!who.length) return J({ error: 'nobody_to_nudge' }, 409);", "  const who = w.players;\n  if (!who.length) return J({ error: 'nobody_to_nudge' }, 409);",
    ['nudge: the commissioner nudges everyone not finished, and only them (3 of 4)', 'nudge: the locked-in player hears nothing']],
  ['N2', 'nudge: no once-a-day rule', "  if (rec && now - rec.at < NUDGE_GAP_MS) return", "  if (false) return",
    ['nudge: once a day: a second nudge is refused and sends nothing']],
  ['N3', 'nudge: alerts go out overnight', "    const quiet = tokens.length && nudgeQuiet(tz, now);", "    const quiet = false;",
    ['nudge: overnight the alert waits instead of waking them']],
  ['N4', 'nudge: everyone is emailed, alerts or not', "    if (tokens.length) {\n      tok = tok || await token(env);\n      const m = nudgeText(mine, now);", "    if (false) {\n      tok = tok || await token(env);\n      const m = nudgeText(mine, now);",
    ['nudge: nobody with alerts on is emailed']],
  ['N5', 'nudge: a player can nudge', "  if (!mayRun(me, pool)) return J({ error: 'forbidden' }, 403);\n  if (!pool) return J({ error: 'no_such_league' }, 404);\n  const now = Date.now();\n  const rec", "  if (!pool) return J({ error: 'no_such_league' }, 404);\n  const now = Date.now();\n  const rec",
    ['nudge: a player cannot nudge their league']],
  ['N6', 'nudge: waiting alerts are never sent', "if (at <= now) due.push(k.name);", "if (false) due.push(k.name);",
    ['nudge: at 7 AM the waiting alert is sent, with the lock time counted from then']],
  /* v1.86.0 send this to me first, and the one-time address copy. */
  ['NX1', 'nudge test: a player can send one', "  if (!mayRun(me, pool)) return J({ error: 'forbidden' }, 403);\n  if (!pool) return J({ error: 'no_such_league' }, 404);\n  const now = Date.now();\n  // The hourly limit first", "  if (!pool) return J({ error: 'no_such_league' }, 404);\n  const now = Date.now();\n  // The hourly limit first",
    ['nudge test: a player cannot send one']],
  ['NX2', 'nudge test: it goes to the whole league', "  const tokens = phoneTokens(roster[me.uid]);\n  if (tokens.length) {", "  const tokens = Object.values(roster).flatMap(phoneTokens);\n  if (tokens.length) {",
    ['nudge test: and to nobody else']],
  ['NX3', 'nudge test: it uses up the day', "  m.title = `${m.title} (test)`;\n", "  m.title = `${m.title} (test)`;\n  await env.SESSIONS.put(`nrec:${pid}`, JSON.stringify({ at: now, wk, n: 1, by: me.uid }));\n",
    ['nudge test: it is not a nudge (no record, no claim, no notes, nothing waiting)', 'nudge test: the real nudge is still there afterwards']],
  ['NX4', 'nudge test: no limit', "  if (used >= NUDGE_TESTS_PER_HOUR) return", "  if (false) return",
    ['nudge test: three an hour, then refused and nothing sent']],
  ['NX5', 'nudge test: not marked as a test', "  m.title = `${m.title} (test)`;\n", "",
    ['nudge test: it is the message a player would get, marked as a test', 'nudge test: alerts off goes by email to their own address']],
  ['NX6', 'nudge test: a failed push says sent', "    if (pushed) return J({ ok: true, by: 'push', pushed, devices: tokens.length });", "    return J({ ok: true, by: 'push', pushed, devices: tokens.length });",
    ['nudge test: a push that does not go through is an error, never "sent"']],
  ['NX7', 'nudge test: counted before the picks check', "  if (!(w.open > 0)) return J({ error: 'picks_closed' }, 409);\n  await env.SESSIONS.put(key", "  await env.SESSIONS.put(key",
    ['nudge test: once picks are closed it is refused, and does not count toward the three']],
  ['NX8', 'nudge test: waits for 7 AM like a nudge', "  const tokens = phoneTokens(roster[me.uid]);\n  if (tokens.length) {", "  const tokens = nudgeQuiet((roster[me.uid] || {}).tz || 'America/New_York', now) ? [] : phoneTokens(roster[me.uid]);\n  if (tokens.length) {",
    ['nudge test: it goes to every phone of whoever runs the league, now, even in their night']],
  ['DAB5', 'backfill: a deleted account\'s address comes back', "      if (await signedOutBefore(env, v.uid, v.at)) continue;\n", "",
    ['backfill: a sign-in ended by Delete my account brings no address back']],
  ['DAB6', 'backfill: a failed read is skipped for good', "  if (failed) return wrote;\n", "",
    ['backfill: a failed read is tried again next run, and that player\'s address still gets copied']],
  ['DAB1', 'backfill: writes over a newer address', "      if (await env.SESSIONS.get(`em:${v.uid}`)) continue;\n", "",
    ['backfill: a newer address is never written over']],
  ['DAB2', 'backfill: never marks itself done', "  if (page.list_complete || !page.cursor) {", "  if (false) {",
    ['backfill: it finishes and marks itself done']],
  ['DAB3', 'backfill: runs on every tick for ever', "  if (await env.SESSIONS.get(BACKFILL_FLAG)) return 0;\n", "",
    ['backfill: once done it never runs again']],
  ['DAB4', 'backfill: copies a session with no address', "      if (!v || !v.uid || !v.email || !validEmail(v.email)) continue;", "      if (!v || !v.uid) continue;",
    ['backfill: a broken session or one without an address is skipped']],
  ['N7', 'nudge: a waiting alert is sent again and again', "    await env.SESSIONS.delete(key);                 // once, even if the send fails\n", "",
    ['nudge: and it is sent only once']],
  ['N8', 'nudge: waiting alerts go early', "if (at <= now) due.push(k.name);", "due.push(k.name);",
    ['nudge: a waiting alert is not sent before 7 AM']],
  ['N9', 'nudge: anyone can read any note', "  const raw = await env.SESSIONS.get(`note:${pid}:${me.uid}`);", "  const raw = await env.SESSIONS.get(`note:${pid}:${url.searchParams.get('uid') || me.uid}`);",
    ['nudge: a note is only ever read by its own player']],
  ['N10', 'nudge: two phones can both win', "  if (!won) return J({ error: 'too_soon', next: (rec && rec.at || now) + NUDGE_GAP_MS }, 429);\n", "",
    ['nudge: two phones at the same moment: one nudge, the other is told it is done']],
  ['N11', 'nudge: the morning alert is not checked again', "    if (!w || !(w.open > 0) || !p || !unfinished(p, w.tbOpen)) {", "    if (!w || !p) {",
    ['nudge: a late alert is not sent to someone who has finished since']],
  ['N12', 'nudge: no limit per request', "    if (quiet || budget < cost) {", "    if (quiet) {",
    ['nudge: one request sends no more than its share; the rest wait in the queue']],
  ['N13', 'nudge: the record is written for players to see', "  await env.SESSIONS.put(`nrec:${pid}`, JSON.stringify({ at: now, wk, n: who.length, by: me.uid }), { expirationTtl: 8 * 24 * 3600 });", "  await env.SESSIONS.put(`nrec:${pid}`, JSON.stringify({ at: now, wk, n: who.length, by: me.uid }), { expirationTtl: 8 * 24 * 3600 });\n  await fsCommit(env, [{ path: `pools/${pid}`, data: { nudge: { at: now, n: who.length } }, merge: true }]);",
    ['nudge: none of that is written where players can read it (the league record is unchanged)']],
  ['N14', 'nudge: everyone locked in still uses up the day', "  if (!who.length) return J({ error: 'nobody_to_nudge' }, 409);\n", "",
    ['nudge: everyone locked in is refused and does not use up the day']],
  ['N15', 'nudge: a late alert ignores alerts turned off', "    const tokens = phoneTokens(roster[uid]);", "    const tokens = phoneTokens(roster[uid]).length ? phoneTokens(roster[uid]) : ['stale-token'];",
    ['nudge: a late alert to someone who turned alerts off goes as an email, with their count now']],
  ['L60', 'the address is stored without its dots again', "data: { email: typed, addedAt: new Date(), addedBy: me.uid } }]);", "data: { email, addedAt: new Date(), addedBy: me.uid } }]);",
    ['email: a Gmail address typed with dots is stored and answered as typed']],
  ['L61', 'a record kept without its dots is never corrected', "if (had && had.email !== typed) {", "if (false) {",
    ['email: a record kept without its dots is corrected when the address is typed again']],
  ['L62', 'correcting the address replaces the whole record', "{ path: `commissioners/${uid}`, merge: true, data: { email: typed } }", "{ path: `commissioners/${uid}`, data: { email: typed } }",
    ['email: correcting it changes the address and nothing else on the record']],
  ['L63', 'the address is rewritten every time', "if (had && had.email !== typed) {", "if (had) {",
    ['email: typing the same address again writes nothing new']],
  ['L64', 'the owner can be made a commissioner', "  if (ownerList(env, h).includes(email)) return J({ error: 'is_owner' }, 409);\n", "",
    ['owner: typing the owner address into Make commissioner is refused as the owner account', 'owner: the same inbox spelled another way is refused too']],
  ['L65', 'the owner is listed as a commissioner', "\n    .filter(c => !owners.includes(h.canonical(String(c.email || ''))));", ";",
    ['owner: the owner is never in the commissioner list, even with an old record']],
  ['L66', 'the owner is spotted only when the dots match', ".filter(c => !owners.includes(h.canonical(String(c.email || ''))));", ".filter(c => !owners.includes(String(c.email || '')));",
    ['owner: the owner is never in the commissioner list, even with an old record']],
  ['L67', 'join: nobody is told and nothing is recorded', "try { await noteJoin(env, pid, pool, me.uid, name, at, count + 1); }", "try { }",
    ['join notice: the league record remembers who joined (uid, name, when) and nothing else about them', 'join notice: the commissioner gets one notification per phone, once each']],
  ['L68', 'join: a notice that fails takes the join down with it', "    try { await noteJoin(env, pid, pool, me.uid, name, at, count + 1); }\n    catch (e) { console.log('join notice failed', String(e)); }", "    await noteJoin(env, pid, pool, me.uid, name, at, count + 1);",
    ['join notice: if the record of the join cannot be written the player is still in and is told so']],
  ['L69', 'join: the person joining is notified instead', "return pushToPlayer(env, pid, boss, JOINED_PUSH(", "return pushToPlayer(env, pid, uid, JOINED_PUSH(",
    ['join notice: commissioner only (not the person joining, not other players)', 'join notice: the commissioner gets one notification per phone, once each']],
  ['L70', 'join: every player in the league is notified', "const info = roster && roster[uid];", "const info = roster && { tokens: Object.values(roster).flatMap(x => (x && x.tokens) || []) };",
    ['join notice: commissioner only (not the person joining, not other players)', 'push: nobody else is notified (not the old commissioner, not other players)']],
  ['L71', 'join: the list of joins grows without end', "].slice(-JOINS_KEPT);", "];",
    ['join notice: only the last ten joins are kept on the league record']],
  ['L72', 'join: recording it replaces the whole league record', "await fsCommit(env, [{ path: `pools/${pid}`, data: { joins }, merge: true }]);", "await fsCommit(env, [{ path: `pools/${pid}`, data: { joins } }]);",
    ['join notice: writing it leaves the rest of the league record alone']],
  ['L73', 'join: whoever runs the league is told about himself', "if (!boss || boss === uid) return 0;", "if (!boss) return 0;",
    ['join notice: the person who runs the league is not notified about joining it himself']],
  ['L74', 'join: the count is one short', "name, at, count + 1); }\n    catch", "name, at, count); }\n    catch",
    ['join notice: it says "(name) joined (league)" and how many players are in']],
  ['L75', 'join: the notice goes out before the player is in', "  const mem = { name, photo, joinedAt: at, code };\n  const join", "  try { await noteJoin(env, pid, pool, me.uid, name, at, count + 1); } catch (e) {}\n  const mem = { name, photo, joinedAt: at, code };\n  const join",
    ['join notice: it is sent after the player is in, never before']],
  ['L76', 'join: more than the name is kept about a joiner', "const joins = [...before, { uid, name, at }]", "const joins = [...before, { uid, name, at, code: pool.joinCode }]",
    ['join notice: the league record remembers who joined (uid, name, when) and nothing else about them']],
  ['L78', 'emails: /me tells people their own address', "return { uid: me.uid, owner: me.owner, commissioner,", "return { uid: me.uid, email: me.email, owner: me.owner, commissioner,",
    ['emails: a commissioner is never sent an email address, not even their own', 'emails: a player is never sent an email address']],
  ['L79', 'emails: a join writes the address into the membership', "  const mem = { name, photo, joinedAt: at, code };", "  const mem = { name, photo, joinedAt: at, code, email: me.email };",
    ['emails: the league record, the memberships and the join list hold no email address']],
  ['L80', 'emails: any commissioner may read the commissioner list', "    if (!me.owner) return J({ error: 'forbidden' }, 403);\n    if (req.method === 'GET')", "    if (req.method === 'GET')",
    ['emails: a commissioner is never sent an email address, not even their own']],
  ['L77', 'join: a different wording', "title: `${who} joined ${league || 'your league'}`", "title: `${who} is in ${league || 'your league'}`",
    ['join notice: it says "(name) joined (league)" and how many players are in']],
  /* v1.49.1, the hand over push. An id starting with P breaks worker/push.js. */
  ['L50', 'push: nobody is told', "try { pushed = await tellNewRunner(env, pid, String(pool.name || ''), toUid); }", "try { pushed = 0; }",
    ["push: a hand over sends one notification to each of the new person's phones, once each", 'push: it says "You now run (league)" and where the tools are']],
  ['L51', 'push: sent before the league has changed hands', "  try {\n    await fsCommit(env, [{ path: `pools/${pid}`, merge: true, ifTime: pool._ut,", "  if (toUid !== me.uid) await tellNewRunner(env, pid, String(pool.name || ''), toUid);\n  try {\n    await fsCommit(env, [{ path: `pools/${pid}`, merge: true, ifTime: pool._ut,",
    ['push: it is sent after the league has changed hands, never before']],
  ['L52', 'push: a failed send fails the hand over', "    try { pushed = await tellNewRunner(env, pid, String(pool.name || ''), toUid); }\n    catch (e) { console.log('hand over push failed', String(e)); }", "    pushed = await tellNewRunner(env, pid, String(pool.name || ''), toUid); if (!pushed) throw new Error('not told');",
    ['push: a new person with alerts off gets none, and the hand over still works', 'push: when the notification cannot be sent the hand over still goes through and says 200']],
  ['L53', 'push: the old commissioner is told instead', "const info = roster && roster[uid];", "const info = roster && roster[Object.keys(roster).filter(k => k !== '_id')[0]];",
    ['push: nobody else is notified (not the old commissioner, not other players)']],
  ['L54', 'push: the owner is notified about his own tap', "  if (toUid !== me.uid) {\n    try { pushed", "  if (true) {\n    try { pushed",
    ['push: the owner taking a league himself ("You, for now") is not notified about his own tap']],
  ['L55', 'push: the same phone is sent it twice', "? [...new Set(info.tokens.filter(t => typeof t === 'string' && t))].slice(0, 10) : [];", "? info.tokens.filter(t => typeof t === 'string' && t).slice(0, 10) : [];",
    ["push: a hand over sends one notification to each of the new person's phones, once each"]],
  ['L56', 'push: no limit on phones, and anything is sent', "? [...new Set(info.tokens.filter(t => typeof t === 'string' && t))].slice(0, 10) : [];", "? [...new Set(info.tokens)] : [];",
    ['push: at most ten phones, and nothing that is not a registration is sent']],
  ['L57', 'push: the messaging scope is not asked for', "const SCOPES = 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging';", "const SCOPES = 'https://www.googleapis.com/auth/datastore';",
    ["push: a hand over sends one notification to each of the new person's phones, once each", 'push: the desk asked Google for the messaging scope as well as the database']],
  ['L58', 'push: different words', "body: 'Your league tools are in the League tab.' });", "body: 'Your commissioner tab is in Settings.' });",
    ['push: it says "You now run (league)" and where the tools are']],
  ['L59', 'push: an unsent push is counted as sent', "return res.filter(x => x === 'ok').length;", "return res.length;",
    ['push: when the notification cannot be sent the hand over still goes through and says 200', 'push: a dead phone registration does not stop the others or the hand over']],
  ['P1', 'push.js: the link is relative, which FCM refuses', "fcm_options: { link: origin + '/index.html' },", "fcm_options: { link: '/index.html' },",
    ["push: a hand over sends one notification to each of the new person's phones, once each", 'push: it opens this copy of the app, by a full address']],
  ['P2', 'push.js: a header is sent as a number, which FCM refuses', "TTL: String(opts.ttl ?? 3600) },", "TTL: opts.ttl ?? 3600 },",
    ["push: a hand over sends one notification to each of the new person's phones, once each"]],
  ['P4', 'push.js: sent to another project', "`https://fcm.googleapis.com/v1/projects/${env.GCP_PROJECT}/messages:send`", "`https://fcm.googleapis.com/v1/projects/some-other-project/messages:send`",
    ["push: a hand over sends one notification to each of the new person's phones, once each"]],
  ['L42', '2d: anybody signed in may list players and hand over', "const mayRun = (me, pool) => me.owner || !!(pool && pool.ownerUid && pool.ownerUid === me.uid);", "const mayRun = (me, pool) => true;",
    ["a player cannot list a league's players, in their own league or any other", 'a player cannot hand a league over, to themselves or anyone',
     "2d: a commissioner cannot list the players of somebody else's league", "2d: a commissioner cannot hand over somebody else's league, to its player or to themselves",
     '2d: after handing over they no longer run it (cannot list or hand it again)']],
  ['L43', '2d: only the owner may, as before', "const mayRun = (me, pool) => me.owner || !!(pool && pool.ownerUid && pool.ownerUid === me.uid);", "const mayRun = (me, pool) => me.owner;",
    ['2d: the person who runs a league can list its players, without themselves', '2d: a commissioner hands their own league to one of its players', '2d: the new person can list the players and hand it on in turn']],
  ['L44', '2d: any commissioner or player of a league may run it', "const mayRun = (me, pool) => me.owner || !!(pool && pool.ownerUid && pool.ownerUid === me.uid);", "const mayRun = (me, pool) => me.owner || !!pool;",
    ["a player cannot list a league's players, in their own league or any other", "2d: a commissioner cannot list the players of somebody else's league"]],
  ['L45', '2d: a missing league answers 404 to anyone, so ids can be probed', "  if (!mayRun(me, pool)) return J({ error: 'forbidden' }, 403);\n  if (!pool) return J({ error: 'no_such_league' }, 404);\n  if (pool.public === true)", "  if (!pool) return J({ error: 'no_such_league' }, 404);\n  if (!mayRun(me, pool)) return J({ error: 'forbidden' }, 403);\n  if (pool.public === true)",
    ['2d: a league that does not exist reads the same as one that is not yours (forbidden), so ids cannot be probed']],
  ['L46', '2d: the hand over does not record who did it', ", handedAt: new Date(), handedBy: me.uid } }]);", ", handedAt: new Date() } }]);",
    ['2d: the league records who pressed the button', '2d: the new person can list the players and hand it on in turn', '2d: the owner still hands over any league, is not rate limited, and is recorded as who did it']],
  ['L47', '2d: hand overs are not rate limited', "  if (!me.owner && !(await h.rateOk(env.PINS_LIMITER, `hand:${me.uid}`))) return J({ error: 'too_many' }, 429);\n", "",
    ['2d: hand overs by a commissioner are rate limited']],
  ['L48', '2d: the owner is rate limited too', "if (!me.owner && !(await h.rateOk(env.PINS_LIMITER, `hand:${me.uid}`)))", "if (!(await h.rateOk(env.PINS_LIMITER, `hand:${me.uid}`)))",
    ['2d: the owner still hands over any league, is not rate limited, and is recorded as who did it']],
  ['L49', '2d: /me lists leagues for commissioners only', "  {\n    const pools = await myLeagues(env, me.uid);", "  if (commissioner) {\n    const pools = await myLeagues(env, me.uid);",
    ['2d: /me tells the new person they run that league, though they are not a commissioner']],
  ['L99', 'progress: a stale entry outranks the real picks', "    for (const m of members) has[m._id] = real[m._id] || new Set();", "    for (const m of members) if (!has[m._id]) has[m._id] = real[m._id] || new Set();",
    ['progress: once the real picks are read they decide for everyone, not a stale entry']],
  ['L98', 'progress: any text is taken as a league id', "  if (!POOL_ID.test(pid)) { return J({ error: me.owner ? 'bad_request' : 'forbidden' }, me.owner ? 400 : 403); }", "",
    ['progress: a league id of the wrong shape is refused']],
  ['L90', 'progress: anyone may see it', "  if (!mayRun(me, pool)) return J({ error: 'forbidden' }, 403);\n  if (!pool) return J({ error: 'no_such_league' }, 404);\n  if (!WEEK", "  if (!pool) return J({ error: 'no_such_league' }, 404);\n  if (!WEEK",
    ['progress: a player in the league cannot see it', "progress: another league's commissioner cannot see it"]],
  ['L91', 'progress: any week', "  if (!WEEK.test(wkS)) return J({ error: 'bad_request' }, 400);", "",
    ['progress: a week that is not a week answers 400']],
  ['L92', 'progress: other weeks\' ids counted', "has[m._id] = new Set(v.split(',').filter(id => week.has(id)));", "has[m._id] = new Set(v.split(','));",
    ["progress: ids that are not this week's games are ignored"]],
  ['L93', 'progress: no fallback for an old app', "    } else needPicks = true;", "    } else has[m._id] = new Set();",
    ['progress: no entry falls back to the real picks, a cleared pick not counted']],
  ['L94', 'progress: cleared picks counted', "      if (p.winner == null) continue;          // a cleared pick is not a pick", "",
    ['progress: no entry falls back to the real picks, a cleared pick not counted']],
  ['L95', 'progress: always reads every pick', "  let needPicks = false;", "  let needPicks = true;",
    ['progress: when every player has an entry, no pick is read']],
  ['L96', 'progress: locked games counted as open', "  const open = new Set(games.filter(g => kick(g) > now).map(g => g._id));", "  const open = new Set(games.map(g => g._id));",
    ['progress: the week, its game count and how many are still open', 'progress: an empty entry is zero picked']],
  ['L97', 'progress: picks leak into the answer', "return { uid: m._id, name: String(m.name || 'Player'), picked: mine.size, openLeft, tb: tbIn.has(m._id) };", "return { uid: m._id, name: String(m.name || 'Player'), picked: mine.size, openLeft, tb: tbIn.has(m._id), games: [...mine] };",
    ['progress: each row is exactly uid, name, picked, openLeft, tb']],
  ['L100', 'progress: every tiebreaker counted, any week', "fsQuery(env, `/pools/${pid}`, 'tiebreaks', [['wk', wk]]),", "fsQuery(env, `/pools/${pid}`, 'tiebreaks'),",
    ['progress: who has a tiebreaker in, never what it is']],
  ['L102', 'progress: a broken kickoff closes the tiebreaker', "  const kicks = games.map(kick).filter(Number.isFinite);", "  const kicks = games.map(kick);",
    ['progress: a game with a broken kickoff does not close the tiebreaker']],
  ['L103', 'progress: the tiebreaker never closes', "  const tbOpen = lastKick > now;", "  const tbOpen = true;",
    ['progress: once the last game has kicked off the tiebreaker is closed and nothing is open']],
  ['L101', 'progress: the tiebreaker total leaks', "picked: mine.size, openLeft, tb: tbIn.has(m._id) };", "picked: mine.size, openLeft, tb: tbIn.has(m._id) ? (tbs.find(t => t.uid === m._id) || {}).total : false };",
    ['progress: who has a tiebreaker in, never what it is']],
  ['L1', 'the owner check is gone', "if (!me.owner) return J({ error: 'forbidden' }, 403);", "",
    ['a non-owner cannot list commissioners', 'a non-owner cannot make a commissioner (not even themselves)', 'a non-owner cannot remove a commissioner',
     ]],
  ['L2', 'everybody is the owner', "owner: ownerList(env, h).includes(h.canonical(s.email)) };", "owner: true };",
    ['anybody else is not the owner', 'with no owner secret set, NOBODY is the owner']],
  ['L3', 'an unset owner secret matches', "const ownerList = (env, h) => String(env.OWNER_EMAILS || '')", "const ownerList = (env, h) => String(env.OWNER_EMAILS || 'lee@yahoo.com')",
    ['with no owner secret set, NOBODY is the owner', 'with no owner secret set, the owner screen is closed']],
  ['L4', 'no session needed', "if (!me) return J({ error: 'no_session' }, 401);", "",
    ['signed out: GET /me answers 401', 'a made-up cookie answers 401']],
  ['L5', 'only commissioners may start a league', "async function createLeague(env, me, body, h, J) {", "async function createLeague(env, me, body, h, J) {\n  if (!me.owner && !(await isCommissioner(env, me.uid))) return J({ error: 'forbidden' }, 403);",
    ['v1.78.0 anyone signed in can start a league, not only a commissioner', 'a removed commissioner can still start a league, like anyone']],
  ['L6', 'no limit on leagues', "if (mine.length >= LEAGUES_PER_COMMISSIONER) {", "if (mine.length >= 99) {",
    ['a fourth league is refused: three per person']],
  ['L7', 'duplicate league names', "if (mine.some(p => String(p.name || '').toLowerCase() === name.toLowerCase())) {", "if (false) {",
    ['the same name twice (any capitals) is refused']],
  ['L8', 'the removed list is ignored', "if (removed && removed[me.uid]) return J({ error: 'removed' }, 403);", "",
    ['a removed player cannot rejoin with the same code']],
  ['L9', 'no player limit', "if (count >= cap) return J({ error: 'league_full', max: cap }, 409);", "if (count >= cap + 1000) return J({ error: 'league_full', max: cap }, 409);",
    ['a full league refuses the next player']],
  ['L11', 'a reset code still works', "  let pool = await fsGet(env, `pools/${pid}`);\n  if (!pool || pool.joinCode !== code) return J({ error: 'no_such_code' }, 404);", "  let pool = await fsGet(env, `pools/${pid}`);\n  if (!pool) return J({ error: 'no_such_code' }, 404);",
    ['a code the league no longer uses (it was reset) answers 404']],
  ['L12', 'an outage reads as "not there"', "if (!r.ok) throw new Error(`get ${path}: ${r.status}`);", "if (!r.ok) return null;",
    ['a database outage answers 500, never "no such code"']],
  ['L13', 'joining is not rate limited', "if (!(await h.rateOk(env.PINS_LIMITER, `join:${me.uid}`))) return J({ error: 'too_many' }, 429);", "",
    ['guessing codes is rate limited per person']],
  ['L14', 'creating is not rate limited', "if (!(await h.rateOk(env.PINS_LIMITER, `mk:${me.uid}`))) return J({ error: 'too_many' }, 429);", "",
    ['league creation is rate limited per person']],
  ['L15', 'short words match anywhere', "  const bad = w => !NAME_OK.includes(w) && (ANYWHERE.some(x => soft(w).includes(x)) || WORD.includes(w));", "  const bad = w => !NAME_OK.includes(w) && (ANYWHERE.some(x => soft(w).includes(x)) || WORD.some(x => w.includes(x)));",
    ['filter: "Class of 99" and "Assassins" pass (whole words only for short ones)']],
  ['L16', 'look-alike characters are not undone', "const lower = String(text || '').normalize('NFKD').replace(/\\p{M}/gu, '').toLowerCase().replace(/[013457@$!]/g, c => LEET[c]);", "const lower = String(text || '').normalize('NFKD').replace(/\\p{M}/gu, '').toLowerCase();",
    ['a league name with a disguised blocked word is refused', 'filter: dots, spaces and look-alike characters do not hide a word']],
  ['L17', 'league names are not filtered', "  if (!/^[A-Za-z0-9 ']+$/.test(name)) return null;\n  if (!cleanWords(name)) return null;", "  if (!/^[A-Za-z0-9 ']+$/.test(name)) return null;",
    ['a league name with a blocked word is refused']],
  ['L18', 'league names take any character', "if (!/^[A-Za-z0-9 ']+$/.test(name)) return null;", "",
    ['a league name with a symbol is refused', 'a league name with an emoji is refused']],
  ['L19', 'league names of any length', "if (name.length < 3 || name.length > 30) return null;", "",
    ['a league name with two characters is refused', 'a league name with 31 characters is refused']],
  ['L20', 'player names are not filtered', "  if (!nameKey(name)) return null;\n  if (!cleanWords(name)) return null;", "  if (!nameKey(name)) return null;",
    ['a blocked name is refused', 'a blocked display name is refused']],
  ['L21', 'player names of any length', "if (name.length < 1 || name.length > 40) return null;", "if (name.length < 1) return null;",
    ['a 41 character name is refused']],
  ['L22', 'a commissioner is filed under a different uid than sign-in gives', "'u_' + (await h.sha(email)).slice(0, 24);", "'u_' + (await h.sha(email)).slice(0, 23) + '0';",
    ['the record is filed under the SAME uid that address gets when it signs in']],
  ['L23', 'the typed address is used as it stands', "const email = h.canonical(typed);", "const email = typed;",
    ['the record is filed under the SAME uid that address gets when it signs in']],
  ['L24', 'the owner is not automatically a member of a new league', "      { path: `pools/${id}/members/${me.uid}`, mustNotExist: true,\n        data: { name: displayName, photo, joinedAt: now, code } },\n", "",
    ['the commissioner is a member of their own league from the first moment']],
  ['L25', 'the league forgets its player limit', "ownerUid: me.uid, maxPlayers: MAX_PLAYERS,", "ownerUid: me.uid,",
    ['the pool records its season, owner, code and 40 player limit']],
  ['L26', 'making a commissioner twice overwrites the record', "{ path: `commissioners/${uid}`, mustNotExist: true,", "{ path: `commissioners/${uid}`,",
    ['making the same person twice says "already" and rewrites nothing']],
  ['L27', 'remove accepts any path as a uid', "if (!/^u_[0-9a-f]{24}$/.test(uid)) return J({ error: 'bad_request' }, 400);", "",
    ['remove refuses a uid of the wrong shape']],
  ['L28', 'wrong methods are accepted', "if (!METHOD.split(',').includes(req.method)) return h.json({ error: 'method_not_allowed' }, 405, { ...cors, Allow: METHOD });", "",
    ['GET on a POST-only address answers 405', 'POST to /me answers 405']],
  ['L30', 'the limit is 100 again', "export const MAX_PLAYERS = 40;", "export const MAX_PLAYERS = 100;",
    ['/me reports the limits (3 leagues, 40 players)', 'the pool records its season, owner, code and 40 player limit']],
  ['RC10', 'a league with no number of its own drops to 40', "pool.maxPlayers : LEGACY_MAX_PLAYERS;\n    /* v1.79.0 the name is checked", "pool.maxPlayers : MAX_PLAYERS;\n    /* v1.79.0 the name is checked",
    ['a league with no limit of its own keeps the old 60 (41st in, 61st refused)']],
  ['L31', 'a commissioner can be removed while running a league', "if (still.length) {", "if (false) {",
    ['a commissioner who runs a league cannot be removed', 'the refusal names the league that needs somebody', 'with two leagues, removal waits until BOTH are handed over']],
  ['L32', 'a league can be handed to anybody', "if (!holdIt && !(await fsGet(env, `pools/${pid}/members/${toUid}`))) {", "if (false) {",
    ['a league cannot be handed to someone who is not in it', '2d: a commissioner can only hand their league to a player in it (not a stranger, not the owner)']],
  ['L33', 'a hand over replaces the whole league record', "{ path: `pools/${pid}`, merge: true, ifTime: pool._ut,", "{ path: `pools/${pid}`, ifTime: pool._ut,",
    ['the league keeps its name, code, season and limit']],
  ['L34', 'the current commissioner is offered as their own replacement', ".filter(m => m._id !== pool.ownerUid)", "",
    ['players: whoever runs the league now is not offered as their own replacement']],
  ['L35', 'the players list hands out the whole member record', ".map(m => ({ uid: m._id, name: String(m.name || 'Player') }))", ".map(m => ({ uid: m._id, ...m }))",
    ['players: the list carries a uid and a name, nothing else']],
  ['L36', 'the owner must play in a league to hold it', "const holdIt = me.owner && toUid === me.uid;", "const holdIt = false;",
    ['the owner can take a league himself without playing in it']],
  ['L37', 'a repeat hand over is written again', "  if (pool.ownerUid === toUid) return J({ ok: true, pool: pid, toUid, already: true });\n", "",
    ['handing to the same person twice says "already" and changes nothing']],
  ['L38', '/me says I play in every league I run', "member: few ? !!(await fsGet(env, `pools/${p._id}/members/${me.uid}`)) : null", "member: true",
    ['/me says the owner does not play in a league he holds, and does play in one he started']],
  ['L39', 'players: any text is taken as a league id', "  if (!POOL_ID.test(pid)) return J({ error: me.owner ? 'bad_request' : 'forbidden' }, me.owner ? 400 : 403);\n", "",
    ['players: a league id of the wrong shape answers 400']],
  ['L40', 'hand over forgets who ran it before', "prevOwnerUid: pool.ownerUid || null, ", "",
    ['the league records who ran it before, and when', 'a league the owner holds can be handed on to a player later']],
  ['L41', 'the owner list drops the league names', "leagueList: mine.map(p => ({ id: p._id, name: p.name || '',", "leagueList: [].map(p => ({ id: p._id, name: p.name || '',",
    ['the owner list names each league a commissioner runs, with its players']],
  ['L29', 'a missing project is not noticed', "if (!env.GCP_PROJECT) return J({ error: 'not_configured' }, 500);", "",
    ['with no project configured it answers 500 and reads nothing']],
  /* v1.85.0 remove a player, with undo */
  /* RM1 (anyone may remove, at the first read) was retired in v1.85.0: the
     same check now runs again on the read each write is guarded by (RM13,
     RM18), so taking out the first one alone changes nothing. */
  ['RM2', 'remove: yourself', "  if (uid === me.uid) return J({ error: 'is_you' }, 409);\n", "",
    ['remove: you cannot remove yourself']],
  ['RM3', 'remove: no private note', "    return [had ? { path: rmAt", "    return []; [had ? { path: rmAt",
    ['remove: a private note keeps what Undo needs (name, joined, code, picture, seat, who and when)', 'remove: the join code no longer lets them back in']],
  ['RM4', 'undo: no 30 days', "    if (Date.now() - +new Date(e.at || 0) > UNDO_DAYS * 864e5) return J({ error: 'too_late' }, 410);\n", "",
    ['undo: after 30 days it answers too_late, nothing written']],
  ['RM5', 'undo: a taken name let through', "    if (await nameTaken(env, pid, name, uid, rows)) return J({ error: 'player_name_taken', taken: name }, 409);\n", "",
    ['undo: a name taken in the meantime is refused, nothing written']],
  ['RM6', 'undo: past the cap', "    if (rows.length >= cap) return J({ error: 'league_full', max: cap }, 409);\n    const name = String(e.name || 'Player').slice(0, 40);", "    const name = String(e.name || 'Player').slice(0, 40);",
    ['undo: a league that filled up in the meantime is refused']],
  ['RM7', 'undo: still a former player', "mask: [`former.${uid}`, ...Object.keys(seatsPatch)", "mask: [...Object.keys(seatsPatch)",
    ['undo: no longer a former player, and off the removed list']],
  ['RM8', 'removed: anyone may list', "  if (!me.owner && pool.ownerUid !== me.uid) return J({ error: 'forbidden' }, 403);\n  const now = Date.now();", "  const now = Date.now();",
    ['removed: a player does not']],
  ['RM9', 'let back in: not handled', "    if (allow) { await fsCommit(env, [{ path: rmAt, merge: true, mask: [uid], data: {} }]); return J({ ok: true, pool: pid, uid, allowed: true }); }\n", "",
    ['let back in: clears the block, and does not put them back itself']],
  ['RM10', 'undo: the roster copy missed', "    if (roster && roster.members) w.push({ path: `pools/${pid}/snapshots/roster`, merge: true, mask: [`members.${uid}`], data: { members: { [uid]: back } }, inc: { count: 1 } });\n", "",
    ['undo: back on the roster copy, counted again']],
  ['RM11', 'undo: no second try', "    pool = await fsGet(env, `pools/${pid}`); if (!pool) return J({ error: 'not_found' }, 404);\n  }\n  return J({ error: 'try_again' }, 409);", "    return J({ error: 'try_again' }, 409);\n  }\n  return J({ error: 'try_again' }, 409);",
    ['undo: a league changed in between is read again and the undo still lands']],
  ['RM12', 'remove: no rate limit', "  if (!(await h.rateOk(env.PINS_LIMITER, `${kind}:${me.uid}`))) return { out: J({ error: 'too_many' }, 429) };\n", "",
    ['remove: rate limited per person', 'undo: rate limited per person']],
  ['RM13', 'remove: the owner checked only on the first read', "    if (!me.owner && p.ownerUid !== me.uid) throw Object.assign(new Error('not theirs'), { code: 'forbidden' });\n", "",
    ['undo+: a league handed over between the check and the write refuses the remove']],
  ['RM18', 'undo: the owner not checked again after a retry', "    if (!me.owner && pool.ownerUid !== me.uid) return J({ error: 'forbidden' }, 403);   // checked again on every read\n", "",
    ['undo+: a league handed over while an undo retries refuses it']],
  ['RM14', 'undo: the old seat back even when taken', "!taken.has(e.seat) ? e.seat : nextSeat(rows, map)", "true ? e.seat : nextSeat(rows, map)",
    ['undo+: back with the next free seat, never sharing one']],
  ['RM15', 'undo: no seat written', "...Object.keys(seatsPatch).map(u => `seats.${u}`)], data: { seats: seatsPatch }", "], data: {}",
    ['undo+: back with the next free seat, never sharing one', 'undo+: a seat nobody took is theirs again']],
  ['RM16', 'undo: reminders not put back', "    if (pr && e.rost && typeof e.rost === 'object') w.push(", "    if (0) w.push(",
    ['undo+: their reminders and phones are back']],
  ['RM17', 'undo: the old picture', "cleanPhoto(top && typeof top.photo === 'string' ? top.photo : (typeof e.photo === 'string' ? e.photo : null))", "cleanPhoto(typeof e.photo === 'string' ? e.photo : null)",
    ['undo+: with the picture they have now, not the one they had']],
  ['LC1', 'closed: a league can still be started', "  if (leaguesClosed(env)) return J({ error: 'leagues_closed' }, 403);\n  /* v1.78.0", "  /* v1.78.0",
    ['closed: nobody can start a league', 'closed: not even the owner']],
  ['LC2', 'closed: a public seat is still given', "  if (leaguesClosed(env)) return J({ error: 'leagues_closed' }, 403);\n  const name = validPlayerName(body.name);\n  if (!name) return J({ error: 'bad_name' }, 400);\n  if (!(await h.rateOk(env.PINS_LIMITER, `pub:", "  const name = validPlayerName(body.name);\n  if (!name) return J({ error: 'bad_name' }, 400);\n  if (!(await h.rateOk(env.PINS_LIMITER, `pub:",
    ['closed: nobody is seated in a public pool']],
  ['LC3', 'closed: the setting is ignored', "['false', '0', 'no', 'off'].includes(", "['never'].includes(",
    ['closed: nobody can start a league', 'closed: nobody is seated in a public pool']],
  /* No break for "no setting means open": closing every league breaks
     every other block of this suite that starts one, so the copy crashes
     instead of failing one check. The check itself still runs each time. */
  /* v1.85.0 the commissioner's note */
  ['NF1', 'join: the name is checked before membership', "  const name = validPlayerName(body.name);\n  /* Codes are guessable", "  const name = validPlayerName(body.name);\n  if (!name) return J({ error: 'bad_name' }, 400);\n  /* Codes are guessable",
    ['a player already in is let back in even if the name sent is refused or missing, and keeps their name']],
  ['NF2', 'join: a new player with a refused name gets in', "     name they have, whatever this phone sent with the code. */\n  if (!name) return J({ error: 'bad_name' }, 400);\n", "     name they have, whatever this phone sent with the code. */\n",
    ['a blocked name is refused']],
  ['NF3', 'names squeezed together again', "  if (toks.some(bad) || parts.some(bad)) return false;\n  for (let i = 0; i < toks.length; i++) {\n    if (toks[i].length > 2) continue;", "  if (bad(toks.join('')) || toks.some(bad) || parts.some(bad)) return false;\n  for (let i = 0; i < toks.length; i++) {\n    if (toks[i].length > 2) continue;",
    ['filter: ordinary first and last names pass, even where a listed word forms across the space']],
  ['NF4', 'short pieces not read together', "    if (j - i >= 2 && bad(toks.slice(i, j).join(''))) return false;\n    if (j < toks.length && WORST", "    if (j < toks.length && WORST",
    ['filter: dots, spaces and look-alike characters do not hide a word']],
  ['RX1', 'delete leaves the removed note whole', "      w.push({ path: `${P}/private/removed`, merge: true, mask: [uid], data: { [uid]: { at: rmv[uid].at || new Date(), gone: true } } });", "      void 0;",
    ['removed then deleted: their name, picture and phones kept for Undo are gone too (only a bare mark stays)']],
  ['RX2', 'Undo brings back a deleted account', "    if (gone) return J({ error: 'not_removed' }, 404);       // a deleted account never comes back from Undo\n", "",
    ['removed then deleted: Undo never brings a deleted account back']],
  ['RX3', 'delete wipes the mark, so the code lets them back in', "data: { [uid]: { at: rmv[uid].at || new Date(), gone: true } } });", "data: {} });",
    ['removed then deleted: signing up again with the same address does not get them back in with the code']],
  ['RX4', 'a rejoin stays a former player', "...(wasFormer ? [`former.${me.uid}`] : [])", "",
    ['a player who left and joined again is no longer listed as a former player']],
  ['NF5', 'split words not read together', "    if (b.length <= 3 && ANYWHERE.some(x => x.length > a.length && j.startsWith(x))) return false;\n", "",
    ['filter: a word split in two, or with an accent, is refused']],
  ['NF6', 'real names with shita refused', "  const soft = w => w.replace(/shita(?!ss)/g, '-----');     // Yamashita, Kinoshita, Shitara\n  const bad = w => !NAME_OK", "  const soft = w => w;\n  const bad = w => !NAME_OK",
    ['filter: Japanese surnames and other real names that hold a listed word pass']],
  ['NF7', 'accents hide a word', ".normalize('NFKD').replace(/\\p{M}/gu, '').toLowerCase().replace(/[013457@$!]/g, c => LEET[c]);\n  const raw", ".toLowerCase().replace(/[013457@$!]/g, c => LEET[c]);\n  const raw",
    ['filter: a word split in two, or with an accent, is refused']],
  ['NF9', 'a short run before a long piece not read', "    if (j < toks.length && WORST.some(x => soft(toks.slice(i, j + 1).join('')).startsWith(x))) return false;\n", "",
    ['filter: the worst words split after their first letter or two are refused (audit finding 2)']],
  ['NF10', 'the worst-word rule over every listed word', "    if (j < toks.length && WORST.some(x => soft(toks.slice(i, j + 1).join('')).startsWith(x))) return false;", "    if (j < toks.length && ANYWHERE.some(x => soft(toks.slice(i, j + 1).join('')).startsWith(x))) return false;",
    ['filter: and initials before ordinary surnames still pass']],
  ['NF11', 'an invisible name is allowed', "  if (!nameKey(name)) return null;\n  if (!cleanWords(name)) return null;", "  if (!cleanWords(name)) return null;",
    ['name: an invisible name, or one with no letter or number, is refused; hidden characters are dropped']],
  ['NT13', 'notes: split words not read together', "    if (a.length <= 2 && NOTE_WORST.some(x => j.startsWith(x))) return false;\n", "",
    ['notice: a word split after its first letters is still caught']],
  ['LC5', 'only the exact word false closes', "['false', '0', 'no', 'off'].includes(String(env.LEAGUES_OPEN || '').trim().toLowerCase())", "String(env.LEAGUES_OPEN || '') === 'false'",
    ['closed: "0", " False " and "off" mean closed too (audit finding 5)']],
  ['NT10', 'notice: checked like a name, squeezed together', "  if (text && !cleanSentence(text)) return", "  if (text && !cleanWords(text)) return",
    ['notice: everyday sentences are fine, even with a listed word hiding across two words']],
  ['NT11', 'notice: single letters not joined', "    if (j - i >= 3 && bad(toks.slice(i, j).join(''))) return false;\n", "",
    ['notice: disguised words are still caught']],
  ['NT12', 'notice: inner symbols not undone', ".replace(/[013457@$!]/g, c => LEET[c]).replace(/[^a-z]/g, ''))", ".replace(/[^a-z]/g, ''))",
    ['notice: disguised words are still caught']],
  ['NT1', 'notice: anyone may post', "  if (!me.owner && pool.ownerUid !== me.uid) return J({ error: 'forbidden' }, 403);\n  const at = new Date();", "  const at = new Date();",
    ['notice: a player who does not run it is refused']],
  ['NT2', 'notice: no length cap', "  if ([...t].length > NOTICE_MAX) return null;\n", "",
    ['notice: 141 is refused as too long, nothing changes']],
  ['NT3', 'notice: counts UTF-16 units', "if ([...t].length > NOTICE_MAX)", "if (t.length > NOTICE_MAX)",
    ['notice: 140 emoji count as 140, not 280']],
  ['NT4', 'notice: no word list', "  if (text && !cleanSentence(text)) return J({ error: 'bad_words' }, 400);\n", "",
    ['notice: the same word list as names: refused, nothing changes']],
  ['NT5', 'notice: hidden characters kept', "  const t = raw.replace(/[\\u0000-\\u001F\\u007F\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069\\uFEFF]/g, ' ')", "  const t = raw.replace(/[\\u0000-\\u001F\\u007F]/g, ' ')",
    ['notice: hidden direction and control characters are dropped']],
  ['NT6', 'notice: empty does not take it down', "data: text ? { notice: { text, at, by: me.uid } } : {}, ifTime", "data: { notice: { text, at, by: me.uid } }, ifTime",
    ['notice: an empty note takes it down']],
  ['NT7', 'notice: no check the league is unchanged', "data: text ? { notice: { text, at, by: me.uid } } : {}, ifTime: pool._ut || undefined }", "data: text ? { notice: { text, at, by: me.uid } } : {} }",
    ['notice: a league changed in between answers try again and writes nothing']],
  ['NT8', 'notice: no rate limit', "  if (!(await h.rateOk(env.PINS_LIMITER, `nt:${me.uid}`))) return J({ error: 'too_many' }, 429);\n", "",
    ['notice: rate limited per person']],
  ['NT9', 'notice: writes past its own field', "merge: true, mask: ['notice'],", "merge: true, mask: ['notice', 'maxPlayers'],",
    ['notice: nothing else on the league record changes']],
];

/* The Worker logs every unexpected error with console.error, which is
   right in production and is noise here: an outage is one of the things
   being tested, and several breaks make it throw on purpose. */
console.error = () => {};

/* ---------- run ---------- */
let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  console.log('1. The league desk as it is');
  const base = await suite(await load(LEAGUE_SRC));
  for (const [name, good] of Object.entries(base.out)) say(good, name, String(base.notes[name] ?? ''));

  if (!process.env.NOMUT) {
    console.log('\n2. Each line broken on purpose: the named checks must go red');
    const proven = new Set();
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      /* v1.73.0 ids starting "DA" break worker/auth.js (the delete code). */
      const inPush = id[0] === 'P', inAuth = id.startsWith('DA'), SRC0 = inAuth ? AUTH_SRC : inPush ? PUSH_SRC : LEAGUE_SRC;
      const hits = SRC0.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      let res;
      try { res = (await suite(inAuth ? await load(LEAGUE_SRC, PUSH_SRC, AUTH_SRC.replace(find, replace)) : inPush ? await load(LEAGUE_SRC, PUSH_SRC.replace(find, replace)) : await load(LEAGUE_SRC.replace(find, replace)))).out; }
      catch (e) { res = null; var crash = String(e && e.message || e).split('\n')[0]; }
      /* A break that makes the Worker throw outright is caught too, but
         say so: the named checks did not get the chance to speak. */
      if (!res) { say(false, `${id} ${what}`, 'the broken copy crashed the whole suite instead of failing its checks: ' + crash); continue; }
      const unknown = expect.filter(x => !(x in res));
      const missed = expect.filter(x => res[x] !== false);
      expect.forEach(x => proven.add(x));
      say(!missed.length && !unknown.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`,
        unknown.length ? 'no such check: ' + unknown.join(' | ') : 'NOT caught by: ' + missed.join(' | '));
    }
    const un = Object.keys(base.out).filter(k => !proven.has(k));
    console.log(`\nChecks no break above names (${un.length} of ${Object.keys(base.out).length}). They state what works, and nothing here has shown they can fail.`);
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
