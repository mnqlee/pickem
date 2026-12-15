#!/usr/bin/env python3
"""HUNDREDS AND THOUSANDS OF LEAGUES, SCORED TOGETHER (Lee, Dec 9 2026).

    python scripts/test/scale_leagues.py                 1,000 leagues, then the on-purpose breaks at 60
    SCALE_LEAGUES=3000 SCALE_WEEKS=6 python scripts/test/scale_leagues.py
    NOMUT=1 skips the breaks.

Lee asked whether hundreds or thousands of leagues are each graded on
their own and accurately. Every other scoring test runs one to three
leagues. This one builds many leagues the way real ones will look and
runs the REAL scorer the way the weekly job does, every league in one run:

  * leagues of 3 to 40 players; about a quarter of the people are in two to
    five leagues at once, with DIFFERENT picks in each; common first names
    repeat across leagues;
  * real-shaped weeks: 13 to 16 games (bye weeks), one tied game nobody is
    credited for, players who skip a week, pick only part of the slate,
    duplicate a rank (scored straight up, only them), never guess the
    tiebreaker, or guess the same total as someone else;
  * every player's week points, correct picks and perfect week, season
    points, weeks won and perfect weeks, and every league's week winners
    (points, then from Week 8 the tiebreaker: closest without going over),
    checked against a SECOND calculation written differently here;
  * the walls between leagues: each league's standings hold exactly its own
    members, its one-document standings copy matches them, its week winners
    are its own players, and one week's revealed picks hold only its own
    picks; a person in several leagues gets a separately correct score in
    each, and those scores really do differ;
  * how long a scoring run takes and how many reads and writes it makes, so
    the size limits are known before next season.
Nothing here touches the network or any real database.
"""
import copy, importlib.util, io, os, random, sys, tempfile, time, types, contextlib
from collections import defaultdict
from datetime import datetime, timedelta, timezone

for n in ("firebase_admin", "firebase_admin.credentials", "firebase_admin.firestore",
          "firebase_admin.messaging", "requests"):
    sys.modules.setdefault(n, types.ModuleType(n))
for a in ("credentials", "firestore", "messaging"):
    setattr(sys.modules["firebase_admin"], a, sys.modules["firebase_admin." + a])
msg = sys.modules["firebase_admin.messaging"]
msg.send = lambda *a, **k: "ok"
for cls in ("Message", "Notification", "WebpushFCMOptions", "WebpushNotification", "WebpushConfig"):
    setattr(msg, cls, lambda **k: k)

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, HERE); sys.path.insert(0, SCRIPTS)
import fakestore
from fakestore import FakeFirestore
fs_mod = sys.modules["firebase_admin.firestore"]
fs_mod.DELETE_FIELD = fakestore.DELETE_FIELD
fs_mod.Increment = fakestore.Increment
fs_mod.SERVER_TIMESTAMP = "SERVER_TIMESTAMP"

UTC = timezone.utc
SEASON = "2026"
SRC = open(os.path.join(SCRIPTS, "score_week.py"), encoding="utf-8").read()


# ---------- a fake Firestore fast enough for millions of documents ----------
# fakestore.Query.stream scans every document for every query. Here each
# collection keeps its own index, so a league's picks are found without
# looking at every other league's. Same answers, same rules.
class IndexedDocs(dict):
    def __init__(self):
        super().__init__(); self.by_parent = defaultdict(dict)
    def __setitem__(self, k, v):
        super().__setitem__(k, v); self.by_parent[k[:-1]][k] = True
    def pop(self, k, *d):
        self.by_parent.get(k[:-1], {}).pop(k, None); return super().pop(k, *d)
    def __delitem__(self, k):
        self.by_parent.get(k[:-1], {}).pop(k, None); super().__delitem__(k)


class FastStore(FakeFirestore):
    def __init__(self):
        super().__init__(); self.docs = IndexedDocs(); self.gets = 0


def _stream(self):
    rows = []
    for key in list(self._store.docs.by_parent.get(tuple(self._path), {})):
        data = self._store.docs.get(key)
        if data is None:
            continue
        if all((data.get(f) is not None or op in ("==", "!=")) and fakestore._OPS[op](data.get(f), v)
               for f, op, v in self._filters):
            rows.append((key[-1], data))
    if self._order:
        rows.sort(key=lambda r: r[1].get(self._order), reverse=self._desc)
    else:
        rows.sort(key=lambda r: r[0])
    if self._limit is not None:
        rows = rows[:self._limit]
    self._store.reads += len(rows)
    return [fakestore.Snapshot(i, copy.deepcopy(d), fakestore.DocumentRef(self._store, self._path + [i])) for i, d in rows]


fakestore.Query.stream = _stream
_get = fakestore.DocumentRef.get
def _counted_get(self):
    if hasattr(self._store, "gets"):
        self._store.gets += 1
    return _get(self)
fakestore.DocumentRef.get = _counted_get


def load(src):
    f = tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8")
    f.write(src); f.close()
    spec = importlib.util.spec_from_file_location("sw_" + str(abs(hash(src))), f.name)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


# ---------- the world ----------
FIRST = ["Mike", "Chris", "Lee", "Sam", "Alex", "Jordan", "Taylor", "Pat", "Jo", "Kim", "Dave", "Steve",
         "Maria", "José", "Anaïs", "Priya", "Ron", "Bob", "Tay", "Coach K", "Dad", "Uncle Ray", "Mo", "Ali"]
TEAMS = ["KC", "BAL", "BUF", "CIN", "DAL", "PHI", "SF", "DET", "GB", "MIN", "NYJ", "MIA", "LAC", "DEN", "SEA", "ATL",
         "NO", "TB", "HOU", "IND", "JAX", "TEN", "CLE", "PIT", "LV", "ARI", "LAR", "CHI", "WSH", "NYG", "CAR", "NE"]


def build_schedule(rng, weeks, start):
    sched = {}
    for w in range(1, weeks + 1):
        n = rng.choice([16, 16, 16, 15, 14, 13])
        teams = TEAMS[:]; rng.shuffle(teams)
        gs = []
        for i in range(n):
            a, h = teams[2 * i], teams[2 * i + 1]
            gid = f"{SEASON}_W{w}_{a}_{h}"
            kick = start + timedelta(days=7 * (w - 1), hours=i)
            tie = (w == 3 and i == 2)
            sa, sh = (20, 20) if tie else (rng.randint(3, 45), rng.randint(3, 45))
            if sa == sh and not tie:
                sh += 3
            winner = None if tie else (a if sa > sh else h)
            gs.append({"id": gid, "wk": w, "away": a, "home": h, "kickoff": kick, "status": "final",
                       "awayScore": sa, "homeScore": sh, "winner": winner})
        sched[w] = gs
    return sched


def build_leagues(rng, n_leagues):
    people = [f"u_{i:06d}" for i in range(int(n_leagues * 20))]
    leagues = {}
    multi = set(rng.sample(people, len(people) // 4))
    multi_list = sorted(multi)
    single_iter = iter([p for p in people if p not in multi])
    for li in range(n_leagues):
        pid = f"L{li:05d}"
        size = rng.randint(3, 40)
        mem = set()
        while len(mem) < size:
            if rng.random() < 0.35:
                mem.add(rng.choice(multi_list))
            else:
                mem.add(next(single_iter))
        names, used = {}, defaultdict(int)
        for u in sorted(mem):
            base = rng.choice(FIRST)
            used[base] += 1
            names[u] = base if used[base] == 1 else f"{base} {chr(64 + used[base])}."
        leagues[pid] = names
    return leagues


def seed_static(db, leagues, sched):
    for w, gs in sched.items():
        for g in gs:
            db.seed(f"seasons/{SEASON}/games/{g['id']}", {k: v for k, v in g.items() if k != "id"})
    for pid, names in leagues.items():
        db.seed(f"pools/{pid}", {"season": SEASON, "name": pid, "ownerUid": sorted(names)[0]})
        for u, nm in names.items():
            db.seed(f"pools/{pid}/members/{u}", {"name": nm})


def make_week(rng, leagues, gs, w):
    """Every league's picks and guesses for week w, as truth[pid][uid]."""
    n = len(gs)
    truth = {}
    for pid, names in leagues.items():
        lt = {}
        for u in names:
            r = rng.random()
            if r < 0.08:
                lt[u] = {"picks": {}, "tb": None, "dup": False}
                continue
            chosen = gs if r > 0.20 else rng.sample(gs, rng.randint(max(1, n // 2), n))
            ranks = list(range(1, n + 1)); rng.shuffle(ranks)
            picks = {}
            for g, rk in zip(chosen, ranks):
                picks[g["id"]] = (rng.choice([g["away"], g["home"]]) if rng.random() < 0.97 else
                                  (g["winner"] or g["home"]), rk)
            dup = False
            if len(picks) >= 2 and rng.random() < 0.01:
                a, b = list(picks)[:2]
                picks[b] = (picks[b][0], picks[a][1]); dup = True
            # A few perfect sheets, so perfect weeks happen at scale.
            if rng.random() < 0.004:
                picks = {g["id"]: (g["winner"] or g["home"], rk) for g, rk in zip(gs, ranks)}; dup = False
            tb = None if rng.random() < 0.15 else rng.choice([rng.randint(20, 70), 44, 47])
            lt[u] = {"picks": picks, "tb": tb, "dup": dup}
        truth[pid] = lt
    return truth


def seed_week(db, truth, gs, w):
    last = max(gs, key=lambda g: g["kickoff"])
    kick = {g["id"]: g["kickoff"] for g in gs}
    for pid, lt in truth.items():
        for u, t in lt.items():
            for gid, (win, rk) in t["picks"].items():
                db.seed(f"pools/{pid}/picks/{u}_{gid}", {"uid": u, "gameId": gid, "wk": w, "winner": win,
                                                         "weight": rk, "revealAt": kick[gid]})
            if t["tb"] is not None:
                db.seed(f"pools/{pid}/tiebreaks/{u}_{w}", {"uid": u, "wk": w, "gameId": last["id"],
                                                           "total": t["tb"], "revealAt": last["kickoff"]})


def drop_week(db, truth, w):
    for pid, lt in truth.items():
        for u, t in lt.items():
            for gid in t["picks"]:
                db.docs.pop(("pools", pid, "picks", f"{u}_{gid}"), None)
            db.docs.pop(("pools", pid, "tiebreaks", f"{u}_{w}"), None)


# ---------- the second calculation ----------
def oracle_week(lt, gs, w):
    """Points and hits per player, and the week's winners, worked out from
    the picks directly: walk each player's own picks, look the game up."""
    n = len(gs)
    by_id = {g["id"]: g for g in gs}
    last = max(gs, key=lambda g: g["kickoff"])
    actual = last["awayScore"] + last["homeScore"]
    out = {}
    for u, t in lt.items():
        pts = hits = 0
        for gid, (win, rk) in t["picks"].items():
            real = by_id[gid]["winner"]
            if real is None or win != real:
                continue
            hits += 1
            pts += 1 if t["dup"] else max(0, min(n, n + 1 - rk))
        out[u] = {"pts": pts, "hits": hits, "perfect": hits == n}
    best = max((v["pts"] for v in out.values()), default=0)
    winners = set()
    if best > 0:
        top = [u for u, v in out.items() if v["pts"] == best]
        if w >= 8 and len(top) > 1:
            def miss(u):
                g = lt[u]["tb"]
                if g is None: return (9, 0)
                return (0, actual - g) if g <= actual else (1, g - actual)
            m = min(miss(u) for u in top)
            winners = {u for u in top if miss(u) == m}
        else:
            winners = set(top)
    return out, winners


# ---------- one full run ----------
def run(sw, n_leagues, weeks, seed=11, log=print):
    rng = random.Random(seed)
    db = FastStore()
    start = datetime(2026, 9, 10, 0, 20, tzinfo=UTC)
    sched = build_schedule(rng, weeks, start)
    leagues = build_leagues(rng, n_leagues)
    seed_static(db, leagues, sched)
    members = sum(len(v) for v in leagues.values())
    people = {u for v in leagues.values() for u in v}
    multi = {u for u in people if sum(1 for v in leagues.values() if u in v) > 1}
    log(f"  {n_leagues} leagues, {members} memberships, {len(people)} people, {len(multi)} of them in 2 or more leagues; {weeks} weeks")
    expect = {pid: defaultdict(lambda: {"pts": 0, "hits": 0, "perfect": 0, "wins": 0, "weeks": {}}) for pid in leagues}
    won = {pid: {} for pid in leagues}
    timing = []
    last_truth = None
    for w in range(1, weeks + 1):
        gs = sched[w]
        truth = make_week(rng, leagues, gs, w)
        seed_week(db, truth, gs, w)
        r0, g0, w0, t0 = db.reads, db.gets, db.writes, time.time()
        with contextlib.redirect_stdout(io.StringIO()):
            sw.score_pools(db, SEASON, w)
        timing.append((w, time.time() - t0, db.reads - r0, db.gets - g0, db.writes - w0, sum(len(t["picks"]) for lt in truth.values() for t in lt.values())))
        for pid, lt in truth.items():
            o, wins = oracle_week(lt, gs, w)
            won[pid][w] = wins
            for u, v in o.items():
                e = expect[pid][u]
                e["pts"] += v["pts"]; e["hits"] += v["hits"]; e["perfect"] += 1 if v["perfect"] else 0
                e["wins"] += 1 if u in wins else 0
                e["weeks"][str(w)] = v
        if w < weeks:
            drop_week(db, truth, w)
        else:
            last_truth = truth
    return db, leagues, expect, won, timing, last_truth, sched, multi


def grade(db, leagues, expect, won, last_truth, sched, multi, weeks, rb=None):
    res = {}
    def ok(name, c, x=""):
        res[name] = bool(c)
        if not c and x: res[name + " ::"] = str(x)[:400]
    S = lambda pid, u: db.docs.get(("pools", pid, "standings", u)) or {}
    bad_week, bad_season, bad_wins, bad_perfect, bad_walls, bad_copy, bad_winners = [], [], [], [], [], [], []
    for pid, names in leagues.items():
        ids = {k[-1] for k in db.docs.by_parent.get(("pools", pid, "standings"), {})}
        if ids - {"_weeks"} != set(names):
            bad_walls.append((pid, sorted(ids - {"_weeks"} - set(names))[:3], sorted(set(names) - ids)[:3]))
        for u in names:
            row, e = S(pid, u), expect[pid][u]
            for wk, v in e["weeks"].items():
                got = (row.get("weeks") or {}).get(wk) or {}
                if (got.get("pts"), got.get("hits"), bool(got.get("perfect"))) != (v["pts"], v["hits"], v["perfect"]):
                    bad_week.append((pid, u, wk, (got.get("pts"), got.get("hits")), (v["pts"], v["hits"])))
            if (row.get("pts"), row.get("hits")) != (e["pts"], e["hits"]):
                bad_season.append((pid, u, (row.get("pts"), row.get("hits")), (e["pts"], e["hits"])))
            if (row.get("weekWins") or 0) != e["wins"]:
                bad_wins.append((pid, u, row.get("weekWins"), e["wins"]))
            if (row.get("perfectWeeks") or 0) != e["perfect"]:
                bad_perfect.append((pid, u, row.get("perfectWeeks"), e["perfect"]))
        wk_doc = S(pid, "_weeks")
        for w in range(1, weeks + 1):
            got = {x["uid"] for x in ((wk_doc.get(str(w)) or {}).get("winners") or [])}
            if got != won[pid][w]:
                bad_winners.append((pid, w, sorted(got)[:3], sorted(won[pid][w])[:3]))
        snap = db.docs.get(("pools", pid, "snapshots", "standings")) or {}
        rows = snap.get("rows") or {}
        if set(rows) != ids or snap.get("count") != len(ids):
            bad_copy.append(pid)
        else:
            for u in names:
                if (rows.get(u) or {}).get("pts") != S(pid, u).get("pts"):
                    bad_copy.append(pid); break
    ok("every player's every week matches the second calculation (points, correct picks, perfect week)", not bad_week, bad_week[:3])
    ok("every player's season points and correct picks match", not bad_season, bad_season[:3])
    ok("every league's week winners match, the Week 8 tiebreaker included", not bad_winners, bad_winners[:3])
    ok("every player's weeks won match", not bad_wins, bad_wins[:3])
    ok("every player's perfect weeks match", not bad_perfect, bad_perfect[:3])
    ok("each league's standings hold exactly its own members, nobody from another league", not bad_walls, bad_walls[:3])
    ok("each league's one-document standings copy matches its own standings", not bad_copy, bad_copy[:3])
    # A person in several leagues: a correct, separate score in each, and they really differ.
    differ = 0
    for u in list(multi)[:5000]:
        vals = {S(pid, u).get("pts") for pid, names in leagues.items() if u in names}
        differ += len(vals) > 1
    ok("people in several leagues are scored separately in each (their totals differ across leagues)", differ > len(multi) * 0.5, f"{differ} of {len(multi)}")
    perfect_total = sum(e["perfect"] for pid in expect for e in expect[pid].values())
    ties = sum(1 for pid in won for w in won[pid] if len(won[pid][w]) > 1)
    ok("the season really holds the hard cases (perfect weeks, shared week wins)", perfect_total > 0 and ties > 0, (perfect_total, ties))
    # Revealed picks for the last week: each league's own, nothing else.
    if rb is not None:
        bad_rev = []
        for pid, lt in last_truth.items():
            rv = db.docs.get(("pools", pid, "reveals", str(weeks))) or {}
            want = {u: {gid: [win, rk] for gid, (win, rk) in t["picks"].items()} for u, t in lt.items() if t["picks"]}
            if {u: dict(v) for u, v in (rv.get("picks") or {}).items()} != want:
                bad_rev.append(pid)
        ok("each league's revealed picks for a week are its own picks, all of them, nothing from another league", not bad_rev, bad_rev[:3])
    return res


def build_reveals(db, weeks, sched):
    import reveal_doc
    with contextlib.redirect_stdout(io.StringIO()):
        reveal_doc.build_season(db, SEASON, SEASON, [weeks], full=True, log=lambda m: None,
                                now=max(g["kickoff"] for g in sched[weeks]) + timedelta(days=1))
    return True


def suite(sw, n, weeks, seed=11, log=print):
    db, leagues, expect, won, timing, last_truth, sched, multi = run(sw, n, weeks, seed, log)
    rb = build_reveals(db, weeks, sched)
    return grade(db, leagues, expect, won, last_truth, sched, multi, weeks, rb), timing


BREAKS = [
    ("X1", "picks leak from one league into the next",
     "    picks = defaultdict(dict)\n    for p in db.collection(\"pools\").document(pid).collection(\"picks\")",
     "    picks = _LEAK\n    for p in db.collection(\"pools\").document(pid).collection(\"picks\")",
     ["every player's every week matches the second calculation (points, correct picks, perfect week)"]),
    ("X2", "tiebreak guesses read from the wrong league",
     "    for d in db.collection(\"pools\").document(pid).collection(\"tiebreaks\") \\\n               .where(\"wk\", \"==\", week).stream():\n        v = d.to_dict()\n        guesses[v[\"uid\"]] = v[\"total\"]",
     "    for d in db.collection(\"pools\").document(_FIRST[0] if _FIRST else _FIRST.append(pid) or pid).collection(\"tiebreaks\") \\\n               .where(\"wk\", \"==\", week).stream():\n        v = d.to_dict()\n        guesses[v[\"uid\"]] = v[\"total\"]",
     ["every league's week winners match, the Week 8 tiebreaker included"]),
    ("X3", "the last league is never scored",
     "    for pool in db.collection(\"pools\").where(\"season\", \"==\", str(season)).stream():",
     "    for pool in db.collection(\"pools\").where(\"season\", \"==\", str(season)).stream()[:-1]:",
     ["each league's standings hold exactly its own members, nobody from another league"]),
    ("X4", "the tiebreaker decides weeks before Week 8",
     "TB_FROM = {\"2026\": 8}", "TB_FROM = {\"2026\": 1}",
     ["every league's week winners match, the Week 8 tiebreaker included"]),
    ("X5", "a duplicated rank is paid as if it were honest",
     "            if len(ws) != len(set(ws)):\n                flagged.append(uid)",
     "            if False:\n                flagged.append(uid)",
     ["every player's every week matches the second calculation (points, correct picks, perfect week)"]),
    ("X6", "a perfect week is counted when only the finished games were right",
     "perfect = (len(finals) == len(games) and whits == len(games) and len(games) > 0)",
     "perfect = (whits >= len(games) - 1 and len(games) > 0)",
     ["every player's perfect weeks match"]),
]
PRELUDE = "\nfrom collections import defaultdict as _dd\n_LEAK = _dd(dict)\n_FIRST = []\n"


P_ = F_ = 0
def say(good, name, extra=""):
    global P_, F_
    if good: P_ += 1; print("  ok   " + name)
    else: F_ += 1; print("  FAIL " + name + (("  -> " + str(extra)[:400]) if extra else ""))


if __name__ == "__main__":
    N = int(os.environ.get("SCALE_LEAGUES", "1000")); W = int(os.environ.get("SCALE_WEEKS", "13"))
    print(f"1. {N} leagues, the real scorer, every league in one run per week")
    res, timing = suite(load(SRC), N, W)
    for k, v in res.items():
        if not k.endswith(" ::"): say(v, k, res.get(k + " ::", ""))
    print("\n   Per scoring run (in memory, so the time is this machine's, not Google's):")
    for w, sec, reads, gets, writes, picks in timing:
        print(f"     week {w:2d}: {picks:7d} picks, {reads:8d} query reads + {gets:6d} single reads, {writes:6d} writes, {sec:6.1f} s")
    tot_w = sum(t[4] for t in timing) / len(timing); tot_r = sum(t[2] + t[3] for t in timing) / len(timing)
    print(f"   Average run: about {int(tot_r):,} reads and {int(tot_w):,} writes for {N} leagues.")
    if not os.environ.get("NOMUT"):
        print("\n2. Broken on purpose (at 60 leagues, 9 weeks): the named checks must fail")
        for bid, what, find, rep, expect in BREAKS:
            if SRC.count(find) != 1:
                say(False, f"{bid} {what}", f"find matched {SRC.count(find)} times, needs exactly 1"); continue
            try:
                r, _ = suite(load(PRELUDE + SRC.replace(find, rep)), 60, 9, log=lambda m: None)
            except Exception as e:
                say(False, f"{bid} {what}", f"crashed instead of failing its checks: {type(e).__name__}: {e}"); continue
            missed = [x for x in expect if r.get(x) is not False]
            say(not missed, f"{bid} {what}: caught by {len(expect)} named check(s)", "NOT caught by: " + " | ".join(missed))
    print(f"\n{P_} passed, {F_} failed")
    sys.exit(1 if F_ else 0)
