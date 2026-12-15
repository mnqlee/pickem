#!/usr/bin/env python3
"""One league cannot stop the others being scored (Safety, v1.57.0).

Three leagues score the same week. One is poisoned: a tiebreak guess with
no total, which throws partway through that league. Proves, against the
in-memory Firestore stand-in:
  * the other two leagues are scored exactly as they are with no poisoned
    league anywhere (every standings document identical),
  * nothing of the poisoned league is written, not even the part worked out
    before the failure, and what it held before is untouched,
  * the failure is recorded: in ops/health_{season} (week, leagues scored,
    which failed and why), and the run ends non-zero so GitHub shows red,
  * a clean run records no failures and ends normally.
Then part 2 breaks score_week.py on purpose and the named checks must fail.

Run: python scripts/test/test_league_isolation.py      (NOMUT=1 skips part 2)
"""
import importlib.util, io, os, sys, tempfile, types, contextlib, copy
from datetime import datetime, timedelta, timezone

for n in ("firebase_admin", "firebase_admin.credentials", "firebase_admin.firestore",
          "firebase_admin.messaging", "requests"):
    sys.modules.setdefault(n, types.ModuleType(n))
for a in ("credentials", "firestore", "messaging"):
    setattr(sys.modules["firebase_admin"], a, sys.modules["firebase_admin." + a])

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, HERE); sys.path.insert(0, SCRIPTS)
from fakestore import FakeFirestore

SRC = open(os.path.join(SCRIPTS, "score_week.py"), encoding="utf-8").read()
UTC = timezone.utc
T = datetime(2026, 11, 16, 1, 0, tzinfo=UTC)
GAMES = [("2026_W11_BUF_MIA", "BUF", "MIA", 24, 17), ("2026_W11_KC_DEN", "KC", "DEN", 20, 23), ("2026_W11_SF_SEA", "SF", "SEA", 27, 24)]


def load(src):
    f = tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8")
    f.write(src); f.close()
    spec = importlib.util.spec_from_file_location("sw_" + str(abs(hash(src))), f.name)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


def league(db, pid, name, poison=False):
    db.seed(f"pools/{pid}", {"season": "2026", "name": name})
    for i, uid in enumerate(("a", "b", "c")):
        u = f"{pid}_{uid}"
        db.seed(f"pools/{pid}/members/{u}", {"name": f"{name} {uid.upper()}"})
        for k, (gid, away, home, _a, _h) in enumerate(GAMES):
            win = home if (i + k) % 2 else away
            db.seed(f"pools/{pid}/picks/{u}_{gid}", {"uid": u, "gameId": gid, "wk": 11, "winner": win, "weight": 3 - k})
        db.seed(f"pools/{pid}/tiebreaks/{u}_11", {"uid": u, "wk": 11, "gameId": GAMES[-1][0], "total": 40 + i})
    if poison:
        # A guess with no total: apply_tiebreak reads v["total"] and throws,
        # AFTER this league's standings have been worked out.
        db.seed(f"pools/{pid}/tiebreaks/{pid}_c_11", {"uid": f"{pid}_c", "wk": 11, "gameId": GAMES[-1][0]})
        # What it held before must survive untouched.
        db.seed(f"pools/{pid}/standings/{pid}_a", {"name": "Old", "weeks": {"10": {"pts": 5, "hits": 2}}, "pts": 5})


def world(poison=True):
    db = FakeFirestore()
    for k, (gid, away, home, a, h) in enumerate(GAMES):
        db.seed(f"seasons/2026/games/{gid}", {"wk": 11, "away": away, "home": home, "status": "final",
                "awayScore": a, "homeScore": h, "winner": away if a > h else home, "kickoff": T + timedelta(hours=k)})
    league(db, "L1", "Alpha")
    if poison:
        league(db, "L2", "Bravo", poison=True)
    league(db, "L3", "Charlie")
    return db


def strip(d):
    d = copy.deepcopy(d)
    d.pop("updatedAt", None)
    return d


def standings(db, pid):
    return {k[-1]: strip(v) for k, v in db.docs.items() if len(k) == 4 and k[0] == "pools" and k[1] == pid and k[2] == "standings"}


def suite(sw):
    res = {}
    def ok(name, cond, extra=""):
        res[name] = bool(cond)
        if not cond and extra: res[name + " ::"] = str(extra)[:300]
    clean = world(poison=False)
    with contextlib.redirect_stdout(io.StringIO()):
        sw.score_pools(clean, "2026", 11)
    W11 = lambda d: ((d.read("ops/health_2026") or {}).get("weeks") or {}).get("11") or {}
    ok("a clean run records no failures", list(sw.SCORE_FAILED) == [] and W11(clean).get("failed") == [] and W11(clean).get("scored") == 2, clean.read("ops/health_2026"))

    db = world(poison=True)
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            reps = sw.score_pools(db, "2026", 11)
        crashed = None
    except Exception as e:
        reps, crashed = [], e
    ok("one bad league does not stop the run", crashed is None, crashed)
    ok("the leagues before and after it are scored exactly as if it did not exist",
       standings(db, "L1") == standings(clean, "L1") and standings(db, "L3") == standings(clean, "L3") and len(standings(db, "L3")) >= 3,
       [standings(db, "L3"), standings(clean, "L3")])
    ok("their results still go out (a report for each)", sorted(r["pool"] for r in reps) == ["L1", "L3"], [r["pool"] for r in reps])
    s2 = standings(db, "L2")
    ok("nothing of the bad league is written, not even the part worked out before it failed",
       set(s2) == {"L2_a"} and s2["L2_a"] == {"name": "Old", "weeks": {"10": {"pts": 5, "hits": 2}}, "pts": 5}, s2)
    ok("what the bad league held before is untouched", s2.get("L2_a", {}).get("pts") == 5)
    h = W11(db)
    f = (h.get("failed") or [{}])[0]
    ok("the failure is recorded under its week: which league, its name and why", len(h.get("failed") or []) == 1 and f.get("pool") == "L2" and f.get("name") == "Bravo" and "KeyError" in f.get("error", ""), h)
    ok("the record says when and how many leagues were scored", h.get("scored") == 2 and isinstance(h.get("at"), datetime), h)
    rules = open(os.path.join(SCRIPTS, "..", "firestore.rules"), encoding="utf-8").read() if os.path.exists(os.path.join(SCRIPTS, "..", "firestore.rules")) else ""
    ok("the record is kept where players cannot read it (no rule opens ops/, none opens everything)",
       rules and "match /ops" not in rules and "{document=**}" not in rules.split("match /databases/{database}/documents", 1)[-1].split("match /", 2)[1] if rules else False, "firestore.rules not found next to scripts/" if not rules else "")
    # Scoring next week does not hide this week's failure.
    with contextlib.redirect_stdout(io.StringIO()):
        for gid, *_ in GAMES:
            g = db.read(f"seasons/2026/games/{gid}"); db.seed(f"seasons/2026/games/{gid.replace('W11', 'W12')}", {**g, "wk": 12})
        sw.score_pools(db, "2026", 12)
    ok("a later week's run does not clear this week's failure", len(W11(db).get("failed") or []) == 1, db.read("ops/health_2026"))

    # A failure when the league is written (the save itself) is all or nothing too.
    db3 = world(poison=False)
    real = db3.batch
    class Boom:
        def __init__(self): self.b = real(); self.refs = []
        def set(self, ref, data, merge=False): self.refs.append(ref.path); self.b.set(ref, data, merge=merge)
        def commit(self):
            if any(p[1] == "L3" for p in self.refs): raise RuntimeError("deadline exceeded")
            self.b.commit()
    db3.batch = lambda: Boom()
    with contextlib.redirect_stdout(io.StringIO()):
        sw.score_pools(db3, "2026", 11)
    ok("a league whose save fails is recorded and nothing of it is written; the others are", standings(db3, "L3") == {} and len(standings(db3, "L1")) >= 3
       and [x["pool"] for x in sw.SCORE_FAILED] == ["L3"], [standings(db3, "L3"), list(sw.SCORE_FAILED)])

    # A league too big for one batch is refused whole, never split.
    db4 = world(poison=False)
    for i in range(490):
        db4.seed(f"pools/L1/members/L1_x{i}", {"name": f"X{i}"})
    with contextlib.redirect_stdout(io.StringIO()):
        sw.score_pools(db4, "2026", 11)
    ok("a league too big for one save is refused whole, never half written", standings(db4, "L1") == {} and [x["pool"] for x in sw.SCORE_FAILED] == ["L1"]
       and len(standings(db4, "L3")) >= 3, [len(standings(db4, "L1")), list(sw.SCORE_FAILED)])
    ok("the log says it plainly, and that the others were scored", "could not be scored" in out.getvalue() and "Bravo" in out.getvalue(), out.getvalue()[-300:])

    # The run ends non-zero, so GitHub shows red.
    def run_main(dbx):
        sw.firebase_admin.initialize_app = lambda *a, **k: None
        sw.credentials.Certificate = lambda *a, **k: None
        sw.firestore.client = lambda: dbx
        for fn in ("pull_scores", "pull_lines", "flush_schedule", "flush_reveals", "notify"):
            setattr(sw, fn, lambda *a, **k: None)
        old = sys.argv; sys.argv = ["score_week.py", "--season", "2026", "--week", "11", "--no-push"]
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                return sw.main()
        finally:
            sys.argv = old
    ok("a run with a failed league ends non-zero (red in GitHub)", run_main(world(poison=True)) == 1)
    ok("a clean run ends normally", not run_main(world(poison=False)))
    return res


BREAKS = [
    ("I1", "no guard per league", "        except Exception as e:\n            name = (pool.to_dict() or {}).get(\"name\", \"Pool\")",
     "        except ZeroDivisionError as e:\n            name = (pool.to_dict() or {}).get(\"name\", \"Pool\")",
     ["one bad league does not stop the run"]),
    ("I2", "half a league is written when it fails", "        except Exception as e:\n            name = (pool.to_dict() or {}).get(\"name\", \"Pool\")",
     "        except Exception as e:\n            [r.set(d, merge=m) for r, d, m in pend]\n            name = (pool.to_dict() or {}).get(\"name\", \"Pool\")",
     ["nothing of the bad league is written, not even the part worked out before it failed"]),
    ("I3", "no health record", "    write_health(db, season, week, scored, SCORE_FAILED)\n", "", ["the failure is recorded under its week: which league, its name and why"]),
    ("I6", "the health record is not kept per week", '        db.collection("ops").document(f"health_{season}").set({"weeks": {str(week): {', '        db.collection("ops").document(f"health_{season}").set({"weeks": {"11": {', ["a later week's run does not clear this week's failure"]),
    ("I7", "a big league is split over batches", "            if len(pend) > 480:\n", "            if False:\n", ["a league too big for one save is refused whole, never half written"]),
    ("I4", "a failed run ends green", "        return 1\n    print(\"Done.\")", "    print(\"Done.\")", ["a run with a failed league ends non-zero (red in GitHub)"]),
    ("I5", "failures from the last run are kept", "    del SCORE_FAILED[:]\n", "", ["a clean run ends normally"]),
]

P_ = F_ = 0
def say(good, name, extra=""):
    global P_, F_
    if good: P_ += 1; print("  ok   " + name)
    else: F_ += 1; print("  FAIL " + name + (("  -> " + str(extra)) if extra else ""))

print("1. One league at a time, as it is")
base = suite(load(SRC))
for k, v in base.items():
    if k.endswith(" ::"): continue
    say(v, k, base.get(k + " ::", ""))
if not os.environ.get("NOMUT"):
    print("\n2. Broken on purpose: the named checks must fail")
    for bid, what, find, rep, expect in BREAKS:
        hits = SRC.count(find)
        if hits != 1:
            say(False, f"{bid} {what}", f"find matched {hits} times, needs exactly 1"); continue
        try:
            r = suite(load(SRC.replace(find, rep)))
        except Exception as e:
            r = {}
            print(f"       ({bid} crashed the suite: {type(e).__name__}: {e})")
        missed = [x for x in expect if r.get(x) is not False] if r else []
        say(not missed, f"{bid} {what}: caught by {len(expect)} named check(s)", "NOT caught by: " + " | ".join(missed))
print(f"\n{P_} passed, {F_} failed")
sys.exit(1 if F_ else 0)
