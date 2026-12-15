/* ============================================================
   Weekly NFL Pick’em — data layer
   Auth, Firestore, push registration, and app updates.

   Exposes window.PS with everything index.html needs.
   ============================================================ */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  onAuthStateChanged, signOut
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, initializeFirestore, doc, getDoc, setDoc, collection, query, where,
  getDocs, onSnapshot, serverTimestamp, Timestamp, writeBatch, updateDoc, arrayUnion,
  getDocsFromServer, getDocFromServer
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
/* MESSAGING LOADS ON DEMAND, NOT ON ARRIVAL.

   This was a static import, so every visitor downloaded and parsed the
   whole FCM module before the page could finish booting — including the
   first-time visitor, who by definition has not granted notification
   permission and cannot possibly need it yet.

   Every one of the three call sites already returns early for exactly
   that person: alertsHealthy() and refreshPushToken() both check
   Notification.permission before going near messaging, and enablePush()
   only runs when somebody taps the button. So nobody who needs it is
   made to wait, and nobody who does not need it pays for it at all.
   Once they do turn alerts on it is fetched once and cached like
   anything else. */
let _messaging = null;
const fcm = () => (_messaging ||=
  import('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js'));
import {
  signInWithCustomToken
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';

/* ---- STEP 3 in SETUP.md: paste your config here ---- */
const firebaseConfig = {
  apiKey: "AIzaSyB_rtPAdOgyV7OiPB7R3DwXeShKQTIlxMI",
  authDomain: "pickem-c0d06.firebaseapp.com",
  projectId: "pickem-c0d06",
  storageBucket: "pickem-c0d06.firebasestorage.app",
  messagingSenderId: "470222582761",
  appId: "1:470222582761:web:1761a27275f7966b62d178"
};

/* ---- STEP 9: paste your Web Push certificate key pair ---- */
const VAPID_KEY = "BHd0epdIuyVNZK2ly8EKsZ3QUB-lERPlMM7hnuH_e_Y1auimWPhlww9iPQ-HoVVcFE4NtFav07KM9thxS3mOiag";

const SEASON = "2026";

/* How far behind the device clock to place any `revealAt <=` query bound.

   The rules compare against `request.time` (Google's clock); the query
   filters against this device's. A phone running even a minute fast asks
   for picks the server has not revealed yet — and because a list query is
   refused outright unless the rule permits EVERY document it could return,
   the whole Grid read fails rather than returning fewer rows. It then
   degrades to an empty Grid with only a console warning. Asking for
   slightly less than we are entitled to costs at most one refresh cycle
   of freshness; asking for slightly more costs the entire read. */
const CLOCK_SKEW_MS = 120000;

/* ---------- AND WHY 120 SECONDS IS NOT WHAT WE ASK FOR ANY MORE ----------

   THE COST OF THAT MARGIN, PAID ON EVERY KICKOFF. Asking for
   `revealAt <= now - 120s` means a pick cannot match its query until two
   minutes after its game starts. Lee watched a Sunday night kickoff with
   the Grid open and reported it exactly: the column header went LIVE the
   instant the clock passed kickoff, because that is local arithmetic,
   and then every player's cell sat there for over two minutes.

   Worse than slow, it was WRONG. The cell code asks "is this game live"
   to decide whether to show a pick, finds none because the query cannot
   have returned one yet, and draws the symbol for DID NOT PICK. For two
   minutes the Grid told a pool of 28 people that every single one of
   them had missed the game.

   THE MARGIN ONLY EVER NEEDED TO COVER A CLOCK RUNNING FAST. A device
   within a few seconds of real time, which is every phone with automatic
   time, needs almost none of it. 120 seconds was never a measurement; it
   was the largest number that was obviously safe.

   SO ASK FOR THE SMALL ONE AND LET THE SERVER CORRECT US. Firestore
   refuses a list query outright when the rule cannot be proven for every
   document it could return, and it says so with `permission-denied`.
   That refusal IS the measurement: it means this device's clock is more
   than FAST_SKEW_MS ahead, so widen to the safe margin and never try the
   fast one again this session. A phone with a correct clock pays one
   query; a phone with a wrong one pays two and still works.

   WHY NOT MEASURE THE OFFSET DIRECTLY, with a server Date header: it is
   another request, on boot, in the path that has to succeed before the
   app can show anything, to fix a problem this handles with no request
   at all. The retry is the cheaper instrument.

   FIVE SECONDS, NOT ZERO. Zero would refuse on a device a single second
   fast, which is common enough to be the normal case rather than the
   exception, and would mean nearly every phone paying for two queries. */
const FAST_SKEW_MS = 5000;
let revealSkewMs = FAST_SKEW_MS;

/* Widen, permanently for this session, and say whether that changed
   anything. Callers use the answer to decide whether a retry is worth
   making: a second denial at the safe margin is a different problem and
   retrying it forever would be a loop. */
function widenRevealSkew() {
  if (revealSkewMs >= CLOCK_SKEW_MS) return false;
  console.warn('reveal: this device clock is more than ' + FAST_SKEW_MS
    + 'ms fast, widening the reveal margin to ' + CLOCK_SKEW_MS + 'ms');
  revealSkewMs = CLOCK_SKEW_MS;
  return true;
}
const isDenied = e => /permission-denied/i.test((e && e.code) || '');
const revealBoundNow = () => Date.now() - revealSkewMs;

const app  = initializeApp(firebaseConfig);
const auth = getAuth(app);
/* DO NOT PROBE THE TRANSPORT. GO STRAIGHT TO THE ONE THAT WORKS.

   This was `experimentalAutoDetectLongPolling`, on the reasoning that the
   SDK should pick the transport rather than have one assumed for it. The
   per-read timing then made the shape of the problem unmistakable, and it
   was not the one that setting fixes. From a real launch on 4G in Japan,
   read by read:

     pool 0s, schedule 30.8s, pool 0s, schedule 0.5s, pool 0.3s,
     schedule 0.5s, roster 0.5s, season 30.6s, week 1s

   Look at what is fast. The SAME schedule query — 272 documents — costs
   30.8 seconds the first time and 0.5 seconds the second. A repeat of an
   identical query cannot get sixty times cheaper because of anything to do
   with the query; it gets cheaper because the connection is already up.
   And `season` paying another 30.6s is that cost a second time, on the one
   read in that batch that had no listener open (getStandings).

   Thirty seconds is also not a duration anything measures its way to. It
   is a timeout expiring — the streaming transport hanging, unacknowledged,
   until the SDK gives up and does what it should have done at the start.
   Auto-detect is supposed to shorten that probe, and on this network it
   plainly did not: the probe is itself the thing that hangs, because a
   carrier proxy that buffers a streaming response looks exactly like a
   stream that has not produced anything yet.

   So stop probing. `experimentalForceLongPolling` skips detection and
   opens a long-polling connection immediately. It is Firebase's supported
   option for networks and proxies that break WebChannel streaming, which
   is a fair description of most mobile carriers.

   THE COST, stated plainly, because it is a real tradeoff and not a free
   win: long polling is a little chattier than streaming on a network where
   streaming would have worked, so live score updates may land a fraction
   of a second later than they might have. Against thirty seconds of
   nothing at launch, that is not a close call.

   CONFIRMED ON A REAL DEVICE. The caveat here used to read "this cannot be
   proven from the build sandbox, which has no route to Firestore". It has
   since been proven on the network that produced the numbers above: same
   phone, same 4G, fresh install. Both thirty-second stalls vanished. The
   season was already downloaded by the time the player finished reading
   the onboarding, so the loading cover never appeared at all — checked
   frame by frame at four frames a second across the handover, not by
   impression. Total from the last PIN digit to a usable app went 1:38,
   then 0:40, then to no measurable wait.

   So do not "clean this up" to the auto-detecting version. It reads like
   the more considered choice and it is the one that cost a minute and a
   half per player on the network this pool actually runs on. */
const db   = initializeFirestore(app, { experimentalForceLongPolling: true });

let user = null;
let poolId = localStorage.getItem('ps_pool') || null;
/* v1.69.0 this league's own name for the signed-in player (see ensureMember). */
let leagueName = null;
let swRegistering = null;

/* Register the service worker the moment this module loads.

   Everything push-related depends on there being a registered worker:
   getToken() is handed one, and a Web Push message is only ever displayed
   by a worker's own push handler. Waiting for the app to call registerSW()
   meant it never happened at all. Registering here also warms the offline
   cache before the first tap. */
if ('serviceWorker' in navigator) {
  // Deferred one tick so `registerSW` is defined and the app can still
  // attach its own update prompt on top of this same registration.
  setTimeout(() => registerSW(), 0);
}

/* ============================================================
   AUTH
   ============================================================ */
async function signIn() {
  const provider = new GoogleAuthProvider();
  // Popups are blocked inside iOS home-screen apps, so redirect there.
  const standalone = window.matchMedia('(display-mode: standalone)').matches
                     || window.navigator.standalone === true;
  if (standalone) return signInWithRedirect(auth, provider);
  return signInWithPopup(auth, provider);
}

/* Everything that has to happen on every sign-in happens here, not in a
   list of calls the app is expected to remember. Forgetting one of these
   fails silently, which is the worst kind of bug to ship. */
function watchAuth(cb) {
  onAuthStateChanged(auth, async u => {
    user = u;
    if (!u) {
      /* Clear the cached pool on sign-out. It used to survive, so the next
         person to sign in on a shared device (the family iPad) was silently
         auto-joined to the previous person's pool — they appeared in those
         standings and could read that pool's revealed picks, and were never
         offered the join screen. */
      poolId = null;
      leagueName = null;      // v1.69.0 never carry one league's name to the next person
      try { localStorage.removeItem('ps_pool'); } catch {}
      closeRoster();          // never carry one person's roster to the next
    }
    /* THE CALLBACK FIRES FIRST. NOTHING GOES IN FRONT OF IT.

       This chain used to be AWAITED here, ahead of cb(u) — four sequential
       round trips (pool, membership, roster write, push token) plus an FCM
       registration, every one of them in front of the app being allowed to
       begin loading. Measured on a real launch, that was most of a
       thirty-second wait spent staring at the cover; refreshPushToken() is
       the worst of it, because getToken() registers a push subscription
       with Google and on iOS that alone can take tens of seconds. None of
       it is needed to show somebody their week.

       All of it still runs, and it is all still safe to repeat: startApp()
       does its own ensureCurrentPool(), and ensureJoined() covers
       membership and the roster. So this is maintenance, and maintenance
       belongs behind the app rather than in front of it.

       Still guarded, for the original reason: cb(u) is the contract and it
       has to fire. These functions have no internal try/catch, so one
       denied read or one offline moment used to throw straight past the
       callback — boot() never heard that anyone had signed in, and the app
       sat on its loading screen forever with no error and no retry. */
    cb(u);
    if (u) {
      (async () => {
        try {
          const pool = await ensureCurrentPool();   // clears a stale pool id
          if (pool) {
            await ensureMember();
            await upsertRoster();                   // name + timezone
            await refreshPushToken();               // re-arm alerts for THIS pool
          }
        } catch (e) {
          console.warn('post-sign-in setup failed', e);
        }
      })();
    }
  });
}

/* Does this person actually have a working alert registration in the
   pool they are currently in? Used to surface the problem in the app
   rather than waiting for them to notice they get no reminders. */
async function alertsHealthy() {
  if (typeof Notification === 'undefined') return { ok: false, reason: 'unsupported' };
  if (Notification.permission !== 'granted') return { ok: false, reason: 'permission' };
  if (!user || !poolId) return { ok: false, reason: 'signed-out' };
  try {
    const reg = await swReady();
    // No worker means push cannot be delivered at all — report it as the
    // fault it is rather than hanging on a promise that never settles.
    if (!reg) return { ok: false, reason: 'no-worker' };
    const { getMessaging, getToken } = await fcm();
    const token = await getToken(getMessaging(app),
      { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
    return token ? { ok: true } : { ok: false, reason: 'no-token' };
  } catch {
    return { ok: false, reason: 'no-token' };
  }
}

/* The name to show for this person, from the first source that has one.

   PIN sign-in mints a Firebase CUSTOM token, and a custom token populates
   neither `displayName` nor `email` — the Worker carries the address in a
   custom claim, which is not `user.email`. The old chain fell all the way
   through to reading `#obMailIn` from the DOM, but by the time joinPool()
   runs the onboarding body has been re-rendered to the PIN screen and that
   input no longer exists. So EVERY member document was created with the
   literal name "Player".

   That is not just cosmetic: the app keyed players by name, so a whole
   pool of "Player" collapsed into one row and everyone saw one person's
   picks. The name typed at "What do we call you?" is saved to
   localStorage by the onboarding, so use it. */
/* v1.79.0 THE NAME A NEW LEAGUE GETS (Lee, Dec 7 2026). Joining another
   league used to send the sign-up name saved on the phone, so a phone
   someone else had signed in on put THEIR name on the new membership:
   that is how a player joined as "Lee". It is now the name this account
   already uses in the league open on this phone; the phone-saved name only
   when no league is open yet (the first join, just typed at sign-up). */
function joinName() {
  return (leagueName && leagueName.trim()) || myName();
}
function myName() {
  const typed = (() => { try { return localStorage.getItem('ps_name'); } catch { return null; } })();
  return (user && user.displayName)
      || (typed && typed.trim())
      || (user && user.email ? user.email.split('@')[0] : null)
      || (document.getElementById('obMailIn')?.value?.split('@')[0])
      || 'Player';
}

async function ensureMember(code) {
  const ref = doc(db, 'pools', poolId, 'members', user.uid);
  /* v1.76.0 review: still my own member record, not the roster document.
     The two can disagree (names.perleague.test.mjs), and this record is the
     one the name is healed and read from. One read, kept. */
  const snap = await getDoc(ref);
  const name = myName();
  if (!snap.exists()) {
    /* v1.47.0: a phone no longer creates its own membership. The league
       desk does (joinPool above), and firestore.rules refuses this write,
       so there is nothing to attempt here. */
    return;
  }
  /* v1.69.0 A NAME PER LEAGUE (Lee, Nov 26 2026). A player can be "Lee"
     in one league and "Coach Lee" in another, so the name on this league's
     record is the one this league shows, and opening a league no longer
     copies the sign-up name over it. Only a row still reading "Player" (or
     blank) is healed, as before, without touching joinedAt. */
  const cur = String(snap.data().name || '').trim();
  leagueName = cur && cur !== 'Player' ? cur : null;
  if (name !== 'Player' && !leagueName) {
    /* v1.84.0 healed through the desk too (a phone can no longer write a
       name); if the desk says no, the row simply stays as it is */
    try { const r = await desk('POST', '/name', { pool: poolId, name }, 15000); leagueName = (r && r.name) || name; } catch (e) { console.warn('name heal', e); }
  }
}

/* ============================================================
   JOINING A POOL
   ============================================================ */
/* Codes resolve through /joinCodes/{code}, a one-field lookup document,
   rather than by querying the pools collection.

   The old query needed every pool to be readable by anyone signed in,
   which meant anyone signed in could also LIST them — reading every
   pool's join code and owner, then writing themselves in as a member.
   See the JOIN CODES block in firestore.rules. */
/* v1.47.0: JOINING GOES THROUGH THE LEAGUE DESK (worker/league.js).

   This function used to look the code up and then write the membership
   document itself, and the rules allowed it for anyone holding the code.
   That cannot keep a removed player out, cannot stop at the league's
   size limit, and cannot filter a name, because rules cannot count or
   remember. So the phone now ASKS, the desk checks and writes, and
   firestore.rules refuses a phone that tries to write its own membership.

   The pool on this phone changes only AFTER the desk says yes. It used to
   be switched before the write was attempted, so a refused join left the
   phone pointing at a league the player was not in.

   The words a player reads are Lee's (Nov 11 2026). */
const JOIN_SAYS = {
  league_full: 'This league is full. Ask your commissioner.',
  player_name_taken: 'Somebody in that league already has that name. Add your last initial.',
  removed: 'You were removed from this league. Ask your commissioner to invite you back.',
  no_such_code: 'That code does not match a league.',
  bad_code: 'That code does not match a league.',
  bad_name: 'That name cannot be used. Please pick another.',
  too_many: 'Too many tries. Wait a minute and try again.',
  no_session: 'Please sign in again.',
  public_pool: 'That code is for a public pool. Public pools are joined without a code.',
};
const JOIN_UNREACHABLE = 'We could not reach the server. Check your connection and try again.';

/* v1.79.0 a pasted invite link, a lowercase code or one typed with spaces
   all mean the same 6 characters. */
function cleanCode(raw) {
  let s = String(raw || '').trim();
  const m = s.match(/[?&]join=([A-Za-z0-9-]+)/) || s.match(/\bcode:?\s+([A-Za-z0-9]{3}[\s-]?[A-Za-z0-9]{3})\b/i);   // a whole pasted invite
  if (m) s = m[1];
  return s.replace(/[\s-]/g, '').toUpperCase();
}
async function joinPool(code, name) {
  const clean = cleanCode(code);
  let r, d = null;
  try {
    r = await fetch('/api/league/join', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: clean, name: (name && String(name).trim()) || myName() }),
    });
    d = await r.json();
  } catch (e) {
    throw new Error(JOIN_UNREACHABLE);
  }
  if (!r.ok || !d || !d.ok || !d.poolId) {
    throw Object.assign(new Error(JOIN_SAYS[d && d.error] || JOIN_UNREACHABLE), { code: (d && d.error) || 'unreachable', data: d });
  }
  poolId = d.poolId;
  /* v1.63.0: the desk says whether this sign-in made the membership. A
     brand new one means this account's first log in, the only time the
     app shows its alerts and rules screens (Lee, Nov 26 2026). */
  joinWasNew = d.already === false;
  /* v1.80.0 the ticket: the seat, who runs it, the seats there are. */
  lastJoin = { poolId: d.poolId, name: String(d.name || ''), players: d.players == null ? null : +d.players || null,
    seat: Number.isInteger(d.seat) ? d.seat : null, by: typeof d.by === 'string' ? d.by : '', seats: +d.seats || null, already: d.already === true };
  localStorage.setItem('ps_pool', poolId);
  return await getPool();
}
let joinWasNew = null;
let lastJoin = null;

/* v1.48.0: THE REST OF THE LEAGUE DESK (slice 2c).

   The Owner section and "Start a league" in Settings. Every one of these
   is a question to worker/league.js; none reads or writes the database
   from the phone, so none adds to the reads an app open costs. Every
   `fetch` to the desk lives here, the same rule as the version card: the
   ways it can fail (signed out, refused, no network) stay in one place,
   and the test stub can walk the screens through all of them.

   A refusal rejects with an Error whose message is the line a person
   reads, and `.code` is the desk's own word for it. */
const DESK_SAYS = {
  forbidden: 'You are not allowed to do that.',
  bad_email: 'That does not look like an email address.',
  is_owner: 'That is the owner account.',
  has_leagues: 'They still run a league. Pick who takes it over first.',
  not_a_player: 'That player is no longer in this league. Pick someone else.',
  no_such_league: 'That league could not be found.',
  bad_name: 'That name cannot be used. Use 3 to 30 letters, numbers and spaces.',
  name_taken: 'You already have a league with that name.',
  league_limit: 'You have reached the most leagues for one season.',
  bad_display_name: 'Your player name cannot be used for a league.',
  player_name_taken: 'Somebody in that league already has that name. Add your last initial.',
  try_again: 'That did not go through. Please try again.',
  /* v1.77.0 races */
  bad_race: 'Pick a start week and an end week between 1 and 18.',
  race_exists: 'That race is already there.',
  race_limit: 'A league can have 3 custom races. Remove one first.',
  is_season: 'Weeks 1 to 18 is the season itself.',
  public_fixed: 'Public pools keep the two half-season races.',
  bad_photo: 'That picture cannot be used. Try another one.',
  bad_player_name: 'Please choose a different name.',
  not_member: 'You are not in that league any more.',
  code_fixed: "This league's code can't be changed here.",
  too_soon: 'You already nudged today. You can nudge again tomorrow.',
  picks_closed: 'Picks are closed for this week.',
  nobody_to_nudge: 'Everyone is locked in. There is nobody to nudge.',
  /* v1.86.0 Send me a test first */
  too_many_tests: 'That is three tests this hour. Try again later.',
  no_way_to_reach: 'Alerts are off on your phone and there is no email for you yet. Turn on alerts in Profile, then try again.',
  push_failed: 'Your phone did not take the alert. Turn alerts off and on in Profile, then try again.',
  email_failed: 'The email did not send. Please try again.',
  too_many: JOIN_SAYS.too_many,
  no_session: JOIN_SAYS.no_session,
  league_full: JOIN_SAYS.league_full,
  removed: JOIN_SAYS.removed,
  no_such_code: JOIN_SAYS.no_such_code,
  bad_code: JOIN_SAYS.bad_code,
  public_pool: JOIN_SAYS.public_pool,
  /* v1.85.0 remove a player, with undo */
  is_you: 'To leave your own league, use Leave this league.',
  runs_it: 'That person runs this league. Hand it over first.',
  not_removed: 'That player is not on the removed list any more.',
  too_late: 'It has been more than 30 days, so this can no longer be undone. You can let them back in to join fresh.',
  /* v1.85.0 leagues closed until next season (live this season) */
  leagues_closed: 'New leagues open next season.',
  /* v1.85.0 the commissioner's note */
  bad_words: 'Please reword that. Some of it cannot be posted.',
  too_long: 'Keep it to 140 characters.',
};
async function desk(method, route, body, waitMs) {
  let r, d = null;
  /* v1.81.0 a call can say how long it will wait, so a hung request never
     leaves a sheet stuck on "Making". */
  const ac = waitMs && typeof AbortController === 'function' ? new AbortController() : null;
  const t = ac ? setTimeout(() => ac.abort(), waitMs) : 0;
  try {
    r = await fetch('/api/league' + route, {
      method, credentials: 'include', ...(ac ? { signal: ac.signal } : {}),
      ...(body === undefined ? {} : {
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    d = await r.json();
  } catch (e) {
    throw Object.assign(new Error(JOIN_UNREACHABLE), { code: 'unreachable' });
  } finally { if (t) clearTimeout(t); }
  if (!r.ok || !d || typeof d !== 'object' || d.error) {
    const code = (d && d.error) || 'unreachable';
    throw Object.assign(new Error(DESK_SAYS[code] || JOIN_UNREACHABLE), { code, data: d });
  }
  return d;
}
const leagueMe = () => desk('GET', '/me');
const leagueCommissioners = async () => {
  const d = await desk('GET', '/commissioners');
  return Array.isArray(d.commissioners) ? d.commissioners : [];
};
const leagueMakeCommissioner = email => desk('POST', '/commissioners', { email: String(email || '').trim() });
const leagueRemoveCommissioner = uid => desk('POST', '/commissioners/remove', { uid });
const leaguePlayers = async pool => {
  const d = await desk('GET', '/players?pool=' + encodeURIComponent(pool));
  return { pool: d.pool || {}, players: Array.isArray(d.players) ? d.players : [] };
};
const leagueHandOver = (pool, toUid) => desk('POST', '/handover', { pool, toUid });
/* v1.77.0 RACES: the person who runs a league turns the half-season races
   on or off, or adds or removes a custom race. Answers the league's races
   as they now stand: {races, customRaces}. */
const leagueRaces = async (pool, change) => {
  const r = await desk('POST', '/races', Object.assign({ pool: String(pool || '') }, change || {}));
  /* The league record kept for ten minutes (poolRecent) must not put the
     old races back on the next read. */
  if (r && poolSeen && poolSeen.id === String(pool) && poolSeen.data)
    poolSeen.data = Object.assign({}, poolSeen.data, { races: r.races === true, customRaces: Array.isArray(r.customRaces) ? r.customRaces : [] });
  return r;
};
/* v1.82.0 my picture, for every league I play in: a small photo or an avatar. */
const leaguePhoto = async photo => {
  const r = await desk('POST', '/photo', { photo: photo == null ? null : String(photo), pool: poolId || '' }, 20000);
  return { photo: r && typeof r.photo === 'string' ? r.photo : null, leagues: +(r && r.leagues) || 0 };
};
/* v1.83.0 just my glass color: the desk recolors the picture it has kept,
   so a phone that does not know my photo can never wipe it. */
const leagueGlass = async glass => {
  const r = await desk('POST', '/photo', { glass: glass === 'black' ? 'black' : 'red', pool: poolId || '' }, 20000);
  return { photo: r && typeof r.photo === 'string' ? r.photo : null, leagues: +(r && r.leagues) || 0 };
};
/* v1.85.0 take a player out of a league I run, put them back within 30
   days, or let them back in to join fresh. */
const leagueRemove = async (pool, uid) => {
  const r = await desk('POST', '/remove', { pool: String(pool || ''), uid: String(uid || '') }, 15000);
  return { uid: String((r && r.uid) || uid), name: String((r && r.name) || ''), days: +(r && r.days) || 30 };
};
const leagueRestore = async (pool, uid, mode) => {
  const r = await desk('POST', '/restore', { pool: String(pool || ''), uid: String(uid || ''), ...(mode === 'allow' ? { mode: 'allow' } : {}) }, 15000);
  return { uid: String((r && r.uid) || uid), name: String((r && r.name) || ''), already: !!(r && r.already), allowed: !!(r && r.allowed) };
};
const leagueRemoved = async pool => {
  const r = await desk('GET', '/removed?pool=' + encodeURIComponent(String(pool || '')), undefined, 12000);
  return (Array.isArray(r && r.removed) ? r.removed : []).filter(x => x && typeof x.uid === 'string')
    .map(x => ({ uid: x.uid, name: String(x.name || 'Player'), at: String(x.at || ''), left: Math.max(0, +x.left || 0) }));
};
/* v1.85.0 the commissioner's note at the top of everyone's app. An empty
   text takes it down. Answers {text, at} (at in ms) or null. */
const leagueNotice = async (pool, text) => {
  const r = await desk('POST', '/notice', { pool: String(pool || ''), text: String(text == null ? '' : text) }, 15000);
  const n = r && r.notice && typeof r.notice.text === 'string' && r.notice.text
    ? { text: r.notice.text, at: +new Date(r.notice.at) || Date.now() } : null;
  /* The league record kept for ten minutes must not bring the old note back. */
  if (poolSeen && poolSeen.id === String(pool) && poolSeen.data) {
    const d = Object.assign({}, poolSeen.data);
    if (n) d.notice = { text: n.text, at: new Date(n.at), by: user && user.uid }; else delete d.notice;
    poolSeen.data = d;
  }
  return n;
};
/* v1.81.0 a new join code for a league I run: the old one stops at once. */
const leagueNewCode = async pool => {
  const r = await desk('POST', '/code', { pool: String(pool || '') }, 15000);
  const code = String((r && r.code) || '');
  if (!/^[A-Z0-9]{4,12}$/.test(code)) throw Object.assign(new Error(JOIN_UNREACHABLE), { code: 'unreachable' });
  if (poolSeen && poolSeen.id === String(pool) && poolSeen.data) poolSeen.data = Object.assign({}, poolSeen.data, { joinCode: code });
  return { pool: String(pool), code };
};
/* v1.53.0: who has picked in one league for one week, counts only. The
   desk answers only the owner and whoever runs that league. */
const leagueProgress = async (pool, wk) => {
  const d = await desk('GET', '/progress?pool=' + encodeURIComponent(pool) + '&week=' + encodeURIComponent(wk));
  return { week: d.week, games: d.games, open: d.open, firstLock: d.firstLock ?? null, tbOpen: d.tbOpen === true,
           players: Array.isArray(d.players) ? d.players : [], nudge: d.nudge && typeof d.nudge === 'object' ? d.nudge : null };
};
/* v1.56.0 Nudge: the person who runs the league reminds everyone not
   finished. The desk decides who, how (alert, email, note) and when. */
const leagueNudge = (pool, wk) => desk('POST', '/nudge', { pool: String(pool || ''), week: +wk }, 20000);
const leagueNudgeTest = (pool, wk) => desk('POST', '/nudge/test', { pool: String(pool || ''), week: +wk }, 20000);
/* v1.71.0 Report a problem or a name: emailed to the owner by the desk. */
const REPORT_SAYS = { too_many: 'You have sent a lot of reports. Try again in an hour.', say_what: 'Say what is not working first.',
  not_sent: 'That did not send. Please try again.', not_configured: 'Reports are not switched on yet.', not_found: 'That player is not in this league any more.' };
/* v1.72.0 Leave a league, delete an account. */
const GONE_SAYS = { runs_it: 'You run this league. Hand it over first, then you can leave it.', not_member: 'You are not in that league any more.',
  is_owner: 'The owner account cannot be deleted from the app.',
  /* v1.73.0 the emailed code */
  bad_code: 'Type the 6-digit code from the email.', code_dead: 'That code has expired or was used up. Send a new code.',
  too_many: 'Too many tries. Wait a minute and try again.', send_failed: 'The email did not send. Please try again.' };
const runsSays = e => { const n = (e.data && Array.isArray(e.data.leagues) ? e.data.leagues : []).filter(Boolean);
  return `You run ${n.length ? n.join(' and ') : 'a league'}. Hand ${n.length > 1 ? 'them' : 'it'} over first, then come back here.`; };
/* v1.73.0 "Email me a code": to the signed-in address only. */
const leagueDeleteCode = async () => {
  try { const d = await desk('POST', '/delete-code', {}); return { to: String(d.to || ''), throttled: d.throttled === true }; }
  catch (e) { if (e.code === 'runs_league') e.message = runsSays(e); else if (GONE_SAYS[e.code]) e.message = GONE_SAYS[e.code]; throw e; }
};
const leagueLeave = async pool => {
  try { return await desk('POST', '/leave', { pool: String(pool || '') }); }
  catch (e) { if (GONE_SAYS[e.code]) e.message = GONE_SAYS[e.code]; throw e; }
};
const leagueDeleteAccount = async (code, pool) => {
  try { return await desk('POST', '/delete-account', { code: String(code || '').replace(/\D/g, ''), pool: String(pool || '') }); }
  catch (e) {
    if (e.code === 'runs_league') e.message = runsSays(e);
    else if (e.code === 'wrong_code') { const n = e.data && Number.isInteger(e.data.left) ? e.data.left : null;
      e.message = n ? `That code is not right. ${n} ${n === 1 ? 'try' : 'tries'} left.` : 'That code is not right. Send a new code.'; }
    else if (e.code === 'try_again' && e.data && e.data.left > 0) e.message = 'Almost done. Tap Delete my account again to finish.';
    else if (GONE_SAYS[e.code]) e.message = GONE_SAYS[e.code];
    throw e;
  }
};
const leagueReport = async r => {
  try { return await desk('POST', '/report', r); }
  catch (e) { if (REPORT_SAYS[e.code]) e.message = REPORT_SAYS[e.code]; throw e; }
};
/* The commissioner note waiting for ME in this league, if any. */
/* v1.57.0 Owner only: what the stale-score check last found. */
const leagueHealth = async () => { const d = await desk('GET', '/health'); return { checkedAt: d.checkedAt || null, issues: Array.isArray(d.issues) ? d.issues : [] }; };
const leagueNote = async pool => { const d = await desk('GET', '/note?pool=' + encodeURIComponent(pool)); return d && d.note || null; };
/* The commissioner plays in their own league from the first moment, under
   the name they already use, the same one a join sends. */
async function leagueCreate(name) {
  const d = await desk('POST', '/create', { name: String(name || ''), displayName: myName() });
  if (!d.ok || !d.poolId || !d.code) throw Object.assign(new Error(JOIN_UNREACHABLE), { code: 'unreachable' });
  return d;
}
/* "Open this league": until the league switcher exists, the app shows one
   league at a time, the one stored on this phone. Changed only on a tap,
   and only to a league the desk has said this person plays in. */
/* v1.78.0 PUBLIC POOLS (Lee, Dec 3 2026): a seat in a public pool, from the
   desk. Like a code join, it does not change the league open on this
   phone; the app switches to it afterwards. Already in one: that one. */
async function leaguePublic() {
  let d;
  try { d = await desk('POST', '/public', { name: joinName() }); }
  catch (e) {
    /* It is the player's own name that was refused here, not a league's. */
    if (e && e.code === 'bad_name') throw Object.assign(new Error('Your player name cannot be used. Change it in Profile, then try again.'), { code: 'bad_name' });
    throw e;
  }
  if (!d.ok || !d.poolId) throw Object.assign(new Error(JOIN_UNREACHABLE), { code: 'unreachable' });
  const n = x => Number.isInteger(x) ? x : null;
  return { poolId: String(d.poolId), name: String(d.name || ''), players: n(d.players), seats: n(d.seats) || 40,
           startWeek: n(d.startWeek) || 1, already: d.already === true };
}
function leagueOpen(id) {
  if (!id || typeof id !== 'string') return false;
  poolId = id;
  localStorage.setItem('ps_pool', id);
  return true;
}

/* v1.59.0 (Lee, Nov 2026): the leagues I PLAY in, for "Your leagues".
   The desk checks every one against its membership record; the league
   open on this phone is sent so an older membership is found too. */
async function leagueMine() {
  const d = await desk('GET', '/mine' + (poolId ? '?current=' + encodeURIComponent(poolId) : ''));
  return { leagues: (Array.isArray(d.leagues) ? d.leagues : []).filter(l => l && typeof l.id === 'string')
    .map(l => ({ id: l.id, name: String(l.name || ''), players: Number.isInteger(l.players) ? l.players : null, runs: l.runs === true,
      ...(l.public === true ? { public: true } : {}) })),
    more: d.more === true };
}
/* v1.59.0: join ANOTHER league from the League tab. Unlike joinPool (the
   first league, at sign-in), this does NOT change the league open on this
   phone: the person chooses "Stay here" or "Switch" afterwards. */
async function leagueJoinCode(code, name) {
  const clean = cleanCode(code);
  const d = await desk('POST', '/join', { code: clean, name: (name && String(name).trim()) || joinName() });
  if (!d.ok || !d.poolId) throw Object.assign(new Error(JOIN_UNREACHABLE), { code: 'unreachable' });
  return { poolId: d.poolId, name: String(d.name || ''), players: Number.isInteger(d.players) ? d.players : null, already: d.already === true,
    /* v1.80.0 the ticket */ seat: Number.isInteger(d.seat) ? d.seat : null, by: typeof d.by === 'string' ? d.by : '', seats: Number.isInteger(d.seats) ? d.seats : null };
}

async function getPool() {
  if (!poolId) return null;
  const snap = await getDoc(doc(db, 'pools', poolId));
  return snap.exists() ? { id: poolId, ...snap.data() } : null;
}

/* v1.44.0 RIVALS. Up to two uids on your OWN membership document, and
   nothing else changes: merge, so name, photo, joinedAt and code are
   left exactly as they are. firestore.rules bounds it (a list of at most
   two, never yourself). Everyone can read it, which is the point: the
   player you pick sees a Hunting you tag by your name. */
async function setRivals(list) {
  const clean = [...new Set((list || []).filter(u => typeof u === 'string' && u && u !== user.uid))].slice(0, 2);
  await writeMine({ rivals: clean });
  return clean;
}

/* ONE ROSTER LISTENER, AND THE BOOT READ IS ITS FIRST SNAPSHOT (v1.46.0).

   The roster was read twice on every open: getMembers() at boot, then
   watchMembers()'s first snapshot of the very same documents, 54 reads at
   27 players. Now there is one listener per pool. getMembers() answers
   with its first snapshot (later calls with the latest one, which is never
   older than a fresh read would be), and watchMembers() subscribes to it.

   It cannot hold the boot up or hide a failure: a denied listener (not a
   member yet, which is what ensureJoined() is listening for) rejects, and a
   listener that has said nothing after eight seconds falls back to the old
   one-off read, so getMembers() behaves exactly as it did. Either way the
   broken listener is dropped and the next call starts a fresh one. */
/* READ FIX STEP 6 (v1.60.0): THE ROSTER FROM ONE DOCUMENT.
   The listener above read every member document on every open (27 at 27
   players). It now listens to pools/{pool}/snapshots/roster, the same
   records in one document (scripts/roster_doc.py): 1 read at open, 1 more
   whenever anyone joins, renames or picks a rival. The desk adds a player
   in the same write that makes them a member, and this phone changes only
   its own entry, in the same batch as its own member document.
   The member documents stay the truth. If the copy is missing, has the
   wrong version, a count that does not match its entries, or does not
   list the person reading it, the listener switches to the member
   documents for the rest of this visit, exactly as before. */
let roster = null;      // { pool, ms, first, subs, stop, viaDoc }
function closeRoster() { if (roster) { try { roster.stop && roster.stop(); } catch {} roster = null; } }
function rosterFromDoc(snap) {
  const v = snap && snap.exists() ? snap.data() : null;
  const m = v && v.v === 1 && v.members && typeof v.members === 'object' && !Array.isArray(v.members) ? v.members : null;
  if (!m || Object.keys(m).length !== v.count || !user || !m[user.uid]) return null;
  if (!Object.values(m).every(x => x && typeof x === 'object' && typeof x.name === 'string')) return null;
  return Object.entries(m).map(([uid, x]) => ({ uid, ...x }));
}
function rosterLive() {
  if (roster && roster.pool === poolId) return roster;
  closeRoster();
  const R = { pool: poolId, ms: null, subs: new Set(), stop: null, viaDoc: false, toMembers: null };
  R.first = new Promise((resolve, reject) => {
    const deliver = ms => {
      if (roster === R) cacheNames(ms);
      R.ms = ms; resolve(ms);
      R.subs.forEach(f => { try { f(ms); } catch (e) { console.warn('watchMembers callback', e); } });
    };
    const fail = err => {
      if (roster === R) roster = null;
      reject(err);
      console.warn('watchMembers', err);
    };
    let onDoc = true;
    R.toMembers = () => {
      if (!onDoc) return;
      onDoc = false; R.viaDoc = false;
      try { R.stop && R.stop(); } catch {}
      R.stop = onSnapshot(collection(db, 'pools', poolId, 'members'),
        snap => deliver(snap.docs.map(d => ({ uid: d.id, ...d.data() }))), fail);
    };
    R.stop = onSnapshot(doc(db, 'pools', poolId, 'snapshots', 'roster'), snap => {
      if (!onDoc) return;
      const ms = rosterFromDoc(snap);
      if (!ms) return R.toMembers();
      R.viaDoc = true; deliver(ms);
    }, err => { if (onDoc) fail(err); });
  });
  R.first.catch(() => {});        // observed by whoever awaits it
  roster = R;
  return R;
}
/* My own member document, and my entry in the roster document, in ONE
   batch (firestore.rules lets a member change only their own entry, and
   only its name and rivals). Always tried, whether or not this visit has
   read the roster yet, so the copy never keeps an old name. If the batch
   is refused (a league with no roster document yet, or a rule), the member
   document is written alone, so the change is never lost, and this visit
   goes back to reading the member documents. */
async function writeMine(fields) {
  const mref = doc(db, 'pools', poolId, 'members', user.uid);
  try {
    const b = writeBatch(db);
    b.set(mref, fields, { merge: true });
    b.update(doc(db, 'pools', poolId, 'snapshots', 'roster'),
      Object.fromEntries(Object.entries(fields).map(([k, v]) => [`members.${user.uid}.${k}`, v])));
    await b.commit();
    return;
  } catch (e) {
    const R = roster && roster.pool === poolId ? roster : null;
    try { R && R.toMembers && R.toMembers(); } catch {}
  }
  await setDoc(mref, fields, { merge: true });
}
/* v1.64.0 Edit profile: change the name this person shows as in this
   league. Same write path as a rival change (member record and the
   one-document roster copy together), plus the private roster the
   reminders read. v1.69.0: this league only; each league keeps its own. */
/* v1.64.0 THE SAME WORD FILTER THE DESK RUNS AT JOIN (worker/league.js
   cleanWords). A rename goes straight to Firestore, so without this copy
   a player could pick a name the desk would have refused. The lists must
   match the worker's: scripts/test/words.sync.test.mjs fails if they drift. */
const NAME_ANYWHERE = ['fuck', 'shit', 'cunt', 'nigg', 'faggot', 'bitch', 'whore', 'slut',
  'rapist', 'nazi', 'hitler', 'porn', 'pussy', 'penis', 'vagina', 'retard', 'twat', 'wank',
  'asshole', 'dickhead', 'jackoff', 'blowjob', 'handjob', 'kike', 'chink', 'wetback', 'tranny'];
const NAME_WORD = ['ass', 'arse', 'cock', 'cum', 'tit', 'tits', 'fag', 'spic', 'hoe', 'rape', 'dyke', 'coon', 'kkk'];
const NAME_LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };
const NAME_OK = ['wankel', 'scunthorpe', 'penistone', 'therapist', 'nazir', 'nazim', 'slutsky', 'pornchai',
  'harshit', 'darshit', 'lakshit', 'akshit', 'rakshit', 'dikshit', 'nazia', 'nazira', 'nazish', 'nazif',
  'supaporn', 'siriporn', 'pornthip', 'somporn', 'swank'];
/* v1.86.0 (Fable's pre-switch audit, finding 2) the worst words are refused
   even split after their first letter or two ("n igg...", "hi tler"). Only
   these: the same rule over every listed word refuses "T Watson". */
const NAME_WORST = ['nigg', 'faggot', 'hitler', 'bitch', 'whore', 'pussy'];
function nameIsClean(text) {
  const lower = String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[013457@$!]/g, c => NAME_LEET[c]);
  const raw = lower.split(/\s+/).filter(Boolean);
  const toks = raw.map(t => t.replace(/[^a-z]/g, '')).filter(Boolean);
  const parts = lower.split(/[^a-z]+/).filter(Boolean);
  const soft = w => w.replace(/shita(?!ss)/g, '-----');     // Yamashita, Kinoshita, Shitara
  const bad = w => !NAME_OK.includes(w) && (NAME_ANYWHERE.some(x => soft(w).includes(x)) || NAME_WORD.includes(w));
  if (toks.some(bad) || parts.some(bad)) return false;
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].length > 2) continue;
    let j = i; while (j < toks.length && toks[j].length <= 2) j++;
    if (j - i >= 2 && bad(toks.slice(i, j).join(''))) return false;
    if (j < toks.length && NAME_WORST.some(x => soft(toks.slice(i, j + 1).join('')).startsWith(x))) return false;
    i = j;
  }
  // A word split in two ("Fuc k", "Nig ger", "Hit ler"): a word read with a
  // short one after it, refused when a listed word starts at its first letter.
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i], b = toks[i + 1], j = soft(a + b);
    if (b.length <= 3 && NAME_ANYWHERE.some(x => x.length > a.length && j.startsWith(x))) return false;
  }
  return true;
}

async function setMyName(raw) {
  const name = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 20) throw new Error('Use 1 to 20 characters.');
  if (!nameIsClean(name)) throw new Error('Please choose a different name.');
  if (!user || !poolId) throw new Error('Not signed in.');
  /* v1.69.0 this league only: the sign-up name (ps_name) stays the
     default for leagues joined later, and other leagues keep theirs.
     v1.84.0 (Fable's review) through the desk, which runs the word filter
     where a changed phone cannot skip it, and writes the member record, the
     roster copy and the reminders roster together. */
  const r = await desk('POST', '/name', { pool: poolId, name }, 15000);
  const saved = r && typeof r.name === 'string' ? r.name : name;
  leagueName = saved;
  return saved;
}
async function readMembersOnce() {
  const res = await getDocs(collection(db, 'pools', poolId, 'members'));
  const ms = res.docs.map(d => ({ uid: d.id, ...d.data() }));
  cacheNames(ms);
  return ms;
}
async function getMembers() {
  const R = rosterLive();
  if (R.ms) return R.ms;
  let timer;
  const r = await Promise.race([
    R.first.then(ms => ({ ms }), e => ({ e })),
    new Promise(res => { timer = setTimeout(() => res({ slow: true }), 8000); }),
  ]);
  clearTimeout(timer);
  if (r.ms) return r.ms;
  if (r.slow && roster === R) closeRoster();   // a fresh listener next time
  return readMembersOnce();                    // the old read, errors and all
}

/* NAMES FROM MEMORY, NOT FROM ANOTHER ROSTER READ (v1.45.0).
   getRevealed, watchRevealed and getTiebreaks each re-read the whole
   members collection to turn uids into names: four roster reads per app
   open on top of the boot read and the live roster listener, 108 extra
   reads at 27 players, measured by scripts/test/reads-true.mjs. The
   roster is already read at boot and kept current by watchMembers, so
   both of those fill this cache and the three callers use it. Keyed by
   pool, so switching pools can never show another pool's names. A cold
   cache (nothing read yet) still reads once, exactly as before. */
let namesCache = null, namesPool = null;
function cacheNames(ms) {
  namesCache = Object.fromEntries(ms.map(m => [m.uid, m.name]));
  namesPool = poolId;
}
const cachedNames = () => (namesCache && namesPool === poolId ? namesCache : null);
async function namesNow() {
  const c = cachedNames(); if (c) return c;
  await getMembers();
  return cachedNames() || {};
}

/* Live roster. getMembers() is a one-time read, called once from
   loadSeason() at boot — so PLAYERS was frozen to whoever had already
   joined at the moment YOUR page loaded. Anyone who signed up after that
   — the exact moment a pool owner is watching for, right before kickoff
   — never appeared in Standings or the Grid for anyone already in the
   app, on any device, until they manually reloaded. A brand-new member's
   own device was fine (their own boot() ran after they joined), which is
   what made this easy to miss testing alone. */
function watchMembers(cb) {
  const R = rosterLive();
  R.subs.add(cb);
  // Already answered: hand over the roster now, as a first snapshot would.
  if (R.ms) setTimeout(() => { if (R.subs.has(cb)) cb(R.ms); }, 0);
  return () => R.subs.delete(cb);
}

/* ============================================================
   SEASON HANDOVER

   Two things break when you move people from one pool to the next, and
   neither throws an error — they just quietly stop working.
   ============================================================ */

/* 1. A stale pool id in localStorage.
   Somebody who never taps the new invite link still points at the old
   pool. Once that pool is deleted every read fails and they see an empty
   app with no explanation. Check on launch and clear it. */
/* ONE READ, however many callers ask for it.

   Two places legitimately want this on the same launch: the post-sign-in
   maintenance chain in watchAuth, and startApp() in the page, which is the
   one that acts on the answer. Before, that was two separate reads of the
   same document racing each other — and worse than wasteful, because
   either one can CLEAR the stored pool id, so the loser could pull the
   pool out from under a load the winner had already waved through.

   Sharing the in-flight promise makes them a single read with a single
   outcome: both callers see the same answer, the clear happens once, and
   startApp() cannot be surprised by it. Cleared afterwards so a later
   check (a season handover mid-session) is a real read, not a memory. */
let poolCheck = null;
function ensureCurrentPool() {
  if (poolCheck) return poolCheck;
  poolCheck = readCurrentPool().finally(() => { poolCheck = null; });
  return poolCheck;
}

async function readCurrentPool() {
  if (!poolId) return null;
  let snap;
  try {
    snap = await getDoc(doc(db, 'pools', poolId));
  } catch (e) {
    const code = (e && e.code) || '';
    /* ONLY an identity failure clears the pool.

       Clearing on ANY thrown read was badly wrong: with no offline
       persistence configured, a getDoc on a dead connection rejects with
       'unavailable' — so opening the app in a tunnel, on airplane mode or
       on stadium wifi DELETED the stored pool id and dropped a
       signed-in player onto the full sign-up screen asking for their name
       and email. They would reasonably conclude their account was gone.

       A permission denial or a missing document really does mean "not
       your pool" and is worth clearing for. A network failure means
       "ask again later" and must leave everything intact. */
    if (/permission|not-found/i.test(code)) {
      console.warn('pool not readable, clearing', code);
      localStorage.removeItem('ps_pool');
      poolId = null;
      return null;
    }
    console.warn('pool read failed, keeping the pool (offline?)', code || e);
    return { id: poolId, offline: true };
  }
  if (!snap.exists() || snap.data().season !== SEASON) {
    localStorage.removeItem('ps_pool');
    poolId = null;
    return null;               // caller shows the join screen
  }
  poolSeen = { id: poolId, at: Date.now(), data: { id: poolId, ...snap.data() } };
  return { id: poolId, ...snap.data() };
}
/* v1.60.0 read fix: the league record read at open (readCurrentPool) is
   reused for the scoring mode instead of being read again on every week
   load. Kept for ten minutes; changing the mode (setScoringMode) reads fresh. */
let poolSeen = null;
const POOL_SEEN_MS = 10 * 60e3;
async function poolRecent() {
  if (poolSeen && poolSeen.id === poolId && Date.now() - poolSeen.at < POOL_SEEN_MS) return poolSeen.data;
  const p = await getPool();
  if (p) poolSeen = { id: poolId, at: Date.now(), data: p };
  return p;
}

/* 2. Push tokens live on the roster, which is per pool.
   Join a new pool and your token is not there, so you get no
   notifications and nothing tells you. Anyone who already granted
   permission has onboarding skipped, so this must run on launch. */
async function refreshPushToken() {
  if (!user || !poolId) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const { getMessaging, getToken, isSupported } = await fcm();
    if (!(await isSupported())) return;
    const reg = await swReady();
    if (!reg) return null;   // no worker = no push; never hang waiting for one
    const token = await getToken(getMessaging(app),
      { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
    await upsertRoster();
    await updateDoc(doc(db, 'pools', poolId, 'private', 'roster'),
                    { [`${user.uid}.tokens`]: arrayUnion(token) });
  } catch (e) {
    console.warn('token refresh failed', e);
  }
}

/* ============================================================
   SCHEDULE
   ============================================================ */
/* One game document -> the shape the app uses, or null if it is not a
   usable game.

   `kickoff.toMillis()` assumed every document has a kickoff Timestamp. A
   scoring job that writes by a reconstructed document id can CREATE a
   partial game document holding only scores — no kickoff, no wk — and one
   of those threw here, inside loadSeason(), which is not wrapped in
   optional(). One malformed document therefore took down the entire app
   for every player with "We couldn't load your week." Drop the bad row
   instead; a missing game is visibly wrong, a dead app is unusable. */
function toGame(d) {
  const v = d.data();
  if (!v || !v.kickoff || typeof v.kickoff.toMillis !== 'function') {
    console.warn('skipping malformed game doc', d.id);
    return null;
  }
  return { id: d.id, ...v, kick: v.kickoff.toMillis() };
}

async function getWeek(wk) {
  const q = query(collection(db, 'seasons', SEASON, 'games'), where('wk', '==', wk));
  const res = await getDocs(q);
  return res.docs.map(toGame).filter(Boolean).sort((a, b) => a.kick - b.kick);
}

/* ONE LIVE LISTENER PER WEEK, SHARED (read fix step 5, v1.60.0).
   A week underway was read twice on every open: once by scheduleGames()
   (a one-off read, so the season is right at first paint) and again by
   watchWeek()'s listener a moment later, 15 games each time. Now the
   one-off read IS the listener's first answer: scheduleGames() opens the
   week's listener and waits for that answer, and watchWeek() joins the
   same listener and is handed its latest answer at once. Same games on
   screen at the same moment, half the reads.
   A listener nobody is watching any more closes a minute later. */
const LIVE_WEEKS = new Map();
const LIVE_IDLE_MS = 180e3;   // long enough for a slow boot to reach watchLive()
/* v1.76.0 READ FIX, ITEM 22: A WEEK'S SCORES FROM ONE DOCUMENT.
   The live listener above read all 15 games of a week underway on every
   open. worker/live.js and score_week.py now also write each score they
   write to a game into seasons/{season}/live/{wk}, as
   {wk, games: {gameId: {status, awayScore, homeScore, winner}}}. The phone
   already has every game from the schedule document (read once at open),
   so it listens to that ONE document and lays its scores over the
   schedule's copy: 1 read at open instead of 15, and 1 per score change,
   as before.
   The game documents stay the truth. The week goes back to listening to
   the games themselves, exactly as before, when:
     · the schedule document was not usable (no copy to lay scores over),
     · the scores document is refused, or does not add up (wrong week, no
       games map),
     · there is no scores document while a game of that week has kicked
       off and is not final (a Worker that has not been updated yet), or
       it is still missing two minutes after the week's next kickoff.
   A score never goes backwards: a game the schedule copy already has as
   final keeps the schedule's result unless the scores document says final
   too. */
const LIVE_FIELDS = ['status', 'awayScore', 'homeScore', 'winner'];
const ST_RANK = { scheduled: 0, live: 1, final: 2 };
const LIVE_LATE_MS = 2 * 60e3;   // review: a minute for the Worker, a minute's grace
const kickMs = t => t && typeof t.toMillis === 'function' ? t.toMillis() : 0;
let SCHED_BASE = null;        // { season, byWk: Map(wk -> [game rows]) } from the schedule document
function schedWeek(wk) {
  return SCHED_BASE && SCHED_BASE.season === SEASON ? (SCHED_BASE.byWk.get(wk) || null) : null;
}
const weekUnderway = (rows, now = Date.now()) =>
  rows.some(g => g.status !== 'final' && kickMs(g.kickoff) && kickMs(g.kickoff) <= now);
function liveDocGames(snap, wk) {
  const v = snap && snap.exists() ? snap.data() : null;
  if (!v) return null;
  const gs = v.games;
  if (Number(v.wk) !== Number(wk) || !gs || typeof gs !== 'object' || Array.isArray(gs)) return false;
  return gs;
}
/* The schedule's games for the week with the scores document laid over
   them, shaped like game document snapshots so every caller is unchanged. */
function overlayWeek(rows, gs) {
  return rows.map(g => {
    let v = g;
    const o = gs && gs[g.id];
    if (o && typeof o === 'object' && !Array.isArray(o) && o.status in ST_RANK
        && ST_RANK[o.status] >= (ST_RANK[g.status] ?? 0)) {
      v = { ...g };
      for (const f of LIVE_FIELDS) if (f in o) v[f] = o[f];
    }
    const { id, ...data } = v;
    return { id: g.id, data: () => ({ ...data }) };
  });
}
function liveWeek(wk) {
  let e = LIVE_WEEKS.get(wk);
  if (e) { if (e.idle) { clearTimeout(e.idle); e.idle = null; } return e; }
  let first, fail;
  e = { docs: null, cbs: new Set(), idle: null, unsub: null, mode: null, late: null,
        ready: new Promise((ok, no) => { first = ok; fail = no; }) };
  e.ready.catch(() => {});
  LIVE_WEEKS.set(wk, e);
  const emit = docs => {
    e.docs = docs;
    first(docs);
    e.cbs.forEach(cb => { try { cb(e.docs, wk); } catch (err) { console.warn('watchWeek', err); } });
  };
  const dead = err => {
    console.warn('watchWeek', err);
    fail(err);
    /* A refused listener is dead: forget it so the next ask opens a new one. */
    if (LIVE_WEEKS.get(wk) === e) { LIVE_WEEKS.delete(wk); clearTimeout(e.late); }
  };
  const viaGames = () => {
    if (e.mode === 'games') return;
    e.mode = 'games';
    clearTimeout(e.late); e.late = null;
    try { e.unsub && e.unsub(); } catch (err) {}
    const q = query(collection(db, 'seasons', SEASON, 'games'), where('wk', '==', wk));
    e.unsub = onSnapshot(q, snap => emit(snap.docs), dead);
  };
  e.toGames = viaGames;
  if (!schedWeek(wk)) viaGames();
  else {
    e.mode = 'doc';
    e.unsub = onSnapshot(doc(db, 'seasons', SEASON, 'live', String(wk)), snap => {
      if (e.mode !== 'doc') return;
      const rows = schedWeek(wk);
      const gs = liveDocGames(snap, wk);
      if (!rows || gs === false || (gs === null && weekUnderway(rows))) return viaGames();
      emit(overlayWeek(rows, gs));
      clearTimeout(e.late); e.late = null;
      if (gs === null) {
        /* No scores document yet and nothing on: look again just after the
           week's next kickoff. Still none by then means nothing is writing
           it, so the games themselves are read instead. */
        const now = Date.now();
        const next = Math.min(...rows.map(g => kickMs(g.kickoff)).filter(k => k > now));
        if (Number.isFinite(next)) e.late = setTimeout(() => {
          e.late = null;
          if (e.mode === 'doc' && LIVE_WEEKS.get(wk) === e && e.missing) viaGames();
        }, Math.min(next - now + LIVE_LATE_MS, 2 ** 31 - 1));
      }
      e.missing = gs === null;
    }, () => { if (e.mode === 'doc') viaGames(); });
  }
  liveIdle(wk, e);
  return e;
}
function liveIdle(wk, e) {
  if (e.cbs.size || e.idle) return;
  e.idle = setTimeout(() => {
    e.idle = null;
    if (e.cbs.size || LIVE_WEEKS.get(wk) !== e) return;
    LIVE_WEEKS.delete(wk);
    clearTimeout(e.late); e.late = null;
    try { e.unsub && e.unsub(); } catch (err) {}
  }, LIVE_IDLE_MS);
}
/* Live score updates while games are running. Returns an unsubscribe fn.
   `wk` is handed back to the callback so a listener left over from another
   week cannot write its games into the week now on screen. */
function watchWeek(wk, cb) {
  const e = liveWeek(wk);
  const send = (docs, w) => cb(docs.map(toGame).filter(Boolean).sort((a, b) => a.kick - b.kick), w);
  e.cbs.add(send);
  /* Already answered (scheduleGames opened it): hand that answer over now,
     as a fresh listener's first snapshot would have. */
  if (e.docs) { const docs = e.docs; queueMicrotask(() => { if (e.cbs.has(send)) send(docs, wk); }); }
  return () => { e.cbs.delete(send); liveIdle(wk, e); };
}

/* ============================================================
   PICKS

   Doc id is `${uid}_${gameId}` so a person can only ever hold one
   pick per game, and the rules can check ownership from the id.

   revealAt is a copy of the game's kickoff. The security rule forces
   it to match, and the read rule uses it so other people's picks
   stay invisible until the whistle. See firestore.rules.
   ============================================================ */
/* `picks` is {gameId: {winner, weight}}. A gameId mapped to null means
   "this pick was cleared" — see the tombstone note below.

   THIS USED TO BE ONE ATOMIC BATCH OF THE WHOLE WEEK, which failed in two
   ways that both ended with the user being told "Saved":

   1. Firestore batches are all-or-nothing. The client skips a game it
      thinks has kicked off using the DEVICE clock, while the rule uses
      `request.time`. A phone even a minute slow re-sent the 1:00 games at
      1:00:30, the rule denied those, and the WHOLE batch was rejected —
      including the eleven perfectly legal picks in it. Nothing was
      written and the caller printed "Saved".
   2. The rules cost several document-access calls per pick (a members
      lookup plus the game lookup, twice). Firestore caps a batched write
      at 20 access calls for the entire request, so past a handful of
      picks in one batch the commit was refused outright — which is to
      say a full 16-game week could not be saved at all.

   Written individually, each write gets its own rule budget and one
   rejection can no longer take down the others. The caller is told
   exactly what failed instead of a cheerful green "Saved". */
async function savePicks(wk, picks, games) {
  if (!user || !poolId) throw new Error('Not signed in.');
  const byId = Object.fromEntries(games.map(g => [g.id, g]));
  const jobs = [];
  const locked = [];

  /* v1.53.0: CLEARING A PICK SHRINKS THE ENTRY FIRST. The entry may claim
     less than the database holds (the reminders then just read the real
     picks) but never more, because a claim of "picked" is what lets a
     reminder be skipped. So when this save clears anything, the entry is
     cut down to the games already locked, and so already final, before
     any pick is written. Issued first and not awaited: Firestore sends one
     client's writes in the order they were made, and awaiting would hang
     the whole save on a phone that is offline. The full list follows only
     once every pick has landed. If that is lost, the entry under-claims,
     which is safe. */
  const clearing = Object.entries(picks).some(([id, p]) => byId[id] && (!p || p.winner == null));
  if (clearing) {
    saveProgress(wk, Object.entries(picks)
      .filter(([id, p]) => byId[id] && Date.now() >= byId[id].kick && p && p.winner != null)
      .map(([id]) => id));
  }

  for (const [gameId, p] of Object.entries(picks)) {
    const g = byId[gameId];
    if (!g) continue;
    // Locked games are skipped, but REMEMBERED — see the check after the
    // loop. Silently dropping them meant a write with nothing left in it
    // resolved clean and the caller printed "Saved" for zero writes.
    if (Date.now() >= g.kick) { locked.push(gameId); continue; }
    /* Clearing a pick writes a TOMBSTONE rather than deleting the doc.
       `allow delete: if false` in the rules means a removed pick could
       never actually leave the database: the UI showed the game as
       unpicked, said "Saved", and the scorer went on counting the old
       pick all season. A null winner is a pick that is not there. */
    const cleared = !p || p.winner == null;
    jobs.push({
      gameId,
      p: setDoc(doc(db, 'pools', poolId, 'picks', `${user.uid}_${gameId}`), {
        uid: user.uid,
        gameId, wk,
        winner: cleared ? null : p.winner,
        weight: cleared ? null : (p.weight ?? null),
        revealAt: g.kickoff,                      // must equal game kickoff
        updatedAt: serverTimestamp()
      })
    });
  }

  /* Every pick in this request was already locked, so nothing was
     written. `Promise.allSettled([])` resolves clean, which is how a tap
     landing a second after kickoff got a green "Saved" for a write that
     never happened — the card even printed the rank it had not saved. */
  if (!jobs.length && locked.length) {
    const err = new Error(locked.length === 1
      ? 'That game has kicked off. The pick is final.'
      : 'Those games have kicked off. Those picks are final.');
    err.failed = locked.map(gameId => ({ gameId, reason: 'locked' }));
    throw err;
  }

  const settled = await Promise.allSettled(jobs.map(j => j.p));
  /* Whatever happened, this week's remembered picks (myPicks) are no
     longer known to match the database: the next open reads them whole. */
  myPicksForget(wk);
  const failed = settled
    .map((r, i) => (r.status === 'rejected' ? { gameId: jobs[i].gameId, reason: r.reason } : null))
    .filter(Boolean);

  if (failed.length) {
    console.warn('savePicks: rejected', failed);
    const err = new Error(failed.length === jobs.length
      ? "Your picks didn't save."
      : `${failed.length} of ${jobs.length} picks didn't save.`);
    err.failed = failed;
    throw err;                                    // the caller MUST surface this
  }

  /* v1.53.0 WHO HAS PICKED. Only after every pick landed, so the entry
     never claims a pick the database does not hold. `picks` is the whole
     week (commitPicks sends all of state.picks), so the list is complete,
     locked games included. Never awaited and never thrown: a failure here
     must not turn a saved pick into "didn't save". */
  const ids = Object.entries(picks)
    .filter(([id, p]) => byId[id] && p && p.winner != null).map(([id]) => id);
  saveProgress(wk, ids);
}

/* One field on the week's progress document: this player's picked game
   ids, comma separated. Game ids only, never teams. firestore.rules lets a
   member write only their own field and nobody read it from a phone. */
const PROGRESS_ID = /^[A-Za-z0-9_]{1,40}$/;
function saveProgress(wk, ids) {
  try {
    if (!user || !poolId || !(wk >= 1 && wk <= 22)) return Promise.resolve(false);
    const list = [...new Set(ids)].filter(id => PROGRESS_ID.test(id)).slice(0, 16);
    return setDoc(doc(db, 'pools', poolId, 'progress', String(wk)),
                  { [user.uid]: list.join(',') }, { merge: true })
      .then(() => true)
      .catch(e => { console.warn('progress not saved', e && e.code); return false; });
  } catch (e) { return Promise.resolve(false); }
}

/* My own picks for a week. */
/* READ FIX STEP 7 (v1.60.0): MY OWN PICKS, ONLY WHAT CHANGED.
   Every open read all my picks for the week (15 games, 15 reads). Picks
   are never deleted (a cleared pick is a tombstone) and every write stamps
   updatedAt with the server's clock, so this phone keeps the week's picks
   it last read and asks only for picks written after the newest one it
   has: 1 read when nothing changed, which is nearly every open.
   It reads them whole again when:
     · this phone saves picks (savePicks forgets the week first),
     · the remembered copy belongs to someone else, another league, or a
       membership older than the current one (removed and back again),
     · the remembered copy is more than a day old,
     · the short read is refused (for example the database index it needs
       is not deployed yet).
   Kept in localStorage under ps_mp_*, which sign-out clears. */
/* v1.76.0 ITEM 22: a week, not a day. The daily whole read cost 15 reads
   on the first open of every day. Nothing a phone can miss: picks are
   never deleted by the app, and every write stamps updatedAt with the
   server's clock, so the short read (everything after the newest stamp
   this phone holds) sees every change from any phone. The daily whole
   read guarded against nothing the app can cause. The two things that do delete or wind
   back picks are admin tools: remove_member.py (the member's joinedAt,
   checked below, changes when they come back) and restore_league.py,
   which stamps the league record with restoredAt, also checked below. */
const MP_MAX_AGE = 7 * 24 * 3600e3;
const restoredMs = () => (poolSeen && poolSeen.id === poolId && poolSeen.data) ? tsMs(poolSeen.data.restoredAt) : 0;
const mpKey = wk => `ps_mp_${poolId}_${user.uid}_${wk}`;
function myPicksForget(wk) { try { localStorage.removeItem(mpKey(wk)); } catch {} }
function myJoinedMs() {
  const me = roster && roster.pool === poolId && roster.ms ? roster.ms.find(m => m.uid === user.uid) : null;
  const t = me && me.joinedAt;
  return t && typeof t.toMillis === 'function' ? t.toMillis() : null;
}
const tsMs = t => t && typeof t.toMillis === 'function' ? t.toMillis() : 0;
async function myPicksRows(wk) {
  /* Review: the league record (for restoredAt) no older than ten minutes,
     so a tab left open across a restore notices it. Usually no read. */
  await poolRecent().catch(() => null);
  const base = [where('uid', '==', user.uid), where('wk', '==', wk)];
  const joined = myJoinedMs();
  let kept = null;
  try { kept = JSON.parse(localStorage.getItem(mpKey(wk)) || 'null'); } catch {}
  const usable = kept && joined && kept.j === joined && kept.pool === poolId && kept.uid === user.uid
    && kept.picks && typeof kept.picks === 'object' && Number.isFinite(kept.t) && Date.now() - (kept.at || 0) < MP_MAX_AGE
    && (kept.r || 0) === restoredMs();
  let rows = null, t = 0, usedShort = false;
  if (usable) {
    try {
      const res = await getDocs(query(collection(db, 'pools', poolId, 'picks'), ...base, where('updatedAt', '>', Timestamp.fromMillis(kept.t))));
      rows = { ...kept.picks }; t = kept.t;
      res.docs.forEach(d => { const v = d.data(); rows[v.gameId] = { winner: v.winner ?? null, weight: v.weight ?? null }; t = Math.max(t, tsMs(v.updatedAt)); });
      usedShort = true;
    } catch (e) { rows = null; }
  }
  if (!rows) {
    const res = await getDocs(query(collection(db, 'pools', poolId, 'picks'), ...base));
    rows = {}; t = 0;
    res.docs.forEach(d => { const v = d.data(); rows[v.gameId] = { winner: v.winner ?? null, weight: v.weight ?? null }; t = Math.max(t, tsMs(v.updatedAt)); });
  }
  /* `at` is when the week was last read WHOLE: a short read keeps it, so
     the copy is checked against the database in full at least once a day. */
  if (joined) { try { localStorage.setItem(mpKey(wk), JSON.stringify({ uid: user.uid, pool: poolId, j: joined, r: restoredMs(), t, at: usedShort ? kept.at : Date.now(), picks: rows })); } catch {} }
  return rows;
}
async function myPicks(wk) {
  const rows = await myPicksRows(wk);
  const out = {};
  Object.entries(rows).forEach(([gameId, v]) => {
    if (!v || v.winner == null) return;      // tombstone: a pick that was cleared
    out[gameId] = { winner: v.winner, weight: v.weight };
  });
  /* v1.53.0: the first time this phone opens a week, record what the
     database already holds, even nothing. Then a missing entry means
     "has not opened the app this week" (an old app, or not been in), and
     the reminders and the commissioner's counts know to read real picks
     for that player instead of trusting an empty answer. Once per week
     per league per phone: one small write, not one per open. */
  const mark = `ps_prog_${poolId}_${user.uid}_${wk}`;
  let seen = false;
  try { seen = localStorage.getItem(mark) === '1'; } catch {}
  if (!seen) {
    saveProgress(wk, Object.keys(out)).then(done => {
      if (done) { try { localStorage.setItem(mark, '1'); } catch {} }
    });
  }
  return out;
}

/* Everyone's revealed picks — the Grid.
   The revealAt filter is not optional: the security rule only permits
   the query because of it. Drop the filter and the read is denied. */
/* Live reveals for ONE week. Small pools only — this reads every revealed
   pick rather than a snapshot document.

   Three separate bugs lived in the four lines this replaces:

   1. It emitted raw pick documents — {uid, gameId, winner, weight, …} —
      with no `name`, while the consumer indexed the rows by `name`. Every
      row was silently dropped, so the Grid never filled in during games;
      it only ever updated on a manual week switch, which goes through
      getRevealed(), which does join names.
   2. `Timestamp.now()` was evaluated once, when the query object was
      built, and onSnapshot re-runs THAT query forever. Picks that revealed
      after the page loaded could therefore never match, so even with (1)
      fixed the listener could only show what was already revealed at load.
      The caller re-subscribes as kickoffs pass; the bound is also nudged
      back so a slightly fast device clock cannot ask for picks the server
      has not revealed yet (a rules denial kills the WHOLE query, not just
      the offending row).
   3. `wk` was captured at subscribe time but the callback wrote into
      whatever week was on screen when it fired. That is handled by passing
      `wk` back to the caller here. */
/* THE WEEK'S REVEALED PICKS FROM ONE DOCUMENT (v1.46.0, read fix step 3).

   Everyone's revealed picks were read one document each: 27 players x 5
   kicked-off games is 135 reads on a Sunday open, half of everything an
   open cost, and a finished week's Grid was 27 x 14 = 378. score_week.py
   now keeps pools/{pool}/reveals/{wk} (scripts/reveal_doc.py): every pick
   with revealAt <= `through`, as {uid: {gameId: [winner, weight]}}.

   WHY THIS SHOWS EXACTLY WHAT THE OLD QUERY SHOWED. The old read was
   "picks of week wk with revealAt <= now". That is split at `through`:
   the document for revealAt <= through, and the SAME query, live, for
   through < revealAt <= now. The builder only sets `through` where every
   pick at or before it belongs to a game that has kicked off, which the
   rules make unwritable, so the document can never go stale under a
   later edit. A kickoff moved later (a flexed game) pulls `through` back
   before that game's picks instead. Where the two parts overlap anyway,
   the live part wins, a cleared pick included.

   No document, or one that does not add up (count disagrees with its
   list, or it is for another week), means the old full query, so a pool
   whose scripts have not run since this shipped opens exactly as before.
   Nothing is revealed early: the document only holds picks the rules
   already let any member read, and only members can read it. */
/* v1.76.0 ITEM 22: read once, shared. The week's Grid and its tiebreakers
   both use this document now, so the two asks at open share one read. Kept
   30 seconds: a re-subscribe after a kickoff (minutes later) reads it fresh. */
const REVEAL_MEMO = new Map();
const REVEAL_MEMO_MS = 30e3;
const SCHED_FRESH_MS = 30 * 60e3;
function revealDoc(wk) {
  const k = poolId + '|' + wk, m = REVEAL_MEMO.get(k);
  if (m && Date.now() - m.at < REVEAL_MEMO_MS) return m.p;
  const p = revealDocRead(wk);
  REVEAL_MEMO.set(k, { at: Date.now(), p });
  return p;
}
/* v1.76.0 ITEM 22: what the document adds, both optional so an older
   document reads exactly as before.
     held     how many picks or tiebreakers the builder found at or before
              its cutoff but left out, because their game's kickoff moved
              later and they can still change. 0 means none.
     tbs      the week's tiebreakers with revealAt <= through, as
              {uid: [total, gameId]}, with tbCount, checked like count.
   When held is 0 and no game of the week kicks off between `through` and
   now, nothing can have been revealed after the document, so the live
   part is not asked for at all (it used to cost a read that found nothing,
   on every open). See revealGapEmpty. */
function revealGapEmpty(wk, d) {
  if (!d || d.held !== 0) return false;
  /* Review: the kickoffs come from the schedule copy read at open. One older
     than half an hour may have missed a kickoff moved earlier, so then the
     live part is read as before. */
  if (!SCHED_BASE || Date.now() - (SCHED_BASE.at || 0) > SCHED_FRESH_MS) return false;
  const rows = schedWeek(wk);
  if (!rows || !rows.length) return false;
  const bound = revealBoundNow();
  return !rows.some(g => { const k = kickMs(g.kickoff); return !k || (k > d.through && k <= bound); });
}
async function revealDocRead(wk) {
  try {
    const snap = await getDoc(doc(db, 'pools', poolId, 'reveals', String(wk)));
    if (!snap.exists()) return null;
    const v = snap.data() || {};
    const through = v.through && typeof v.through.toMillis === 'function' ? v.through.toMillis() : null;
    if (through == null || Number(v.wk) !== Number(wk) || !v.picks || typeof v.picks !== 'object') return null;
    const rows = []; let n = 0;
    for (const [uid, gs] of Object.entries(v.picks)) {
      if (!gs || typeof gs !== 'object') return null;
      for (const [gameId, p] of Object.entries(gs)) {
        n++;
        if (!Array.isArray(p) || p[0] == null) return null;
        rows.push({ uid, gameId, wk, winner: p[0], weight: p[1] == null ? 0 : p[1] });
      }
    }
    if (v.count !== n) return null;
    const held = Number.isInteger(v.held) && v.held >= 0 ? v.held : null;
    let tbs = null;
    if (v.tbs && typeof v.tbs === 'object' && !Array.isArray(v.tbs)) {
      tbs = [];
      for (const [uid, t] of Object.entries(v.tbs)) {
        if (!Array.isArray(t) || !Number.isInteger(t[0]) || typeof t[1] !== 'string') { tbs = null; break; }
        tbs.push({ uid, wk, total: t[0], gameId: t[1] });
      }
      if (tbs && v.tbCount !== tbs.length) tbs = null;
    }
    return { through, rows, held, tbs };
  } catch (e) {
    console.warn('reveals doc unreadable, reading picks instead', e);
    return null;
  }
}
/* The document's rows, then the live rows over them: same pick, live wins;
   a live tombstone (cleared pick) removes it. Raw pick data in, rows out
   in the shape the app always got, names attached by the caller. */
function mergeReveals(base, liveDocs) {
  const m = new Map();
  for (const r of (base || [])) m.set(r.uid + '|' + r.gameId, r);
  for (const v of liveDocs) {
    const k = v.uid + '|' + v.gameId;
    if (v.winner == null) m.delete(k); else m.set(k, v);
  }
  return [...m.values()];
}
const revealQuery = (wk, after) => query(
  collection(db, 'pools', poolId, 'picks'),
  where('wk', '==', wk),
  ...(after != null ? [where('revealAt', '>', Timestamp.fromMillis(after))] : []),
  where('revealAt', '<=', Timestamp.fromMillis(revealBoundNow())));

function watchRevealed(wk, cb) {
  /* THE UNSUBSCRIBE HAS TO SURVIVE A RETRY. The caller keeps the function
     this returns and calls it on every week switch, so it cannot be the
     first listener's own unsubscribe: after a widen-and-retry that one
     closes a listener that is already closed and leaves the second one
     running forever, and a week switch then renders two weeks at once.
     One handle, repointed. */
  let stop = null;
  let live = true;

  /* Names come from the cache, read at the moment each snapshot lands,
     so a member who joins later is named as soon as watchMembers sees
     them. Only a cold cache costs a roster read. */
  if (!cachedNames()) namesNow().catch(() => {});

  /* The document is read once per subscription (the caller re-subscribes
     as kickoffs pass, which re-reads it and keeps the live part short). */
  let base = null;
  const subscribe = () => {
    const q = revealQuery(wk, base ? base.through : null);
    /* THE REFUSED LISTENER HAS TO BE SHUT BEFORE ITS REPLACEMENT OPENS.
       Without this the first one is simply abandoned: `stop` is
       overwritten by the retry and nothing ever closes the original. The
       SDK does tear down a listener it has failed, but leaning on that
       is an assumption about somebody else's library sitting underneath
       the one query the Grid cannot do without. Closing it is one line
       and removes the question. Caught by reveal.test.mjs, which
       records whether each fake listener was closed. */
    let mine = null;
    const handle = onSnapshot(q, snap => {
      /* Cleared picks (tombstones) are dropped inside mergeReveals. */
      const rows = mergeReveals(base && base.rows, snap.docs.map(d => d.data()))
        .map(v => ({ ...v, name: (cachedNames() || {})[v.uid] || 'Player' }));
      cb(rows, wk);
    }, err => {
      /* A DENIAL HERE IS A MEASUREMENT, NOT A FAULT, the first time.
         It means this device's clock is further ahead than the fast
         margin allows, so widen and ask again. widenRevealSkew() returns
         false once it is already at the safe margin, which is what stops
         this being a loop: a second denial is a real problem and gets
         reported like any other. */
      if (isDenied(err) && live && widenRevealSkew()) {
        if (mine) mine();
        subscribe();
        return;
      }
      console.warn('watchRevealed', err);
    });
    mine = handle;
    stop = handle;
  };
  revealDoc(wk).then(d => {
    base = d;
    if (!live) return;
    /* v1.76.0: nothing can have been revealed since the document, so no
       listener: the app re-subscribes just after the next kickoff anyway,
       and that one has a kickoff in its gap and listens as before. */
    if (revealGapEmpty(wk, d)) {
      cb(mergeReveals(d.rows, []).map(v => ({ ...v, name: (cachedNames() || {})[v.uid] || 'Player' })), wk);
      return;
    }
    subscribe();
  });
  return () => { live = false; if (stop) stop(); };
}

/* ONE ROW PER SESSION, SAYING HOW THE APP WAS USED AND NOTHING ELSE.

   WHAT IS DELIBERATELY ABSENT: uid, name, email, and any id that
   survives a page load. `row.id` is minted fresh in index.html on every
   launch and never stored, so two sessions by the same person cannot be
   joined afterwards by anybody, including whoever holds the service
   account.

   AND THE ABSENCE IS ENFORCED BY THE DATABASE. The rule for this
   collection allows only the six keys written here. A future edit that
   starts attaching a uid does not quietly begin tracking people; it is
   refused by Firestore. That is the property worth having, because the
   alternative is a promise that depends on everyone who touches this
   file afterwards remembering it.

   merge:false ON PURPOSE. Every flush rewrites the whole row, so a long
   session is one document that keeps growing rather than a pile to add
   up later, and a partial write can never leave a row half from one
   flush and half from another.

   NOBODY CAN READ THESE FROM THE APP, owner included. The rule denies
   reads outright; scripts/usage_report.py reads them with the admin
   credentials, which is the only place the aggregate is assembled. */
async function recordUsage(row) {
  if (!poolId || !row || !row.id) return;
  await setDoc(doc(db, 'pools', poolId, 'usage', String(row.id)), {
    mode: String(row.mode || 'browser'),
    started: Timestamp.fromMillis(Number(row.started) || Date.now()),
    updated: serverTimestamp(),
    visibleMs: Math.max(0, Math.round(Number(row.visibleMs) || 0)),
    /* Rounded and floored here rather than trusted from the caller: the
       rule checks types, and a NaN from a clock that jumped backwards
       would fail the whole write and lose the session. */
    tabs: Object.fromEntries(Object.entries(row.tabs || {})
      .map(([k, v]) => [String(k), Math.max(0, Math.round(Number(v) || 0))])),
    wk: Number(row.wk) || 0
  });
}

/* Sign in with a token minted by the auth Worker. */
async function signInWithToken(token) {
  const cred = await signInWithCustomToken(auth, token);
  user = cred.user;
  return user;
}

/* The whole season in one read, so the week strip and the countdown to
   the next kickoff work without a query per week. */
/* THE SEASON FROM ONE DOCUMENT (v1.45.2, read fix step 2).

   This read the whole games collection on every open: 272 documents,
   about half of everything an open cost. score_week.py and
   import_schedule.py now keep seasons/{season}/meta/schedule, one
   document holding every game's fields (scripts/schedule_doc.py), and
   this reads that instead.

   NOTHING UNDERWAY IS TAKEN FROM IT. A game that has kicked off and is
   not final there is read LIVE, with the rest of its week, because
   worker/live.js writes scores straight to the game documents and the
   schedule document only catches up on the next scoring run. Normally
   that is the current week alone (about 15 reads); on a Monday night it
   can be two. Finished weeks are final in both places and never revert.

   No document, or a broken one, means the old full read, so a pool whose
   scripts have not run since this shipped still opens normally. */
async function scheduleGames() {
  let snap = null;
  try { snap = await getDoc(doc(db, 'seasons', SEASON, 'meta', 'schedule')); } catch (e) { snap = null; }
  const v = snap && snap.exists() ? snap.data() : null;
  if (!v || !Array.isArray(v.games) || !v.games.length || v.count !== v.games.length) {
    const res = await getDocs(collection(db, 'seasons', SEASON, 'games'));
    return res.docs.map(d => ({ id: d.id, ...d.data() }));
  }
  /* v1.76.0: kept as the copy each week's scores document is laid over. */
  const byWk = new Map();
  v.games.forEach(g => { if (g && g.id && g.wk != null) { if (!byWk.has(g.wk)) byWk.set(g.wk, []); byWk.get(g.wk).push(g); } });
  SCHED_BASE = { season: SEASON, byWk, at: Date.now() };
  const now = Date.now();
  const ms = t => t && typeof t.toMillis === 'function' ? t.toMillis() : 0;
  const underway = [...new Set(v.games
    .filter(g => g.status !== 'final' && ms(g.kickoff) && ms(g.kickoff) <= now)
    .map(g => g.wk))];
  /* The week's live listener (liveWeek, above): its first answer is this
     read, and watchWeek() then joins it instead of reading the week again.
     A refused or slow listener keeps the document's copy. */
  const fresh = await Promise.all(underway.map(wk => { const e = liveWeek(wk); return (
    Promise.race([e.ready, new Promise((_, no) => setTimeout(() => no(new Error('slow')), 8000))])
      .then(first => e.docs || first)                   // the LATEST answer, not the first
      .then(docs => docs.map(d => ({ id: d.id, ...d.data() })))
      .catch(() => null)); }));
  const live = new Map();
  fresh.forEach((rows, i) => { if (rows) live.set(underway[i], rows); });
  return [...v.games.filter(g => !live.has(g.wk)), ...[...live.values()].flat()];
}

async function getAllWeeks() {
  const byWeek = {};
  (await scheduleGames()).forEach(g => {
    (byWeek[g.wk] ||= []).push(g);
  });
  // kickoff is a Firestore Timestamp, and Timestamp - Timestamp is NaN, so
  // this "sort" was silently a no-op and the games came back in whatever
  // order Firestore returned them. Every caller happens to re-sort, which
  // is the only reason it never showed — but a function that says it sorts
  // should sort.
  const ms = t => t && typeof t.toMillis === 'function' ? t.toMillis()
                : t instanceof Date ? t.getTime() : (+t || 0);
  return Object.keys(byWeek).map(Number).sort((a, b) => a - b)
    .map(wk => ({ wk, games: byWeek[wk].sort((a, b) => ms(a.kickoff) - ms(b.kickoff)) }));
}

/* Everyone's picks for games that have already kicked off.
   The revealAt filter is what makes the read legal — see firestore.rules. */
async function getRevealed(wk, _retried, _base) {
  /* The week's reveals document first (see revealDoc); the query below
     then only asks for what came after it. Read once, kept across the
     widen-and-retry. */
  const base = _retried ? _base : await revealDoc(wk);
  if (revealGapEmpty(wk, base)) {
    const name = await namesNow().catch(() => ({}));
    return mergeReveals(base.rows, []).map(v => ({ ...v, name: name[v.uid] || 'Player' }));
  }
  // See CLOCK_SKEW_MS: a fast device clock asking for not-yet-revealed
  // picks gets the entire query denied, not just those rows. The margin
  // starts small and widens on exactly that denial; see FAST_SKEW_MS.
  const q = revealQuery(wk, base ? base.through : null);
  /* SAME SHAPE AS getTiebreaks, SAME TRAP — equality on wk plus an
     inequality on revealAt needs a composite index, and without one this
     rejects with FAILED_PRECONDITION on every call. loadWeek wraps it in
     optional(), so the Grid would simply be empty, all Sunday, with
     nothing on screen or in any log to say why.

     There is no per-user fallback to add here: the Grid IS the list. So
     the only thing to fix is the silence. Name the failure and name the
     command that repairs it, because this is a deploy step somebody has
     not run, not a transient — it will never come right on its own. */
  const res = await getDocs(q).catch(e => {
    const code = (e && e.code) || '';
    if (/failed-precondition/i.test(code))
      console.error('GRID: composite index missing on picks(wk, revealAt). '
        + 'Deploy it with `firebase deploy --only firestore:indexes`. '
        + 'Firestore says:', e.message);
    /* Same widen-and-retry as watchRevealed, and `_retried` is what keeps
       it to one attempt: widenRevealSkew() would already return false on
       a second pass, but a caller passing its own flag is what makes that
       readable rather than implied. */
    if (isDenied(e) && !_retried && widenRevealSkew()) return null;
    throw e;
  });
  if (res === null) return getRevealed(wk, true, base);
  const name = await namesNow().catch(() => ({}));
  // Cleared picks (tombstones) are dropped inside mergeReveals.
  return mergeReveals(base && base.rows, res.docs.map(d => d.data()))
    .map(v => ({ ...v, name: name[v.uid] || 'Player' }));
}

/* YOUR OWN GUESS MUST NOT DEPEND ON EVERYONE ELSE'S QUERY SUCCEEDING.

   REPORTED BY REAL PLAYERS: type the Monday night total, see "Saved",
   close the app, reopen it — blank. Every time, for everyone.

   The write was never the problem. The read was, and the structure of
   this function is what turned a recoverable failure into lost data:

     const [res, members] = await Promise.all([getDocs(q), ...])

   That await sat OUTSIDE any try. `q` filters on an equality (wk) plus an
   inequality on a different field (revealAt), which Firestore refuses
   without a composite index, with FAILED_PRECONDITION. So if the index is
   missing the whole function rejects on its first line, the caller's
   optional() turns that into `[]`, and the own-guess fetch further down —
   the one line that actually retrieves what the player typed — never runs
   at all. The guess is sitting safely in Firestore the entire time.

   Two independent reads now, neither able to take the other down. The
   list is other people's revealed guesses, which is enrichment. Your own
   guess is the thing you typed, and it is fetched by document id, needs
   no index, and is legal under the read rule at any time because the uid
   in the document is yours. It is the one read here that must not fail.

   The deeper fix is deploying firestore.indexes.json, which is where the
   Grid's own list query lives too — the same missing index empties that
   the moment games start revealing. But the app should not lose somebody's
   entry because an unrelated query is unhappy, and it no longer can. */
async function getTiebreaks(wk) {
  /* v1.76.0 ITEM 22: the week's reveals document carries the revealed
     tiebreakers (scripts/reveal_doc.py), split at `through` exactly like
     the picks: the document up to it, the same query live after it, and
     no live query at all when nothing can have been revealed since (see
     revealGapEmpty). An older document without them reads as before. */
  const d = await revealDoc(wk).catch(() => null);
  const fromDoc = d && d.tbs ? d : null;
  const skip = fromDoc && revealGapEmpty(wk, fromDoc);
  const q = skip ? null : query(collection(db, 'pools', poolId, 'tiebreaks'),
    where('wk', '==', wk),
    ...(fromDoc ? [where('revealAt', '>', Timestamp.fromMillis(fromDoc.through))] : []),
    where('revealAt', '<=', Timestamp.fromMillis(revealBoundNow())));
  /* Review: only when that entry is on the week's tiebreaker game (its last
     kickoff). A week whose last game changed (a week 18 flex) can hold an
     older guess there, and then your own document is read as before. */
  const wkRows = schedWeek(wk) || [];
  const lastGame = wkRows.reduce((a, g) => (!a || kickMs(g.kickoff) > kickMs(a.kickoff)) ? g : a, null);
  const inDoc = !!(fromDoc && lastGame && fromDoc.tbs.some(t => t.uid === user?.uid && t.gameId === lastGame.id));

  const [res, name, own] = await Promise.all([
    /* LOUD, then degraded. This used to reject the whole function and
       reach the user as silence. A missing index is a deploy step nobody
       has done, not a transient — it will never fix itself, and the only
       trace was a console line in a browser nobody opens. */
    !q ? Promise.resolve({ docs: [] }) : getDocs(q).catch(e => {
      const code = (e && e.code) || '';
      if (/failed-precondition/i.test(code))
        console.error('TIEBREAKS: composite index missing. Deploy it with '
          + '`firebase deploy --only firestore:indexes`. Firestore says:', e.message);
      else console.warn('tiebreak list unavailable', code || e);
      return null;
    }),
    namesNow().catch(() => ({})),
    /* When you have NOT entered a guess this document does not exist, and
       the read rule dereferences `resource.data.uid` on a null resource,
       which rules treat as an evaluation error and refuse. That is a
       normal state, not a fault.
       v1.76.0: not read when the reveals document already lists yours. */
    inDoc ? Promise.resolve(null) : getDoc(doc(db, 'pools', poolId, 'tiebreaks', `${user.uid}_${wk}`))
      .catch(() => null),
  ]);

  /* The document's guesses, then the live ones over them (same player,
     live wins), as the picks are merged. */
  const byUid = new Map();
  if (fromDoc) fromDoc.tbs.forEach(t => byUid.set(t.uid, { ...t }));
  (res ? res.docs : []).forEach(x => { const v = x.data(); if (v && v.uid) byUid.set(v.uid, v); });
  const rows = [...byUid.values()].map(v => ({ ...v, name: name[v.uid] || 'Player', mine: v.uid === user?.uid }));
  /* Before kickoff the query above cannot return your own guess — its
     revealAt is still in the future — so it is added here whether the
     list succeeded, failed or came back empty. */
  if (own && own.exists() && !rows.some(r => r.mine)) {
    rows.push({ ...own.data(), name: 'You', mine: true });
  }
  /* v1.44.4 The tiebreaker now decides the week, so the app has to know
     whether this is EVERYONE's guess or only yours after a failed list
     query. Without this flag a phone could treat its owner as the only
     player who guessed and hand them every tie. */
  rows.complete = !!res;
  return rows;
}

async function saveTiebreak(wk, total, game) {
  if (!user || !poolId || total == null || !game) return;
  await setDoc(doc(db, 'pools', poolId, 'tiebreaks', `${user.uid}_${wk}`), {
    uid: user.uid, wk, gameId: game.id, total: Number(total),
    revealAt: game.kickoff, updatedAt: serverTimestamp()
  });
}

/* ---------- v1.75.1 COPY MY PICKS TO ANOTHER LEAGUE ----------
   Picks are kept per league (Lee, Nov 2026), so a player in two leagues
   picks twice. These copy one week from the league open on this phone into
   another league they play in. They write exactly the documents savePicks,
   saveTiebreak and saveProgress write, field for field, so the security
   rules that guard those (member of that league, your own document, before
   kickoff, the game's real week, a legal rank, one of the two teams) guard
   this too, and no rule had to change.

   My picks and tiebreaker for a week in ANOTHER league. Own documents only,
   which the read rules allow at any time. A missing tiebreaker is a normal
   state, and the rule refuses a read of a missing own document, so that
   read failing means "none". */
/* REVIEW, v1.75.1: FROM THE SERVER, NEVER THE PHONE'S CACHE. Offline, a
   plain read can answer from the local cache, which for a league this phone
   never listens to is usually empty, and a copy planned against "nothing
   there" would overwrite picks in fill mode and could hand out a rank a
   locked game still holds. So a read that cannot reach the server fails,
   and the copy does not happen. */
async function leagueWeekMine(pid, wk) {
  if (!user || !pid || !(wk >= 1 && wk <= 22)) throw new Error('Not signed in.');
  const res = await getDocsFromServer(query(collection(db, 'pools', pid, 'picks'),
    where('uid', '==', user.uid), where('wk', '==', wk)));
  const picks = {};
  res.docs.forEach(d => { const v = d.data();
    if (v && v.winner != null) picks[v.gameId] = { winner: v.winner, weight: v.weight ?? null }; });
  let tb = null;
  try {
    const t = await getDocFromServer(doc(db, 'pools', pid, 'tiebreaks', `${user.uid}_${wk}`));
    if (t && t.exists()) { const v = t.data(); if (v && v.total != null) tb = Number(v.total); }
  } catch (e) {
    /* No guess there is a normal state: the rule refuses a read of a missing
       own document. Anything else (offline) is not "none". */
    if (!(e && (e.code === 'permission-denied' || e.code === 'not-found'))) throw e;
    tb = null;
  }
  return { picks, tb };
}

/* THE PLAN, worked out before anything is written, and shared by the
   sheet (to say what will change) and the copy (to do it):
     · only games that have not kicked off are touched; a locked game in
       the other league keeps whatever it holds;
     · 'fill' writes only games that league has no pick for, 'replace'
       writes every game you have a pick for;
     · A RANK IS NEVER USED TWICE. Two picks holding the same rank make the
       week's ranks invalid, and the scorer then marks that player's whole
       week straight-up. So a copied pick whose rank is already held by a
       pick that stays in the other league (a locked game, or one 'fill'
       leaves alone) is copied without a rank, and counted, so the sheet
       can say so;
     · the tiebreaker is copied when you have one and the game has not
       kicked off: 'replace' always, 'fill' only when that league has none. */
const COPY_MARGIN_MS = 120000, COPY_WAIT_MS = 15000;
function copyPlan(mine, there, games, mode, now = Date.now()) {
  const fill = mode !== 'replace';
  /* Two minutes early, because the rule locks a game on the SERVER's clock
     and this phone's can be behind: a game the server has already locked
     must never be planned as open, or its rank looks free when it is not. */
  const open = g => g && now < g.kick - COPY_MARGIN_MS;
  const byId = Object.fromEntries((games || []).map(g => [g.id, g]));
  const writes = {}, keep = {};
  Object.entries(there.picks || {}).forEach(([id, p]) => { keep[id] = p; });
  let same = 0, change = 0, add = 0;
  for (const [id, p] of Object.entries(mine.picks || {})) {
    const g = byId[id];
    if (!p || p.winner == null || !open(g)) continue;
    const had = there.picks && there.picks[id];
    if (had && fill) continue;
    if (had && had.winner === p.winner && (had.weight ?? null) === (p.weight ?? null)) { same++; continue; }
    writes[id] = { winner: p.winner, weight: p.weight ?? null };
    delete keep[id];
    if (had) change++; else add++;
  }
  /* Ranks held by picks that stay put. */
  const held = new Set(Object.entries(keep).map(([, p]) => p && p.weight).filter(w => Number.isInteger(w)));
  let unranked = 0;
  for (const id of Object.keys(writes)) {
    const w = writes[id].weight;
    if (!Number.isInteger(w)) continue;
    if (held.has(w)) { writes[id].weight = null; unranked++; }
    else held.add(w);
  }
  return { writes, keep, same, change, add, unranked, fill };
}

async function copyPicksTo(pid, wk, mine, games, tbGame, mode) {
  if (!user || !pid || !(wk >= 1 && wk <= 22)) throw new Error('Not signed in.');
  if (pid === poolId) throw new Error('That is the league you are in.');
  const there = await leagueWeekMine(pid, wk);
  const plan = copyPlan(mine, there, games, mode);
  const byId = Object.fromEntries(games.map(g => [g.id, g]));
  const write = (gameId, winner, weight) => setDoc(doc(db, 'pools', pid, 'picks', `${user.uid}_${gameId}`), {
    uid: user.uid, gameId, wk, winner, weight: weight ?? null,
    revealAt: byId[gameId].kickoff, updatedAt: serverTimestamp() });

  /* REVIEW, v1.75.1: THE WRITES ARE NOT ALL-OR-NOTHING, so no write may
     depend on another one landing. One batch cannot carry a whole week (the
     rules' per-request lookup limit refuses it, see savePicks). So the picks
     go out in rounds, and a pick takes a rank only once that rank is free IN
     THAT LEAGUE right now: never held, or held by a pick whose own rewrite
     has already landed. A swap (A takes B's rank and B takes A's) is broken
     by clearing one rank first. If a rewrite is refused, the rank it held
     stays held, and anything waiting for it comes over without a rank. So a
     dropped connection or a game the server has already locked can leave
     picks unranked, but never two picks on one rank. */
  const owner = {};                                  // rank -> game holding it there now
  Object.entries(there.picks || {}).forEach(([id, p]) => { if (Number.isInteger(p.weight)) owner[p.weight] = id; });
  const release = id => { for (const w of Object.keys(owner)) if (owner[w] === id) delete owner[w]; };
  let round = Object.entries(plan.writes).map(([id, p]) => ({ id, winner: p.winner, weight: p.weight }));
  const landed = new Set(), wrote = new Set(), failedIds = new Set();
  let unranked = plan.unranked;
  /* A write the phone cannot get to the server waits forever, so each
     round gives up after 15 seconds and counts what is left as not copied.
     A write that lands after that is still safe: it was only sent once its
     rank was free, and what waited on it has already gone without a rank. */
  const timed = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('timeout'), { code: 'timeout' })), COPY_WAIT_MS))]);
  const send = async items => {
    const r = await Promise.allSettled(items.map(it => timed(write(it.id, it.winner, it.temp ? null : it.weight))));
    r.forEach((x, i) => { const it = items[i];
      if (x.status === 'fulfilled') { wrote.add(it.id); release(it.id);
        if (!it.temp) { landed.add(it.id); if (Number.isInteger(it.weight)) owner[it.weight] = it.id; } }
      else failedIds.add(it.id); });
  };
  for (let guard = 0; round.length && guard < 40; guard++) {
    const free = it => !Number.isInteger(it.weight) || owner[it.weight] === undefined || owner[it.weight] === it.id;
    const now = round.filter(free), wait = round.filter(it => !free(it));
    if (now.length) { await send(now); round = wait.filter(it => !failedIds.has(it.id)); continue; }
    /* Nothing is free. If a waiting pick's rank is held by another waiting
       pick, clear that one's rank first (a swap), then go round again. */
    const blocker = wait.find(it => round.some(o => o !== it && owner[o.weight] === it.id));
    if (blocker) { await send([{ ...blocker, temp: true }]); round = round.filter(it => !failedIds.has(it.id)); continue; }
    /* What is left waits on a rank that will never free (a locked pick, a
       kept pick, or a rewrite that was refused): copy it without a rank. */
    round.forEach(it => { it.weight = null; unranked++; });
  }
  round.forEach(it => failedIds.add(it.id));

  let tb = 'none';
  const tbOpen = tbGame && Date.now() < tbGame.kick - COPY_MARGIN_MS;
  if (mine.tb != null && tbGame && !tbOpen) tb = 'locked';
  else if (mine.tb != null && tbOpen && (mode === 'replace' || there.tb == null)) {
    if (there.tb === Number(mine.tb)) tb = 'same';
    else {
      try {
        await timed(setDoc(doc(db, 'pools', pid, 'tiebreaks', `${user.uid}_${wk}`), {
          uid: user.uid, wk, gameId: tbGame.id, total: Number(mine.tb),
          revealAt: tbGame.kickoff, updatedAt: serverTimestamp() }));
        tb = 'copied';
      } catch (e) { tb = 'failed'; }
    }
  } else if (mine.tb != null && there.tb != null) tb = 'kept';
  const failed = [...failedIds].filter(id => !landed.has(id)).map(gameId => ({ gameId }));
  /* That league's remembered copy of my picks is stale now. */
  try { localStorage.removeItem(`ps_mp_${pid}_${user.uid}_${wk}`); } catch {}
  /* Who has picked, in THAT league: picks that are there for certain. A
     game whose rewrite failed is left off, which under-claims (safe). */
  const ids = [...new Set([...Object.keys(plan.keep), ...wrote])].filter(id => PROGRESS_ID.test(id)).slice(0, 16);
  try {
    setDoc(doc(db, 'pools', pid, 'progress', String(wk)), { [user.uid]: ids.join(',') }, { merge: true })
      .catch(e => console.warn('progress not saved', e && e.code));
  } catch (e) {}
  const pickFails = failed.length;
  return { copied: landed.size, failed: pickFails, unranked, same: plan.same,
    picked: ids.length, ids, tb, tbIn: tb === 'copied' || (there.tb != null && tb !== 'failed'),
    mode: plan.fill ? 'fill' : 'replace' };
}

/* The archive doc, if one is readable. The security rule decides:
   state 'off' denies the read, so this returns null and the tab is gone. */
/* v1.76.0 ITEM 22: this used to cost two reads on every week load, for a
   record that changes a few times a year. The league record (read at open,
   kept ten minutes, see poolRecent) now says which kind of archive exists:
   archive 'none', 'public' or 'owner', kept by scripts/archive_pool.py and
   set to 'none' by the desk on a new league. Only that kind is asked for,
   and the owner-only kind only by the owner (the rule refuses anyone else,
   so asking was a wasted read). No field: asked for as before. The answer
   is kept as long as the league record is. */
let archSeen = null;
async function getArchive() {
  const p = await poolRecent().catch(() => null);
  const key = poolId + '|' + (p ? String(p.archive) + '|' + (poolSeen ? poolSeen.at : 0) : '');
  if (p && archSeen && archSeen.key === key) return archSeen.v;
  const v = await readArchive(p);
  if (p) archSeen = { key, v };
  return v;
}
async function readArchive(p) {
  const hint = p && ['none', 'public', 'owner'].includes(p.archive) ? p.archive : null;
  const owner = !!(p && user && p.ownerUid === user.uid);
  if (hint === 'none') return null;
  try {
    /* Filter on the field the rule keys off, rather than listing the whole
       collection. A list is refused unless the rule permits EVERY document
       it could return, so as soon as a second archive existed in state
       'off' the unfiltered list was denied — and the archive tab vanished
       for everyone, including the archive that was still public. */
    if (hint !== 'owner') {
      const pub = await getDocs(query(collection(db, 'pools', poolId, 'archive'),
                                      where('state', '==', 'public')));
      if (!pub.empty) return { id: pub.docs[0].id, ...pub.docs[0].data() };
    }

    // Owner-visible archives, if this person is the owner.
    if (p && !owner) return null;
    const own = await getDocs(query(collection(db, 'pools', poolId, 'archive'),
                                    where('state', '==', 'owner')));
    if (!own.empty) return { id: own.docs[0].id, ...own.docs[0].data() };
    return null;
  } catch {
    return null;                 // denied = hidden, which is the point
  }
}

/* ============================================================
   SNAPSHOTS — what the Grid actually reads

   Never query the picks collection for other people. build_snapshot.py
   has already filtered to revealed games and precomputed scoring, so
   the default Grid view is two reads no matter how many players exist.
   ============================================================ */
async function getBoard(wk) {
  const s = await getDoc(doc(db, 'pools', poolId, 'snapshots', `w${wk}_board`));
  return s.exists() ? s.data() : null;      // standings + top 25 pick rows
}

/* Live-updating board — use this on the Grid tab during games. */
function watchBoard(wk, cb) {
  return onSnapshot(doc(db, 'pools', poolId, 'snapshots', `w${wk}_board`),
                    s => cb(s.exists() ? s.data() : null));
}

/* Your own row, plus anyone else outside the top 25. One extra read. */
async function getShard(wk, uid = null) {
  const target = uid || user.uid;
  const idx = await getDoc(doc(db, 'pools', poolId, 'snapshots', `w${wk}_index`));
  if (!idx.exists()) return null;
  const k = (idx.data().of || {})[target];
  if (k === undefined) return null;
  const s = await getDoc(doc(db, 'pools', poolId, 'snapshots', `w${wk}_s${k}`));
  return s.exists() ? (s.data().rows || {})[target] : null;
}

/* ============================================================
   ROSTER

   One document holding name, timezone and device tokens for everyone.
   Each member may only write their own key — the security rule pins it
   with affectedKeys().hasOnly([uid]). Written blind: updateDoc needs no
   read, and no read is granted.

   This is what lets remind.py do one read instead of one per member.
   ============================================================ */
async function upsertRoster(extra = {}) {
  if (!user || !poolId) return;
  const ref = doc(db, 'pools', poolId, 'private', 'roster');

  /* v1.69.0 THIS LEAGUE'S NAME, or none at all. Until ensureMember() has
     read this league's record (or if it failed), the name is left out of
     the patch, so the sign-up name never lands on a league that calls the
     player something else; a brand new roster entry still gets one below. */
  const entry = { tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
  if (leagueName) entry.name = leagueName;
  /* Spreading `extra` blindly copied keys whose value was `undefined`,
     which the SDK rejects outright ("Unsupported field value: undefined")
     — so one caller passing {name: undefined} made the whole write throw
     and the person ended up with no roster entry, meaning no reminders. */
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) entry[k] = v;

  /* WRITE EACH LEAF ON ITS OWN DOTTED PATH.

     `updateDoc(ref, { [uid]: entry })` REPLACES the whole map at `uid` —
     nested merging only happens with dotted paths. `entry` never contains
     `tokens`, so every call silently deleted that person's push tokens,
     and `prefs` with them. It ran on every launch (watchAuth) and on every
     settings toggle, so: a second device wiped the first device's token,
     toggling any alert switch wiped all of them, and signing in anywhere
     with notifications not granted left the person with zero tokens and
     nothing on screen to say alerts had stopped. That is the whole
     "notifications never arrive" story, and it undid itself again after
     every fix further down the chain.

     `affectedKeys()` still resolves a dotted path to its top-level key, so
     `private/roster`'s one-key-only rule is unaffected. */
  const patch = {};
  for (const [k, v] of Object.entries(entry)) patch[`${user.uid}.${k}`] = v;

  try {
    await updateDoc(ref, patch);
  } catch {
    // First writer creates it. Admin-created at pool setup normally.
    // setDoc+merge does merge nested maps, so this path was always safe.
    await setDoc(ref, { [user.uid]: { name: myName(), ...entry } }, { merge: true });
  }
}

/* ============================================================
   STANDINGS + SCORING MODE
   ============================================================ */
/* READ FIX STEP 4 (v1.60.0): the season's standings from ONE document.
   score_week.py writes pools/{pool}/snapshots/standings in the same batch
   as the standings it scored (scripts/standings_doc.py), so the two always
   agree after a scoring run: 1 read instead of one per player. A missing
   document, or one that does not add up, means the old read of every
   standings document, so nothing is ever shown that the old way would not. */
async function getStandings() {
  let snap = null;
  try { snap = await getDoc(doc(db, 'pools', poolId, 'snapshots', 'standings')); } catch (e) { snap = null; }
  const v = snap && snap.exists() ? snap.data() : null;
  const rows = v && v.v === 1 && v.rows && typeof v.rows === 'object' && !Array.isArray(v.rows) ? v.rows : null;
  if (rows && Object.keys(rows).length === v.count && Object.values(rows).every(r => r && typeof r === 'object')) {
    return Object.entries(rows).map(([uid, r]) => ({ uid, ...r }));
  }
  const res = await getDocs(collection(db, 'pools', poolId, 'standings'));
  return res.docs.map(d => ({ uid: d.id, ...d.data() }));
}

/* Mode is stored as a history so past weeks stay reproducible.

   IT LIVES ON THE POOL DOCUMENT, as `scoringHistory`. This used to read
   `pools/{id}/config/scoring.history` — a document nothing has ever
   written. setup_season.py writes `scoringHistory` on the pool doc and
   score_week.py and build_snapshot.py both read it there; only the client
   looked somewhere else, so the read always missed and fell through to
   'straight'.

   The consequence was not subtle: the confidence tray, the stake bars and
   every ranked point silently disappeared for every player, while the
   server scored the season in confidence and the Help tab went on
   explaining the 136-point week. Client and scorer now read one field. */
async function getScoringMode(wk) {
  const pool = await poolRecent();
  const hist = (pool && pool.scoringHistory) || [];
  // Match score_week.py exactly: default confidence, then replay history.
  let mode = 'confidence';
  [...hist].sort((a, b) => a.week - b.week).forEach(h => { if (h.week <= wk) mode = h.mode; });
  return mode;
}

/* Owner only — the pool document's update rule enforces that.
   Takes effect at the next week boundary, never mid-week. */
async function setScoringMode(mode, fromWeek) {
  const pool = await getPool();
  const hist = (pool && pool.scoringHistory) || [];
  const next = hist.filter(h => h.week !== fromWeek).concat([{ week: fromWeek, mode }]);
  await setDoc(doc(db, 'pools', poolId), { scoringHistory: next }, { merge: true });
  poolSeen = null;
}

/* ============================================================
   PUSH NOTIFICATIONS
   ============================================================ */
async function enablePush() {
  const { getMessaging, getToken, isSupported } = await fcm();
  if (!(await isSupported())) throw new Error('This browser cannot do push.');

  const standalone = window.matchMedia('(display-mode: standalone)').matches
                     || window.navigator.standalone === true;
  const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  if (iOS && !standalone) {
    throw new Error('On iPhone, add the app to your Home Screen first, then turn on alerts from there.');
  }

  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Alerts were declined.');

  /* This must THROW rather than return quietly: the caller turns the
     result into "Done" on screen, so a silent null would tell someone
     their alerts are on when nothing was ever registered. */
  const reg = await swReady();
  if (!reg) throw new Error("This browser couldn't start the background worker that receives alerts. Try a normal (not private) window.");

  const messaging = getMessaging(app);
  const token = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
  if (!token) throw new Error("Alerts couldn't be registered. Try again in a moment.");

  // A person may have a phone and a laptop, so tokens are a list.
  // We cannot read the roster to merge — the rule forbids it — so append
  // with arrayUnion. The dotted path still resolves to the uid key, which
  // is what affectedKeys() checks, so the write is permitted.
  await upsertRoster();                                   // make sure the key exists
  await updateDoc(doc(db, 'pools', poolId, 'private', 'roster'),
                  { [`${user.uid}.tokens`]: arrayUnion(token) });
  return token;
}

/* ============================================================
   SERVICE WORKER + UPDATE PROMPT

   This is what makes "I pushed a change" actually reach phones.
   Without the prompt, a new version sits in the waiting state until
   every window is closed — which on a home-screen app can be days.
   ============================================================ */
/* The callback lives OUTSIDE registerSW, and that is the whole fix.

   registerSW is called twice with no arguments — once from the module's
   own boot (so push works without waiting for the app) and once from
   enablePush. Both hit the `if (swRegistering) return` guard, so the
   FIRST call won the registration and any callback passed later was
   dropped on the floor. The default was a no-op, nothing else ever
   passed one, and therefore `onUpdateReady` was never called, the
   "Update now" prompt did not exist, and the SKIP_WAITING handler in
   sw.js was unreachable code.

   What that cost: a new service worker installed, parked in `waiting`,
   and stayed there until every window of the app was closed. On an
   iPhone home-screen install that means swiping the app out of the
   switcher — which nobody does — so a worker could be days or weeks
   stale. Page code still updated (it is network-first), so the deploy
   LOOKED like it worked while the worker itself, and everything it
   caches, stayed frozen.

   Now the callback is module state: whoever registers one gets it, in
   any order, and a worker already parked in `waiting` from a previous
   visit is reported immediately rather than waiting for an
   `updatefound` that already fired and will not fire again. */
let swUpdateCb = null;
let swReg = null;
const swAnnounce = () => {
  if (!swUpdateCb || !swReg || !swReg.waiting) return;
  if (!navigator.serviceWorker.controller) return;   // first install, not an update
  swUpdateCb(() => swReg.waiting && swReg.waiting.postMessage('SKIP_WAITING'));
};

/* ---------- WHAT THE SETTINGS CARD NEEDS ----------

   Three calls, all of which can fail, none of which may hang or throw.
   The card in index.html never touches navigator.serviceWorker itself:
   every platform call lives here with the rest of the worker plumbing,
   which is also what lets the test stub drive the card through all four
   of its states without a real worker.

   EVERY ONE RESOLVES. Not one of them rejects, and not one of them
   waits indefinitely. swReady's own comment above records what an
   unbounded await cost this app once already: `navigator.serviceWorker
   .ready` never rejects and never times out, and three functions
   awaiting it left the whole app on "Getting your week…" forever on any
   device with no registration. A Settings card is not worth repeating
   that, so the version read is racing a 1.5s timer and the answer on
   timeout is null. */

/* WHICH VERSION IS ACTUALLY SERVING THIS PAGE.

   Asks the controlling worker over a MessageChannel. If there is no
   controller, or it does not answer, the cache name is the fallback:
   sw.js names its cache `poolsheet-${VERSION}` and deletes every other
   one on activate, so the newest remaining key carries the same number.
   Both routes can come back empty — a browser tab on a first visit has
   no worker and no cache — and the card is written to say so rather
   than print a guess. */
async function swVersion() {
  if (!('serviceWorker' in navigator)) return null;
  const ctrl = navigator.serviceWorker.controller;
  if (ctrl) {
    const asked = await new Promise(res => {
      let done = false;
      const finish = v => { if (!done) { done = true; res(v); } };
      const timer = setTimeout(() => finish(null), 1500);
      try {
        const ch = new MessageChannel();
        ch.port1.onmessage = e => {
          clearTimeout(timer);
          finish(e.data && e.data.version ? String(e.data.version) : null);
        };
        ctrl.postMessage({ type: 'VERSION' }, [ch.port2]);
      } catch (_) { clearTimeout(timer); finish(null); }
    });
    if (asked) return asked;
  }
  /* The cache name, which encodes the same number. Sorted so that if an
     old cache somehow survived, the highest version wins rather than
     whichever key the browser happened to list first. */
  try {
    const keys = await caches.keys();
    const mine = keys.filter(k => k.startsWith('poolsheet-')).sort();
    if (mine.length) return mine[mine.length - 1].replace('poolsheet-', '');
  } catch (_) {}
  return null;
}

/* ASK THE SERVER WHETHER THERE IS A NEWER ONE.

   Returns 'waiting' when an update is parked and ready to take over,
   'current' when there is nothing new, and 'unknown' when there is no
   registration to ask. reg.update() hits the network for sw.js, so it
   is bounded too: a phone on a dead hotel wifi should get an honest
   "could not check" rather than a button that spins forever.

   It deliberately does NOT activate anything. Finding an update and
   applying it are two decisions, and the second one belongs to whoever
   tapped the button. */
async function swCheck(ms = 8000) {
  if (!('serviceWorker' in navigator)) return 'unknown';
  const reg = await swReady(ms);
  if (!reg) return 'unknown';
  await Promise.race([
    reg.update().catch(() => null),
    new Promise(r => setTimeout(r, ms)),
  ]);
  /* swAnnounce is what raises the banner at the top of the Picks tab.
     Calling it here means a check started from Settings surfaces the
     update in the place people will see it next, not only on the card
     they are looking at. */
  swAnnounce();
  return reg.waiting ? 'waiting' : 'current';
}

/* APPLY THE ONE THAT IS WAITING, by exactly the same route as the
   banner's own button: tell the waiting worker to take over and let the
   page's controllerchange listener do the reload. Returns false when
   there was nothing to apply, so the card can put itself right instead
   of promising something that did not happen. */
async function swActivate() {
  const reg = swReg || await swReady(4000);
  if (!reg || !reg.waiting) return false;
  reg.waiting.postMessage('SKIP_WAITING');
  return true;
}

function registerSW(onUpdateReady) {
  if (typeof onUpdateReady === 'function') {
    swUpdateCb = onUpdateReady;
    swAnnounce();                    // may already be waiting from last visit
  }
  if (!('serviceWorker' in navigator)) return;
  if (swRegistering) return swRegistering;

  swRegistering = navigator.serviceWorker.register('./sw.js').then(reg => {
    swReg = reg;
    // Check for a new version every time the app is opened or resumed.
    reg.update();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update();
    });

    /* An update downloaded during a PREVIOUS visit is already parked in
       `waiting` before this listener is attached — `updatefound` fired
       long ago and will not fire again. Without this check that update
       sits there unmentioned until every window is closed, which on a
       home-screen app can be days. */
    swAnnounce();

    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      if (!sw) return;
      sw.addEventListener('statechange', () => {
        // A new worker is ready AND an old one is running = real update.
        if (sw.state === 'installed' && navigator.serviceWorker.controller) {
          swAnnounce();
        }
      });
    });
    return reg;
  }).catch(e => {
    // Registration can fail on a bad certificate, a private window, or an
    // unsupported browser. Swallowing it silently used to mean push was
    // dead with nothing anywhere to say so.
    console.warn('service worker registration failed', e);
    return null;
  });
  return swRegistering;
}

/* The registration, or null, but NEVER a promise that hangs.

   `navigator.serviceWorker.ready` is specified to wait indefinitely for an
   active worker and never to reject. Three functions here await it, and
   `watchAuth` awaits one of those BEFORE calling back — so on any device
   with no registration, the sign-in callback never fired and the app sat
   on "Getting your week…" forever, with no error and no retry button.
   That is not a hypothetical: nothing in this app ever called
   registerSW(), so no service worker was ever registered, which is also
   why no push notification has ever been displayed — a push is only shown
   if a registered worker handles it.

   Registration now happens at module load (below), and every consumer
   goes through this, which resolves to null rather than hanging. */
async function swReady(ms = 8000) {
  if (!('serviceWorker' in navigator)) return null;
  registerSW();                                   // idempotent
  return Promise.race([
    navigator.serviceWorker.ready.catch(() => null),
    new Promise(r => setTimeout(() => r(null), ms))
  ]);
}

window.PS = {
  SEASON, auth, db, swReady,
  signIn, signOut: () => signOut(auth), watchAuth,
  joinPool, getPool, getMembers, watchMembers, setRivals, setMyName,
  leagueMe, leagueCommissioners, leagueMakeCommissioner, leagueRemoveCommissioner,
  leaguePlayers, leagueHandOver, leagueRaces, leagueNewCode, leaguePhoto, leagueGlass, leagueRemove, leagueRestore, leagueRemoved, leagueNotice, leagueProgress, leagueCreate, leagueOpen, leaguePublic, leagueMine, leagueJoinCode, leagueNudge, leagueNudgeTest, leagueReport, leagueLeave, leagueDeleteCode, leagueDeleteAccount, leagueNote, leagueHealth,
  getWeek, watchWeek,
  savePicks, myPicks, watchRevealed, leagueWeekMine, copyPlan, copyPicksTo,
  getStandings, getScoringMode, setScoringMode,
  getBoard, watchBoard, getShard, upsertRoster,
  ensureCurrentPool, refreshPushToken, alertsHealthy,
  signInWithToken, getAllWeeks, getRevealed, getTiebreaks, saveTiebreak, getArchive,
  enablePush, registerSW, swVersion, swCheck, swActivate,
  /* EXPORTED SO THE APP CAN WAIT LONG ENOUGH.

     index.html re-opens the reveal listener just past each kickoff so its
     `revealAt <=` bound is fresh again. It waited kickoff + 5 seconds,
     which cannot work: every reveal query asks for
     `revealAt <= now - CLOCK_SKEW_MS`, so at kickoff+5s the bound is
     still 115 seconds SHORT of the kickoff it just passed, the pick does
     not match, and the Grid stays sealed. The re-subscribe then scheduled
     itself for the NEXT kickoff — days away for a Thursday opener — so
     the first reveal of the week never arrived on its own at all.

     Anything that waits for a reveal has to know this number. Writing it
     as a literal over there is exactly how the two drift apart. */
  CLOCK_SKEW_MS,
  /* A GETTER, NOT A NUMBER. index.html schedules its re-subscribe off
     this and records the bound its listener was opened with, so a plain
     property copied at module load would keep saying 5000 after a denial
     widened the real margin to 120000 — and the app would unseal cells
     115 seconds before their picks could possibly arrive, which is the
     exact bug this whole change exists to remove. */
  get REVEAL_SKEW_MS() { return revealSkewMs; },
  recordUsage,
  get user() { return user; },
  get poolId() { return poolId; },
  /* true: this sign-in created the membership (first log in). false: they
     were already in. null: no join has answered yet on this load. */
  get joinWasNew() { return joinWasNew; },
  get lastJoin() { return lastJoin; },
  /* v1.78.0 sign-in without a code: the desk's list of leagues decides.
     An account that already plays somewhere is a returning one (false);
     one with none is new (true), and picks how it wants to play. */
  set joinWasNew(v) { joinWasNew = v === true ? true : v === false ? false : null; }
};
