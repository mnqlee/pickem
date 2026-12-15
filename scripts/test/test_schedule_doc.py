"""schedule_doc.py against the in-memory Firestore double.

    python scripts/test/test_schedule_doc.py
"""
import os, sys
from datetime import datetime, timedelta, timezone
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE); sys.path.insert(0, os.path.dirname(HERE))
from fakestore import FakeFirestore
import schedule_doc as sd

passed = failed = 0
def ok(name, cond, extra=""):
    global passed, failed
    if cond: passed += 1; print("  ok   " + name)
    else: failed += 1; print("  FAIL " + name + (f"  -> {extra}" if extra else ""))

T0 = datetime(2026, 9, 10, 0, 20, tzinfo=timezone.utc)
DOC = "seasons/2026/meta/schedule"

def world(n_weeks=3, per=4):
    db = FakeFirestore()
    for wk in range(1, n_weeks + 1):
        for k in range(per):
            gid = f"2026_W{wk}_A{k}_H{k}"
            db.seed(f"seasons/2026/games/{gid}", {"wk": wk, "away": f"A{k}", "home": f"H{k}",
                    "kickoff": T0 + timedelta(days=7 * (wk - 1), hours=k), "status": "scheduled", "spread": f"H{k} -3"})
    db.seed("seasons/2026/games/broken", {"away": "X"})     # no wk, no kickoff
    return db

print("\nFull build")
db = world()
r0 = db.reads
n = sd.build_schedule(db, "2026")
build_reads = db.reads - r0
doc = db.read(DOC)
ok("every valid game is in the document, the malformed one is not", n == 12 and doc["count"] == 12 and len(doc["games"]) == 12, str(n))
g = doc["games"][0]
ok("each entry is the game document's fields plus its id", g["id"] == "2026_W1_A0_H0" and g["home"] == "H0" and g["kickoff"] == T0 and g["wk"] == 1, str(g))
ok("ordered by week, then kickoff", [x["id"] for x in doc["games"][:2]] == ["2026_W1_A0_H0", "2026_W1_A1_H1"]
   and all(doc["games"][i]["wk"] <= doc["games"][i + 1]["wk"] for i in range(11)))
ok("the build reads each game once (12 games + 1 malformed doc)", build_reads == 13, str(build_reads))

print("\nPatching")
reads0, writes0 = db.reads, db.writes
how = sd.patch_schedule(db, "2026", {"2026_W1_A0_H0": {"status": "final", "awayScore": 17, "homeScore": 20, "winner": "H0"}})
doc = db.read(DOC); g = next(x for x in doc["games"] if x["id"] == "2026_W1_A0_H0")
ok("a score change patches the one game", how == "patched" and g["status"] == "final" and g["winner"] == "H0" and g["homeScore"] == 20, how)
ok("and leaves every other game alone", all(x["status"] == "scheduled" for x in doc["games"] if x["id"] != "2026_W1_A0_H0"))
ok("a patch costs one read, not a re-read of the season", db.reads - reads0 <= 1, str(db.reads - reads0))
w1 = db.writes
how = sd.patch_schedule(db, "2026", {"2026_W1_A0_H0": {"status": "final", "winner": "H0"}})
ok("a patch that changes nothing writes nothing", how == "unchanged" and db.writes == w1, f"{how}, {db.writes - w1} writes")
ok("an empty patch does nothing at all", sd.patch_schedule(db, "2026", {}) == "unchanged")
how = sd.patch_schedule(db, "2026", {"2026_W2_A1_H1": {"spread": "A1 -1.5"}})
ok("a line change patches the spread", how == "patched" and next(x for x in db.read(DOC)["games"] if x["id"] == "2026_W2_A1_H1")["spread"] == "A1 -1.5")

print("\nRebuilds instead of guessing")
db = world();
how = sd.patch_schedule(db, "2026", {"2026_W1_A0_H0": {"status": "live"}})
ok("no document yet: built from the games, not from the patch alone", how == "rebuilt" and db.read(DOC)["count"] == 12, how)
db.seed("seasons/2026/games/2026_W3_NEW_GAME", {"wk": 3, "away": "N", "home": "G", "kickoff": T0 + timedelta(days=15), "status": "scheduled"})
how = sd.patch_schedule(db, "2026", {"2026_W3_NEW_GAME": {"status": "live"}})
ok("a game the document has never seen triggers a rebuild that includes it", how == "rebuilt" and db.read(DOC)["count"] == 13
   and any(x["id"] == "2026_W3_NEW_GAME" for x in db.read(DOC)["games"]), how)
d = db.read(DOC); d["count"] = 99; db.seed(DOC, d)
how = sd.patch_schedule(db, "2026", {"2026_W1_A0_H0": {"status": "final"}})
ok("a document whose count disagrees with its list is rebuilt", how == "rebuilt" and db.read(DOC)["count"] == 13, how)
db.seed(DOC, {"games": "garbage", "count": 1})
ok("a malformed document is rebuilt", sd.patch_schedule(db, "2026", {"2026_W1_A0_H0": {"status": "final"}}) == "rebuilt" and isinstance(db.read(DOC)["games"], list))

print("\nSeasons stay apart")
db = world(); sd.build_schedule(db, "2026")
db.seed("seasons/2026PRE/games/PRE_W1_X_Y", {"wk": 1, "away": "X", "home": "Y", "kickoff": T0, "status": "scheduled"})
sd.build_schedule(db, "2026PRE")
ok("the preseason gets its own document", db.read("seasons/2026PRE/meta/schedule")["count"] == 1 and db.read(DOC)["count"] == 12)

print("\nscore_week.py keeps it current")
import types
fa = types.ModuleType("firebase_admin"); fa.initialize_app = lambda *a, **k: None
fa.credentials = types.SimpleNamespace(Certificate=lambda p: None)
fa.firestore = types.SimpleNamespace(); fa.messaging = types.SimpleNamespace()
sys.modules.setdefault("firebase_admin", fa)
for k in ("credentials", "firestore", "messaging"): sys.modules.setdefault("firebase_admin." + k, getattr(fa, k))
import score_week as sw
db = world(); sd.build_schedule(db, "2026")
def ev(a, h, d): return {"competitions": [{"odds": [{"details": d}], "competitors": [
    {"homeAway": "away", "team": {"abbreviation": a}}, {"homeAway": "home", "team": {"abbreviation": h}}]}]}
class R:
    def __init__(s, wk): s.wk = wk
    def raise_for_status(s): pass
    def json(s): return {"events": [ev("A0", "H0", "A0 -7")] if s.wk == 2 else []}
sw.requests = types.SimpleNamespace(get=lambda u, params, timeout: R(params["week"]))
sw.SCHEDULE_PATCHES.clear()
sw.pull_lines(db, "2026", 2)
ok("pull_lines records what it wrote", sw.SCHEDULE_PATCHES.get("2026_W2_A0_H0", {}).get("spread") == "A0 -7"
   and not any("spread" in v for k, v in sw.SCHEDULE_PATCHES.items() if k != "2026_W2_A0_H0"), str(sw.SCHEDULE_PATCHES))
# v1.86.0 (audit finding 1) and every kickoff it saw, so a stale schedule time is put right (only a difference is written).
ok("pull_lines also hands the schedule every kickoff it looked at", all("kickoff" in v for v in sw.SCHEDULE_PATCHES.values()) and len(sw.SCHEDULE_PATCHES) == 8, str(list(sw.SCHEDULE_PATCHES)))
sw.flush_schedule(db, "2026")
g = next(x for x in db.read(DOC)["games"] if x["id"] == "2026_W2_A0_H0")
ok("and the flush puts it in the schedule doc", g["spread"] == "A0 -7", g.get("spread"))
ok("the patch list is emptied after a flush", sw.SCHEDULE_PATCHES == {})
class Boom:
    def collection(self, *a): raise RuntimeError("firestore down")
sw.SCHEDULE_PATCHES["x"] = {"status": "final"}
try:
    sw.flush_schedule(Boom(), "2026"); survived = True
except Exception:
    survived = False
ok("a failed flush never fails the scoring run", survived)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
