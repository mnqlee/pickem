# Tests

2135 checks. Nothing here touches Firebase, Resend, KV or the live site.

That number is the twenty-three suite totals below added up, from a full
run on 2026-10-26 for v1.44.1. If you change a suite, re-run everything and
re-add — a count carried forward from memory drifts, and quoting a stale
one is the same class of mistake as a green run that graded a stale file.

    npm i -D playwright && npx playwright install chromium   # once
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out test_key.pem
    cp ../../worker/auth.js /tmp/auth.mjs      # NOTE: /tmp — see below
    cp ../../worker/league.js /tmp/league.js   # auth.js imports it (v1.47.0)
    cp ../../worker/push.js /tmp/push.js
    cp ../../worker/codes.js /tmp/codes.js     # v1.52.0: the one-time code box

    node league.test.mjs         # 156 the league desk: owner, commissioners,
                                 #     create and join through the server. Copies
                                 #     the Worker to a fresh temp folder itself,
                                 #     so it needs neither line above. 29 of the
                                 #     114 are on-purpose breaks of league.js
    # the security rules need the Firestore emulator: docs/RULES-TESTS.md (201)
    node desk.calls.test.mjs     #  53 v1.48.0: the PS.league* calls in the
                                 #     real firebase-init.js, against a recording
                                 #     desk, plus 18 on-purpose breaks
    node league.ui.test.mjs      # 155 v1.48.0: the Owner section, "Who takes
                                 #     over?" and "Start a league" at 390px.
                                 #     Starts its own app-serve on port 8097.
                                 #     37 of the 155 are on-purpose breaks of
                                 #     index.html (about 35 minutes; NOMUT=1
                                 #     skips them, ONLY=U7,U8 runs just those)
    node shots-league.mjs        #     pictures of those screens, docs/mockups/built-*.png
                                 #     (needs PORT=8096 node app-serve.mjs &)

    node picks-audit.mjs         #  59 every design choice, still in the build
    node auth.core.test.mjs      #  27 sign-in Worker, happy path and edges
    node auth.stress.test.mjs    #  50 sign-in Worker, adversarial
    node auth.codes.test.mjs     #  56 v1.52.0 one-time codes: each of Lee's
                                 #     rules end to end (once, 10 min, 5 wrong,
                                 #     replace, races, storage down, zeros)
    node codes-breaks.mjs        #  19 on-purpose breaks of codes.js and
                                 #     auth.js; every one must turn a suite red
    node nudge.test.mjs          #  42 reminder scheduling
    node reminder-copy.test.mjs  #  50 the words in every reminder
    node reminder-send.test.mjs  #  31 which reminders get sent, and to whom
                                 #     (v1.53.0: the who-has-picked document
                                 #     only ever SKIPS; real picks decide a send)
    node pools.ui.test.mjs       #  49 v1.78.0 the first open (public pool, start a
                                 #     league, a code), You're in, the small league
                                 #     banner, sign-in with no link code, a seat
                                 #     given back (own server on 8178)
    node newcode.ui.test.mjs     #  19 v1.81.0 a new join code: the row for whoever
                                 #     runs the league, the check first, the new code
                                 #     everywhere at once (own server on 8182; 8 breaks)
    node remove.ui.test.mjs      #  33 v1.85.0 remove a player, with undo: the row
                                 #     for whoever runs it, never yourself, the
                                 #     check first, Undo for 30 days, Let back in
                                 #     after (or when Undo cannot work), a slow or
                                 #     refused desk, 320px (own server on 8202; 14 breaks)
    node notice.ui.test.mjs      #  38 v1.85.0 the commissioner's note to the league:
                                 #     write, post, change, take down (never by just
                                 #     closing, never by Return), the banner for 7
                                 #     days or until closed, a new note shows again,
                                 #     drawn as text (own server on 8203; 16 breaks)
    node photos.ui.test.mjs      #  63 v1.82.0 pictures: a photo from the camera
                                 #     roll made 96px on the phone, or one of 15
                                 #     glass avatars; the player pass, at 320px
                                 #     too; a slow or half save; public pools
                                 #     show avatars, never photos. v1.83.0 each
                                 #     player's red or black glass, a color change
                                 #     sent alone, the helmet with your initials.
                                 #     v1.83.1 the picture buttons line up, THIS
                                 #     WEEK in full, ticket words lean with it.
                                 #     v1.84.0/v1.85.0 Done saves (and waits for a
                                 #     photo still being made ready).
                                 #     Uses photo-sample.jpg (own server on 8183;
                                 #     37 breaks)
    node tickets.ui.test.mjs     #  30 v1.80.0 the tickets: "You're in" at the end of
                                 #     the first screens and Enter league tearing the
                                 #     stub, the League-tab join ticket, the invite
                                 #     ticket on walkthrough 1, the commissioner pass
                                 #     before and after the season, seats, and kickoff
                                 #     in the phone's own clock (own server on 8181;
                                 #     13 breaks)
    node races.ui.test.mjs       #  90 v1.77.0 races in the Season tab, the Week 1/10
                                 #     tip, the half-season switch, Sitting out, the
                                 #     Grid fold, Your rivals, the Standings gutter
                                 #     (own server on 8177; 35 breaks, ~1 hour)
    node leaguetab.ui.test.mjs   #  31 v1.55.0 the League tab: sub tabs
                                 #     (League, Profile, Help, Owner), the
                                 #     league strip, Leagues you run, plus 14
                                 #     on-purpose breaks. Port 8095
    node health.ui.test.mjs      #  11 v1.57.0 the owner-only "Scoring needs a
                                 #     a look" bar, plus 3 breaks. Port 8082
    node who.ui.test.mjs         #  21 v1.58.0 a player's "Invite a friend"
                                 #     and "See who's playing" sheet, plus
                                 #     15 breaks. Port 8083
    node copy.data.test.mjs      #  53 v1.75.1 copy my picks to another league,
                                 #     the REAL data layer on the fake Firestore:
                                 #     fill and replace, never two picks on one
                                 #     rank (swaps, refused writes), kicked-off
                                 #     games untouched, server-only reads,
                                 #     a 15 s write limit, plus 15 breaks
    node copy.ui.test.mjs        #  66 v1.75.1 the end-of-Picks message (only in
                                 #     2+ leagues) and the copy sheet, plus 13
                                 #     breaks. Port 8196
    node reads.cut.test.mjs      #  48 v1.76.0 item 22, reads per open under 10:
                                 #     the real app on the counting fake Firestore,
                                 #     every screen compared with v1.75.1 (OLD=folder
                                 #     holding its index.html and firebase-init.js),
                                 #     scores from one document and every fallback,
                                 #     tiebreakers and `held`, archive, my picks
                                 #     a week, plus 14 breaks (about 25 minutes;
                                 #     SECS=1,2 runs sections, ONLY=B3 breaks)
    node livedoc.worker.test.mjs #  27 v1.76.0 worker/live.js writes the week's
                                 #     scores document and heals it, plus 10 breaks
    python3 test_idle_public.py  #  18 v1.78.0 public pools give back seats after
                                 #     3 weeks with no picks
    python3 test_picked_count.py #  10 v1.77.0 score_week's per-week picked count
    python3 test_live_doc.py     #  31 v1.76.0 score_week's sync_live and the
                                 #     archive field, plus 10 breaks
    node gbar.ui.test.mjs        #  85 v1.75.0 the glass tab bar: taps, code and
                                 #     keyboard switching, drag and the magnet,
                                 #     speed (a tap moves it in 0.13 s or less),
                                 #     the lens lining up with the real icons,
                                 #     the Picks icon rows and "You're set",
                                 #     plus 11 breaks. Port 8192
    node mine.ui.test.mjs        #  34 v1.59.0 "Your leagues" with Switch, and
                                 #     "Join another league" (joins without
                                 #     switching, then Stay here or Switch),
                                 #     plus 17 breaks. Port 8084
    node ownerfast.ui.test.mjs   #  10 v1.61.0 the Owner tab is there the
                                 #     moment League opens (asked at boot,
                                 #     plain players remembered and skipped),
                                 #     plus 4 breaks. Port 8086
    node profile.ui.test.mjs     #  38 v1.64.0 the slim Profile: the player
                                 #     card (figures match Standings), the
                                 #     sheets and their stacking, Edit
                                 #     profile and the word filter, focus
                                 #     and tab changes, plus 20 breaks.
                                 #     Port 8085
    node words.sync.test.mjs     #   6 v1.64.0 the rename word filter in
                                 #     firebase-init.js matches the desk's
    node legal.ui.test.mjs       #  17 v1.70.0 Privacy and terms: the Account
                                 #     group, the sheet, privacy.html saying the
                                 #     same words (legal.js), the sign-in link,
                                 #     plus 9 breaks. Port 8081
    node report.ui.test.mjs      #  15 v1.71.0 Report a problem or a name on
                                 #     the phone, plus 8 breaks. Port 8087 (the
                                 #     desk's half is league.test, report:)
    node gone.ui.test.mjs        #  37 v1.72.0 Leave a league, Delete my
                                 #     account, and the asterisk: former
                                 #     players keep past weeks ("* No longer in
                                 #     this league"), never offered as a pick,
                                 #     the Wrap counts, plus 22 breaks. Port 8089
                                 #     (the desk's half is league.test,
                                 #     leave/delete:)
    python3 former_sim.py --mut  #   7 v1.72.0 the real scorer still scores
                                 #     players who left (same winner as the
                                 #     phone), no push to them, plus 4 breaks
    node names.perleague.test.mjs # 12 v1.69.0 a name per league: opening a
                                 #     league keeps its own name, the roster
                                 #     follows it, Edit profile renames one
                                 #     league only, plus 6 breaks
    node nudge.ui.test.mjs       #  37 v1.56.0 Nudge on screen: the button,
                                 #     the check before sending, "Nudged at",
                                 #     the once-a-day hold, and a player's
                                 #     "Commissioner note:" bar, plus 16
                                 #     on-purpose breaks. Port 8084
    node switch.ui.test.mjs      #  21 v1.55.1 switching leagues, watched
                                 #     frame by frame: strip, landing tab,
                                 #     ticket drawn whole, kept copies per
                                 #     league and per person, plus 16
                                 #     on-purpose breaks. Port 8088
    node ticket.ui.test.mjs      #  47 v1.54.0 the Commissioner ticket in
                                 #     Settings, plus 21 on-purpose breaks of
                                 #     index.html (NOMUT=1 skips them). Starts
                                 #     its own app-serve on port 8096
    node progress-breaks.mjs     #  13 v1.53.0 on-purpose breaks of the
                                 #     who-has-picked code in firebase-init.js
                                 #     and live.js (about 5 minutes)
    node live-auth.test.mjs      #  20 the live Worker's auth
    node reveal.test.mjs         #  19 the reveal margin: fast by default,
                                 #     widening only when Firestore refuses

    node serve.mjs &
    node signin.ui.test.mjs      #  68 sign-in screens in a real browser
                                 #     (v1.61.0 section 16: slim screen fits
                                 #     390x664, intro screens once per phone,
                                 #     slow join / slow load never strand
                                 #     the player; needs serve.mjs on 8099)
    node invite.ui.test.mjs      #   5 bare-domain invite links

    node app-serve.mjs &
    node polish.ui.test.mjs      #  41 layout, states, degradation, edges
    node season.ui.test.mjs      #  21 full 18-week season, 25-40 players
    node scale.ui.test.mjs       #  21 50 players, all 18 weeks, 390 and 320px
    node regress.ui.test.mjs     # 678 bugs that shipped, so they cannot return
    node week5.ui.test.mjs       # 173 v1.43.0 (v1.75.0: the boxes and their
                                 #     sheets are retired with the bar; the
                                 #     Standings oracle now opens from the tab
                                 #     bar): an oracle for every number the
                                 #     week-so-far bar, its sheets, Standings,
                                 #     the week strip and the records print,
                                 #     plus the layout Lee chose from mockups
    node stress.ui.test.mjs      # 115 a full pool leaned on: see below
    node v44.ui.test.mjs         # 134 v1.44.0: red zone, 15s pulls, game tiles,
                                 #     tabs at the top, Rivals, the Weekly Wrap,
                                 #     every number against an oracle. ONLY=3,5
                                 #     runs just those sections
    node sw.push.test.mjs        #  38 service worker push, caching, updates and the message handler
    node shots.mjs all           #     screenshots to /tmp/shots
    node shot-final-card.mjs     #     the shipped final card, to docs/mockups
    node shot-white-ink.mjs      #     the white-ink slate, two weeks, 390px
    node shot-zoom-lit.mjs       #     one lit card at 4x, ring, fade and bar

    #     the four possession sheets. They predate the football, so they
    #     need a pre-v1.39.0 base and refuse to run without one:
    MOCK_BASE=/path/to/v1.38.3/index.html node mock-possession4.mjs

    python season_sim.py         # 128 the REAL scorer, 50 players, 18 weeks
    python test_result_copy.py   #  30 what a player reads on Tuesday morning
    python test_status_env.py    #  32 the four variables the week closer reads
    python test_loop_window.py   #  49 the Live-scores window's own shell logic
    python test_usage_report.py  #  33 the usage aggregate, and that it
                                 #     cannot report anything per person

    node mutate-dryrun.mjs       #     do all 136 mutations still apply?
    node mutate.mjs              #     136 mutations, 124 batches, ~6.5 hours
                                 #     (batches 110-138 run v44 sections only)
                                 #     (batches 72-88, 90 and 91 run week5, 81s each)

The three `shot-*.mjs` scripts grade nothing. They write the sheets in
`docs/mockups/` that ship in the release zip, out of the REAL app
through `app-serve`, which is the only thing that can confirm a
hand-built mockup was actually built. They exist as scripts because the
first versions of `shipped-white-w*.png` and the Carolina zoom were
captured by hand: when the badge's colour bar came back in v1.38.3 every
one of them was silently a picture of the wrong build, and nothing could
re-make them. A sheet that ships is a build artefact, so it gets a
script.

`season_sim.py` needs no Firebase and no credentials: `fakestore.py` is an
in-memory stand-in for the Firestore client, so `score_week.py` runs
unmodified against a seeded season. It is the only thing that tests the
code deciding who actually wins — the browser suite never runs the scorer,
it renders standings the scorer already wrote.

`test_loop_window.py` extracts the `run:` block out of
`.github/workflows/scores-loop.yml` and executes it with bash, against a
stubbed `python` and a no-op `sleep`. So the week closer and the early
exit are graded as the shell actually runs them, and a 350-minute window
finishes in milliseconds — which also means the loop can only ever end
by one of its own exit conditions, which is the point. It needs
`pyyaml`; nothing else, and no network.

`stress.ui.test.mjs` is the release stress suite: a full pool on a full
slate at four widths, rapid week switching, ESPN down three ways, a
score storm with a cross-screen agreement check, a long session measured
for node and heap growth, an offline boot, and the Thursday-night and
Monday-night paths walked at 320px and 390px. What fails there is never
slowness alone — a timing budget that passes here and fails on a loaded
box teaches nothing. See its header for the full rationale, and
`docs/STRESS-TEST-PLAN.md` for what it covers and what it cannot.

**`mutate-dryrun.mjs` before `mutate.mjs`, always.** A mutation whose
`find` string has drifted is reported as "matched 0 times" and is
silently NOT APPLIED — the batch then runs against unmutated code, every
expected assertion stays green, and the harness reports that the tests
failed to catch their bug. That is the right complaint for the wrong
reason, and it costs a full suite run per batch to discover. The dry run
checks all 68 in a second.

**A "did not catch" report is usually the expectation list, not the
app.** Three kinds of mistake produced every such report in v1.34.0 and
v1.35.0, and none of them was a bug in `index.html`:

- *The named assertion cannot reach the mutation.* Batch 32 gives a LIVE
  card the result bar and named `it says the game is in progress, not
  final` — which reads the lock band, and the band is untouched by that
  mutation. An assertion that structurally cannot see the bug will never
  catch it, however true it is.
- *The selector is derived from the string under test.* Batch 30 deletes
  the word `Unstaked`; the case built its list with
  `/Unstaked/.test(left)`, so the list emptied, every `.every()` passed
  on nothing, and only the population check went red. Select the subject
  by something the mutation does not touch — position, count, a class —
  and assert the count, so drift fails loudly instead of quietly.
- *There is no fixture for the state at all.* Every fixture staked every
  pick, so batch 30 had nothing to mutate until `P.unstaked` existed.
  The correct response is a fixture, not a shorter expectation list.

Read the "also red, not listed as expected" block every time. When the
assertions that went red are not the ones named, the named ones are
wrong — fix the list *and* record why in a comment beside the batch, or
the same wrong list comes back next release.

**The auth tests import `/tmp/auth.mjs`, not `./auth.mjs`.** Copying to the
local directory leaves a stale `/tmp` copy in place, and the suite then
grades a previous version of the Worker while reporting a clean pass — it
happened, and it hid four real failures behind a green run. Copy to `/tmp`,
and re-copy after every edit to `worker/auth.js`.

`app-serve.mjs` returns data in the exact shape Firestore holds it, per
`import_schedule.py` and `score_week.py`, so the app's own mapping and
scoring layers are exercised rather than bypassed.

## What these exist to catch

Every bug below shipped. None would surface by clicking around.

**Membership and pool membership are two different records.**
`setup_season.py` wrote `pools/{id}` with an `ownerUid` but no
`members/{uid}`, and `firestore.rules` gates the roster, standings, picks
and tiebreaks on `isMember()`. So the pool OWNER could read the pool
document and nothing else — and because a pool *was* found, the app never
offered the join screen that would have fixed it. A locked door with the
key on the far side. Fixed in three places: the script now writes the
member doc, `ensureJoined()` self-heals an existing half-joined pool, and
the error screen offers "Start over".

**Sign-in.** Two independent causes of "I typed the code straight away and
it said expired": the PIN was stored in KV and read back on verify (KV is
eventually consistent, and a successful sign-in deleted the key), and the
code auto-submits on the sixth digit *and* the button is tappable, with no
in-flight guard.

**Standings were wrong all season.** `renderBoard` summed points out of
`BOT`, but `loadWeek` wipes `BOT` and refills it for one week. Every
completed week scored zero. The authoritative figures were already in
`standings/{uid}.weeks`. See `weekSum()`.

**Real data vs demo keys.** The render layer was written against the
demo's short keys (`a`/`h`/`sp`/`net`). The Firestore mapping covered the
first three and missed `network`, so `g.net` printed "undefined" on every
card. `mapGames()` is the single place that mapping happens now.

**One unknown team abbreviation blanked the whole app.** `T[code]`
destructured undefined and threw; all rendering is one synchronous chain.
Lookups go through `TEAM()` now.

**Boot was all-or-nothing.** Eight reads ran in series with a blank screen,
nothing caught a failure, and one failing read killed everything. Now only
the schedule is essential — every other read degrades to an empty value
via `optional()`, and `watchAuth` re-entry is guarded so a token refresh
can no longer yank the onboarding out from under someone mid-sign-in.

Add a case here before changing any of this again.

**Clearing one pick wiped a whole week's confidence points.** The scorer
demanded an exact 1..k run of ranks and scored anyone else straight-up.
Un-picking a game leaves the rank it held unused, so an ordinary tap
produced `{1..6, 8..16}` — a hole, not a duplicate — and cost that player
every ranked point for the week, with no message and nothing on the sheet
to show it. The out-of-range half of that check was wrong too, and for a
worse reason: a game postponed OUT of a week leaves the players who
ranked it holding a 16 on a 15-game slate, through no act of their own —
and that also cost them the week. `pay()` is now clamped at both ends, so
the only shape that can beat an honest sheet is a repeated rank, and that
is the only thing penalised. `season_sim.py` covers all of it.

**A correct pick could score minus one.** `pay()` is `n + 1 - rank`, and a
rank can outlive the slate it was made against: rank sixteen games, have
one postponed into another week, and rank 16 on the resulting 14-game week
paid −1. Floored at zero in all three implementations — the app, the
scorer, and the snapshot builder — which now have to stay in step.

**The Grid's sticky header stuck to nothing.** `thead th{position:sticky}`
binds to the nearest scrollport, which was a box with `overflow-x:auto`
and no height — so the page scrolled, the box left with it, and the header
was gone by row 12. Reading the CSS never showed this; scrolling a 50-row
pool does. `scale.ui.test.mjs` scrolls and asserts the header is still on
screen.

**The atomic rate limiter rebuilt the lockout it was added to prevent.**
`verifyCode` checks the code before the KV counters precisely so a correct
PIN always beats a lockout aimed at someone's address. The new
`PINS_LIMITER` check went in ABOVE that comparison, keyed on the email —
so eight wrong guesses a minute would answer the real owner 429 while they
typed the right code, the same DoS as before and cheaper to run. The
address key now lives in the wrong-guess branch — and so does the IP key,
because an IP is not a person either: four players on one living-room
WiFi, or anyone behind carrier NAT, share it, and the fifth to sign in on
game day was refused while holding the right code. Section K covers the
bindings themselves, which nothing tested before: every other test runs
with no binding at all, so an inverted check would have passed the suite
green.

**The service worker cached `/api/session` forever.** It is a GET whose
path ends in neither `.html` nor `.js` nor a slash, so it fell through to
the cache-first branch — and its body is a Firebase custom token that
expires in an hour. Signing out did not sign you out (the reload re-read
the cached token and signed the same person back in; on a shared iPad,
the next person was signed in as the previous player); every returning
player was sent back to the PIN screen weekly, forever, because the
stale token was rejected and never re-fetched; and a 401 cached on the
first-ever visit killed session restore from day one. Bumping VERSION did
not help, because nothing ever activated a waiting worker — the update
prompt was passed to a function that dropped it, so `SKIP_WAITING` was
unreachable code. Both fixed; `sw.push.test.mjs` asserts `/api/*` is
never intercepted.

**Every weekly result notification was rejected by Google.** `link` must
be an absolute HTTPS URL; `score_week.py` and `remind.py` both passed
`"/index.html"`, so FCM answered 400 INVALID_ARGUMENT and the failure
went to a log line in a green workflow run. `worker/live.js` had already
found and fixed exactly this; the two Python senders were never updated.

**A postponed game was scored as a 0-0 final.** ESPN reports it as state
`post` with no score. `live.js` guards that and refuses to write;
`score_week.py` did not, runs later, and overwrote the refusal — which
silently made the week "complete", handed out weekly awards on it, and
took the confidence stake off everyone who had picked that game.

**Weekly badges could never be revoked.** `award()` only ever added, so
re-scoring a week after a corrected result left the old winner holding a
1ST seal beside the new one — the Standings tab and the Week-by-week row
disagreeing on the same screen.

**A stranger could lock you out of your own account.** The 45-second
"we already sent you one" cooldown was keyed on the delivery mailbox
while the PIN is derived from the identity, and outside Gmail those
differ. Requesting a code for `you+x@yahoo.com` set the cooldown on
`you@yahoo.com`, so your own request was answered "already sent" with no
email — while the code in your inbox belonged to a different identity and
could never verify.

**"Show me the walkthrough again" landed one tap from the end.**
`replayOnboarding()` searched for the single screen flagged `howto` — the
"Six rules" recap, which is also the LAST screen before "Let's play" —
so Settings' "Show me the walkthrough again," for someone already
signed in, skipped the install prompt and the alerts screen entirely
and opened on the final page. The function's own comment always said
the intent was to skip only the two sign-in screens, not the rest of
the tour; it now looks for the first screen that isn't one of those two,
which is what actually honours that comment.

**Every alert switch in Settings had the browser's own button drawn
underneath the app's.** They were changed from bare `<div>`s to real
`<button role="switch">` elements for keyboard and screen-reader access,
but nothing reset a `<button>`'s own border, background and padding —
only `border-top` was ever set, so the platform's native button chrome
showed through on the other three sides of every row, which is what
made the list read as offset and uneven rather than flat rows in one
list. Toggling one off made it worse: the off-state track was 16%-white
on a dark card with no border of its own, legible only by contrast with
a same-row native button box that no longer exists once the reset is
applied — so the fix pairs a full button reset with a border on the
switch track itself, on or off.

**A picks write in the first second of a fresh sign-in could be told
"check your connection" for a connection that was never the problem.**
A brand-new custom-token sign-in hands the browser a Firestore
connection that is still finishing its own handshake, and a write that
lands in that window can be rejected for reasons that have nothing to
do with the pick, the network, or the game being locked — which is
exactly what "your picks didn't save" right after signing in, that then
silently stopped happening a few minutes later with no code change,
actually was. `commitPicks()` now retries once, silently, about 1.2s
later before saying anything is wrong; a genuinely locked game is never
retried, since it will only ever fail the same way twice.

**A newly-registered player was invisible to everyone already in the
app.** `PLAYERS` was populated once, from a single `getMembers()` read
inside `loadSeason()` at boot — so anyone already using the app, on any
device, kept the roster exactly as it stood at their own page load.
Someone who signed up after that never appeared in Standings or the
Grid for anybody else until they manually reloaded; their own device
was fine, since their own `boot()` ran after they had joined, which is
what made this easy to miss testing alone. `watchMembers()` is a live
listener now, subscribed once at boot, guarded on its own so a missing
or failing roster listener degrades the roster refresh rather than
failing the whole boot.

**Every player was shown an invented season for the first seconds of
every launch, and it was reported twice as a caching bug.** index.html
builds a mock season at module scope — `slateFor()` shuffles matchups,
`SLATES` hard-codes weeks 1-4, and `W1OFF` places kickoffs at minute
offsets from `Date.now()`. That loop ran unconditionally, `DEMO` or not.
The first EIGHT week-1 offsets are negative, and `isLive()` is nothing
but `Date.now() >= g.kick`, so half of week 1 was "IN PROGRESS · LOCKED"
the instant the page parsed, under teams who are not playing each other,
until `loadSeason()` finished its round trips and swapped the real
schedule in underneath. Tapping to week 2 and back appeared to fix it and
fixed nothing — it forced a render against data that had since become
real. Two separate investigations went looking at service-worker caching,
Firestore consistency and listener teardown before anyone looked at what
fills `WEEKS` *before* the first read returns. Live, `WEEKS` now stays
empty until real games arrive; `render()` and `tick()` return early on an
empty schedule.

The test for it is worth reading before writing another like it. Two
earlier versions asserted on the rendered slate, and BOTH stayed green
with the bug fully reintroduced: nothing paints `#slate` until boot
finishes, so against a local stub the assertion always ran after the real
schedule had replaced the mockup. The working version asserts on
`#countdown`, which `tick()` writes every second from module scope with
no sign-in and no boot required, while `getAllWeeks` is held open by the
stub's `delay`. Mutation-tested in both directions.

**The Home Screen prompt described a browser the reader was not using.**
The first person outside the owner to be sent the link gave up on "tap
the three dots, tap Share, scroll, Add to Home Screen" — instructions
written for Safari, being read in Edge. Safari puts Share in the toolbar;
Chrome, Edge and Firefox on iOS each bury it behind their own menu first.
The steps are now chosen from the user agent, Android gets the real
`beforeinstallprompt` dialog instead of any instructions at all, laptops
are never shown the screen, and there is always a "Just use the browser"
way past it — everything except the kickoff alert works fine in a tab,
and a forced install wall in front of a stranger is how you lose them.
iPhone cannot install from a button: Apple ships no API for it, so
accurate per-browser instructions are the whole of what is possible.

**The scoring-mode switch is gone, and the test that guarded it had to be
re-pointed rather than deleted.** Straight-up / Confidence was owner-only,
changed how the whole pool scored for the rest of the season, and sat one
tab away from the timezone picker. There is one scoring system now.
`regress.ui.test.mjs` case 6 used to assert which `.mbtn` carried the `on`
class; the bug underneath — the client reading the wrong Firestore path,
silently falling through to 'straight', and wiping every ranked point
while `score_week.py` settled the season in confidence — is *more*
dangerous without a switch on screen, because nothing is left to reveal
the mismatch. It now asserts what the mode DOES (stake bars, the `#modeTag`
badge) in both directions, plus that the switch stays gone.

**A test that failed for nine hours out of every day.** `notify()` honours
quiet hours (22:00–07:00 local, matching `remind.py`) and every seeded
player in `season_sim.py` carries `tz="America/New_York"` — so running the
suite overnight correctly suppressed every message, `SENT` stayed empty,
and "a full pool of 50 produces notifications" failed on an app that was
working perfectly. Caught at 05:47 ET. `score_week.quiet_now` is now
pinned for that block instead of being depended on, and quiet hours are
asserted in both directions, which nothing had ever covered. A suite that
cries wolf overnight is how real failures start getting waved through.

**The whole live path was untested, because it was untestable.** The stub's
`watchWeek` and `watchRevealed` logged their own name and threw the callback
away, so nothing in this suite had ever seen a score arrive — the one thing
fifty people will be staring at on a Sunday afternoon. `app-serve.mjs` now
hands those callbacks out on `window` (`__pushWeek`, `__pushRevealed`,
`__weekGames`), and case 13 pushes a week to final and asserts the Grid
recolours and the Standings reorder without a reload.

**The Grid header printed a negative number.** "6 final · -5 live · 5 to
come". `isFinal` reads the status field, `isLive` is only
`Date.now() >= kickoff`, and a game can be BOTH final and not yet kicked
off — `import_schedule.py` deliberately preserves `status: final` while
refreshing kickoff on a re-import, so correcting a kickoff after the game
was played produces exactly that, as does a postponement rescheduled
forward. The counts were `started - finals` and `gs.length - started`,
which double-counted such a game. Three disjoint buckets now, and case 14
asserts they sum to the slate and never go negative.

**Two clubs in the same colour made the consensus bar unreadable.** Each
side of "How the pool picked" is painted in that club's own colour, and the
NFL has a lot of navy. Measured across all 496 possible matchups, 151 put
the two colours under 1.3:1 against each other and six pairs are the SAME
HEX — Dallas and the Rams are both `#003594`, Denver and Tennessee both
`#0C2340`, New England and Seattle both `#002244`, and Las Vegas, New
Orleans and Pittsburgh are all `#101820`. Those games rendered as one
unbroken block with two labels floating in it, the split invisible. A 3px
gap fixes every one of them and depends on no colour at all.

**The app abandoned a week the moment its last game kicked off.** The
opening week was "the first week still holding a game that has not
started", so at 8:15pm on Monday — the second MNF kicked — every player
was moved to next week's empty slate, while this week's standings were
still settling. Standings then fell back to Season too, because a week
with no results has nothing to show. The one night the whole pool is
watching. A week now stays current while any game is unresolved AND
kicked off less than six hours ago. That clamp is the entire safety of
it: "not final" alone would strand all 50 players on week 3 forever the
first time a game was postponed and never resolved, with no way out from
inside the app. Case 17 covers it, and the mutation check is real — put
the old rule back and "during Monday Night Football it stays on that
week" reports `week 2`.

**A master switch that moved on its own, twice.** "All alerts" was a switch
whose position was DERIVED from the five categories below it — on only when
every one was on. Truthful, and it still felt broken: flipping your last
individual category made a control the player had not touched slide over by
itself. A switch is a promise that it holds a setting of its own, and this one
never did. It also INVERTED (`next = !every(on)`), so one tap meant opposite
things depending on state you could not read off the control.

Replacing it with an All on / All off button pair fixed the movement and
introduced a second problem: a row of controls competing with the five that
matter, in a box and type size that matched nothing else on the screen. Both
are gone now. Every category defaults ON — merged over the stored object
rather than replacing it, so a preferences file written before a category
existed can only fall back to on, never silently off — and case 18 asserts the
panel contains the five switches and NO other pressable control. That last
assertion is the point: the urge to add a convenience control above the list
is what produced two rounds of this.

**A contrast bug created by fixing a colour bug.** `.num small` — the payout
under each rank, and the team code on a rank already spent — carried
`opacity:.75`. Harmless on the cream sheet. On the dark sheet it stacked with
a numeral colour ALREADY softened for the dark ground, and two softenings
multiply: 4.35:1 for the payout, **2.03:1** for the team code, which is the
only record anywhere of which ranks are spent. Case 19 measures the real
computed styles. Note the helper reads BOTH alphas — the colour's own and the
element's `opacity`. The first version took only the RGB triple, scored a
2.03:1 label as 6.7:1, and passed while looking straight at the defect.

**Two cream sheets over a dark app.** Both bottom sheets were `--paper` on a
`--shell` page. The unpicked-picks prompt is the worse of the two: it appears
at the moment somebody is being told they still owe picks. Case 19 asserts a
luminance CEILING rather than an exact hex, so a palette tweak stays free but
a return to a light panel does not.

**Two paragraphs that were "the same size" and still not a pair.** The
unpicked-picks sheet holds two message blocks. Their `font-size` matched
exactly, which is why every reading of the CSS said they agreed, and they
still did not look alike. Measured on the shipping build at 390px: the text
left edges were **14px and 26px** (the boxed one's own padding pushed its
text in while the message above began at the sheet's edge), the line-heights
were **1.45 and 1.5**, and the heading inside the box was a **third size** at
11px against 11.5px body. The two rules sat forty lines apart and each was
perfectly defensible alone.

They are one declaration now. Case 19 asserts the RENDERED geometry — text
left edge, width, line-height, type size, and that the button beneath shares
the same edges — because asserting the declarations is what missed it.

**"Same font" was true and the screen still showed two typefaces.** The sheet
title and the panel heading both resolved to Archivo, so every check of the
font family agreed. They differed on everything else: **16px/800/sentence
case/-0.32px tracking** against **11.5px/700/UPPERCASE/+0.69px**, starting
14px and 26px from the left. Uppercase at wide tracking in a lighter weight
does not read as the same face whatever the family says. All headings in the
sheet are one style now, and the title is indented by the panels' own padding
so every line of text in the dialog begins on one left edge. The assertion
compares family, size, weight, case, tracking AND left edge, and names each
mismatch — family alone is what let this through.

**Red is the action colour, and case 19 keeps it that way.** Red marks the
thing you tap — the button, the CONF badge, the rank borders — and a player
learns that in about two screens without being told. Painting a panel heading
in it was considered and rejected: it would put the button's own colour on
text that does nothing, on the single screen whose entire purpose is getting
that button pressed. The assertion compares each heading's colour against the
button's COMPUTED background rather than a hard-coded hex, so the palette can
move without the rule going stale. Worth knowing if a heading ever needs an
accent: the brand red `#C8342A` is only **3.19:1** on the panel background,
and these headings are 16px — under the 18.66px where WCAG's large-text
allowance begins — so they need 4.5:1. `#E4564A` is the nearest step that
passes, at 4.59:1.

**Every brand-new player landed on an empty app.** The worst bug in the
project, and it only existed on the ONE launch where you are not yet a
member — which is why nobody testing it ever saw it, and why every single
invitee would have.

`boot()` loaded the season inside `watchAuth`. Firebase fires
`onAuthStateChanged` the instant the token is accepted, several lines
before the PIN screen's `go()` reaches `joinPool()`, so
`ensureCurrentPool()` truthfully answered "no pool" and boot bailed to the
onboarding. Correct so far. The bug was what came next: nothing. Joining a
pool is not an auth event, so `watchAuth` never fired again, and
`obAdvance`'s final branch only did `$('#ob').classList.add('hide')`. The
player finished the wizard and was dropped onto the app with `WEEKS`
empty. `render()` early-returns on an empty `WEEKS`, so what they saw was
the raw static markup — the hardcoded `16 left` in the tray, the hardcoded
`Week 1` in the Grid heading, no week strip, no games — with no error and
no spinner. Only a reload fixed it.

The load is now `startApp()`, called from `watchAuth` AND from the end of
the wizard, guarded so it runs once. Case 21 walks the real invitee path.

**Reproducing it needed the stub to lose a race on purpose.** The first
version of case 21 passed against the broken code, because `signInWithToken`
queued its auth callback with `setTimeout(…, 0)` and `joinPool` resolved
immediately — so the callback landed AFTER the join, which is the lucky
ordering and the one that hides the bug. `plan.newUser` now makes `joinPool`
take a beat, the way a real Firestore write does, so the callback wins the
race exactly as it does in production. A test that cannot lose the race
cannot see the bug.

**A slow join looked exactly like a broken sign-in.** A player typed the
code and watched a motionless "Signing you in" for about thirty seconds,
tapping the button over and over. The button was correct — it disables
while a step is in flight, which is precisely why tapping did nothing —
but the join it awaited had stalled, and an unbounded await on the first
Firestore call of a session is indistinguishable from a crash. The wait is
now bounded: a genuine rejection still surfaces its own message, but a
HANG lets the wizard continue, because `startApp()` finishes the
membership via `ensureJoined()` anyway. The button also admits it is
"Still working…" after six seconds.

Case 22 needed three attempts to become honest, and each failure is worth
remembering. It first stalled the join for 16s while the test itself
waited 18s — so the join completed on its own and the case passed with the
fix removed. Lengthening the stall was not enough either: the assertion
came AFTER a loop that clicks through the remaining screens, and the PIN
step has a Skip button, so the loop hopped straight over the stalled step.
The assertion now runs before anything is clicked and asks the only
question that matters — did the wizard leave the keypad BY ITSELF. Finally,
the last assertion had to be weakened from "the app is loaded" to "the
player is never left on a bare shell", because with a genuinely stalled
join the season cannot load, and asserting otherwise would have been
asserting a lie. That last correction is what produced `bootShow()`.

**The kickoff-reminder banner is gone.** It reported the DEVICE's
notification permission while the five switches in Settings are the
player's own preferences — two different things — so it could truthfully
say "reminders are off" with every switch in Settings on. The app appeared
to contradict itself. Alerts are still requested during onboarding and
still switchable in Settings.

**The installed app would not open at all: "Response served by service
worker has redirections".** Safari's own words, and the only way back in
was deleting the Home Screen icon.

The manifest's `start_url` was `./index.html`, and Cloudflare Pages
canonicalises `/index.html` to `/`. So every launch of the installed app
was a NAVIGATION whose fetch followed a redirect — and WebKit refuses a
redirected response served by a service worker for a navigation. It only
showed up on the installed app, because that is the only thing that
launches `start_url`; the browser tab goes to `/` and never redirects.

Fixed twice over, because the manifest alone is not enough: `start_url` is
`./` now, AND the worker rebuilds any redirected navigation response from
its own body and headers so the flag is cleared. Anyone who installed the
old manifest keeps requesting `/index.html` until they reinstall, and an
apex-to-www or http-to-https redirect would reproduce it on a fresh
install. `./index.html` is also out of the precache list and the offline
fallback is `./`, since adding it followed the same redirect.

**A first-ever sign-in took over a minute, and nearly all of it was
avoidable.** Everything after the PIN screen — install, alerts, the six
rules — is the player READING. Twenty seconds or more, during which the app
did nothing at all. Only when they tapped the last button did it start: a
cold Firestore connection, the whole season's schedule (272 documents), the
roster, the standings and the week's picks, none of them on the device yet.
A minute of "Getting your week…" with the network idle the entire time they
were reading.

The load now starts the instant the join succeeds and runs underneath the
wizard, deliberately not awaited. It cannot close the wizard
(`obWizardActive`) and cannot throw an error cover over it (the
`background` flag); if it fails, `appBooted` stays false and `obAdvance`
retries and reports properly with the wizard out of the way. The cover also
names the step it is on now, because one frozen line for a minute reads as
a hang.

Case 23 asserts both halves: `getAllWeeks` must already have been called
while the wizard is still open, and the wait after the final tap must be
short even with every read slowed. Its first draft used 2.5s reads and
produced 4646ms without the fix against a 4500ms threshold — a coin toss,
not a test. The delays are 5s now, so the mutation reports 7939ms against
the same threshold.

**The alert preview contradicted the alerts.** The onboarding screen that
promises "every alert we will ever send you" said "First kickoff Sunday
1:00 PM". Nearly every NFL week opens on Thursday night, week 1 included,
so that was wrong almost every week of the season. The alerts themselves
were never affected — `worker/live.js` groups by kickoff SLOT and formats
the real timestamp in each player's own timezone — but a preview that
contradicts the real thing teaches people to expect the wrong day and then
to distrust the alert that actually arrives. Case 24 is a STATIC check
comparing index.html's preview against `compose()` in the Worker, so it
fails if either side drifts from the other.

**The first Firestore call of a session cost about thirty seconds.** The
loading screen naming its step is what found it: a player on 4G sat on
"Checking your spot in the pool…" — that is `getMembers()`, a handful of
documents — while everything after it was quick. A few documents cannot
take thirty seconds; opening the connection can, and only the first one
has to. That is the signature of Firestore's streaming transport being
degraded by a network, with the SDK waiting the stream out before falling
back to long polling. `initializeFirestore(app, {
experimentalAutoDetectLongPolling: true })` makes it probe and pick
instead. NOT VERIFIABLE FROM THE SANDBOX — there is no route to Firestore
here — so it is one line, reversible, and the evidence merely pointed here
harder than anywhere else.

The post-PIN wait is bounded at seven seconds for the join and roster write
TOGETHER, not fifteen and ten separately: they run in sequence, so separate
bounds could add to twenty-five. Nothing is abandoned on a timeout — the
writes continue and `ensureJoined()` makes membership certain before the
app opens. The "still working" button label moved from 6s to 2.5s in the
same change, because a 6s label can never appear on a step that gives up at
5s: it would have been dead code that read as a feature.

## Known limit, deliberately not "fixed" in code

KV has no atomic increment, so the failed-attempt counters lose a race
against guesses fired in parallel. Those counters are now only the
friendly "3 tries left" layer; the real gate is the `PINS_LIMITER` /
`SEND_LIMITER` bindings in `worker/wrangler.toml`, which are atomic and
evaluated at the edge. `auth.stress.test.mjs` asserts the KV undercount on
purpose (the fail-open path, for an account without the Rate Limiting
API) and separately tests the bindings in section K.

## Added in v1.50.0 (Nov 12 2026)

| Suite | What it holds | Run | Needs |
|---|---|---|---|
| `league.isolation.test.mjs` | A new player shows in their own league's Standings (0 points) and Grid and nowhere else. The app never asks for another league's data. Two leagues at once, real page and data layer. | `node scripts/test/league.isolation.test.mjs` | nothing running. About 2 minutes, 2 more per break (`NOMUT=1`, `ONLY=I3,I4`) |
| `names.xss.test.mjs` | A player or league name is always shown as text, never run as code. | `node scripts/test/names.xss.test.mjs` | nothing running |
| `secrets.test.mjs` | No key, token or live identifier in any tracked file or in the page. | `node scripts/test/secrets.test.mjs` | no packages. Best run on Lee's PC, where it sees the whole repo through git |
| `test_repin_reveals.py` | A moved kickoff re-seals saved picks and tiebreak guesses in every league. | `python scripts/test/test_repin_reveals.py` | nothing |
| `test_league_isolation.py` | v1.57.0 one league that fails to score (in its working out or its save, or too big for one save) cannot stop the others: they score exactly as before, nothing of the failed one is written, `ops/health_{season}` records it per week, the run ends red. 15 checks, 7 breaks. | `python scripts/test/test_league_isolation.py` | nothing |
| `test_backup_restore.py` | v1.57.0 backup of each league to JSON and restore of ONE league exactly as it was: dry run changes nothing, added records removed, the league before the restore saved first, nothing else touched. 11 checks, 4 breaks. | `python scripts/test/test_backup_restore.py` | nothing |
| `test_scores_heartbeat.py` | v1.57.0 the score pull's heartbeat (only when games matched) and `finalAt` (set once). 8 checks, 3 breaks. | `python scripts/test/test_scores_heartbeat.py` | nothing |

`reads-true.mjs` gained `extra` (more documents on top of the usual world).
The league desk suite is 257 with breaks (section 10: address as typed,
owner is not a commissioner, "joined" notices, emails only to the owner).
The rules suite is 190 on the emulator, 42 in the dry run.
