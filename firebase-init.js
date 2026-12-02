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
  getDocs, onSnapshot, serverTimestamp, Timestamp, writeBatch, updateDoc, arrayUnion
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
      try { localStorage.removeItem('ps_pool'); } catch {}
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
  const snap = await getDoc(ref);
  const name = myName();
  if (!snap.exists()) {
    const rec = { name, photo: user.photoURL || null, joinedAt: serverTimestamp() };
    // Required by the rule when CREATING a membership; omitted on rename.
    if (code) rec.code = String(code).trim().toUpperCase();
    await setDoc(ref, rec);
  } else if (name !== 'Player' && snap.data().name !== name) {
    // Heal the "Player" rows already written by the bug above, and pick up
    // a rename, without touching joinedAt.
    await setDoc(ref, { name }, { merge: true });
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
async function joinPool(code) {
  const clean = code.trim().toUpperCase();
  const look = await getDoc(doc(db, 'joinCodes', clean));
  if (!look.exists()) throw new Error('That code does not match a pool.');

  poolId = look.data().poolId;
  if (!poolId) throw new Error('That code does not match a pool.');
  localStorage.setItem('ps_pool', poolId);

  // The code is carried on the membership document: the rule requires it
  // to create one, which is what makes a code mean something.
  await ensureMember(clean);
  return await getPool();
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
  await setDoc(doc(db, 'pools', poolId, 'members', user.uid), { rivals: clean }, { merge: true });
  return clean;
}

async function getMembers() {
  const res = await getDocs(collection(db, 'pools', poolId, 'members'));
  return res.docs.map(d => ({ uid: d.id, ...d.data() }));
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
  return onSnapshot(collection(db, 'pools', poolId, 'members'),
    snap => cb(snap.docs.map(d => ({ uid: d.id, ...d.data() }))),
    err => console.warn('watchMembers', err));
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
  return { id: poolId, ...snap.data() };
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

/* Live score updates while games are running. Returns an unsubscribe fn.
   `wk` is handed back to the callback so a listener left over from another
   week cannot write its games into the week now on screen. */
function watchWeek(wk, cb) {
  const q = query(collection(db, 'seasons', SEASON, 'games'), where('wk', '==', wk));
  return onSnapshot(q, snap => {
    cb(snap.docs.map(toGame).filter(Boolean).sort((a, b) => a.kick - b.kick), wk);
  }, err => console.warn('watchWeek', err));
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
}

/* My own picks for a week. */
async function myPicks(wk) {
  const q = query(
    collection(db, 'pools', poolId, 'picks'),
    where('uid', '==', user.uid), where('wk', '==', wk));
  const res = await getDocs(q);
  const out = {};
  res.docs.forEach(d => {
    const v = d.data();
    if (v.winner == null) return;      // tombstone: a pick that was cleared
    out[v.gameId] = { winner: v.winner, weight: v.weight };
  });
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
function watchRevealed(wk, cb) {
  /* THE UNSUBSCRIBE HAS TO SURVIVE A RETRY. The caller keeps the function
     this returns and calls it on every week switch, so it cannot be the
     first listener's own unsubscribe: after a widen-and-retry that one
     closes a listener that is already closed and leaves the second one
     running forever, and a week switch then renders two weeks at once.
     One handle, repointed. */
  let stop = null;
  let live = true;

  let names = {};
  getMembers()
    .then(ms => { names = Object.fromEntries(ms.map(m => [m.uid, m.name])); })
    .catch(() => {});

  const subscribe = () => {
    const q = query(
      collection(db, 'pools', poolId, 'picks'),
      where('wk', '==', wk),
      where('revealAt', '<=', Timestamp.fromMillis(revealBoundNow())));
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
      const rows = snap.docs
        .map(d => d.data())
        .filter(v => v.winner != null)     // skip cleared picks (tombstones)
        .map(v => ({ ...v, name: names[v.uid] || 'Player' }));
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
  subscribe();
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
  const ref = doc(db, 'pools', poolId, 'usage', String(row.id));
  const data = {
    mode: String(row.mode || 'browser'),
    started: Timestamp.fromMillis(Number(row.started) || Date.now()),
    updated: serverTimestamp(),
    visibleMs: Math.max(0, Math.round(Number(row.visibleMs) || 0)),
    /* Rounded and floored here rather than trusted from the caller: the
       rule checks types, and a NaN from a clock that jumped backwards
       would fail the whole write and lose the session. */
    tabs: Object.fromEntries(Object.entries(row.tabs || {})
      .map(([k, v]) => [String(k), Math.max(0, Math.round(Number(v) || 0))])),
    /* v1.44.10 taps on the boxes at the foot of Picks. Only the four names
       the rule accepts, each a whole number from 0 to 10000, so a bad value
       can never fail the write and lose the session's timings with it. */
    taps: Object.fromEntries(['pts', 'stand', 'games', 'finish']
      .map(k => [k, Math.min(10000, Math.max(0, Math.round(Number((row.taps || {})[k]) || 0)))])),
    wk: Number(row.wk) || 0
  };
  /* DEPLOY-ORDER SAFETY (v1.44.10). If this app reaches a phone before the
     rule that accepts `taps` is deployed, the old rule refuses the whole
     row. Send it again without taps, so the session's timings are never
     lost to the order two deploys happened in. */
  try { await setDoc(ref, data); }
  catch (e) {
    if (!(e && e.code === 'permission-denied' && 'taps' in data)) throw e;
    delete data.taps;
    await setDoc(ref, data);
  }
}

/* Sign in with a token minted by the auth Worker. */
async function signInWithToken(token) {
  const cred = await signInWithCustomToken(auth, token);
  user = cred.user;
  return user;
}

/* The whole season in one read, so the week strip and the countdown to
   the next kickoff work without a query per week. */
async function getAllWeeks() {
  const res = await getDocs(collection(db, 'seasons', SEASON, 'games'));
  const byWeek = {};
  res.docs.forEach(d => {
    const g = { id: d.id, ...d.data() };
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
async function getRevealed(wk, _retried) {
  const q = query(collection(db, 'pools', poolId, 'picks'),
    where('wk', '==', wk),
    // See CLOCK_SKEW_MS: a fast device clock asking for not-yet-revealed
    // picks gets the entire query denied, not just those rows. The margin
    // starts small and widens on exactly that denial; see FAST_SKEW_MS.
    where('revealAt', '<=', Timestamp.fromMillis(revealBoundNow())));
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
  if (res === null) return getRevealed(wk, true);
  const members = await getMembers().catch(() => []);
  const name = Object.fromEntries(members.map(m => [m.uid, m.name]));
  return res.docs
    .map(d => d.data())
    .filter(v => v.winner != null)       // skip cleared picks (tombstones)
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
  const q = query(collection(db, 'pools', poolId, 'tiebreaks'),
    where('wk', '==', wk),
    where('revealAt', '<=', Timestamp.fromMillis(revealBoundNow())));

  const [res, members, own] = await Promise.all([
    /* LOUD, then degraded. This used to reject the whole function and
       reach the user as silence. A missing index is a deploy step nobody
       has done, not a transient — it will never fix itself, and the only
       trace was a console line in a browser nobody opens. */
    getDocs(q).catch(e => {
      const code = (e && e.code) || '';
      if (/failed-precondition/i.test(code))
        console.error('TIEBREAKS: composite index missing. Deploy it with '
          + '`firebase deploy --only firestore:indexes`. Firestore says:', e.message);
      else console.warn('tiebreak list unavailable', code || e);
      return null;
    }),
    getMembers().catch(() => []),
    /* When you have NOT entered a guess this document does not exist, and
       the read rule dereferences `resource.data.uid` on a null resource,
       which rules treat as an evaluation error and refuse. That is a
       normal state, not a fault. */
    getDoc(doc(db, 'pools', poolId, 'tiebreaks', `${user.uid}_${wk}`))
      .catch(() => null),
  ]);

  const name = Object.fromEntries(members.map(m => [m.uid, m.name]));
  const rows = (res ? res.docs : []).map(d => {
    const v = d.data();
    return { ...v, name: name[v.uid] || 'Player', mine: v.uid === user?.uid };
  });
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

/* The archive doc, if one is readable. The security rule decides:
   state 'off' denies the read, so this returns null and the tab is gone. */
async function getArchive() {
  try {
    /* Filter on the field the rule keys off, rather than listing the whole
       collection. A list is refused unless the rule permits EVERY document
       it could return, so as soon as a second archive existed in state
       'off' the unfiltered list was denied — and the archive tab vanished
       for everyone, including the archive that was still public. */
    const pub = await getDocs(query(collection(db, 'pools', poolId, 'archive'),
                                    where('state', '==', 'public')));
    if (!pub.empty) return { id: pub.docs[0].id, ...pub.docs[0].data() };

    // Owner-visible archives, if this person is the owner.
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

  const entry = { name: myName(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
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
    await setDoc(ref, { [user.uid]: entry }, { merge: true });
  }
}

/* ============================================================
   STANDINGS + SCORING MODE
   ============================================================ */
async function getStandings() {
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
  const pool = await getPool();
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
  joinPool, getPool, getMembers, watchMembers, setRivals,
  getWeek, watchWeek,
  savePicks, myPicks, watchRevealed,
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
  get poolId() { return poolId; }
};
