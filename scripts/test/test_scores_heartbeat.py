#!/usr/bin/env python3
"""The two marks the owner's stale-score check reads (Safety, v1.57.0):
ops/scores_{season}, written by every score pull that got through, and
finalAt, written once on the run that sees a game go final.

Run: python scripts/test/test_scores_heartbeat.py      (NOMUT=1 skips part 2)
"""
import importlib.util, io, os, sys, tempfile, types, contextlib
from datetime import datetime, timedelta, timezone

for n in ("firebase_admin", "firebase_admin.credentials", "firebase_admin.firestore", "firebase_admin.messaging", "requests"):
    sys.modules.setdefault(n, types.ModuleType(n))
for a in ("credentials", "firestore", "messaging"):
    setattr(sys.modules["firebase_admin"], a, sys.modules["firebase_admin." + a])
HERE = os.path.dirname(os.path.abspath(__file__)); SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, HERE); sys.path.insert(0, SCRIPTS)
from fakestore import FakeFirestore
SRC = open(os.path.join(SCRIPTS, "score_week.py"), encoding="utf-8").read()
T = datetime(2026, 11, 16, 18, 0, tzinfo=timezone.utc)

def load(src):
    f = tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8"); f.write(src); f.close()
    spec = importlib.util.spec_from_file_location("sw_" + str(abs(hash(src))), f.name)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m

def ev(away, home, state, a=None, h=None):
    return {"competitions": [{"status": {"type": {"state": state, "name": "", "description": "", "detail": ""}},
            "competitors": [{"homeAway": "away", "team": {"abbreviation": away}, "score": a},
                            {"homeAway": "home", "team": {"abbreviation": home}, "score": h}]}]}

class Resp:
    def __init__(self, d, bad=False): self.d, self.bad = d, bad
    def raise_for_status(self):
        if self.bad: raise RuntimeError("ESPN down")
    def json(self): return self.d

def suite(sw):
    res = {}
    def ok(n, c, x=""):
        res[n] = bool(c)
        if not c and x: res[n + " ::"] = str(x)[:300]
    db = FakeFirestore()
    db.seed("seasons/2026/games/2026_W11_KC_DEN", {"wk": 11, "away": "KC", "home": "DEN", "kickoff": T, "status": "live", "awayScore": 10, "homeScore": 7})
    db.seed("seasons/2026/games/2026_W11_SF_SEA", {"wk": 11, "away": "SF", "home": "SEA", "kickoff": T, "status": "live", "awayScore": 3, "homeScore": 0})
    G = lambda gid: db.read(f"seasons/2026/games/{gid}") or {}
    sw.requests.get = lambda *a, **k: Resp({"events": [ev("KC", "DEN", "post", "24", "17"), ev("SF", "SEA", "in", "6", "0")]})
    with contextlib.redirect_stdout(io.StringIO()):
        sw.pull_scores(db, "2026", 11)
    hb = db.read("ops/scores_2026") or {}
    ok("a score pull that went through writes the heartbeat, with the week", isinstance(hb.get("at"), datetime) and hb.get("week") == 11, hb)
    ok("the heartbeat is kept where players cannot read it (ops/)", db.read("seasons/2026/meta/scores") is None)
    fa = G("2026_W11_KC_DEN").get("finalAt")
    ok("a game seen going final gets finalAt", isinstance(fa, datetime) and G("2026_W11_KC_DEN").get("status") == "final", G("2026_W11_KC_DEN"))
    ok("a game still on gets no finalAt", "finalAt" not in G("2026_W11_SF_SEA"))
    # A later pull with a corrected final score still writes the game.
    sw.requests.get = lambda *a, **k: Resp({"events": [ev("KC", "DEN", "post", "24", "20"), ev("SF", "SEA", "in", "6", "0")]})
    with contextlib.redirect_stdout(io.StringIO()):
        sw.pull_scores(db, "2026", 11)
    ok("finalAt is written once, never moved by later pulls (even a score correction)", G("2026_W11_KC_DEN").get("finalAt") == fa)
    db.seed("ops/scores_2026", {"at": T, "week": 11})
    sw.requests.get = lambda *a, **k: Resp({}, bad=True)
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            sw.pull_scores(db, "2026", 11)
    except Exception:
        pass
    ok("a pull that failed does not write the heartbeat (so it goes stale)", (db.read("ops/scores_2026") or {}).get("at") == T)
    for label, events in (("ESPN sends no games", []), ("every game fails to match (a team renamed)", [ev("WSH", "DEN", "in", "3", "0"), ev("SF", "SEA2", "in", "6", "0")])):
        db.seed("ops/scores_2026", {"at": T, "week": 11})
        sw.requests.get = lambda *a, **k: Resp({"events": events})
        with contextlib.redirect_stdout(io.StringIO()):
            sw.pull_scores(db, "2026", 11)
        ok(f"no heartbeat when {label}", (db.read("ops/scores_2026") or {}).get("at") == T)
    return res

BREAKS = [
    ("B3", "a pull that matched nothing still beats", "    if matched and not unmatched:\n", "    if True:\n", ["no heartbeat when ESPN sends no games", "no heartbeat when every game fails to match (a team renamed)"]),
    ("B1", "no heartbeat", '        db.collection("ops").document(f"scores_{sid}").set({"at": datetime.now(timezone.utc), "week": week})\n', "        pass\n",
     ["a score pull that went through writes the heartbeat, with the week"]),
    ("B2", "finalAt moves every pull", 'if patch["status"] == "final" and old.get("status") != "final" and not old.get("finalAt"):', 'if patch["status"] == "final":',
     ["finalAt is written once, never moved by later pulls (even a score correction)"]),
]
P_ = F_ = 0
def say(g, n, x=""):
    global P_, F_
    if g: P_ += 1; print("  ok   " + n)
    else: F_ += 1; print("  FAIL " + n + (("  -> " + x) if x else ""))
print("1. The heartbeat and finalAt, as they are")
base = suite(load(SRC))
for k, v in base.items():
    if not k.endswith(" ::"): say(v, k, base.get(k + " ::", ""))
if not os.environ.get("NOMUT"):
    print("\n2. Broken on purpose")
    for bid, what, find, rep, expect in BREAKS:
        if SRC.count(find) != 1: say(False, f"{bid} {what}", "find did not match once"); continue
        r = suite(load(SRC.replace(find, rep)))
        missed = [x for x in expect if r.get(x) is not False]
        say(not missed, f"{bid} {what}: caught", "NOT caught by: " + " | ".join(missed))
print(f"\n{P_} passed, {F_} failed"); sys.exit(1 if F_ else 0)
