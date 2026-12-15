/* ============================================================
   THE LEAGUE DESK (v1.48.0)

   Every action that needs trust goes through here, on the same Worker
   and the same sign-in cookie as worker/auth.js:

     GET  /api/league/me                    who am I: owner, commissioner, my leagues
     GET  /api/league/commissioners         owner only: everyone who may start a league
     POST /api/league/commissioners         owner only: { email }  make a commissioner
     POST /api/league/commissioners/remove  owner only: { uid }  refused while they run a league
     GET  /api/league/players?pool=ID       owner only: one league's players, for "Who takes over?"
     GET  /api/league/progress?pool=ID&week=N  owner or whoever runs it: who has picked, counts only
     POST /api/league/handover              owner only: { pool, toUid }  a new person runs that league
     POST /api/league/nudge                 owner or whoever runs it: { pool, week }  remind the unfinished
     POST /api/league/nudge/test            owner or whoever runs it: { pool, week }  the same message, to them only
     GET  /api/league/note?pool=ID          anyone signed in: the commissioner note waiting for ME, if any
     GET  /api/league/health                owner only: what the stale-score check last found
     POST /api/league/create                commissioner or owner: { name, displayName }
     POST /api/league/join                  anyone signed in: { code, name }
     GET  /api/league/mine?current=ID       anyone signed in: the leagues I PLAY in (v1.59.0)

   WHY A DESK AND NOT RULES
   firestore.rules cannot count members, cannot keep a removed player
   out, and cannot hand out a join code. Lee's decisions need all three
   (60 players a league, "remove a player", three leagues a
   commissioner), so those checks live here, in code that holds the
   admin key, and the rules refuse a phone that tries to do it directly.

   WHO IS THE OWNER
   The secret OWNER_EMAILS (comma separated). It is typed into a prompt
   with `wrangler secret put`, so no address appears in this file, in the
   repo, or in a chat. Unset means nobody is the owner, never everybody.

   WHAT IT WRITES (all with the admin key, all refused to phones by rules)
     commissioners/{uid}            { email, addedAt, addedBy }
     pools/{id}                     { name, season, joinCode, ownerUid, maxPlayers, createdAt, via }
     joinCodes/{code}               { poolId }
     pools/{id}/members/{uid}       { name, photo, joinedAt, code }   same shape the app wrote
     pools/{id}/private/roster      {}
     pools/{id}                     ownerUid, prevOwnerUid, handedAt   (hand over: those three fields only)
     pools/{id}                     joins   (a join: the last ten who joined, { uid, name, at })
   and it READS pools/{id}/private/removed, a map of uid -> when, which
   the commissioner tab's Remove will write in a later slice.

   BINDINGS (wrangler.toml), on top of auth.js's:
     var     GCP_PROJECT    the Firebase project id of THIS copy
     var     SEASON         "2026"
     secret  OWNER_EMAILS   see above
   ============================================================ */

import { sendPush } from './push.js';

export const LEAGUES_PER_COMMISSIONER = 3;
/* 40 (Lee, Dec 3 2026: "I don't think we go higher than 40 in a league",
   past that the Grid and Standings get messy and the bottom half stops
   playing). Was 60. A league carries its own maxPlayers, so a league made
   before this keeps its number; a later "expand this league" setting only
   has to raise that one number on that one pool. */
export const MAX_PLAYERS = 40;
export const LEGACY_MAX_PLAYERS = 60;   // a league without its own number
/* v1.77.0 RACES (Lee, Dec 3 2026). Besides the full season, a league can
   rank the same points over fewer weeks: the two half-seasons (weeks 1-9
   and 10-18, always on in a public pool, a switch for the commissioner
   of a private one) and up to MAX_CUSTOM_RACES custom ranges the
   commissioner adds. Display only: nothing here touches scoring. */
export const MAX_CUSTOM_RACES = 3;
export const SEASON_WEEKS = 18;
// No I, O, 0 or 1: those get misread when a code is read aloud.
const CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/* ---------- the word filter ----------
   A starter list, on purpose short. It runs on league names and on the
   names people join with. Two kinds of entry, because of the classic
   mistake: matching "ass" anywhere refuses "Class of 99".
     ANYWHERE  refused wherever the letters appear, after undoing the
               usual disguises (f.u.c.k, sh1t, a$$).
     WORD      refused only as a whole word. */
const ANYWHERE = ['fuck', 'shit', 'cunt', 'nigg', 'faggot', 'bitch', 'whore', 'slut',
  'rapist', 'nazi', 'hitler', 'porn', 'pussy', 'penis', 'vagina', 'retard', 'twat', 'wank',
  'asshole', 'dickhead', 'jackoff', 'blowjob', 'handjob', 'kike', 'chink', 'wetback', 'tranny'];
const WORD = ['ass', 'arse', 'cock', 'cum', 'tit', 'tits', 'fag', 'spic', 'hoe', 'rape', 'dyke', 'coon', 'kkk'];
const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };

/* v1.86.0 (Fable's review, finding 6): names are read word by word. They
   were squeezed together whole, so a listed word could form across two
   names: "Chris Luther" (s-lut), "Matt Watson" (t-wat), "Curtis Hite"
   (s-hit). Disguises are still undone inside a word (f.u.c.k, sh1t, a$$),
   and pieces of one or two letters are read together, so "F U C K" and
   "Sh it" are still refused. A few real names that hold a listed word are
   let through. index.html's copy (firebase-init.js nameIsClean) matches. */
const NAME_OK = ['wankel', 'scunthorpe', 'penistone', 'therapist', 'nazir', 'nazim', 'slutsky', 'pornchai',
  'harshit', 'darshit', 'lakshit', 'akshit', 'rakshit', 'dikshit', 'nazia', 'nazira', 'nazish', 'nazif',
  'supaporn', 'siriporn', 'pornthip', 'somporn', 'swank'];
/* v1.86.0 (Fable's pre-switch audit, finding 2) the worst words are refused
   even split after their first letter or two ("n igg...", "hi tler"). Only
   these: the same rule over every listed word refuses "T Watson". */
const WORST = ['nigg', 'faggot', 'hitler', 'bitch', 'whore', 'pussy'];
export function cleanWords(text) {
  const lower = String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[013457@$!]/g, c => LEET[c]);
  const raw = lower.split(/\s+/).filter(Boolean);
  const toks = raw.map(t => t.replace(/[^a-z]/g, '')).filter(Boolean);
  const parts = lower.split(/[^a-z]+/).filter(Boolean);
  const soft = w => w.replace(/shita(?!ss)/g, '-----');     // Yamashita, Kinoshita, Shitara
  const bad = w => !NAME_OK.includes(w) && (ANYWHERE.some(x => soft(w).includes(x)) || WORD.includes(w));
  if (toks.some(bad) || parts.some(bad)) return false;
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].length > 2) continue;
    let j = i; while (j < toks.length && toks[j].length <= 2) j++;
    if (j - i >= 2 && bad(toks.slice(i, j).join(''))) return false;
    if (j < toks.length && WORST.some(x => soft(toks.slice(i, j + 1).join('')).startsWith(x))) return false;
    i = j;
  }
  // A word split in two ("Fuc k", "Nig ger", "Hit ler"): a word read with a
  // short one after it, refused when a listed word starts at its first letter.
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i], b = toks[i + 1], j = soft(a + b);
    if (b.length <= 3 && ANYWHERE.some(x => x.length > a.length && j.startsWith(x))) return false;
  }
  return true;
}

/* v1.85.0 (review) the same lists for a sentence, word by word. Names
   are checked squeezed together, which is right for "F U Ck" but would
   refuse "Push it to Sunday" (pu-SHIT) in a note. Here each word is
   checked on its own (inner dots and symbols undone, so f.u.c.k and sh!t
   still count), and only runs of single letters are joined. A few real
   words that contain a listed one are let through. */
const NOTE_OK = ['therapist', 'therapists', 'scunthorpe', 'shitake', 'penistone'];
const NOTE_WORST = ['nigg', 'faggot', 'hitler', 'bitch', 'whore', 'pussy', 'fuck', 'shit', 'cunt', 'twat'];
export function cleanSentence(text) {
  const toks = String(text || '').toLowerCase().split(/\s+/).filter(Boolean)
    .map(t => t.replace(/^[^a-z0-9@$]+|[^a-z0-9@$]+$/g, '').replace(/[013457@$!]/g, c => LEET[c]).replace(/[^a-z]/g, ''))
    .filter(Boolean);
  const bad = w => !NOTE_OK.includes(w) && (ANYWHERE.some(x => w.includes(x)) || WORD.includes(w));
  if (toks.some(bad)) return false;
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].length !== 1) continue;
    let j = i; while (j < toks.length && toks[j].length === 1) j++;
    if (j - i >= 3 && bad(toks.slice(i, j).join(''))) return false;
    i = j;
  }
  /* v1.86.0 (Fable's pre-switch audit, finding 9) the same split-word rules
     as names: "fu ck", "nig ger", "n igg...". */
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i], b = toks[i + 1], j = a + b;
    if (NOTE_OK.includes(j)) continue;
    // Only after a piece of one or two letters: "The pen is" must not read as one word.
    if (a.length <= 2 && NOTE_WORST.some(x => j.startsWith(x))) return false;
    if (b.length <= 3 && ['nigg', 'faggot', 'hitler'].some(x => x.length > a.length && j.startsWith(x))) return false;
  }
  return true;
}

/** 3 to 30 characters: letters, numbers, spaces and an apostrophe. */
export function validLeagueName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/\s+/g, ' ').trim();
  if (name.length < 3 || name.length > 30) return null;
  if (!/^[A-Za-z0-9 ']+$/.test(name)) return null;
  if (!cleanWords(name)) return null;
  return name;
}

/** A player's display name: 1 to 40 characters (the rules' own limit),
    no control characters, and through the same filter. */
/* v1.79.0 ONE NAME PER LEAGUE (Lee, Dec 7 2026). Two players in one league
   cannot share a name: "Chris" and "Chris" make the Grid and Standings
   unreadable, and a hand over to the wrong "Lee" is how a player became a
   commissioner by mistake. The same name in two different leagues is fine.
   Compared loosely, so "Chris B." and "chris b" are the same name. */
/* Accents fold (José is Jose) and letters in any script count, so two
   names in Cyrillic are not both read as nothing. index.html obKey matches. */
export const nameKey = n => String(n == null ? '' : n).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
async function nameTaken(env, pid, name, uid, rows) {
  const want = nameKey(name);
  if (!want) return false;
  // The member records, not the roster copy: a rename updates the record first.
  if (!rows) rows = await fsQuery(env, `/pools/${pid}`, 'members');
  return rows.some(m => m._id !== uid && nameKey(m.name) === want);
}

/* v1.80.0 SEATS (Lee, Dec 7 2026). Your seat is yours for the season: it
   never moves when someone else leaves. Seats live on the league record
   (seats: {uid: n}), which only the desk writes and every member already
   reads; the member record cannot hold one (firestore.rules lets a player
   edit theirs only with the fields it has always had). A newcomer gets the
   lowest seat nobody in the league holds, so a 40-seat league never shows
   seat 41. Members from before seats get theirs from the order they joined
   in, and those are written down at the next join so they stop moving.
   index.html seatsFrom() is the same rule. */
const tms = v => (v instanceof Date ? +v : +new Date(v || 0)) || 0;
export function seatsFrom(rows, map) {
  const out = {}, used = new Set(), m0 = map && typeof map === 'object' ? map : {};
  for (const m of rows) { const s = Number.isInteger(m0[m._id]) && m0[m._id] > 0 ? m0[m._id] : 0; if (s && !used.has(s)) { out[m._id] = s; used.add(s); } }
  const rest = rows.filter(m => !out[m._id]).sort((a, b) => (tms(a.joinedAt) - tms(b.joinedAt)) || String(a._id).localeCompare(String(b._id)));
  let n = 1;
  for (const m of rest) { while (used.has(n)) n++; out[m._id] = n; used.add(n); }
  return out;
}
export function nextSeat(rows, map) {
  const used = new Set(Object.values(seatsFrom(rows, map)));
  let n = 1; while (used.has(n)) n++;
  return n;
}

export function validPlayerName(raw) {
  if (typeof raw !== 'string') return null;
  /* v1.86.0 (Fable's pre-switch audit, finding 7) invisible and direction
     characters go, as in a note, and a name must have a letter or number
     in it, so nobody shows as a blank row or a look-alike of no one. */
  const name = raw.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
  if (name.length < 1 || name.length > 40) return null;
  if (!nameKey(name)) return null;
  if (!cleanWords(name)) return null;
  return name;
}

/* ---------- Google auth + Firestore REST ----------
   The same approach as worker/live.js: sign a service-account JWT, swap
   it for an access token, talk to Firestore's REST API with typed values. */
/* v1.49.1: the messaging scope as well, for the one push the desk sends
   (a hand over). The same two scopes worker/live.js asks for. */
const SCOPES = 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging';
let _tok = { v: null, exp: 0, for: null };
async function token(env) {
  if (_tok.v && _tok.for === env.SA_JSON && Date.now() < _tok.exp - 60000) return _tok.v;
  const sa = JSON.parse(env.SA_JSON);
  const now = Math.floor(Date.now() / 1000);
  const b64 = o => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: sa.client_email, scope: SCOPES, aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600 })}`;
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\s/g, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(body));
  const jwt = `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}` });
  const d = await r.json();
  if (!d.access_token) throw new Error('google auth failed: ' + JSON.stringify(d));
  _tok = { v: d.access_token, exp: Date.now() + d.expires_in * 1000, for: env.SA_JSON };
  return _tok.v;
}

const enc = v =>
  v === null || v === undefined ? { nullValue: null } :
  typeof v === 'boolean' ? { booleanValue: v } :
  typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) :
  v instanceof Date ? { timestampValue: v.toISOString() } :
  Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } :
  typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } } :
  { stringValue: String(v) };
const dec = f => {
  if (!f) return null;
  const k = Object.keys(f)[0], v = f[k];
  switch (k) {
    case 'integerValue': case 'doubleValue': return +v;
    case 'booleanValue': return v;
    case 'nullValue': return null;
    case 'timestampValue': return new Date(v);
    case 'arrayValue': return (v.values || []).map(dec);
    case 'mapValue': return Object.fromEntries(Object.entries(v.fields || {}).map(([a, b]) => [a, dec(b)]));
    default: return v;
  }
};
/* `_ut` is when the document last changed, for a write that must find it
   unchanged (ifTime). Not enumerable, so a spread copy never writes it. */
const decDoc = d => Object.defineProperty({ _id: d.name.split('/').pop(),
  ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, dec(v)])) },
  '_ut', { value: d.updateTime || null, enumerable: false });
const fields = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));

const dbRoot = env => `projects/${env.GCP_PROJECT}/databases/(default)/documents`;
const api = env => `https://firestore.googleapis.com/v1/${dbRoot(env)}`;
const auth = async env => ({ Authorization: `Bearer ${await token(env)}`, 'Content-Type': 'application/json' });

/** One document, or null when it is not there. Anything else THROWS: a
    Firestore outage must never be read as "no such league" or "not removed". */
async function fsGet(env, path) {
  const r = await fetch(`${api(env)}/${path}`, { headers: await auth(env) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`get ${path}: ${r.status}`);
  const d = await r.json();
  if (!d || !d.name) throw new Error(`get ${path}: unexpected body`);
  return decDoc(d);
}
/** v1.72.0 Several documents in ONE request, in the order asked; null for
    one that is not there. Anything else throws, as fsGet does. */
async function fsGetMany(env, paths) {
  const r = await fetch(`${api(env)}:batchGet`, { method: 'POST', headers: await auth(env),
    body: JSON.stringify({ documents: paths.map(p => `${dbRoot(env)}/${p}`) }) });
  const rows = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(rows)) throw new Error(`batchGet: ${r.status}`);
  const by = new Map();
  for (const x of rows) if (x && x.found && x.found.name) by.set(x.found.name, decDoc(x.found));
  return paths.map(p => by.get(`${dbRoot(env)}/${p}`) || null);
}
async function fsQuery(env, parent, collection, where = []) {
  const filters = where.map(([field, value]) => ({
    fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: enc(value) } }));
  const r = await fetch(`${api(env)}${parent}:runQuery`, {
    method: 'POST', headers: await auth(env),
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: collection }],
      ...(filters.length ? { where: filters.length === 1 ? filters[0]
        : { compositeFilter: { op: 'AND', filters } } } : {}) } }) });
  const rows = await r.json();
  if (!r.ok || !Array.isArray(rows)) throw new Error(`query ${collection}: ${r.status}`);
  return rows.filter(x => x.document).map(x => decDoc(x.document));
}
async function fsCount(env, parent, collection) {
  const r = await fetch(`${api(env)}${parent}:runAggregationQuery`, {
    method: 'POST', headers: await auth(env),
    body: JSON.stringify({ structuredAggregationQuery: {
      structuredQuery: { from: [{ collectionId: collection }] },
      aggregations: [{ alias: 'n', count: {} }] } }) });
  const rows = await r.json();
  if (!r.ok || !Array.isArray(rows) || !rows[0] || !rows[0].result) throw new Error(`count ${collection}: ${r.status}`);
  return +rows[0].result.aggregateFields.n.integerValue;
}
/** All-or-nothing. Each write: { path, data, mustNotExist?, merge?, delete? }.
    Returns false when a "must not exist" document was already there.
    `merge` changes ONLY the fields in `data` and requires the document
    to exist. `mask` (with merge) names the fields when they are nested
    ('members.u_x'); `inc` ({ field: n }) adds n to a number field. Without it a write REPLACES the whole document, which for a
    pool would wipe its name, code and season. */
async function fsCommit(env, writes) {
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${env.GCP_PROJECT}/databases/(default)/documents:commit`, {
    method: 'POST', headers: await auth(env),
    body: JSON.stringify({ writes: writes.map(w => w.delete
      ? { delete: `${dbRoot(env)}/${w.path}`, ...(w.ifTime ? { currentDocument: { updateTime: w.ifTime } } : {}) }
      : { update: { name: `${dbRoot(env)}/${w.path}`, fields: fields(w.data) },
          ...(w.merge ? { updateMask: { fieldPaths: w.mask || Object.keys(w.data) }, currentDocument: { exists: true } } : {}),
          ...(w.inc ? { updateTransforms: Object.entries(w.inc).map(([fieldPath, n]) => ({ fieldPath, increment: { integerValue: String(n) } })) } : {}),
          ...(w.mustNotExist ? { currentDocument: { exists: false } } : {}),
          /* v1.72.0 only if nobody changed it since it was read */
          ...(w.ifTime ? { currentDocument: { updateTime: w.ifTime } } : {}) }) }) });
  if (r.ok) return true;
  const text = await r.text();
  if (/FAILED_PRECONDITION/.test(text)) throw Object.assign(new Error('commit: changed since it was read'), { code: 'stale' });
  // "Must not exist" and it did. Firestore answers 409 ALREADY_EXISTS.
  // Only that: a 409 ABORTED (contention) is a failure, not an "already".
  if (/ALREADY_EXISTS/.test(text)) return false;
  throw new Error(`commit: ${r.status} ${text}`);
}

/* ---------- who is asking ---------- */
const ownerList = (env, h) => String(env.OWNER_EMAILS || '').split(',')
  .map(s => h.canonical(s)).filter(e => h.validEmail(e));

async function whoIs(req, env, h) {
  const sid = h.readCookie(req);
  if (!sid) return null;
  const raw = await env.SESSIONS.get(`s:${sid}`);
  if (!raw) return null;
  let s; try { s = JSON.parse(raw); } catch { return null; }
  if (!s || !s.uid || !s.email) return null;
  /* v1.84.0 a sign-in from before the account was deleted is over, on every phone */
  if (h.signedOutBefore && await h.signedOutBefore(env, s.uid, s.at)) { try { await env.SESSIONS.delete(`s:${sid}`); } catch (e) {} return null; }
  return { uid: s.uid, email: s.email, owner: ownerList(env, h).includes(h.canonical(s.email)) };
}
const uidFor = async (h, email) => 'u_' + (await h.sha(email)).slice(0, 24);
const isCommissioner = async (env, uid) => !!(await fsGet(env, `commissioners/${uid}`));
const myLeagues = (env, uid) => fsQuery(env, '', 'pools',
  [['ownerUid', uid], ['season', String(env.SEASON || '2026')]]);

function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(6));
  return [...b].map(x => CODE_ALPHA[x % 32]).join('');
}
function newId() {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const b = crypto.getRandomValues(new Uint8Array(20));
  return [...b].map(x => A[x % 62]).join('');
}

/* ---------- the router ----------
   `h` is the handful of helpers auth.js already has, handed in so there
   is one copy of each: json, readJson, readCookie, canonical, validEmail,
   sha, rateOk. */
export async function handleLeague(req, env, cors, url, h) {
  const J = (o, s = 200) => h.json(o, s, cors);
  const route = url.pathname.replace(/^\/api\/league/, '') || '/';
  const METHOD = { '/me': 'GET', '/commissioners': 'GET,POST', '/commissioners/remove': 'POST',
                   '/players': 'GET', '/handover': 'POST', '/progress': 'GET',
                   '/nudge': 'POST', '/nudge/test': 'POST', '/note': 'GET', '/health': 'GET',
                   '/create': 'POST', '/join': 'POST', '/public': 'POST', '/races': 'POST', '/code': 'POST', '/photo': 'POST', '/name': 'POST', '/remove': 'POST', '/restore': 'POST', '/removed': 'GET', '/notice': 'POST', '/mine': 'GET', '/report': 'POST', '/leave': 'POST', '/delete-code': 'POST', '/delete-account': 'POST' }[route];
  if (!METHOD) return J({ error: 'not_found' }, 404);
  if (!METHOD.split(',').includes(req.method)) return h.json({ error: 'method_not_allowed' }, 405, { ...cors, Allow: METHOD });
  if (!env.GCP_PROJECT) return J({ error: 'not_configured' }, 500);

  const me = await whoIs(req, env, h);
  if (!me) return J({ error: 'no_session' }, 401);

  /* A POST must be application/json (readJson enforces it), which is
     what forces a browser to preflight, which is what stops another
     site pressing these buttons with a visitor's cookie. */
  let body = null;
  if (req.method === 'POST') {
    body = await h.readJson(req, route === '/photo' ? PHOTO_BODY : 4096);
    if (!body || typeof body !== 'object') return J({ error: 'bad_request' }, 400);
  }

  if (route === '/me') return J(await aboutMe(env, me));

  /* v1.49.0 (slice 2d): these two also answer for the person who RUNS
     that one league. Who may ask is decided inside, once the league has
     been read, because it depends on whose league it is. */
  if (route === '/players') return leaguePlayers(env, me, url, J);
  if (route === '/progress') return leagueProgress(env, me, url, J);
  if (route === '/nudge') return nudgeLeague(env, me, body, h, J);
  if (route === '/nudge/test') return nudgeTest(env, me, body, h, J);
  if (route === '/note') return myNote(env, me, url, J);
  if (route === '/mine') { const r = await leaguesIPlay(env, me, url, h); return r.error ? J(r, 429) : J(r); }
  if (route === '/health') {
    if (me.owner !== true) return J({ error: 'forbidden' }, 403);
    let h = null; try { h = JSON.parse(await env.SESSIONS.get('health:now') || 'null'); } catch {}
    return J({ checkedAt: h && h.at || null, issues: h && Array.isArray(h.issues) ? h.issues : [] });
  }
  if (route === '/handover') return handOver(env, me, body, h, J);
  if (route === '/report') return reportProblem(env, me, body, h, J);
  if (route === '/leave') return leaveLeague(env, me, body, h, J);
  if (route === '/delete-code') return deleteCode(req, env, me, h, J);
  if (route === '/delete-account') return deleteAccount(req, env, me, body, h, J);

  if (route === '/commissioners' || route === '/commissioners/remove') {
    // Owner only, checked before anything is read or written.
    if (!me.owner) return J({ error: 'forbidden' }, 403);
    if (req.method === 'GET') return J({ commissioners: await listCommissioners(env, h) });
    if (route === '/commissioners') return addCommissioner(env, me, body, h, J);
    return removeCommissioner(env, body, J);
  }
  if (route === '/create') return createLeague(env, me, body, h, J);
  if (route === '/public') return joinPublic(env, me, body, h, J);
  if (route === '/races') return setRaces(env, me, body, J);
  if (route === '/code') return newJoinCode(env, me, body, h, J);
  if (route === '/photo') return setPhoto(env, me, body, h, J);
  if (route === '/name') return setName(env, me, body, h, J);
  if (route === '/remove') return removePlayer(env, me, body, h, J);
  if (route === '/restore') return restorePlayer(env, me, body, h, J);
  if (route === '/removed') return listRemoved(env, me, url, J);
  if (route === '/notice') return setNotice(env, me, body, h, J);
  return joinLeague(env, me, body, h, J);
}

/* ---------- v1.77.0 RACES ----------
   POST {pool, on?: bool, add?: {from, to}, remove?: {from, to}}. Only the
   person who runs that league (or the owner). A public pool's races are
   fixed: the two half-seasons, no custom ones, no switch. Answers the
   league's races as they now stand, so the phone draws exactly that. */
const raceOk = r => r && Number.isInteger(r.from) && Number.isInteger(r.to)
  && r.from >= 1 && r.to <= SEASON_WEEKS && r.from <= r.to;
const isHalf = r => (r.from === 1 && r.to === 9) || (r.from === 10 && r.to === 18);
export function cleanRaces(list) {
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    const x = r && { from: +r.from, to: +r.to };
    if (!raceOk(x)) continue;
    if (out.some(o => o.from === x.from && o.to === x.to)) continue;
    out.push(x);
  }
  return out.slice(0, MAX_CUSTOM_RACES);
}
async function setRaces(env, me, body, J) {
  const pid = String(body.pool || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid)) return J({ error: 'bad_request' }, 400);
  const pool = await fsGet(env, `pools/${pid}`);
  if (!pool) return J({ error: 'not_found' }, 404);
  if (!me.owner && pool.ownerUid !== me.uid) return J({ error: 'forbidden' }, 403);
  if (pool.public === true) return J({ error: 'public_fixed' }, 409);
  const hasOn = typeof body.on === 'boolean', add = body.add, rm = body.remove;
  if (!hasOn && add == null && rm == null) return J({ error: 'bad_request' }, 400);
  let custom = cleanRaces(pool.customRaces);
  if (add != null) {
    const x = add && { from: add.from, to: add.to };
    if (!raceOk(x)) return J({ error: 'bad_race' }, 400);
    if (x.from === 1 && x.to === SEASON_WEEKS) return J({ error: 'is_season' }, 409);
    if (isHalf(x) && (hasOn ? body.on : pool.races === true)) return J({ error: 'race_exists' }, 409);
    if (custom.some(o => o.from === x.from && o.to === x.to)) return J({ error: 'race_exists' }, 409);
    if (custom.length >= MAX_CUSTOM_RACES) return J({ error: 'race_limit', limit: MAX_CUSTOM_RACES }, 409);
    custom = [...custom, { from: x.from, to: x.to }];
  }
  if (rm != null) {
    const x = rm && { from: rm.from, to: rm.to };
    if (!raceOk(x)) return J({ error: 'bad_race' }, 400);
    custom = custom.filter(o => !(o.from === x.from && o.to === x.to));
  }
  const races = hasOn ? body.on : pool.races === true;
  /* With the halves on, a custom race that matches one would be listed twice. */
  if (races) custom = custom.filter(o => !isHalf(o));
  try {
    await fsCommit(env, [{ path: `pools/${pid}`, merge: true, mask: ['races', 'customRaces'],
      data: { races, customRaces: custom }, ifTime: pool._ut || undefined }]);
  } catch (e) {
    if (e && e.code === 'stale') return J({ error: 'try_again' }, 409);
    throw e;
  }
  return J({ ok: true, races, customRaces: custom });
}

/* ---------- v1.81.0 A NEW JOIN CODE (ROADMAP slice 4: "old links stop at
   once. Confirm first.") ----------
   POST {pool}. Only the person who runs that league, or the owner. The new
   code, the league pointing at it and the old code gone, in ONE all-or-
   nothing write: the old code never works a moment longer than the new one
   exists, and no league is ever left without a working code. A public pool
   has no code to hand out. Members stay members; only the invite changes. */
async function newJoinCode(env, me, body, h, J) {
  const pid = String(body.pool || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid)) return J({ error: 'bad_request' }, 400);
  if (!(await h.rateOk(env.PINS_LIMITER, `code:${me.uid}`))) return J({ error: 'too_many' }, 429);
  const pool = await fsGet(env, `pools/${pid}`);
  if (!pool) return J({ error: 'not_found' }, 404);
  if (!me.owner && pool.ownerUid !== me.uid) return J({ error: 'forbidden' }, 403);
  /* A public pool has no code to hand out. The main pool (made by the
     scripts, not the desk, so it has no `via`) keeps its code: the app
     falls back to it by name (index.html DEFAULT_JOIN). */
  if (pool.public === true || !pool.via) return J({ error: 'code_fixed' }, 409);
  const old = String(pool.joinCode || '');
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = newCode();
    if (code === old) continue;
    const w = [
      { path: `joinCodes/${code}`, mustNotExist: true, data: { poolId: pid } },
      { path: `pools/${pid}`, merge: true, mask: ['joinCode'], data: { joinCode: code }, ifTime: pool._ut || undefined },
    ];
    if (/^[A-Z0-9]{4,12}$/.test(old)) w.push({ path: `joinCodes/${old}`, delete: true });
    try {
      if (!(await fsCommit(env, w))) continue;          // that code is taken: another one
      return J({ ok: true, pool: pid, code });
    } catch (e) {
      if (e && e.code === 'stale') return J({ error: 'try_again' }, 409);
      throw e;
    }
  }
  return J({ error: 'try_again' }, 503);
}

/* ---------- v1.82.0 PHOTOS (Lee, Dec 8 2026) ----------
   A player's picture: a photo from their camera roll, made small on the
   phone, or one of the app's own avatars. One per account: it shows in
   every league they play in, and in leagues they join later. A member
   record may only be edited by its owner for name and rivals
   (firestore.rules), so the photo goes through here, written with the
   admin key on each membership and its roster copy, and on plays/{uid}
   for the next join. Only a small JPEG, PNG or WebP, or a known avatar,
   is ever stored: it is drawn into every other member's screen. */
/* v1.83.0 (Lee, Dec 8 2026) the liquid glass avatars, and each player's
   glass color: a value is "[k|][av:name | data:image...]", "k|" meaning
   black glass. "k|" alone is black glass with initials; null is red. */
export const AVATARS = ['football', 'helmet', 'clipboard', 'whistle', 'stopwatch', 'trophy', 'goalpost', 'field', 'jersey', 'headset', 'scoreboard', 'floodlight', 'ticket', 'flag', 'shield'];
export const PHOTO_MAX = 6000;    // characters, "k|" included: about 4KB of image (96px)
export const PHOTO_BODY = 8192;   // the /photo body cap (every other route stays at 4096)
/** What a league shows: a public league, where strangers play, gets an
    avatar but never a photo from someone's camera roll. The glass color
    stays. */
export const photoIn = (pool, photo) => {
  if (!photo) return null;
  if (!(pool && pool.public === true)) return photo;
  const k = photo.startsWith('k|'), pic = k ? photo.slice(2) : photo;
  return pic.startsWith('data:') ? (k ? 'k|' : null) : photo;
};
export function cleanPhoto(p) {
  if (p === null || p === '') return null;
  if (typeof p !== 'string') return undefined;
  if (p.length > PHOTO_MAX) return undefined;
  const k = p.startsWith('k|'), pic = k ? p.slice(2) : p;
  if (pic === '') return k ? p : null;
  if (/^av:[a-z]+$/.test(pic)) return AVATARS.includes(pic.slice(3)) ? p : undefined;
  return /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(pic) ? p : undefined;
}
async function setPhoto(env, me, body, h, J) {
  let photo;
  if (!Object.prototype.hasOwnProperty.call(body, 'photo') && (body.glass === 'red' || body.glass === 'black')) {
    /* v1.83.0 only the glass color: recolor the picture kept here, which
       the phone may not know (a public pool shows no photo). */
    const kept = await fsGet(env, `plays/${me.uid}`);
    const cur = cleanPhoto(kept && kept.photo) || '', pic = cur.startsWith('k|') ? cur.slice(2) : cur;
    photo = body.glass === 'black' ? 'k|' + pic : (pic || null);
  } else photo = cleanPhoto(body.photo);
  if (photo === undefined) return J({ error: 'bad_photo' }, 400);
  if (!(await h.rateOk(env.PINS_LIMITER, `photo:${me.uid}`))) return J({ error: 'too_many' }, 429);
  const season = String(env.SEASON || '2026');
  const ids = (await fsQuery(env, `/plays/${me.uid}`, 'leagues')).filter(r => !r.left && String(r.season || season) === season).map(r => r._id);
  /* The league open on the phone, even if the index has not caught up with it. */
  const cur = String(body.pool || '');
  if (/^[A-Za-z0-9_-]{1,64}$/.test(cur) && !/^__.*__$/.test(cur) && !ids.includes(cur)) ids.unshift(cur);
  const todo = ids.slice(0, 12);
  /* Built from fresh reads each try: a league left or a roster copy dropped
     between the read and the write makes the commit stale, so read again. */
  for (let tries = 0; tries < 3; tries++) {
    /* One read for everything: the kept picture and, per league, the
       league, the membership and the roster copy. */
    const got = await fsGetMany(env, [`plays/${me.uid}`, ...todo.flatMap(pid => [`pools/${pid}`, `pools/${pid}/members/${me.uid}`, `pools/${pid}/snapshots/roster`])]);
    const top = got[0];
    /* plays/{uid} may not exist yet (an account that only ever played the
       main pool): made the first time, merged after. */
    const w = [top ? { path: `plays/${me.uid}`, merge: true, mask: ['photo'], data: { photo } } : { path: `plays/${me.uid}`, mustNotExist: true, data: { photo } }];
    let n = 0;
    todo.forEach((pid, i) => {
      const [pool, mem, roster] = got.slice(1 + i * 3, 4 + i * 3);
      if (!pool || !mem) return;
      const shown = photoIn(pool, photo);
      w.push({ path: `pools/${pid}/members/${me.uid}`, merge: true, mask: ['photo'], data: { photo: shown } });
      if (roster && roster.members && roster.members[me.uid])
        w.push({ path: `pools/${pid}/snapshots/roster`, merge: true, mask: [`members.${me.uid}.photo`], data: { members: { [me.uid]: { photo: shown } } } });
      n++;
    });
    try { if (await fsCommit(env, w)) return J({ ok: true, photo, leagues: n }); }   // false: their record was made meanwhile; read again
    catch (e) { if (e.code !== 'stale' && !/NOT_FOUND/.test(String(e && e.message))) throw e; }
  }
  return J({ error: 'try_again' }, 503);
}

/* v1.84.0 (Fable's review) A RENAME GOES THROUGH THE DESK. The word filter
   ran only on the phone, and firestore.rules cannot run it, so a changed
   phone could save any name. Now the desk checks it the way it checks a
   join (the same cleanWords), refuses a name another player here already
   has, and writes the member record, the roster copy and the reminders
   roster together. firestore.rules no longer lets a phone write `name`. */
async function setName(env, me, body, h, J) {
  const pid = String(body.pool || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid) || /^__.*__$/.test(pid)) return J({ error: 'bad_request' }, 400);
  const name = validPlayerName(body.name);
  if (!name) return J({ error: 'bad_player_name' }, 400);
  if (!(await h.rateOk(env.PINS_LIMITER, `name:${me.uid}`))) return J({ error: 'too_many' }, 429);
  for (let tries = 0; tries < 3; tries++) {
    const [mem, roster, priv] = await fsGetMany(env, [`pools/${pid}/members/${me.uid}`, `pools/${pid}/snapshots/roster`, `pools/${pid}/private/roster`]);
    if (!mem) return J({ error: 'not_member' }, 403);
    if (String(mem.name || '') === name) return J({ ok: true, name });
    if (await nameTaken(env, pid, name, me.uid)) return J({ error: 'player_name_taken', taken: name }, 409);
    const w = [{ path: `pools/${pid}/members/${me.uid}`, merge: true, mask: ['name'], data: { name } }];
    if (roster && roster.members && roster.members[me.uid])
      w.push({ path: `pools/${pid}/snapshots/roster`, merge: true, mask: [`members.${me.uid}.name`], data: { members: { [me.uid]: { name } } } });
    if (priv && priv[me.uid])
      w.push({ path: `pools/${pid}/private/roster`, merge: true, mask: [`${me.uid}.name`], data: { [me.uid]: { name } } });
    try { await fsCommit(env, w); return J({ ok: true, name }); }
    catch (e) { if (e.code !== 'stale' && !/NOT_FOUND/.test(String(e && e.message))) throw e; }
  }
  return J({ error: 'try_again' }, 503);
}

async function aboutMe(env, me) {
  const commissioner = me.owner || await isCommissioner(env, me.uid);
  let leagues = [];
  /* v1.49.0 (slice 2d): asked for everybody, not only commissioners. A
     player who was handed a league runs it without being a commissioner,
     and their screen needs to know. For a player who runs nothing this
     is one query that finds nothing (one read). */
  {
    const pools = await myLeagues(env, me.uid);
    /* `member` says whether I PLAY in that league. The owner can hold a
       league "for now" without playing in it, and the app must not offer
       to open a league this person is not in. Left out (null) past ten
       leagues, to stay inside the free plan's calls per request. */
    const few = pools.length <= 10;
    leagues = await Promise.all(pools.map(async p => ({
      id: p._id, name: p.name || '', code: p.joinCode || '',
      players: await fsCount(env, `/pools/${p._id}`, 'members'),
      member: few ? !!(await fsGet(env, `pools/${p._id}/members/${me.uid}`)) : null })));
  }
  return { uid: me.uid, owner: me.owner, commissioner, canStart: true,
           leagueLimit: LEAGUES_PER_COMMISSIONER, maxPlayers: MAX_PLAYERS, leagues };
}

async function listCommissioners(env, h) {
  /* v1.50.0 (Lee, Nov 12 2026): the owner is not a commissioner and is
     never listed as one, even if a record was made for his address before
     the desk refused that. Matched the way sign-in matches people, so a
     Gmail address typed with or without its dots is the same person. */
  const owners = ownerList(env, h);
  const rows = (await fsQuery(env, '', 'commissioners'))
    .filter(c => !owners.includes(h.canonical(String(c.email || ''))));
  const pools = await fsQuery(env, '', 'pools', [['season', String(env.SEASON || '2026')]]);
  /* One count per league is one outside call each, and the free plan
     allows 50 a request. Past 30 leagues the player totals are left out
     rather than the whole list failing. */
  const counted = pools.length <= 30;
  const players = {};
  if (counted) await Promise.all(pools.map(async p => { players[p._id] = await fsCount(env, `/pools/${p._id}`, 'members'); }));
  return rows.map(c => {
    const mine = pools.filter(p => p.ownerUid === c._id);
    return { uid: c._id, email: c.email || '', leagues: mine.length,
             players: counted ? mine.reduce((n, p) => n + (players[p._id] || 0), 0) : null,
             // Each league by name, so the screen can ask "Who takes over Sunday Crew?"
             leagueList: mine.map(p => ({ id: p._id, name: p.name || '',
               players: counted ? (players[p._id] || 0) : null }))
               .sort((a, b) => a.name.localeCompare(b.name)) };
  }).sort((a, b) => a.email.localeCompare(b.email));
}

async function addCommissioner(env, me, body, h, J) {
  const typed = String(body.email || '').trim().toLowerCase();
  const email = h.canonical(typed);
  if (!h.validEmail(typed) || !h.validEmail(email)) return J({ error: 'bad_email' }, 400);
  // The SAME uid sign-in will give this address, so it works before they
  // have ever opened the app.
  /* v1.50.0: the owner already has every commissioner power. */
  if (ownerList(env, h).includes(email)) return J({ error: 'is_owner' }, 409);
  const uid = await uidFor(h, email);
  /* v1.50.0 (Lee, Nov 12 2026): WHO they are is the canonical address
     (Gmail without its dots or +tag), and that alone makes the uid. What
     is STORED AND SHOWN is the address as it was typed, so
     lee.smith@gmail.com does not come back as leesmith@gmail.com. */
  const fresh = await fsCommit(env, [{ path: `commissioners/${uid}`, mustNotExist: true,
    data: { email: typed, addedAt: new Date(), addedBy: me.uid } }]);
  if (!fresh) {
    /* Already a commissioner. If the owner has now typed the address the
       way its owner writes it, show it that way from here on. One field. */
    const had = await fsGet(env, `commissioners/${uid}`);
    if (had && had.email !== typed) {
      await fsCommit(env, [{ path: `commissioners/${uid}`, merge: true, data: { email: typed } }]);
    }
  }
  return J({ ok: true, uid, email: typed, already: !fresh });
}

async function removeCommissioner(env, body, J) {
  const uid = String(body.uid || '');
  if (!/^u_[0-9a-f]{24}$/.test(uid)) return J({ error: 'bad_request' }, 400);
  /* v1.48.0 (Lee, Nov 11 2026): a commissioner who RUNS a league cannot
     be removed until each league has been handed to somebody. The screen
     asks "Who takes over?" first. This is the check that holds if the
     screen is skipped, so a league is never left with nobody. */
  const still = await myLeagues(env, uid);
  if (still.length) {
    return J({ error: 'has_leagues', leagues: still.map(p => ({ id: p._id, name: p.name || '' })) }, 409);
  }
  await fsCommit(env, [{ path: `commissioners/${uid}`, delete: true }]);
  return J({ ok: true, uid });
}

/* ---------- "Who takes over?" (v1.48.0, widened in v1.49.0) ----------
   Both answer for the owner (any league) and for the person who RUNS
   that league (that league only). Anybody else gets `forbidden`, and
   gets it whether or not the league exists, so these cannot be used to
   find out which league ids are real. */
const mayRun = (me, pool) => me.owner || !!(pool && pool.ownerUid && pool.ownerUid === me.uid);
const POOL_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** One league's players by name, without whoever runs it now. Names and
    uids only: no picks, no emails, no alert tokens. */
async function leaguePlayers(env, me, url, J) {
  const pid = String(url.searchParams.get('pool') || '');
  if (!POOL_ID.test(pid)) return J({ error: me.owner ? 'bad_request' : 'forbidden' }, me.owner ? 400 : 403);
  const pool = await fsGet(env, `pools/${pid}`);
  if (!mayRun(me, pool)) return J({ error: 'forbidden' }, 403);
  if (!pool) return J({ error: 'no_such_league' }, 404);
  const rows = await fsQuery(env, `/pools/${pid}`, 'members');
  const players = rows.filter(m => m._id !== pool.ownerUid)
    .map(m => ({ uid: m._id, name: String(m.name || 'Player') }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid));
  return J({ pool: { id: pid, name: pool.name || '', ownerUid: pool.ownerUid || '' }, players });
}

/* v1.53.0 WHO HAS PICKED: for each player, how many of the week's games
   they have a pick in. COUNTS ONLY: never a team, never a stake, so the
   person running a league learns nothing about a pick before kickoff.

   It reads the week's progress document (one read), which each player's
   own app keeps. A player with no entry there has not opened the new app
   this week, so if there is anyone like that, the week's real picks are
   read once and then counted for every player, tombstones left out. When
   everyone has an entry, the entries are counted, and ids that are not
   this week's games are ignored. */
const WEEK = /^([1-9]|1[0-9]|2[0-2])$/;
async function leagueProgress(env, me, url, J) {
  const pid = String(url.searchParams.get('pool') || '');
  const wkS = String(url.searchParams.get('week') || '');
  // A badly shaped league id: same answer as /players gives.
  if (!POOL_ID.test(pid)) { return J({ error: me.owner ? 'bad_request' : 'forbidden' }, me.owner ? 400 : 403); }
  const pool = await fsGet(env, `pools/${pid}`);
  if (!mayRun(me, pool)) return J({ error: 'forbidden' }, 403);
  if (!pool) return J({ error: 'no_such_league' }, 404);
  if (!WEEK.test(wkS)) return J({ error: 'bad_request' }, 400);
  const wk = +wkS;
  const season = String(pool.season || env.SEASON || '2026');

  const w = await weekProgress(env, pid, season, wk);
  /* The last nudge, whichever week it was for: the app shows "Nudged at"
     for this week, and holds the button until the gap has passed. */
  const last = await lastNudge(env, pid);
  const nudge = last ? { ...last, next: last.at + NUDGE_GAP_MS } : null;
  return J({ pool: { id: pid, name: pool.name || '' }, week: wk,
             games: w.games, open: w.open, firstLock: w.firstLock, tbOpen: w.tbOpen, players: w.players, nudge });
}

/** Who has picked in one league for one week: counts only. Shared by the
    commissioner's counts and by the nudge, so the two can never disagree
    about who is unfinished. */
async function weekProgress(env, pid, season, wk) {
  const [members, progress, games, tbs] = await Promise.all([
    fsQuery(env, `/pools/${pid}`, 'members'),
    fsGet(env, `pools/${pid}/progress/${wk}`),
    fsQuery(env, `/seasons/${season}`, 'games', [['wk', wk]]),
    // Whether each player has a tiebreaker guess in. Only THAT it exists:
    // the total itself never leaves this function.
    fsQuery(env, `/pools/${pid}`, 'tiebreaks', [['wk', wk]]),
  ]);
  const now = Date.now();
  const kick = g => (g.kickoff instanceof Date ? g.kickoff.getTime() : NaN);
  const week = new Set(games.map(g => g._id));
  const open = new Set(games.filter(g => kick(g) > now).map(g => g._id));
  const future = games.map(kick).filter(t => t > now);
  const firstLock = future.length ? Math.min(...future) : null;
  // The tiebreaker is the week's last game, and it is still worth asking
  // for until that game kicks off.
  // Games with a broken kickoff are left out, so one bad document cannot
  // switch the tiebreaker off for the whole week.
  const kicks = games.map(kick).filter(Number.isFinite);
  const lastKick = kicks.length ? Math.max(...kicks) : NaN;
  const tbOpen = lastKick > now;
  const tbIn = new Set(tbs.filter(t => t.total != null && t.uid).map(t => t.uid));

  const has = {};
  const reported = progress || {};
  let needPicks = false;
  for (const m of members) {
    const v = reported[m._id];
    if (typeof v === 'string') {
      has[m._id] = new Set(v.split(',').filter(id => week.has(id)));
    } else needPicks = true;
  }
  if (needPicks) {
    const real = {};
    for (const p of await fsQuery(env, `/pools/${pid}`, 'picks', [['wk', wk]])) {
      if (p.winner == null) continue;          // a cleared pick is not a pick
      if (!week.has(p.gameId)) continue;
      (real[p.uid] ||= new Set()).add(p.gameId);
    }
    // The real picks are in hand, so they decide for EVERYONE: an entry
    // can be stale (a lost write, picks made on an old app).
    for (const m of members) has[m._id] = real[m._id] || new Set();
  }

  const firstGame = firstLock == null ? null : games.find(g => kick(g) === firstLock) || null;
  const players = members.map(m => {
    const mine = has[m._id];
    let openLeft = 0;
    for (const id of open) if (!mine.has(id)) openLeft++;
    return { uid: m._id, name: String(m.name || 'Player'), picked: mine.size, openLeft, tb: tbIn.has(m._id) };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid));

  return { games: week.size, open: open.size, firstLock, tbOpen, players,
           game: firstGame && firstGame.away && firstGame.home ? `${firstGame.away} @ ${firstGame.home}` : '' };
}

/* ---------- v1.56.0 NUDGE (Lee, Nov 17 to 19 2026) ----------
   The commissioner reminds everyone who has not finished this week's
   picks. Once a day per league. Each player gets:
     a note in the app       always (kept here, read by GET /note)
     a phone alert           if alerts are on for this league; overnight
                             (10 PM to 7 AM their time) it waits for 7 AM
     an email                only if alerts are off, and only if this
                             desk has seen their address at sign-in
   Locked-in players hear nothing. Nobody is told who else was nudged,
   or how many: none of it is written where players can read.

   ORDER, so a failure can never mean a second nudge: the once-a-day claim
   is made first (a Firestore document that can only be created once per
   league per 20 hour window, so two phones tapping together cannot both
   win), then the record, then the notes, then the sends. Sends beyond
   what one request may make wait in the queue for the timer.

   WHERE IT IS KEPT (SESSIONS KV, worker-only):
     nrec:{pool}          { at, wk, n, by }   the last nudge, for "Nudged at" and the rule
     note:{pool}:{uid}    { wk, at, lockAt, game, league, left }   one per player, the latest
     nq:{due}:{pool}:{uid}  an alert or email still to go; due is when.
                          The timer checks again before sending: picks
                          still open, this player still not finished,
                          and alerts still on (their tokens read fresh).
     em:{uid}             the address this person signs in with
   And nudgeLocks/{pool}_{window} in Firestore (no rule lets a phone read it). */
export const NUDGE_GAP_MS = 20 * 3600e3;          // "again tomorrow", whatever the hour
const NOTE_TTL = 8 * 24 * 3600;
export const NUDGE_SEND_BUDGET = 30;              // outbound sends in one request; the rest wait for the timer
export function nudgeLeft(ms) {
  ms = Math.max(0, ms);
  const d = Math.floor(ms / 864e5), h = Math.floor(ms % 864e5 / 3600e3), m = Math.max(1, Math.floor(ms % 3600e3 / 60e3));
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
/** The words, the same in the push, the email and the app. */
export function nudgeText(n, now = Date.now()) {
  const left = +n.left || 0;
  const what = left ? `You have ${left} ${left === 1 ? 'game' : 'games'} left.` : 'Your tiebreaker is still open.';
  const lock = n.game && n.lockAt > now ? ` ${n.game} locks in ${nudgeLeft(n.lockAt - now)}.` : '';
  return { title: n.league || 'Your league', body: `Commissioner note: Week ${n.wk} picks are still open. ${what}${lock}` };
}
const hm = (tz, ms) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(ms));
  return { h: +p.find(x => x.type === 'hour').value, m: +p.find(x => x.type === 'minute').value };
};
export function nudgeQuiet(tz, now = Date.now()) {
  try { const { h } = hm(tz, now); return h >= 22 || h < 7; } catch { return false; }
}
/** The next 7 AM in that time zone, to the minute: one step, then a check
    (a clock change overnight moves it by an hour, never more). */
export function nextSeven(tz, now = Date.now()) {
  try {
    const base = Math.floor(now / 60e3) * 60e3, { h, m } = hm(tz, base);
    let t = base + (((7 * 60 - (h * 60 + m)) + 1440) % 1440 || 1440) * 60e3;
    for (const shift of [0, -3600e3, 3600e3]) { const c = hm(tz, t + shift); if (c.h === 7 && c.m === 0) return t + shift; }
    return t;
  } catch { return now; }
}
const unfinished = (p, tbOpen) => !(p.picked > 0 && p.openLeft === 0 && !(tbOpen && !p.tb));
// The five newest phones (new ones are added at the end): audit finding 11.
const phoneTokens = info => Array.isArray(info && info.tokens) ? [...new Set(info.tokens.filter(t => t && typeof t === 'string'))].slice(-5) : [];

async function nudgeLeague(env, me, body, h, J) {
  const pid = String(body.pool || ''), wk = +body.week;
  if (!POOL_ID.test(pid) || !Number.isInteger(wk) || wk < 1 || wk > 30) return J({ error: 'bad_request' }, 400);
  const pool = await fsGet(env, `pools/${pid}`);
  if (!mayRun(me, pool)) return J({ error: 'forbidden' }, 403);
  if (!pool) return J({ error: 'no_such_league' }, 404);
  const now = Date.now();
  const rec = await lastNudge(env, pid);
  if (rec && now - rec.at < NUDGE_GAP_MS) return J({ error: 'too_soon', next: rec.at + NUDGE_GAP_MS }, 429);

  const season = String(pool.season || env.SEASON || '2026');
  const w = await weekProgress(env, pid, season, wk);
  if (!(w.open > 0)) return J({ error: 'picks_closed' }, 409);
  const who = w.players.filter(p => unfinished(p, w.tbOpen));
  if (!who.length) return J({ error: 'nobody_to_nudge' }, 409);

  // The claim. Created once per league per window: a second phone loses here.
  const win = Math.floor(now / NUDGE_GAP_MS);
  const won = await fsCommit(env, [{ path: `nudgeLocks/${pid}_${win}`, mustNotExist: true, data: { at: now, by: me.uid } }]);
  if (!won) return J({ error: 'too_soon', next: (rec && rec.at || now) + NUDGE_GAP_MS }, 429);
  await env.SESSIONS.put(`nrec:${pid}`, JSON.stringify({ at: now, wk, n: who.length, by: me.uid }), { expirationTtl: 8 * 24 * 3600 });

  const n = { wk, at: now, lockAt: w.firstLock, game: w.game, league: String(pool.name || '') };
  const roster = (await fsGet(env, `pools/${pid}/private/roster`)) || {};
  let pushed = 0, waiting = 0, emailed = 0, budget = NUDGE_SEND_BUDGET, tok = null;
  for (const p of who) {
    const mine = { ...n, left: p.openLeft };
    await env.SESSIONS.put(`note:${pid}:${p.uid}`, JSON.stringify(mine), { expirationTtl: NOTE_TTL });
    const info = roster[p.uid] || {};
    const tokens = phoneTokens(info);
    const tz = info.tz || 'America/New_York';
    const quiet = tokens.length && nudgeQuiet(tz, now);
    const cost = tokens.length ? tokens.length : 1;
    if (quiet || budget < cost) {
      // Morning, or more than one request may send: the timer takes it from here.
      await env.SESSIONS.put(`nq:${quiet ? nextSeven(tz, now) : now}:${pid}:${p.uid}`, JSON.stringify(mine), { expirationTtl: 2 * 24 * 3600 });
      waiting++; continue;
    }
    budget -= cost;
    if (tokens.length) {
      tok = tok || await token(env);
      const m = nudgeText(mine, now);
      const res = await Promise.all(tokens.map(t => sendPush(env, tok, t, m.title, m.body, false, { tag: `nudge|${pid}|${wk}` })));
      if (res.includes('ok')) pushed++;
    } else {
      const to = await env.SESSIONS.get(`em:${p.uid}`);
      if (to && h.validEmail(to) && await sendNudgeEmail(env, to, nudgeText(mine, now))) emailed++;
    }
  }
  return J({ ok: true, at: now, n: who.length, pushed, waiting, emailed });
}
/* v1.86.0 "SEND ME A TEST FIRST" (Lee, Dec 9 2026). The message a player
   would get, sent only to whoever is running the league, now: to their
   phones if alerts are on, else by email. It is not a nudge: no claim, no
   record, no notes, nobody else hears anything, and the once-a-day nudge
   is still there afterwards. Quiet hours do not apply (they asked for it
   this minute). Three an hour per league, so it cannot become a pager. */
export const NUDGE_TESTS_PER_HOUR = 3;
async function nudgeTest(env, me, body, h, J) {
  const pid = String(body.pool || ''), wk = +body.week;
  if (!POOL_ID.test(pid) || !Number.isInteger(wk) || wk < 1 || wk > 30) return J({ error: 'bad_request' }, 400);
  const pool = await fsGet(env, `pools/${pid}`);
  if (!mayRun(me, pool)) return J({ error: 'forbidden' }, 403);
  if (!pool) return J({ error: 'no_such_league' }, 404);
  const now = Date.now();
  // The hourly limit first, so a refused test costs one read, not the week's counts.
  const key = `ntest:${pid}:${Math.floor(now / 3600e3)}`;
  const used = +(await env.SESSIONS.get(key)) || 0;
  if (used >= NUDGE_TESTS_PER_HOUR) return J({ error: 'too_many_tests' }, 429);
  const season = String(pool.season || env.SEASON || '2026');
  const w = await weekProgress(env, pid, season, wk);
  if (!(w.open > 0)) return J({ error: 'picks_closed' }, 409);
  await env.SESSIONS.put(key, String(used + 1), { expirationTtl: 2 * 3600 });

  // The same example the sheet shows: someone who has not started, so the
  // fullest message. Nobody unfinished: every open game still to pick.
  const who = w.players.filter(p => unfinished(p, w.tbOpen));
  const ex = who.find(p => !(p.picked > 0)) || who[0];
  const left = ex ? ex.openLeft : w.open;
  const m = nudgeText({ wk, left, lockAt: w.firstLock, game: w.game, league: String(pool.name || '') }, now);
  m.title = `${m.title} (test)`;

  const roster = (await fsGet(env, `pools/${pid}/private/roster`)) || {};
  const tokens = phoneTokens(roster[me.uid]);
  if (tokens.length) {
    const tok = await token(env);
    const res = await Promise.all(tokens.map(t => sendPush(env, tok, t, m.title, m.body, false, { tag: `nudgetest|${pid}|${wk}` })));
    const pushed = res.filter(r => r === 'ok').length;
    if (pushed) return J({ ok: true, by: 'push', pushed, devices: tokens.length });
    return J({ error: 'push_failed', devices: tokens.length }, 502);
  }
  const to = await env.SESSIONS.get(`em:${me.uid}`);
  if (!(to && h.validEmail(to))) return J({ error: 'no_way_to_reach' }, 409);
  if (!await sendNudgeEmail(env, to, m)) return J({ error: 'email_failed' }, 502);
  return J({ ok: true, by: 'email' });
}
async function lastNudge(env, pid) {
  try { const r = JSON.parse(await env.SESSIONS.get(`nrec:${pid}`) || 'null');
    return r && Number.isFinite(+r.at) ? { at: +r.at, wk: +r.wk || 0, n: +r.n || 0 } : null; } catch { return null; }
}

/** Only if alerts are off. Plain and short, from the app's own address. */
async function sendNudgeEmail(env, to, m) {
  if (!env.RESEND_KEY || !env.FROM_EMAIL) return false;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const link = String(env.APP_ORIGIN || '').replace(/\/+$/, '') + '/';
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${env.RESEND_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.FROM_EMAIL, to: [to], subject: `${m.title}: picks are still open`,
        text: `${m.body}\n\nOpen the app: ${link}\n\nYou get this by email because alerts are off on your phone.`,
        html: `<div style="font-family:-apple-system,Segoe UI,sans-serif;max-width:420px;margin:0 auto;padding:28px 22px">
          <div style="font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#6B6862;font-weight:700">${esc(m.title)}</div>
          <p style="font-size:16px;line-height:1.5;color:#15171B;margin:14px 0 20px">${esc(m.body)}</p>
          <a href="${esc(link)}" style="display:inline-block;background:#C8342A;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:10px">Open my picks</a>
          <p style="font-size:12px;color:#9A968E;margin-top:22px">You get this by email because alerts are off on your phone.</p></div>` }) });
    return r.ok;
  } catch (e) { console.log('nudge email failed', String(e)); return false; }
}

/* ---------- v1.71.0 REPORT A PROBLEM OR A NAME (Fable's list n19) ----------
   A player tells the owner something is not working, or that a player's
   or a league's name is not decent. It goes to the owner by email, with
   the app version and the kind of phone. Never anyone's picks.

   Names are looked up here, never taken from the phone, so a report cannot
   put words in the owner's inbox that the league does not actually show.
   The reporter must be in that league (or run it, or be the owner), and
   gets five reports an hour. */
const REPORT_KINDS = { bug: 'Something is not working', player: "A player's name", league: "A league's name" };
const REPORTS_PER_HOUR = 5;
const plainText = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim().slice(0, n);
/* Names are written by players (the rules check only length), so one could
   carry a line break and fake a "From:" line in the report: one line each. */
const oneLine = v => plainText(v, 80).replace(/\s+/g, ' ').trim();
const REPORTS_ALL_PER_HOUR = 60;

async function reportProblem(env, me, body, h, J) {
  const kind = String(body.kind || '');
  const pool = String(body.pool || '');
  /* A Firestore id may not be __x__ (reserved), so that is a bad request, not a 500. */
  if (!REPORT_KINDS[kind] || !/^[A-Za-z0-9_-]{1,40}$/.test(pool) || /^__.*__$/.test(pool)) return J({ error: 'bad_request' }, 400);
  const target = kind === 'player' ? String(body.target || '') : '';
  if (kind === 'player' && !/^u_[A-Za-z0-9]{1,40}$/.test(target)) return J({ error: 'bad_request' }, 400);
  const note = plainText(body.note, 500);
  if (kind === 'bug' && !note) return J({ error: 'say_what' }, 400);
  const version = /^v?\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(body.version || '')) ? String(body.version) : 'unknown';
  const device = plainText(body.device, 80).replace(/[^\w .,;:()\/+-]/g, '') || 'unknown';

  /* Burst guard first, before any read: the platform limiter counts across
     every edge at once (two a minute). The hourly count below is KV, which
     can lag between edges, so on its own a fast loop could slip past it. */
  if (!(await h.rateOk(env.REPORT_LIMITER, `report:${me.uid}`))) return J({ error: 'too_many' }, 429);
  /* A league that does not exist and one you are not in answer the same,
     so this cannot be used to find out which league ids exist. */
  const p = await fsGet(env, `pools/${pool}`);
  const mine = p ? await fsGet(env, `pools/${pool}/members/${me.uid}`) : null;
  if (!p) return J({ error: me.owner ? 'not_found' : 'forbidden' }, me.owner ? 404 : 403);
  if (!mine && p.ownerUid !== me.uid && !me.owner) return J({ error: 'forbidden' }, 403);
  let who = null;
  if (kind === 'player') {
    const m = await fsGet(env, `pools/${pool}/members/${target}`);
    if (!m) return J({ error: 'not_found' }, 404);
    who = oneLine(m.name) || 'Player';
  }
  const to = String(env.OWNER_EMAILS || '').split(',').map(x => x.trim()).filter(Boolean)[0];
  if (!to || !env.RESEND_KEY || !env.FROM_EMAIL) return J({ error: 'not_configured' }, 503);

  /* Counted before sending, so a refused or failed send still counts:
     a stuck button cannot become a flood. */
  const key = `report:${me.uid}`;
  let n = 0; try { n = +(await env.SESSIONS.get(key)) || 0; } catch {}
  if (n >= REPORTS_PER_HOUR) return J({ error: 'too_many' }, 429);
  /* And a ceiling for everyone together, so many accounts cannot flood the
     owner's inbox either. */
  let all = 0; try { all = +(await env.SESSIONS.get('report:all')) || 0; } catch {}
  if (all >= REPORTS_ALL_PER_HOUR) return J({ error: 'too_many' }, 429);
  try { await env.SESSIONS.put(key, String(n + 1), { expirationTtl: 3600 }); } catch {}
  try { await env.SESSIONS.put('report:all', String(all + 1), { expirationTtl: 3600 }); } catch {}

  const league = oneLine(p.name) || 'League';
  const reporter = (mine && oneLine(mine.name)) || me.email;
  const what = REPORT_KINDS[kind] + (kind === 'player' ? `: ${who}` : kind === 'league' ? `: ${league}` : '');
  const lines = [
    what, '',
    `League: ${league} (${pool})`,
    ...(kind === 'player' ? [`Player: ${who} (${target})`] : []),
    `From: ${reporter}, ${me.email} (${me.uid})`,
    `App: ${version} on ${device}`,
    '', note ? `Their note: ${note}` : 'No note.',
  ];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${env.RESEND_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.FROM_EMAIL, to: [to], subject: `Report: ${what}`.slice(0, 140), text: lines.join('\n'),
        html: `<div style="font-family:-apple-system,Segoe UI,sans-serif;max-width:460px;margin:0 auto;padding:24px 20px;color:#15171B">`
          + lines.map(l => l ? `<p style="margin:0 0 6px;font-size:14px;line-height:1.45">${esc(l)}</p>` : '<div style="height:8px"></div>').join('') + '</div>' }) });
    if (!r.ok) return J({ error: 'not_sent' }, 502);
  } catch (e) { console.log('report email failed', String(e)); return J({ error: 'not_sent' }, 502); }
  return J({ ok: true });
}

/* ---------- v1.72.0 LEAVE A LEAGUE, DELETE AN ACCOUNT (Fable's list n19) ----------
   Leaving takes the player out of everything about right now, in one
   commit: the membership record (so the database's own rules shut the
   door at once), their entry in the one-document roster, and their place
   in the reminders roster and the leagues index. It records them on the
   league document as former.{uid} = {name, at, del}, so past weeks keep
   their scores, shown with an asterisk, and nobody else's place changes.

   Deleting an account does that in every league, with no name kept
   ("Former player"), scrubs the name from the scored records, drops a
   commissioner record, and ends this sign-in. Picks stay, with no name on
   them, because the standings are added up from them. Refused while the
   person runs a league (hand it over first) and for the owner account. */
/* v1.72.0 ONE LEAGUE, LEFT. One read of everything it touches, then ONE
   all-or-nothing write, so a failure leaves nothing half done and a retry
   simply does it again. The league record is written only if nobody
   changed it since the read: a hand over to this player in the same
   moment cannot leave the league run by someone who is not in it.

   The person's past picks stay (standings are summed from them, so
   nobody else's place changes); the league record's former map names
   them, with an asterisk on the phone. With `del` the name goes too, from
   every record that holds it, and a league they left earlier is cleaned
   the same way. The index entry is kept, marked left, so a later delete
   still finds it.
   Returns 'left', 'none' (not in it, nothing to clean) or 'owner'. */
async function leaveOne(env, uid, pid, del, extra) {
  const P = `pools/${pid}`, rosterAt = `${P}/snapshots/roster`;
  const paths = [P, `${P}/members/${uid}`, rosterAt, `${P}/private/roster`];
  if (del) paths.push(`${P}/standings/${uid}`, `${P}/snapshots/standings`, `${P}/standings/_weeks`, `${P}/private/removed`);
  const [pool, mem, rs, pr, st, ss, wk, rmv] = await fsGetMany(env, paths);
  if (!pool) return 'none';
  const was = pool.former && typeof pool.former === 'object' && pool.former[uid] && typeof pool.former[uid] === 'object' ? pool.former[uid] : null;
  const named = !!(st || (ss && ss.rows && ss.rows[uid]) || (pr && Object.prototype.hasOwnProperty.call(pr, uid)));
  if (!mem && !(del && (was || named))) return 'none';
  if (pool.ownerUid === uid) return 'owner';
  const FP = 'Former player';
  const name = del ? null : String((mem && mem.name) || '').slice(0, 40);
  const at = !mem && was && was.at ? was.at : new Date();
  const joins = Array.isArray(pool.joins) ? pool.joins : [];
  const inJoins = joins.some(j => j && j.uid === uid);
  const w = [{ path: P, merge: true, ifTime: pool._ut, mask: [`former.${uid}`, ...(inJoins ? ['joins'] : [])],
    data: { former: { [uid]: { name, at, del: !!del } }, ...(inJoins ? { joins: joins.filter(j => !(j && j.uid === uid)) } : {}) } }];
  if (mem) w.push({ path: `${P}/members/${uid}`, delete: true });
  if (pr && Object.prototype.hasOwnProperty.call(pr, uid)) w.push({ path: `${P}/private/roster`, merge: true, mask: [uid], data: {} });   // no more reminders, and no name
  w.push({ path: playsPath(uid, pid), data: { season: String(pool.season || env.SEASON || '2026'), at: new Date(), left: true, gone: !!del } });
  if (del) {
    /* v1.86.0 (Fable's review, finding 7): a player removed and then
       deleting their account leaves nothing behind for Undo: their name,
       picture and phone tokens kept for it go too. */
    /* Only a bare mark stays, so the join code still refuses them if they
       sign up again with the same address (the commissioner removed them). */
    if (rmv && rmv[uid] && typeof rmv[uid] === 'object' && !rmv[uid].gone)
      w.push({ path: `${P}/private/removed`, merge: true, mask: [uid], data: { [uid]: { at: rmv[uid].at || new Date(), gone: true } } });
    if (st && st.name !== FP) w.push({ path: `${P}/standings/${uid}`, merge: true, mask: ['name'], data: { name: FP } });
    if (ss && ss.rows && ss.rows[uid] && ss.rows[uid].name !== FP)
      w.push({ path: `${P}/snapshots/standings`, merge: true, mask: [`rows.${uid}.name`], data: { rows: { [uid]: { name: FP } } } });
    if (wk) {
      const fix = l => Array.isArray(l) ? l.map(x => x && x.uid === uid ? { ...x, name: FP } : x) : l;
      const patch = {};
      for (const [k, v] of Object.entries(wk)) { if (k === '_id' || !v || typeof v !== 'object') continue;
        if ([...(Array.isArray(v.winners) ? v.winners : []), ...(Array.isArray(v.seconds) ? v.seconds : [])].some(x => x && x.uid === uid && x.name !== FP))
          patch[k] = { ...v, winners: fix(v.winners), seconds: fix(v.seconds) }; }
      /* The whole record, rewritten with the name swapped (week keys are
         numbers, which a field mask would need quoted), and only if the
         scorer has not written it since the read. */
      if (Object.keys(patch).length) { const { _id, ...rest } = wk; w.push({ path: `${P}/standings/_weeks`, ifTime: wk._ut, data: { ...rest, ...patch } }); }
    }
  }
  const inRoster = !!(rs && rs.members && typeof rs.members === 'object' && Object.prototype.hasOwnProperty.call(rs.members, uid));
  if (extra) w.push(...(typeof extra === 'function' ? extra(pool, mem, pr) : extra));
  if (inRoster) w.push({ path: rosterAt, merge: true, mask: [`members.${uid}`], data: {}, inc: { count: -1 } });
  const wrote = async () => { if (!(await fsCommit(env, w))) throw new Error('commit: not written'); };
  try { await wrote(); }
  catch (e) {
    if (!inRoster || e.code === 'stale') throw e;
    // The roster copy is a cache; if it will not take the change, drop it (the app reads members instead).
    w.pop(); w.push({ path: rosterAt, delete: true });
    await wrote();
  }
  return 'left';
}

/* ---------- v1.85.0 REMOVE A PLAYER, WITH UNDO (ROADMAP slice 4c) ----------
   Whoever runs the league (or the owner) takes a player out. It is the same
   as the player leaving (their picks and points stay on the board with an
   asterisk, reminders stop, their index says left), in the same write as a
   note in private/removed that stops the join code working for them and
   keeps what is needed to put them back: for 30 days, Undo restores the
   membership exactly as it was, picks and points never having moved.
   After 30 days the note stays, so the code still refuses them, and the
   commissioner can let them back in to join fresh. */
const UNDO_DAYS = 30;
async function runsCheck(env, me, body, h, J, kind) {
  const pid = String(body.pool || ''), uid = String(body.uid || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid) || /^__.*__$/.test(pid) || !/^u_[A-Za-z0-9_-]{1,60}$/.test(uid)) return { out: J({ error: 'bad_request' }, 400) };
  if (!(await h.rateOk(env.PINS_LIMITER, `${kind}:${me.uid}`))) return { out: J({ error: 'too_many' }, 429) };
  const pool = await fsGet(env, `pools/${pid}`);
  if (!pool) return { out: J({ error: 'not_found' }, 404) };
  if (!me.owner && pool.ownerUid !== me.uid) return { out: J({ error: 'forbidden' }, 403) };
  return { pid, uid, pool };
}
async function removePlayer(env, me, body, h, J) {
  const c = await runsCheck(env, me, body, h, J, 'rm'); if (c.out) return c.out;
  const { pid, uid, pool } = c;
  if (uid === me.uid) return J({ error: 'is_you' }, 409);
  if (uid === pool.ownerUid) return J({ error: 'runs_it' }, 409);
  const rmAt = `pools/${pid}/private/removed`;
  const had = await fsGet(env, rmAt);
  let name = '';
  const note = (p, mem, pr) => {
    if (!mem) return [];
    /* v1.85.0 review: who runs it is checked again on the read the write
       is guarded by, so a hand over in between cannot let the old
       commissioner's tap through. */
    if (!me.owner && p.ownerUid !== me.uid) throw Object.assign(new Error('not theirs'), { code: 'forbidden' });
    name = String(mem.name || '').slice(0, 40);
    /* Their reminder settings and phones (private/roster) go with them,
       kept here so Undo can put them back. */
    const rost = pr && pr[uid] && typeof pr[uid] === 'object' ? (({ _id, _ut, ...r }) => r)(pr[uid]) : null;
    const entry = { at: new Date(), by: me.uid, name, joinedAt: mem.joinedAt || null, code: String(mem.code || ''),
      ...(typeof mem.photo === 'string' ? { photo: mem.photo } : {}), ...(Number.isInteger(p.seats && p.seats[uid]) ? { seat: p.seats[uid] } : {}),
      ...(rost ? { rost } : {}) };
    return [had ? { path: rmAt, merge: true, mask: [uid], data: { [uid]: entry } } : { path: rmAt, mustNotExist: true, data: { [uid]: entry } }];
  };
  let r;
  try { r = await leaveOne(env, uid, pid, false, note); }
  catch (e) {
    if (e.code === 'forbidden') return J({ error: 'forbidden' }, 403);
    if (e.code === 'stale' || /not written/.test(String(e && e.message))) return J({ error: 'try_again' }, 409);
    throw e;
  }
  if (r === 'owner') return J({ error: 'runs_it' }, 409);
  if (r !== 'left') return J({ error: 'not_member' }, 404);
  return J({ ok: true, pool: pid, uid, name, days: UNDO_DAYS });
}
async function restorePlayer(env, me, body, h, J) {
  const c = await runsCheck(env, me, body, h, J, 'rs'); if (c.out) return c.out;
  const { pid, uid } = c; let pool = c.pool;
  const rmAt = `pools/${pid}/private/removed`;
  const allow = body.mode === 'allow';
  for (let tries = 0; tries < 3; tries++) {
    if (!me.owner && pool.ownerUid !== me.uid) return J({ error: 'forbidden' }, 403);   // checked again on every read
    const [rm, mem, roster, pr, top] = await fsGetMany(env, [rmAt, `pools/${pid}/members/${uid}`, `pools/${pid}/snapshots/roster`, `pools/${pid}/private/roster`, `plays/${uid}`]);
    const e = rm && rm[uid] && typeof rm[uid] === 'object' ? rm[uid] : null;
    /* v1.86.0 an account that was deleted never comes back from Undo */
    const gone = (pool.former && pool.former[uid] && typeof pool.former[uid] === 'object' && pool.former[uid].del === true) || !!(e && e.gone);
    if (!e) return J({ error: 'not_removed' }, 404);
    /* Let back in: the code works for them again; they join fresh. */
    if (allow) { await fsCommit(env, [{ path: rmAt, merge: true, mask: [uid], data: {} }]); return J({ ok: true, pool: pid, uid, allowed: true }); }
    if (gone) return J({ error: 'not_removed' }, 404);       // a deleted account never comes back from Undo
    if (Date.now() - +new Date(e.at || 0) > UNDO_DAYS * 864e5) return J({ error: 'too_late' }, 410);
    if (mem) { await fsCommit(env, [{ path: rmAt, merge: true, mask: [uid], data: {} }]); return J({ ok: true, pool: pid, uid, name: String(mem.name || ''), already: true }); }
    const cap = Number.isInteger(pool.maxPlayers) && pool.maxPlayers > 0 ? pool.maxPlayers : LEGACY_MAX_PLAYERS;
    const rows = await fsQuery(env, `/pools/${pid}`, 'members');
    if (rows.length >= cap) return J({ error: 'league_full', max: cap }, 409);
    const name = String(e.name || 'Player').slice(0, 40);
    if (await nameTaken(env, pid, name, uid, rows)) return J({ error: 'player_name_taken', taken: name }, 409);
    /* Their picture as it is now (they may have changed it while out), else the one they had. */
    const pic = cleanPhoto(top && typeof top.photo === 'string' ? top.photo : (typeof e.photo === 'string' ? e.photo : null));
    const back = { name, photo: pic ? photoIn(pool, pic) : null, joinedAt: e.joinedAt || new Date(), code: String(e.code || '') };
    /* v1.85.0 review: their old seat if nobody has taken it meanwhile,
       otherwise the next free one, written down like a join's, so two
       people never share a seat. */
    const map = pool.seats && typeof pool.seats === 'object' ? pool.seats : {}, had = seatsFrom(rows, map);
    const taken = new Set(Object.values(had));
    const seat = Number.isInteger(e.seat) && e.seat > 0 && !taken.has(e.seat) ? e.seat : nextSeat(rows, map);
    const fix = rows.filter(m => map[m._id] !== had[m._id]).map(m => m._id);
    const seatsPatch = { [uid]: seat, ...Object.fromEntries(fix.map(u => [u, had[u]])) };
    const w = [{ path: `pools/${pid}/members/${uid}`, mustNotExist: true, data: back },
      /* the league record: no longer a former player, their seat, and the same guard as a join */
      { path: `pools/${pid}`, merge: true, mask: [`former.${uid}`, ...Object.keys(seatsPatch).map(u => `seats.${u}`)], data: { seats: seatsPatch }, inc: { joinRev: 1 }, ...(pool._ut ? { ifTime: pool._ut } : {}) },
      { path: rmAt, merge: true, mask: [uid], data: {} },
      { path: playsPath(uid, pid), data: { season: String(pool.season || env.SEASON || '2026'), at: new Date(), ...(pool.public === true ? { public: true } : {}) } }];
    if (roster && roster.members) w.push({ path: `pools/${pid}/snapshots/roster`, merge: true, mask: [`members.${uid}`], data: { members: { [uid]: back } }, inc: { count: 1 } });
    /* their reminders and phones, as they were */
    if (pr && e.rost && typeof e.rost === 'object') w.push({ path: `pools/${pid}/private/roster`, merge: true, mask: [uid], data: { [uid]: e.rost } });
    try { if (await fsCommit(env, w)) return J({ ok: true, pool: pid, uid, name, seat }); }
    catch (err) { if (err.code !== 'stale' && !/NOT_FOUND/.test(String(err && err.message))) throw err; }
    pool = await fsGet(env, `pools/${pid}`); if (!pool) return J({ error: 'not_found' }, 404);
  }
  return J({ error: 'try_again' }, 409);
}
async function listRemoved(env, me, url, J) {
  const pid = String(url.searchParams.get('pool') || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid) || /^__.*__$/.test(pid)) return J({ error: 'bad_request' }, 400);
  const [pool, rm] = await fsGetMany(env, [`pools/${pid}`, `pools/${pid}/private/removed`]);
  if (!pool) return J({ error: 'not_found' }, 404);
  if (!me.owner && pool.ownerUid !== me.uid) return J({ error: 'forbidden' }, 403);
  const now = Date.now();
  const list = Object.entries(rm || {}).filter(([k, v]) => /^u_/.test(k) && v && typeof v === 'object' && !v.gone)
    .map(([uid, v]) => { const at = +new Date(v.at || 0); return { uid, name: String(v.name || 'Player'), at: new Date(at).toISOString(),
      left: Math.max(0, Math.ceil((at + UNDO_DAYS * 864e5 - now) / 864e5)) }; })
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
  return J({ ok: true, pool: pid, removed: list, days: UNDO_DAYS });
}

/* ---------- v1.85.0 THE COMMISSIONER'S NOTE (ROADMAP slice 4d) ----------
   POST {pool, text}. One short line the person who runs a league puts at
   the top of everyone's app ("Picks lock early Thursday", "Dues by week
   3"). Only they, or the owner, can set it. It is checked against the same
   word list as names, kept to NOTICE_MAX characters, and stored on the
   league record as notice {text, at, by}, which every member already
   reads, so nothing new is opened to anyone. An empty text takes it down.
   Each phone shows it until that person closes it or NOTICE_DAYS pass;
   a new note (a new `at`) shows again even to someone who closed the old. */
export const NOTICE_MAX = 140, NOTICE_DAYS = 7;
export function cleanNotice(raw) {
  if (typeof raw !== 'string') return null;
  const t = raw.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, ' ').replace(/\s+/g, ' ').trim();
  if ([...t].length > NOTICE_MAX) return null;
  return t;
}
async function setNotice(env, me, body, h, J) {
  const pid = String(body.pool || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid) || /^__.*__$/.test(pid)) return J({ error: 'bad_request' }, 400);
  const text = cleanNotice(body.text);
  if (text == null) return J({ error: typeof body.text === 'string' ? 'too_long' : 'bad_request', max: NOTICE_MAX }, 400);
  if (text && !cleanSentence(text)) return J({ error: 'bad_words' }, 400);
  if (!(await h.rateOk(env.PINS_LIMITER, `nt:${me.uid}`))) return J({ error: 'too_many' }, 429);
  const pool = await fsGet(env, `pools/${pid}`);
  if (!pool) return J({ error: 'not_found' }, 404);
  if (!me.owner && pool.ownerUid !== me.uid) return J({ error: 'forbidden' }, 403);
  const at = new Date();
  try {
    await fsCommit(env, [{ path: `pools/${pid}`, merge: true, mask: ['notice'],
      data: text ? { notice: { text, at, by: me.uid } } : {}, ifTime: pool._ut || undefined }]);
  } catch (e) {
    if (e && e.code === 'stale') return J({ error: 'try_again' }, 409);
    throw e;
  }
  return J({ ok: true, pool: pid, notice: text ? { text, at: at.toISOString() } : null, days: NOTICE_DAYS });
}

async function leaveLeague(env, me, body, h, J) {
  const pid = String(body.pool || '');
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(pid) || /^__.*__$/.test(pid)) return J({ error: 'bad_request' }, 400);
  let r;
  try { r = await leaveOne(env, me.uid, pid, false); }
  catch (e) { if (e.code === 'stale') return J({ error: 'try_again' }, 409); throw e; }
  if (r === 'owner') return J({ error: 'runs_it' }, 409);
  if (r !== 'left') return J({ error: 'not_member' }, 404);
  return J({ ok: true, pool: pid });
}

/* At most this many leagues are cleaned per tap, so one request stays
   well inside the Worker's limit on outside calls (two per league). The
   rest are done on the next tap: a league already cleaned is marked gone
   in the index and skipped. */
const DELETE_PER_CALL = 15;
/* v1.73.0 "Email me a code": the last step before a delete. Refused up
   front, with nothing sent, for the owner account and for anyone who still
   runs a league, so nobody types a code only to be told no. */
const maskEmail = e => { const [u, d] = String(e || '').split('@'); return u && d ? u[0] + '\u2022\u2022\u2022@' + d : ''; };
/* v1.78.0 review: anyone can start a league now, so someone who started
   one nobody joined must still be able to delete their account. A league
   whose only player is the person who runs it does not block it; deleting
   the account closes it (closeSolo). */
async function runsOthers(env, uid) {
  const runs = await fsQuery(env, '', 'pools', [['ownerUid', uid]]);
  const out = [];
  for (const p of runs) {
    const n = await fsCount(env, `/pools/${p._id}`, 'members');
    const solo = n === 0 || (n === 1 && !!(await fsGet(env, `pools/${p._id}/members/${uid}`)));
    out.push({ ...p, solo });
  }
  return out;
}
async function closeSolo(env, uid, p) {
  const w = [{ path: `pools/${p._id}`, merge: true, mask: ['ownerUid', 'closedAt'], data: { ownerUid: '', closedAt: new Date() }, ifTime: p._ut || undefined }];
  if (p.joinCode) w.push({ path: `joinCodes/${p.joinCode}`, delete: true });
  await fsCommit(env, w);   // the account's own leave (leaveOne) follows in the loop below
}
async function deleteCode(req, env, me, h, J) {
  if (me.owner) return J({ error: 'is_owner' }, 403);
  const runs = (await runsOthers(env, me.uid)).filter(p => !p.solo);
  if (runs.length) return J({ error: 'runs_league', leagues: runs.map(p => String(p.name || '')) }, 409);
  const r = await h.deleteCodeSend(env, req, me.email);
  if (r.error) return J({ error: r.error }, r.error === 'too_many' ? 429 : r.error === 'send_failed' ? 502 : 503);
  return J({ ok: true, to: maskEmail(me.email), throttled: !!r.throttled });
}

async function deleteAccount(req, env, me, body, h, J) {
  if (me.owner) return J({ error: 'is_owner' }, 403);
  const runsNow = async () => (await runsOthers(env, me.uid)).filter(p => !p.solo);
  let runs = await runsNow();
  if (runs.length) return J({ error: 'runs_league', leagues: runs.map(p => String(p.name || '')) }, 409);
  /* The emailed code, used once. A right code is remembered for ten
     minutes, so "tap again to finish" (a big account, or one league that
     could not be cleaned) never needs a second code. */
  const okKey = `delok:${me.uid}`;
  if (!(await env.SESSIONS.get(okKey))) {
    const code = String(body.code || '').trim();
    if (!/^\d{6}$/.test(code)) return J({ error: 'bad_code' }, 400);
    const c = await h.deleteCodeCheck(env, req, me.email, code);
    if (c === 'dead') return J({ error: 'code_dead' }, 400);
    if (c === 'too_many') return J({ error: 'too_many' }, 429);
    if (c === 'try_again') return J({ error: 'try_again' }, 503);
    if (c !== 'ok') return J({ error: 'wrong_code', left: c && c.left != null ? c.left : null }, 400);
    try { await env.SESSIONS.put(okKey, '1', { expirationTtl: 600 }); } catch (e) {}   // the code is right; a lost note only costs a retry its shortcut
  }
  /* Every league in the index, including ones left earlier, plus the one
     open on the phone in case the index missed it. */
  const rows = await fsQuery(env, `/plays/${me.uid}`, 'leagues');
  const ids = rows.filter(r => !r.gone).map(r => r._id);
  const cur = String(body.pool || '');
  if (/^[A-Za-z0-9_-]{1,40}$/.test(cur) && !/^__.*__$/.test(cur) && !rows.some(r => r._id === cur && r.gone)) ids.unshift(cur);
  /* Leagues only they play in are closed first, so leaving them works. */
  for (const p of (await runsOthers(env, me.uid)).filter(x => x.solo)) {
    try { await closeSolo(env, me.uid, p); if (!ids.includes(p._id)) ids.push(p._id); }
    catch (e) { console.log('delete account: solo league not closed', p._id, String(e)); return J({ error: 'try_again', left: 0 }, 503); }
  }
  const todo = [...new Set(ids)];
  let left = 0, failed = 0;
  for (const pid of todo.slice(0, DELETE_PER_CALL)) {
    let r;
    try { r = await leaveOne(env, me.uid, pid, true); }
    catch (e) { failed++; console.log('delete account: league not cleaned', pid, String(e)); continue; }
    if (r === 'left') left++;
    if (r === 'owner') failed++;          // handed to them a moment ago: refused below
    /* Nothing of theirs there (a league since deleted, or one they were
       removed from): mark the entry done, so the next tap moves on. */
    if (r === 'none') { try { await fsCommit(env, [{ path: playsPath(me.uid, pid), data: { season: String(env.SEASON || '2026'), at: new Date(), left: true, gone: true } }]); } catch (e) { failed++; } }
  }
  /* A league could have been started or handed to them while this ran. */
  runs = await runsNow();
  if (runs.length) return J({ error: 'runs_league', leagues: runs.map(p => String(p.name || '')) }, 409);
  if (failed || todo.length > DELETE_PER_CALL) return J({ error: 'try_again', left }, 503);
  if (await fsGet(env, `commissioners/${me.uid}`)) await fsCommit(env, [{ path: `commissioners/${me.uid}`, delete: true }]);
  /* v1.82.0 their picture goes with the account. */
  { const top = await fsGet(env, `plays/${me.uid}`);
    if (top && top.photo != null) await fsCommit(env, [{ path: `plays/${me.uid}`, merge: true, mask: ['photo'], data: {} }]); }
  await env.SESSIONS.delete(`em:${me.uid}`);                       // the email kept for alerts
  /* v1.84.0 (Fable's review) every sign-in made before now ends, on every phone */
  await env.SESSIONS.put(`sv:${me.uid}`, String(Date.now()), { expirationTtl: (h.SESSION_TTL || 90 * 24 * 3600) + 86400 });
  await env.SESSIONS.delete(okKey);
  /* This sign-in ends here; the phone signs out and reloads. */
  const sid = h.readCookie(req); if (sid) await env.SESSIONS.delete(`s:${sid}`);
  return J({ ok: true, left });
}

/** The note waiting for the person asking, in the league open on their phone. */
async function myNote(env, me, url, J) {
  const pid = String(url.searchParams.get('pool') || '');
  if (!POOL_ID.test(pid)) return J({ error: 'bad_request' }, 400);
  const raw = await env.SESSIONS.get(`note:${pid}:${me.uid}`);
  if (!raw) return J({ note: null });
  let n; try { n = JSON.parse(raw); } catch { return J({ note: null }); }
  return J({ note: { wk: +n.wk, at: +n.at, lockAt: n.lockAt == null ? null : +n.lockAt, game: String(n.game || ''), left: +n.left || 0 } });
}

/** auth.js's scheduled(): alerts and emails that waited (for 7 AM, or for
    a later request). Each is checked again first: picks for that week
    still open, this player still not finished, alerts read fresh (on:
    an alert to the phones they have now; off: an email instead). */
export async function sendWaitingNudges(env, now = Date.now(), h = null) {
  if (!env.SESSIONS || !env.SESSIONS.list) return 0;
  const due = [];
  let cursor;
  do {
    const page = await env.SESSIONS.list({ prefix: 'nq:', cursor });
    for (const k of page.keys) { const at = +k.name.split(':')[1]; if (at <= now) due.push(k.name); }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  let sent = 0, budget = NUDGE_SEND_BUDGET, tok = null;
  const seen = {};                                  // one look at each league and week per run
  for (const key of due) {
    const [, , pid, uid] = key.split(':');
    const raw = await env.SESSIONS.get(key);
    if (!raw) { await env.SESSIONS.delete(key); continue; }
    let q; try { q = JSON.parse(raw); } catch { await env.SESSIONS.delete(key); continue; }
    const sk = `${pid}|${q.wk}`;
    if (!seen[sk]) {
      const pool = await fsGet(env, `pools/${pid}`);
      seen[sk] = pool ? { w: await weekProgress(env, pid, String(pool.season || env.SEASON || '2026'), +q.wk),
        roster: (await fsGet(env, `pools/${pid}/private/roster`)) || {} } : { w: null, roster: {} };
    }
    const { w, roster } = seen[sk];
    const p = w && w.players.find(x => x.uid === uid);
    if (!w || !(w.open > 0) || !p || !unfinished(p, w.tbOpen)) { await env.SESSIONS.delete(key); continue; }
    const tokens = phoneTokens(roster[uid]);
    const cost = tokens.length || 1;
    if (budget < cost) break;                       // the next run takes the rest
    budget -= cost;
    await env.SESSIONS.delete(key);                 // once, even if the send fails
    const m = nudgeText({ ...q, left: p.openLeft, lockAt: w.firstLock, game: w.game }, now);
    if (tokens.length) {
      tok = tok || await token(env);
      const res = await Promise.all(tokens.map(t => sendPush(env, tok, t, m.title, m.body, false, { tag: `nudge|${pid}|${q.wk}` })));
      if (res.includes('ok')) sent++;
    } else {
      const to = await env.SESSIONS.get(`em:${uid}`);
      if (to && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) && await sendNudgeEmail(env, to, m)) sent++;
    }
  }
  return sent;
}

/** A new person runs this league. Three fields change on the pool and
    nothing else: its players, picks, code and standings are untouched.
    `toUid` is a player IN that league, or the owner himself ("You, for
    now"), who may hold a league without playing in it. It does NOT make
    the new person a commissioner: they run this one league, and starting
    more stays a separate tap (Lee, Nov 11 2026). */
async function handOver(env, me, body, h, J) {
  const pid = String(body.pool || ''), toUid = String(body.toUid || '');
  const shaped = POOL_ID.test(pid) && /^u_[0-9a-f]{24}$/.test(toUid);
  if (!shaped && me.owner) return J({ error: 'bad_request' }, 400);
  const pool = shaped ? await fsGet(env, `pools/${pid}`) : null;
  if (!mayRun(me, pool)) return J({ error: 'forbidden' }, 403);
  if (!pool) return J({ error: 'no_such_league' }, 404);
  if (pool.public === true) return J({ error: 'public_fixed' }, 409);   // v1.78.0 nobody runs a public pool
  if (pool.ownerUid === toUid) return J({ ok: true, pool: pid, toUid, already: true });
  /* Only the owner may hold a league he does not play in ("You, for
     now"). Everyone else hands it to a player IN that league. */
  const holdIt = me.owner && toUid === me.uid;
  if (!holdIt && !(await fsGet(env, `pools/${pid}/members/${toUid}`))) {
    return J({ error: 'not_a_player' }, 409);
  }
  if (!me.owner && !(await h.rateOk(env.PINS_LIMITER, `hand:${me.uid}`))) return J({ error: 'too_many' }, 429);
  /* `handedBy` is who pressed the button. The app shows its "You now run"
     banner to the new person only when somebody else did the handing. */
  /* v1.72.0 only if the league is as it was read: a player leaving at the
     same moment must not end up running a league they are not in. */
  try {
    await fsCommit(env, [{ path: `pools/${pid}`, merge: true, ifTime: pool._ut,
      data: { ownerUid: toUid, prevOwnerUid: pool.ownerUid || null, handedAt: new Date(), handedBy: me.uid } }]);
  } catch (e) { if (e.code === 'stale') return J({ error: 'try_again' }, 409); throw e; }
  /* v1.49.1: tell the new person (Lee, Nov 11 2026). After the write,
     never before, and nothing that goes wrong here changes the answer:
     the league HAS been handed over. Not sent to someone who did the
     handing themselves. */
  let pushed = 0;
  if (toUid !== me.uid) {
    try { pushed = await tellNewRunner(env, pid, String(pool.name || ''), toUid); }
    catch (e) { console.log('hand over push failed', String(e)); }
  }
  return J({ ok: true, pool: pid, toUid, already: false, pushed });
}

/** "You now run Sunday Crew." to each phone the new person has alerts on
    for THIS league (their tokens in the league's alerts roster). Returns
    how many phones took it. Wording is Lee's banner line, split in two.
    Dead registrations are left for the reminder sender to clear, which
    already does that for the whole roster. */
export const HANDED_PUSH = name => ({ title: `You now run ${name || 'a league'}`, body: 'Your league tools are in the League tab.' });
async function tellNewRunner(env, pid, name, toUid) {
  return pushToPlayer(env, pid, toUid, HANDED_PUSH(name), `handed|${pid}`);
}
/** One notification to each phone ONE player has alerts on for this
    league (their tokens in the league's alerts roster): at most ten, each
    once, text only. Returns how many phones took it. */
async function pushToPlayer(env, pid, uid, msg, tag) {
  const roster = await fsGet(env, `pools/${pid}/private/roster`);
  const info = roster && roster[uid];
  const tokens = info && Array.isArray(info.tokens)
    ? [...new Set(info.tokens.filter(t => typeof t === 'string' && t))].slice(0, 10) : [];
  if (!tokens.length) return 0;
  const t = await token(env);
  const res = await Promise.all(tokens.map(tk => sendPush(env, t, tk, msg.title, msg.body, false, { tag })));
  return res.filter(x => x === 'ok').length;
}

/* v1.85.0 LEAGUES CLOSED (Lee, Dec 9 2026). Live moves onto this build
   mid-season with everyone in one pool: until next season it starts no new
   league and seats nobody in a public pool, whatever a page asks. Set by
   LEAGUES_OPEN = "false" in live's wrangler.toml; anything else is open. */
/* v1.86.0 (audit finding 5) "false", "0", "no" or "off", any case or spacing, all mean closed. */
const leaguesClosed = env => ['false', '0', 'no', 'off'].includes(String(env.LEAGUES_OPEN || '').trim().toLowerCase());

async function createLeague(env, me, body, h, J) {
  if (leaguesClosed(env)) return J({ error: 'leagues_closed' }, 403);
  /* v1.78.0 (Lee, Dec 3 2026): anyone may start a league. The guards are
     the ones that were always here: a clean name, three leagues a season
     per person, and the per-person limiter on tries. */
  const name = validLeagueName(body.name);
  if (!name) return J({ error: 'bad_name' }, 400);
  const displayName = validPlayerName(body.displayName);
  if (!displayName) return J({ error: 'bad_display_name' }, 400);
  if (!(await h.rateOk(env.PINS_LIMITER, `mk:${me.uid}`))) return J({ error: 'too_many' }, 429);

  const season = String(env.SEASON || '2026');
  const mine = await myLeagues(env, me.uid);
  if (mine.length >= LEAGUES_PER_COMMISSIONER) {
    return J({ error: 'league_limit', limit: LEAGUES_PER_COMMISSIONER }, 409);
  }
  if (mine.some(p => String(p.name || '').toLowerCase() === name.toLowerCase())) {
    return J({ error: 'name_taken' }, 409);
  }

  /* Pool, code, the commissioner's own membership and an empty roster,
     together or not at all. A pool whose owner is not a member is the
     locked door with the key on the far side (scripts/test/README.md). */
  const now = new Date();
  /* v1.82.0 their picture comes with them (a league they start is private). */
  let photo = null;
  try { const top = await fsGet(env, `plays/${me.uid}`); photo = cleanPhoto(top && top.photo) || null; } catch (e) { photo = null; }
  for (let attempt = 0; attempt < 4; attempt++) {
    const id = newId(), code = newCode();
    const made = await fsCommit(env, [
      { path: `joinCodes/${code}`, mustNotExist: true, data: { poolId: id } },
      { path: `pools/${id}`, mustNotExist: true, data: {
          name, season, joinCode: code, ownerUid: me.uid, maxPlayers: MAX_PLAYERS,
          createdAt: now, via: 'desk',
          /* v1.76.0: a new league has no archive, so phones never ask for one
             (getArchive in firebase-init.js). archive_pool.py keeps it. */
          archive: 'none',
          seats: { [me.uid]: 1 } } },   // v1.80.0 whoever starts it has seat 1
      { path: `pools/${id}/members/${me.uid}`, mustNotExist: true,
        data: { name: displayName, photo, joinedAt: now, code } },
      { path: `pools/${id}/private/roster`, mustNotExist: true, data: {} },
      { path: playsPath(me.uid, id), data: { season, at: now } },
      // v1.60.0 the one-document roster (scripts/roster_doc.py), from the first moment.
      { path: `pools/${id}/snapshots/roster`, data: { v: 1, count: 1, builtAt: now,
          members: { [me.uid]: { name: displayName, photo, joinedAt: now, code } } } },
    ]);
    if (made) return J({ ok: true, poolId: id, code, name });
  }
  return J({ error: 'try_again' }, 503);
}

async function joinLeague(env, me, body, h, J) {
  const code = String(body.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return J({ error: 'bad_code' }, 400);
  const name = validPlayerName(body.name);
  /* Codes are guessable only by trying them, so trying is what is limited.
     Per person, atomic, the same limiter that guards sign-in codes. */
  if (!(await h.rateOk(env.PINS_LIMITER, `join:${me.uid}`))) return J({ error: 'too_many' }, 429);

  const look = await fsGet(env, `joinCodes/${code}`);
  if (!look || !look.poolId) return J({ error: 'no_such_code' }, 404);
  const pid = look.poolId;
  let pool = await fsGet(env, `pools/${pid}`);
  if (!pool || pool.joinCode !== code) return J({ error: 'no_such_code' }, 404);
  /* v1.78.0 review: a public pool is joined only through /public, which
     keeps its rules (two weeks open, removed and former players). */
  if (pool.public === true && !(await fsGet(env, `pools/${pid}/members/${me.uid}`))) return J({ error: 'public_pool' }, 409);

  // Already in: say so and change nothing. The invite link gets tapped twice.
  const mine = await fsGet(env, `pools/${pid}/members/${me.uid}`);
  if (mine) {
    await keepPlays(env, me.uid, pid, pool);
    return J({ ok: true, poolId: pid, already: true, name: String(pool.name || ''), players: null,
      ...(pool.seats && Number.isInteger(pool.seats[me.uid]) ? { seat: pool.seats[me.uid] } : {}) });
  }
  /* v1.86.0 (Fable's review, finding 6): the name is checked only for
     someone joining. A player already in is let back in above under the
     name they have, whatever this phone sent with the code. */
  if (!name) return J({ error: 'bad_name' }, 400);
  // Removed by the commissioner: the code no longer works for this person.
  const removed = await fsGet(env, `pools/${pid}/private/removed`);
  if (removed && removed[me.uid]) return J({ error: 'removed' }, 403);

  /* v1.84.0 counted again whenever another join or leave got in first */
  for (let tries = 0; ; tries++) {
    /* v1.77.0 review: a league with no maxPlayers of its own (the main pool,
       anything made before the field) keeps the old 60. */
    const cap = Number.isInteger(pool.maxPlayers) && pool.maxPlayers > 0 ? pool.maxPlayers : LEGACY_MAX_PLAYERS;
    /* v1.79.0 the name is checked once the league is known and has room, so
       the person is asked for another name only when it can actually help. */
    const rows = await fsQuery(env, `/pools/${pid}`, 'members'), count = rows.length;
    /* a double tap: the other tap got them in meanwhile */
    if (rows.some(m => m._id === me.uid)) { await keepPlays(env, me.uid, pid, pool);
      return J({ ok: true, poolId: pid, already: true, name: String(pool.name || ''), players: null,
        ...(pool.seats && Number.isInteger(pool.seats[me.uid]) ? { seat: pool.seats[me.uid] } : {}) }); }
    if (count >= cap) return J({ error: 'league_full', max: cap }, 409);
    if (await nameTaken(env, pid, name, me.uid, rows))
      return J({ error: 'player_name_taken', league: String(pool.name || ''), taken: name }, 409);
    let r;
    try { r = await joinInto(env, me, pid, pool, code, name, count, rows); }
    catch (e) {
      if (e.code !== 'stale') throw e;
      if (tries >= 3) return J({ error: 'try_again' }, 503);
      pool = await fsGet(env, `pools/${pid}`);
      if (!pool || pool.joinCode !== code) return J({ error: 'no_such_code' }, 404);
      continue;
    }
    /* v1.80.0 the ticket: your seat, and who runs the league ("Invited by"). */
    const boss = rows.find(m => m._id === pool.ownerUid);
    return J({ ok: true, poolId: pid, already: !r.fresh, name: String(pool.name || ''), players: r.fresh ? count + 1 : null,
      seat: r.seat, by: boss ? String(boss.name || '') : '', seats: cap });
  }
}

/* The membership, the roster copy, the join notice and the index: one
   player into one league that has already been checked (code, removed,
   seats). Shared by a code join and a public pool. */
async function joinInto(env, me, pid, pool, code, name, count, rows) {
  const at = new Date();
  if (!rows) rows = await fsQuery(env, `/pools/${pid}`, 'members');
  const others = rows.filter(m => m._id !== me.uid), map = pool.seats || {};
  const seat = nextSeat(others, map), had = seatsFrom(others, map);
  /* v1.82.0 their picture comes with them into a new league. */
  let photo = null;
  try { const top = await fsGet(env, `plays/${me.uid}`); photo = photoIn(pool, cleanPhoto(top && top.photo)); } catch (e) { photo = null; }
  const mem = { name, photo, joinedAt: at, code };
  const join = [{ path: `pools/${pid}/members/${me.uid}`, mustNotExist: true, data: mem }];
  /* The new seat, and any seat worked out from the join order, written on
     the league record so none of them moves later. */
  const fix = others.filter(m => map[m._id] !== had[m._id]).map(m => m._id);
  const seatsPatch = { [me.uid]: seat, ...Object.fromEntries(fix.map(u => [u, had[u]])) };
  /* v1.60.0 the one-document roster (scripts/roster_doc.py): the new player
     goes into it in the SAME write that makes them a member, so the two
     cannot disagree. Only when the league has one: a league whose roster
     document is not built yet is read the old way by the app, and
     backfill_snapshots.py builds it. */
  const rosterAt = `pools/${pid}/snapshots/roster`;
  const withRoster = !!(await fsGet(env, rosterAt));
  if (withRoster) join.push({ path: rosterAt, merge: true, mask: [`members.${me.uid}`],
                              data: { members: { [me.uid]: mem } }, inc: { count: 1 } });
  /* v1.84.0 (Fable's review) the seats go in the SAME write, and that write
     only lands if the league record is exactly as it was when the seats
     were counted. Two people taking the last seat at the same moment: one
     gets in, the other's write is refused as stale and the caller counts
     again. Every join and every leave touches the league record, so the
     cap is exact. (One exception: remove_member.py's restore, an owner
     action by hand, adds a player back without it.) */
  /* joinRev always moves, so the write always changes the record, even
     when the seat it writes is the one already there (someone rejoining
     the seat they left): Firestore keeps the old write time for a write
     that changes nothing, and that would let a second join slip past. */
  /* v1.86.0 (review) someone who left or deleted their account and joins
     again is no longer a former player. */
  const wasFormer = !!(pool.former && typeof pool.former === 'object' && pool.former[me.uid]);
  const seatsWrite = { path: `pools/${pid}`, merge: true, mask: [...Object.keys(seatsPatch).map(u => `seats.${u}`), ...(wasFormer ? [`former.${me.uid}`] : [])], data: { seats: seatsPatch },
    inc: { joinRev: 1 }, ...(pool._ut ? { ifTime: pool._ut } : {}) };
  let fresh;
  try { fresh = await fsCommit(env, [...join, seatsWrite]); }
  catch (e) {
    if (e.code === 'stale') throw e;     // someone else changed the league: count again
    /* The combined write failed (the roster document vanished, or any
       other error). The membership is what matters, but the roster copy
       must never be left without this player while its count still adds
       up: every phone would trust it. So the membership goes in together
       with DELETING the copy (a delete has no precondition). Phones then
       read the member documents until backfill_snapshots.py rebuilds it. */
    if (!withRoster) throw e;
    fresh = await fsCommit(env, [join[0], seatsWrite, { path: rosterAt, delete: true }]);
  }
  /* v1.50.0 (Lee, Nov 12 2026): tell whoever runs the league. After the
     membership is written, never before, and nothing that goes wrong
     here changes the answer: the player IS in. */
  if (fresh && pool.public !== true) {   // a public pool has nobody running it to tell
    try { await noteJoin(env, pid, pool, me.uid, name, at, count + 1); }
    catch (e) { console.log('join notice failed', String(e)); }
  }
  await keepPlays(env, me.uid, pid, pool);
  return { fresh: !!fresh, seat };
}

/* ---------- v1.78.0 PUBLIC POOLS (Lee, Dec 3 2026) ----------
   For someone with no code and no league of their own: one tap puts them
   in a public pool. 40 seats, a random football name, both half-season
   races, nobody running it. A pool takes new players until two weeks of
   its games have been played, so nobody lands far behind: after that the
   next player starts a fresh pool ("late start"). Missing three weeks in
   a row gives the seat back (score_week.py, idle_public). */
export const PUBLIC_NAMES = ['Red Zone Regulars', 'Two-Minute Drill', 'Blitz Club', 'Hail Mary Hall', 'Fourth and Long',
  'Pick Six Society', 'Goal Line Gang', 'Hard Count', 'Audible Club', 'Coffin Corner', 'Onside Kick', 'Flea Flicker',
  'Blind Side', 'Statue of Liberty', 'Prevent Defense', 'End Zone Crew', 'Sunday Sheet', 'Gridiron Grinders'];
export const PUBLIC_SEATS = 40;
export const PUBLIC_OPEN_WEEKS = 2;
const ROMAN = ['', '', ' II', ' III', ' IV', ' V', ' VI', ' VII', ' VIII', ' IX', ' X'];
/* The first kickoff of each week, from the season schedule document. */
export function weekStarts(games) {
  const out = {};
  for (const g of Array.isArray(games) ? games : []) {
    const w = +g.wk, t = +new Date(g.kickoff);
    if (!Number.isInteger(w) || !Number.isFinite(t)) continue;
    if (!(w in out) || t < out[w]) out[w] = t;
  }
  return out;
}
/* The week whose games are next (a week that has started counts until its
   last game, so this is the first week with a kickoff still to come). */
export function weekNow(games, now) {
  let w = null;
  for (const g of Array.isArray(games) ? games : []) {
    const t = +new Date(g.kickoff), k = +g.wk;
    if (Number.isFinite(t) && Number.isInteger(k) && t > now && (w === null || k < w)) w = k;
  }
  return w === null ? SEASON_WEEKS + 1 : w;
}
/* Until when a pool made now takes players: the first kickoff two weeks
   after the week it starts in. Past the last week, a week after it. */
export function publicUntil(games, now) {
  const starts = weekStarts(games), w = weekNow(games, now), end = w + PUBLIC_OPEN_WEEKS;
  if (starts[end]) return { startWeek: Math.min(w, SEASON_WEEKS), until: new Date(starts[end]) };
  const last = Math.max(now, ...Object.values(starts).filter(Number.isFinite));
  return { startWeek: Math.min(w, SEASON_WEEKS), until: new Date(last + 7 * 864e5) };
}
/* A name nobody else has this season; the list again with II, III after. */
export function publicName(used, rnd = Math.random) {
  const taken = new Set((used || []).map(n => String(n || '').toLowerCase()));
  for (let round = 1; round < ROMAN.length; round++) {
    const free = PUBLIC_NAMES.map(n => n + ROMAN[round]).filter(n => !taken.has(n.toLowerCase()));
    if (free.length) return free[Math.floor(rnd() * free.length) % free.length];
  }
  return 'Public Pool ' + (taken.size + 1);
}
async function joinPublic(env, me, body, h, J) {
  if (leaguesClosed(env)) return J({ error: 'leagues_closed' }, 403);
  const name = validPlayerName(body.name);
  if (!name) return J({ error: 'bad_name' }, 400);
  if (!(await h.rateOk(env.PINS_LIMITER, `pub:${me.uid}`))) return J({ error: 'too_many' }, 429);
  const season = String(env.SEASON || '2026');
  const now = Date.now();
  const say = (pid, pool, players, already, seat) => J({ ok: true, poolId: pid, name: String(pool.name || ''), players,
    seats: +pool.maxPlayers || PUBLIC_SEATS, startWeek: +pool.startWeek || 1, already, ...(seat ? { seat } : {}) });

  /* Already in one this season: that one, nothing new. */
  const mine = (await fsQuery(env, `/plays/${me.uid}`, 'leagues')).filter(r => r.public === true && !r.left && String(r.season || '') === season);
  for (const r of mine) {
    const [pool, mem] = await fsGetMany(env, [`pools/${r._id}`, `pools/${r._id}/members/${me.uid}`]);
    if (pool && mem && pool.public === true && String(pool.season || '') === season)
      return say(r._id, pool, await fsCount(env, `/pools/${r._id}`, 'members'), true, pool.seats && Number.isInteger(pool.seats[me.uid]) ? pool.seats[me.uid] : 0);
  }

  const all = await fsQuery(env, '', 'pools', [['public', true], ['season', season]]);
  const open = all.filter(p => +new Date(p.joinUntil || 0) > now && !(p.former && p.former[me.uid]))
    .sort((a, b) => (+new Date(a.createdAt || 0)) - (+new Date(b.createdAt || 0)));
  for (let pool of open) {
    const pid = pool._id, cap = +pool.maxPlayers || PUBLIC_SEATS;
    const removed = await fsGet(env, `pools/${pid}/private/removed`);
    if (removed && removed[me.uid]) continue;
    /* v1.84.0 the seat count is exact: a stale write means someone else got
       in first, so this pool is read and counted again (twice at most). */
    let tries = 0;
    for (; tries < 3; tries++) {
      /* the league record first (its write time guards the seat), then the count */
      pool = await fsGet(env, `pools/${pid}`);
      if (!pool || pool.public !== true) break;
      const rows = await fsQuery(env, `/pools/${pid}`, 'members'), count = rows.length;
      /* a double tap: the other tap got them in meanwhile */
      if (rows.some(m => m._id === me.uid)) return say(pid, pool, count, true, pool.seats && Number.isInteger(pool.seats[me.uid]) ? pool.seats[me.uid] : 0);
      if (count >= cap) break;
      // v1.79.0 a public pool with this name already in it: try the next one.
      if (await nameTaken(env, pid, name, me.uid, rows)) break;
      try {
        const { fresh, seat } = await joinInto(env, me, pid, pool, String(pool.joinCode || ''), name, count, rows);
        return say(pid, pool, fresh ? count + 1 : count, !fresh, seat);
      } catch (e) {
        if (e.code !== 'stale') throw e;      // someone else got in first: read and count again
      }
    }
    /* a pool with room that stayed busy: try again, rather than spill into another */
    if (tries >= 3) return J({ error: 'try_again' }, 503);
  }

  /* None with a seat: a new one. */
  const sched = await fsGet(env, `seasons/${season}/meta/schedule`);
  const { startWeek, until } = publicUntil(sched && sched.games, now);
  const pname = publicName(all.map(p => p.name));
  const at = new Date(now);
  for (let attempt = 0; attempt < 4; attempt++) {
    const id = newId(), code = newCode();
    const pool = { name: pname, season, joinCode: code, ownerUid: '', public: true, races: true, customRaces: [],
      maxPlayers: PUBLIC_SEATS, startWeek, joinUntil: until, createdAt: at, via: 'public', archive: 'none' };
    const made = await fsCommit(env, [
      { path: `joinCodes/${code}`, mustNotExist: true, data: { poolId: id } },
      { path: `pools/${id}`, mustNotExist: true, data: pool },
      { path: `pools/${id}/private/roster`, mustNotExist: true, data: {} },
      { path: `pools/${id}/snapshots/roster`, data: { v: 1, count: 0, builtAt: at, members: {} } },
    ]);
    if (!made) continue;
    /* read back, so this first join is guarded like every other */
    const madePool = await fsGet(env, `pools/${id}`) || pool;
    let r;
    try { r = await joinInto(env, me, id, madePool, code, name, 0, []); }
    catch (e) { if (e.code === 'stale') return J({ error: 'try_again' }, 503); throw e; }
    return say(id, madePool, 1, !r.fresh, r.seat);
  }
  return J({ error: 'try_again' }, 503);
}

/* ---------- v1.59.0 THE LEAGUES I PLAY IN (Lee, Nov 2026) ----------
   A player in two leagues needs to see both and switch. Membership lives
   under each league (pools/{id}/members/{uid}), and Firestore cannot ask
   "which leagues is this uid a member of" without reading every league.
   So the desk keeps a small index: plays/{uid}/leagues/{poolId}, written
   when someone joins or starts a league. Only the desk (admin key) can
   read or write it: firestore.rules refuses every phone read and write
   under /plays.

   The index is a HINT, never the truth. Every league it names is checked
   against the real membership record before it is shown, so a removed
   player, a deleted league or an old season simply drops out. A missing
   entry heals itself: the app sends the league it has open (?current=),
   and if this person really is a member there it is added.
   Writing the index never changes a join's answer: the player IS in. */
export const PLAYS_SHOWN = 12;   // 1 query + 3 reads each stays well inside 50 calls
const playsPath = (uid, pid) => `plays/${uid}/leagues/${pid}`;
async function keepPlays(env, uid, pid, pool) {
  try { await fsCommit(env, [{ path: playsPath(uid, pid), data: { season: String(pool && pool.season || env.SEASON || '2026'), at: new Date(),
    ...(pool && pool.public === true ? { public: true } : {}) } }]); }
  catch (e) { console.log('plays index write failed', String(e)); }
}
async function leaguesIPlay(env, me, url, h) {
  /* Each ask can cost up to 37 reads, so it is limited per person, the
     same atomic limiter joins use. Over the limit: an empty answer the
     app treats like any failed ask (it keeps what it already shows). */
  if (h && !(await h.rateOk(env.PINS_LIMITER, `mine:${me.uid}`))) return { error: 'too_many' };
  const season = String(env.SEASON || '2026');
  const rows = (await fsQuery(env, `/plays/${me.uid}`, 'leagues')).filter(r => !r.left);   // v1.72.0 kept, marked left
  const ids = rows.filter(r => String(r.season || '') === season)
    .sort((a, b) => (+new Date(b.at || 0)) - (+new Date(a.at || 0))).map(r => r._id);
  const indexed = new Set(ids);
  const cur = String(url.searchParams.get('current') || '');
  const curOk = /^[A-Za-z0-9]{6,40}$/.test(cur);
  if (curOk && !indexed.has(cur)) ids.unshift(cur);
  const all = [...new Set(ids)], look = all.slice(0, PLAYS_SHOWN);
  const stale = [];
  const out = (await Promise.all(look.map(async id => {
    try {
      const [pool, member] = await Promise.all([fsGet(env, `pools/${id}`), fsGet(env, `pools/${id}/members/${me.uid}`)]);
      if (!pool || !member || String(pool.season || '') !== season) { if (indexed.has(id)) stale.push(id); return null; }
      if (id === cur && !indexed.has(cur)) await keepPlays(env, me.uid, id, pool);
      return { id, name: String(pool.name || ''), players: await fsCount(env, `/pools/${id}`, 'members'),
               runs: pool.ownerUid === me.uid, ...(pool.public === true ? { public: true } : {}) };
    } catch (e) { return null; }   // one league that cannot be read never hides the others
  }))).filter(Boolean);
  /* An entry for a league I am no longer in is removed, so it stops taking
     one of the twelve places. One write, and only when there is one. */
  if (stale.length) { try { await fsCommit(env, stale.map(id => ({ path: playsPath(me.uid, id), delete: true }))); } catch (e) {} }
  out.sort((a, b) => (a.id === cur ? -1 : b.id === cur ? 1 : a.name.localeCompare(b.name)));
  return { leagues: out, more: all.length > PLAYS_SHOWN };
}

/** "(name) joined (league)" for the person who runs it.
    1. The last ten joins are kept on the league record, which the app
       already reads at every open, so the notice on the commissioner's
       next open costs no extra read. Names only: nothing here that a
       player in the league cannot already see on the Grid.
    2. One notification to each phone the commissioner has alerts on for
       this league. Not sent when the person joining runs the league. */
export const JOINS_KEPT = 10;
export const JOINED_PUSH = (who, league, n) => ({ title: `${who} joined ${league || 'your league'}`,
  body: n === 1 ? '1 player is in.' : `${n} players are in.` });
async function noteJoin(env, pid, pool, uid, name, at, players) {
  const before = Array.isArray(pool.joins) ? pool.joins.filter(j => j && typeof j === 'object' && j.uid !== uid) : [];
  const joins = [...before, { uid, name, at }].slice(-JOINS_KEPT);
  await fsCommit(env, [{ path: `pools/${pid}`, data: { joins }, merge: true }]);
  const boss = String(pool.ownerUid || '');
  if (!boss || boss === uid) return 0;
  return pushToPlayer(env, pid, boss, JOINED_PUSH(name, String(pool.name || ''), players), `joined|${pid}|${uid}`);
}


/* ---------- v1.57.0 SAFETY: IS SCORING STUCK? (Lee, Nov 17 2026) ----------
   Run by auth.js's timer every ten minutes. Lee's rule for "stale":
     A  a game kicked off more than 20 minutes ago, is not final, and the
        score pull has gone quiet for 10 minutes, seen on two checks in a
        row (one missed pull on a busy Sunday is normal and must not email
        anyone). Only games that kicked off in the last 6 hours count, so a
        postponed game cannot set it off all Sunday.
     B  every game of a week is final, the last one went final more than
        30 minutes ago, and that WEEK has not been scored since. A game
        with no finalAt (made final some other way) counts as final 2.5
        hours after kickoff, the shortest a game can be, so a quick
        scoring run is never mistaken for a missed one.
     C  a week's last scoring run could not score one or more leagues. It
        stays until that week is scored cleanly (up to 14 days).
     D  the check itself could not run, or the schedule is missing.
   Lee gets an email when what is wrong changes, and a reminder every 6
   hours while it lasts. The owner's app shows it (GET /health). Players
   are never told.

   READS: the season schedule (one document), the games of the week or two
   around now, ops/scores_{season} (the heartbeat score_week.py writes on
   every good pull) and ops/health_{season} (per week, what scoring did). */
export const STALE = { kicked: 20 * 60e3, quiet: 10 * 60e3, window: 6 * 3600e3, scored: 30 * 60e3,
  shortest: 2.5 * 3600e3, remind: 6 * 3600e3, keep: 14 * 864e5, refresh: 3600e3 };
const ms = v => v instanceof Date ? v.getTime() : (Number.isFinite(+v) ? +v : NaN);

async function findIssues(env, now) {
  const season = String(env.SEASON || '2026');
  const issues = [];
  const sched = await fsGet(env, `seasons/${season}/meta/schedule`);
  const all = (sched && Array.isArray(sched.games)) ? sched.games : [];
  if (!all.length) issues.push({ kind: 'monitor', text: `The season schedule (seasons/${season}/meta/schedule) is missing, so scoring cannot be checked.` });
  const near = [...new Set(all.filter(g => { const k = ms(g.kickoff); return k <= now && now - k < 48 * 3600e3; }).map(g => +g.wk).filter(Number.isInteger))];
  const games = (await Promise.all(near.map(wk => fsQuery(env, `/seasons/${season}`, 'games', [['wk', wk]])))).flat();
  const beat = await fsGet(env, `ops/scores_${season}`), health = await fsGet(env, `ops/health_${season}`);
  const beatAt = beat ? ms(beat.at) : NaN;
  const weeks = health && health.weeks && typeof health.weeks === 'object' ? health.weeks : {};
  const name = g => g.away && g.home ? `${g.away} @ ${g.home}` : g._id;

  const on = games.filter(g => { const k = ms(g.kickoff); return g.status !== 'final' && now - k > STALE.kicked && now - k < STALE.window; });
  const quiet = on.length && !(now - beatAt <= STALE.quiet);
  const since = +(await env.SESSIONS.get('health:quiet') || 0);
  if (quiet && !since) await env.SESSIONS.put('health:quiet', String(now), { expirationTtl: 24 * 3600 });
  if (!quiet && since) await env.SESSIONS.delete('health:quiet');
  if (quiet && since && now - since >= STALE.quiet - 60e3) {
    const mins = Number.isFinite(beatAt) ? Math.round((now - beatAt) / 60e3) : null;
    issues.push({ kind: 'scores', text: `Scores have not updated ${mins == null ? 'at all' : `for ${mins} min`} while ${on.length} ${on.length === 1 ? 'game is' : 'games are'} on (${on.slice(0, 3).map(name).join(', ')}).` });
  }
  for (const wk of near) {
    const w = games.filter(g => +g.wk === wk && g.kickoff);
    if (!w.length || w.some(g => g.status !== 'final')) continue;
    const last = Math.max(...w.map(g => Number.isFinite(ms(g.finalAt)) ? ms(g.finalAt) : ms(g.kickoff) + STALE.shortest));
    const scoredAt = weeks[wk] ? ms(weeks[wk].at) : NaN;
    if (now - last > STALE.scored && !(scoredAt >= last))
      issues.push({ kind: 'unscored', text: `Week ${wk} is final but the leagues have not been scored for ${Math.round((now - last) / 60e3)} min.` });
  }
  for (const [wk, r] of Object.entries(weeks)) {
    const failed = r && Array.isArray(r.failed) ? r.failed : [];
    if (failed.length && now - ms(r.at) < STALE.keep)
      issues.push({ kind: 'failed', text: `Week ${wk}: ${failed.length} ${failed.length === 1 ? 'league' : 'leagues'} could not be scored: ${failed.slice(0, 5).map(f => String(f && f.name || f && f.pool || 'a league')).join(', ')}.` });
  }
  return issues;
}

export async function checkHealth(env, now = Date.now()) {
  let issues;
  try { issues = await findIssues(env, now); }
  catch (e) {
    console.error('health check', e && e.stack || String(e));
    issues = [{ kind: 'monitor', text: `The scoring check could not run (${String(e && e.message || e).slice(0, 120)}).` }];
  }
  const key = JSON.stringify(issues.map(i => i.kind + '|' + i.text.replace(/\d+ min/g, 'N min')));
  // Written when it changes, and once an hour anyway so the owner's app can
  // tell a check that stopped running from an all clear.
  let prev = null; try { prev = JSON.parse(await env.SESSIONS.get('health:now') || 'null'); } catch {}
  if (!prev || prev.key !== key || now - prev.at >= STALE.refresh)
    await env.SESSIONS.put('health:now', JSON.stringify({ at: now, key, issues }), { expirationTtl: 3 * 24 * 3600 });
  let mailed = false;
  if (issues.length) {
    let sent = null; try { sent = JSON.parse(await env.SESSIONS.get('alert:last') || 'null'); } catch {}
    if (!sent || sent.key !== key || now - sent.at >= STALE.remind) {
      const to = String(env.OWNER_EMAILS || '').split(',').map(x => x.trim()).filter(Boolean)[0];
      if (to && env.RESEND_KEY && env.FROM_EMAIL) {
        try {
          const r = await fetch('https://api.resend.com/emails', { method: 'POST',
            headers: { Authorization: `Bearer ${env.RESEND_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: env.FROM_EMAIL, to: [to], subject: 'Pickem: scoring needs a look',
              text: `${issues.map(i => '- ' + i.text).join('\n')}\n\nChecked ${new Date(now).toISOString()}. You get another email if this changes, and a reminder every 6 hours while it lasts.` }) });
          mailed = r.ok;
        } catch (e) { console.log('health mail failed', String(e)); }
        if (mailed) await env.SESSIONS.put('alert:last', JSON.stringify({ at: now, key }), { expirationTtl: 3 * 24 * 3600 });
      }
    }
  }
  return { issues, mailed };
}
