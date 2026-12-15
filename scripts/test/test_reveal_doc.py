"""reveal_doc.py against the in-memory Firestore double.

The promise the app relies on (revealDoc in firebase-init.js): the
document's picks, overlaid with the live query for revealAt in
(through, T], equal the old query "revealAt <= T", for every T at or
after the build. Section 4 checks exactly that over random timelines in
which players pick, re-pick and clear picks, kickoffs move, and the
builder runs at random moments.

    python scripts/test/test_reveal_doc.py
"""
import os, random, sys
from datetime import datetime, timedelta, timezone
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE); sys.path.insert(0, os.path.dirname(HERE))
from fakestore import FakeFirestore, DocumentRef
import reveal_doc as rd

# Bill a document read like Firestore does (the shared double only counts
# query results), and an empty query as one read.
_get = DocumentRef.get
def _counted_get(self):
    self._store.reads += 1
    return _get(self)
DocumentRef.get = _counted_get
import fakestore as _fs
_stream = _fs.Query.stream
def _billed_stream(self):
    r0 = self._store.reads; out = _stream(self)
    if self._store.reads == r0: self._store.reads += 1
    return out
_fs.Query.stream = _billed_stream

passed = failed = 0
def ok(name, cond, extra=""):
    global passed, failed
    if cond: passed += 1; print("  ok   " + name)
    else: failed += 1; print("  FAIL " + name + (f"  -> {extra}" if extra else ""))

T0 = datetime(2026, 11, 8, 18, 0, tzinfo=timezone.utc)      # Sunday 1pm ET
M = timedelta(minutes=1); H = timedelta(hours=1)
DOC = "pools/P1/reveals/9"

def world(players=5, kicks=None):
    db = FakeFirestore()
    db.seed("pools/P1", {"season": "2026"})
    kicks = kicks or {"G0": T0 - 3 * 24 * H, "G1": T0, "G2": T0, "G3": T0 + 3 * H, "G4": T0 + 7 * H}
    for g, k in kicks.items():
        db.seed(f"seasons/2026/games/{g}", {"wk": 9, "kickoff": k, "status": "scheduled"})
    for i in range(players):
        u = f"u{i}"
        for j, (g, k) in enumerate(kicks.items()):
            db.seed(f"pools/P1/picks/{u}_{g}", {"uid": u, "gameId": g, "wk": 9, "winner": f"T{(i + j) % 2}",
                                                 "weight": j + 1, "revealAt": k})
    return db, kicks

def old_query(db, T):
    """What the app read before: every week-9 pick with revealAt <= T."""
    out = {}
    for d in db.collection("pools").document("P1").collection("picks").where("wk", "==", 9).where("revealAt", "<=", T).stream():
        v = d.to_dict()
        if v.get("winner") is not None:
            out[(v["uid"], v["gameId"])] = (v["winner"], v.get("weight") or 0)
    return out

def new_read(db, T):
    """What the app reads now: the document, then the live part over it."""
    doc = db.read(DOC)
    if not doc or not rd._valid(doc, 9):
        return old_query(db, T)
    out = {(u, g): tuple(p) for u, gs in doc["picks"].items() for g, p in gs.items()}
    q = db.collection("pools").document("P1").collection("picks").where("wk", "==", 9) \
          .where("revealAt", ">", doc["through"]).where("revealAt", "<=", T)
    for d in q.stream():
        v = d.to_dict(); k = (v["uid"], v["gameId"])
        if v.get("winner") is None: out.pop(k, None)
        else: out[k] = (v["winner"], v.get("weight") or 0)
    return out

print("\n1. A full build")
db, kicks = world()
db.seed("pools/P1/picks/u0_G2", {"uid": "u0", "gameId": "G2", "wk": 9, "winner": None, "weight": None, "revealAt": T0})
now = T0 + 40 * M
how = rd.build_reveals(db, "P1", 9, kicks, now=now)
doc = db.read(DOC)
ok("built from scratch", how == "rebuilt", how)
ok("holds the revealed games only (G0, G1, G2), not the 4pm or night game",
   all(set(gs) <= {"G0", "G1", "G2"} for gs in doc["picks"].values()) and "G3" not in str(doc["picks"]))
ok("a cleared pick is left out", "G2" not in doc["picks"]["u0"] and "G2" in doc["picks"]["u1"], str(doc["picks"]["u0"]))
ok("count matches the entries", doc["count"] == sum(len(x) for x in doc["picks"].values()) == 14, str(doc["count"]))
ok("through sits 90 seconds behind the clock", doc["through"] == now - rd.MARGIN, str(doc["through"]))
ok("entries are [winner, weight]", doc["picks"]["u1"]["G1"] == ["T0", 2], str(doc["picks"]["u1"]))
ok("and the app sees exactly what the old query saw", new_read(db, now) == old_query(db, now))

print("\n2. Keeping it current costs almost nothing")
r0, w0 = db.reads, db.writes
how = rd.build_reveals(db, "P1", 9, kicks, now=now + 5 * M)
ok("nothing new revealed: no write", how == "unchanged" and db.writes == w0, f"{how} {db.writes - w0}")
ok("and only the document plus two empty query reads (picks, tiebreakers)", db.reads - r0 <= 3, str(db.reads - r0))
r0 = db.reads
how = rd.build_reveals(db, "P1", 9, kicks, now=T0 + 3 * H + 5 * M)
doc = db.read(DOC)
ok("the 4pm kickoff passes: patched in", how == "patched" and all("G3" in gs for gs in doc["picks"].values()), how)
ok("reading only the document, the 4pm picks and an empty tiebreaker query (1 + 5 + 1), not the whole week again", db.reads - r0 == 7, str(db.reads - r0))
ok("still identical to the old query", new_read(db, T0 + 3 * H + 5 * M) == old_query(db, T0 + 3 * H + 5 * M))

print("\n3. Picks in the last 90 seconds before a kickoff are never missed")
db, kicks = world()
rd.build_reveals(db, "P1", 9, kicks, now=T0 + 30 * 1000 * timedelta(microseconds=1000))   # 30 s after 1pm
doc = db.read(DOC)
ok("the 1pm games are not in it yet (inside the margin)", "G1" not in str(doc["picks"]), str(doc["picks"])[:80])
ok("the app gets them live instead, same result", new_read(db, T0 + M) == old_query(db, T0 + M))

print("\n4. Random timelines: the document plus the live part always equals the old query")
bad = 0; checks = 0
for seed in range(300):
    rnd = random.Random(seed)
    kicks = {f"G{j}": T0 + rnd.choice([-72, -1, 0, 0, 0, 3, 3, 7]) * H + rnd.randint(0, 3) * M for j in range(6)}
    db, _ = world(players=4, kicks=dict(kicks))
    t = T0 - 5 * H
    while t < T0 + 9 * H:
        t += rnd.randint(1, 40) * M
        act = rnd.random()
        if act < 0.35:                                  # someone picks or re-picks a game not yet kicked off
            u, g = f"u{rnd.randrange(4)}", rnd.choice(list(kicks))
            if kicks[g] > t:
                win = None if rnd.random() < 0.2 else rnd.choice(["A", "B"])
                db.seed(f"pools/P1/picks/{u}_{g}", {"uid": u, "gameId": g, "wk": 9, "winner": win,
                        "weight": rnd.randint(1, 6) if win else None, "revealAt": kicks[g]})
        elif act < 0.42:                                # a kickoff moves (flex, or a correction)
            g = rnd.choice(list(kicks))
            if kicks[g] > t:
                kicks[g] = kicks[g] + rnd.choice([-2, 2, 4, 6]) * H
                if kicks[g] <= t: kicks[g] = t + 10 * M
                db.seed(f"seasons/2026/games/{g}", {"wk": 9, "kickoff": kicks[g], "status": "scheduled"})
        elif act < 0.75:                                # the builder runs
            if rnd.random() < 0.08: db.seed(DOC, {"wk": 9, "picks": "garbage", "count": 1})
            rd.build_reveals(db, "P1", 9, dict(kicks), now=t)
        else:                                           # the app reads
            checks += 1
            T = t - rnd.choice([0, 5, 30]) * timedelta(seconds=1)
            doc = db.read(DOC)
            if doc and rd._valid(doc, 9) and T < doc["through"]:
                continue                                # a phone clock behind the build: see note below
            if new_read(db, T) != old_query(db, T):
                bad += 1
                if bad <= 3: print(f"     seed {seed} at {t}: {sorted(set(new_read(db, T).items()) ^ set(old_query(db, T).items()))[:4]}")
ok(f"{checks} app reads across 300 timelines, every one identical", bad == 0 and checks > 1000, f"{bad} differed of {checks}")
# (A phone whose clock is behind `through` gets everything up to through,
#  which the server had already revealed. Only ever more, never early.)

print("\n5. A flexed game: picks made before the move stay out until its new kickoff")
kicks = {"G1": T0, "G5": T0}
db, _ = world(players=3, kicks=dict(kicks))
kicks["G5"] = T0 + 7 * H + 20 * M                      # flexed to Sunday night after people picked
db.seed("seasons/2026/games/G5", {"wk": 9, "kickoff": kicks["G5"]})
rd.build_reveals(db, "P1", 9, dict(kicks), now=T0 + H)
doc = db.read(DOC)
ok("the document stops before the stale picks", doc["through"] < T0 and "G1" not in str(doc["picks"]), str(doc["through"]))
db.seed("pools/P1/picks/u1_G5", {"uid": "u1", "gameId": "G5", "wk": 9, "winner": "NEW", "weight": 2, "revealAt": kicks["G5"]})
T = T0 + 2 * H
ok("a player changes the flexed pick: the app matches the old query", new_read(db, T) == old_query(db, T))
rd.build_reveals(db, "P1", 9, dict(kicks), now=T0 + 8 * H)
doc = db.read(DOC)
ok("after the new kickoff the document covers it, with the NEW pick", doc["picks"]["u1"]["G5"] == ["NEW", 2], str(doc["picks"].get("u1")))
ok("and still matches", new_read(db, T0 + 8 * H) == old_query(db, T0 + 8 * H))

print("\n6. A game already in the document moves later: rebuilt, not patched")
db, kicks = world(players=3)
rd.build_reveals(db, "P1", 9, kicks, now=T0 + H)
kicks = dict(kicks); kicks["G1"] = T0 + 5 * H
ok("rebuilt", rd.build_reveals(db, "P1", 9, kicks, now=T0 + H + 5 * M) == "rebuilt")
ok("and G1 is no longer claimed as revealed", "G1" not in str(db.read(DOC)["picks"]))

print("\n7. A damaged document is rebuilt, never trusted")
for name, bad_doc in [("count disagrees", None), ("not a dict", {"wk": 9, "through": T0, "picks": [], "count": 0}),
                      ("another week", {"wk": 8, "through": T0, "picks": {}, "count": 0})]:
    db, kicks = world(players=2)
    rd.build_reveals(db, "P1", 9, kicks, now=T0 + H)
    if bad_doc is None:
        d = db.read(DOC); d["count"] += 4; db.seed(DOC, d)
    else:
        db.seed(DOC, bad_doc)
    ok(f"{name}: rebuilt", rd.build_reveals(db, "P1", 9, kicks, now=T0 + H + M) == "rebuilt" and rd._valid(db.read(DOC), 9))

print("\n8. Every pool, its own document; kickoffs from the schedule document")
db, kicks = world(players=2)
db.seed("pools/P2", {"season": "2026"})
db.seed("pools/P2/picks/x_G1", {"uid": "x", "gameId": "G1", "wk": 9, "winner": "Q", "weight": 1, "revealAt": T0})
db.seed("pools/P3", {"season": "2025"})
db.seed("seasons/2026/meta/schedule", {"games": [{"id": g, "wk": 9, "kickoff": k} for g, k in kicks.items()], "count": len(kicks)})
r0 = db.reads
kk = rd.week_kickoffs(db, "2026", 9)
ok("one read for the week's kickoffs", db.reads - r0 == 1 and kk == kicks, str(db.reads - r0))
out = rd.build_season(db, "2026", "2026", [9], log=lambda *a: None, now=T0 + H)
ok("both 2026 pools built, the 2025 pool left alone", set(out) == {("P1", 9), ("P2", 9)}, str(out))
ok("and they do not mix", db.read("pools/P2/reveals/9")["picks"] == {"x": {"G1": ["Q", 1]}} and "x" not in db.read(DOC)["picks"])

print("\n9. score_week.py: a failed build never fails the scoring run")
import types
fa = types.ModuleType("firebase_admin"); fa.initialize_app = lambda *a, **k: None
fa.credentials = types.SimpleNamespace(Certificate=lambda p: None)
fa.firestore = types.SimpleNamespace(); fa.messaging = types.SimpleNamespace()
sys.modules.setdefault("firebase_admin", fa)
for k in ("credentials", "firestore", "messaging"): sys.modules.setdefault("firebase_admin." + k, getattr(fa, k))
import score_week as sw
class Boom:
    def collection(self, *a): raise RuntimeError("firestore down")
try:
    sw.flush_reveals(Boom(), "2026", 9); survived = True
except Exception:
    survived = False
ok("firestore down: the run carries on", survived)
db, kicks = world(players=2, kicks={"G0": datetime.now(timezone.utc) - 3 * H})
sw.flush_reveals(db, "2026", 9)
ok("and on a good day it builds the document", rd._valid(db.read(DOC), 9))
src = open(os.path.join(os.path.dirname(HERE), "score_week.py")).read()
ok("it runs on every scoring run, the 5-minute live loop included (before the scores-only exit)",
   src.index("flush_reveals(db, args.season, week)") < src.index("if args.scores_only:"))

print("\n10. Removing a player takes them out of the documents; a restore puts them back")
db, kicks = world(players=3, kicks={"G0": datetime.now(timezone.utc) - 3 * H})
db.seed("pools/P1/members/u1", {"name": "One"})
rd.build_reveals(db, "P1", 9, kicks)
import remove_member as rm
found = rm.collect(db, "P1", "u1")
rm.remove(db, "P1", "u1", found)
d = rd._valid(db.read(DOC), 9) and db.read(DOC)
ok("gone from the document, and the document still adds up", d and "u1" not in d["picks"] and d["count"] == 2, str(d and d["picks"]))
ok("the next scoring run does not bring them back", rd.build_reveals(db, "P1", 9, kicks) == "unchanged" and "u1" not in db.read(DOC)["picks"])
rm.restore(db, {"pool": "P1", "uid": "u1", "data": rm._jsonable(found)})
ok("a restore rebuilds the week with their picks back", "u1" in db.read(DOC)["picks"] and rd._valid(db.read(DOC), 9), str(db.read(DOC)["picks"].keys()))

print("\n11. v1.76.0 tiebreakers and `held`")
def tb_world(players=4):
    db, kicks = world(players=players)
    for i in range(players):
        db.seed(f"pools/P1/tiebreaks/u{i}_9", {"uid": f"u{i}", "wk": 9, "gameId": "G4", "total": 40 + i, "revealAt": kicks["G4"]})
    return db, kicks
def tb_old(db, T):
    return {d.to_dict()["uid"]: d.to_dict()["total"] for d in db.collection("pools").document("P1").collection("tiebreaks")
            .where("wk", "==", 9).where("revealAt", "<=", T).stream()}
def tb_new(db, T):
    doc = db.read(DOC)
    if not doc or not rd._valid(doc, 9):
        return tb_old(db, T)
    out = {u: t[0] for u, t in doc["tbs"].items()}
    for d in db.collection("pools").document("P1").collection("tiebreaks").where("wk", "==", 9) \
            .where("revealAt", ">", doc["through"]).where("revealAt", "<=", T).stream():
        out[d.to_dict()["uid"]] = d.to_dict()["total"]
    return out
db, kicks = tb_world()
rd.build_reveals(db, "P1", 9, kicks, now=T0 + H)
doc = db.read(DOC)
ok("before the Monday game: no tiebreakers, tbCount 0, held 0", doc["tbs"] == {} and doc["tbCount"] == 0 and doc["held"] == 0, str(doc))
rd.build_reveals(db, "P1", 9, kicks, now=kicks["G4"] + 5 * M)
doc = db.read(DOC)
ok("after it: every guess as [total, gameId], counted", doc["tbs"].get("u2") == [42, "G4"] and doc["tbCount"] == 4, str(doc["tbs"]))
ok("and the document plus the live part equals the old tiebreaker query", tb_new(db, kicks["G4"] + 6 * M) == tb_old(db, kicks["G4"] + 6 * M))
ok("nothing new: unchanged, no write", rd.build_reveals(db, "P1", 9, kicks, now=kicks["G4"] + 10 * M) == "unchanged")
rd.drop_uid(db, "P1", "u1")
doc = db.read(DOC)
ok("removing a player drops their guess too, and it still adds up", "u1" not in doc["tbs"] and doc["tbCount"] == 3 and rd._valid(doc, 9), str(doc["tbs"]))
# An older document, without tiebreakers: rebuilt, so they are added.
db, kicks = tb_world()
rd.build_reveals(db, "P1", 9, kicks, now=kicks["G4"] + 5 * M)
d = db.read(DOC); d.pop("tbs"); d.pop("tbCount"); d.pop("held"); db.seed(DOC, d)
ok("an older document (no tbs) is not trusted as current", not rd._valid(db.read(DOC), 9))
ok("and the next run rebuilds it with them", rd.build_reveals(db, "P1", 9, kicks, now=kicks["G4"] + 6 * M) == "rebuilt" and db.read(DOC)["tbCount"] == 4)
# held: a flexed game whose picks are still editable.
kicks = {"G1": T0, "G5": T0}
db, _ = world(players=3, kicks=dict(kicks))
kicks["G5"] = T0 + 7 * H
db.seed("seasons/2026/games/G5", {"wk": 9, "kickoff": kicks["G5"]})
rd.build_reveals(db, "P1", 9, dict(kicks), now=T0 + H)
doc = db.read(DOC)
ok("picks held back for a flexed game: held counts them and anything after them (6: G5's three, and G1's three at the same instant)", doc["held"] == 6, str(doc.get("held")))
# A tiebreaker on the flexed game, made before the move.
db.seed("pools/P1/tiebreaks/u0_9", {"uid": "u0", "wk": 9, "gameId": "G5", "total": 33, "revealAt": T0})
rd.build_reveals(db, "P1", 9, dict(kicks), now=T0 + H + 5 * M)
doc = db.read(DOC)
ok("a tiebreaker on it is held back too, and held is rewritten", doc["held"] == 7 and "u0" not in doc["tbs"], str(doc.get("held")))
# The picks are re-sealed to the new kickoff (repin_reveals.py): nothing held any more.
for i in range(3):
    v = db.read(f"pools/P1/picks/u{i}_G5"); v["revealAt"] = kicks["G5"]; db.seed(f"pools/P1/picks/u{i}_G5", v)
v = db.read("pools/P1/tiebreaks/u0_9"); v["revealAt"] = kicks["G5"]; db.seed("pools/P1/tiebreaks/u0_9", v)
rd.build_reveals(db, "P1", 9, dict(kicks), now=T0 + 2 * H)
doc = db.read(DOC)
ok("re-sealed: held goes back to 0 even though no pick changed", doc["held"] == 0, str(doc.get("held")))
rd.build_reveals(db, "P1", 9, dict(kicks), now=T0 + 8 * H)
doc = db.read(DOC)
ok("after the new kickoff the flexed game's picks and guess are in", doc["tbs"].get("u0") == [33, "G5"] and doc["held"] == 0, str(doc["tbs"]))

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
