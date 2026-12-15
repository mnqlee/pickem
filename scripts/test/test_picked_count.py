#!/usr/bin/env python3
"""v1.77.0 Sitting out: each week record counts the games picked.

score_week.py writes weeks[wk].picked, the number of that week's games the
player picked a winner in, so the app can fold away players with no picks
in the last two finished weeks. Display only: points, hits and places are
unchanged. Proves, against the in-memory Firestore stand-in:
  * every pick counts, right or wrong; a pick with no winner does not;
  * someone with no picks at all gets 0, not a missing field;
  * a game not final yet still counts as picked;
  * an earlier week's record is kept as it was.
Then breaks score_week.py on purpose and the named checks must fail.

Run: python scripts/test/test_picked_count.py      (NOMUT=1 skips part 2)
"""
import importlib.util, io, os, sys, tempfile, types, contextlib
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
GAMES = [("2026_W11_BUF_MIA", "BUF", "MIA", 24, 17, "final"), ("2026_W11_KC_DEN", "KC", "DEN", 20, 23, "final"),
         ("2026_W11_SF_SEA", "SF", "SEA", 27, 24, "final"), ("2026_W11_NE_NYJ", "NE", "NYJ", 0, 0, "scheduled")]


def load(src):
    f = tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8")
    f.write(src); f.close()
    spec = importlib.util.spec_from_file_location("sw_" + str(abs(hash(src))), f.name)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


def world():
    db = FakeFirestore()
    for k, (gid, away, home, a, h, st) in enumerate(GAMES):
        g = {"wk": 11, "away": away, "home": home, "status": st, "awayScore": a, "homeScore": h, "kickoff": T + timedelta(hours=k)}
        if st == "final": g["winner"] = away if a > h else home
        db.seed(f"seasons/2026/games/{gid}", g)
    db.seed("pools/P", {"season": "2026", "name": "Crew"})
    for u in ("all", "one", "none", "blank", "late"):
        db.seed(f"pools/P/members/{u}", {"name": u.title()})
    def pick(u, gid, win, w):
        db.seed(f"pools/P/picks/{u}_{gid}", {"uid": u, "gameId": gid, "wk": 11, "winner": win, "weight": w})
    for k, g in enumerate(GAMES):
        pick("all", g[0], g[2] if k % 2 else g[1], 4 - k)          # right and wrong
    pick("one", GAMES[1][0], "KC", 2)                               # one pick, wrong
    pick("blank", GAMES[0][0], None, 1)                             # a pick with no winner
    pick("late", GAMES[3][0], "NE", 1)                              # only the game not played yet
    db.seed("pools/P/standings/one", {"name": "One", "weeks": {"10": {"pts": 7, "hits": 2, "picked": 3}}, "pts": 7})
    return db


def suite(sw):
    res = {}
    def ok(name, cond, extra=""):
        res[name] = bool(cond)
        if not cond and extra: res[name + " ::"] = str(extra)[:300]
    db = world()
    with contextlib.redirect_stdout(io.StringIO()):
        sw.score_pools(db, "2026", 11)
    W = lambda u, wk="11": (((db.read(f"pools/P/standings/{u}") or {}).get("weeks") or {}).get(wk) or {})
    ok("every game picked counts, right or wrong (4 of 4)", W("all").get("picked") == 4, W("all"))
    ok("one pick, even a wrong one, is 1", W("one").get("picked") == 1 and W("one").get("pts") == 0, W("one"))
    ok("no picks at all is 0, not left out", W("none").get("picked") == 0 and "picked" in W("none"), W("none"))
    ok("a pick with no winner does not count", W("blank").get("picked") == 0, W("blank"))
    ok("a game not played yet still counts as picked", W("late").get("picked") == 1 and W("late").get("hits") == 0, W("late"))
    ok("the earlier week is kept as it was", W("one", "10") == {"pts": 7, "hits": 2, "picked": 3}, W("one", "10"))
    ok("points and hits are unchanged by it", W("all").get("hits") == 3 and isinstance(W("all").get("pts"), int), W("all"))
    return res


BREAKS = [
    ("K1", "no count written", ', "picked": wpicked}', "}", ["no picks at all is 0, not left out", "every game picked counts, right or wrong (4 of 4)"]),
    ("K2", "only right picks count", 'wpicked = sum(1 for gid in games if (picks.get(uid, {}).get(gid) or {}).get("winner"))',
     'wpicked = whits', ["one pick, even a wrong one, is 1", "a game not played yet still counts as picked"]),
    ("K4", "only final games count", 'wpicked = sum(1 for gid in games if (picks.get(uid, {}).get(gid) or {}).get("winner"))',
     'wpicked = sum(1 for gid in finals if (picks.get(uid, {}).get(gid) or {}).get("winner"))', ["a game not played yet still counts as picked"]),
]

P_ = F_ = 0
def say(good, name, extra=""):
    global P_, F_
    if good: P_ += 1; print("  ok   " + name)
    else: F_ += 1; print("  FAIL " + name + (("  -> " + str(extra)) if extra else ""))

print("1. The picked count, as it is")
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
            say(False, f"{bid} {what}", "crashed: " + str(e)[:120]); continue
        missed = [x for x in expect if r.get(x) is not False]
        say(not missed, f"{bid} {what}: caught by {len(expect)} named check{'s' if len(expect) > 1 else ''}", "NOT caught by: " + " | ".join(missed))
print(f"\n{P_} passed, {F_} failed")
sys.exit(1 if F_ else 0)
