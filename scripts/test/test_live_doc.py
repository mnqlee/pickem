"""v1.76.0 ITEM 22: live_doc.sync_live (the week's ONE scores document,
kept by score_week.py) and archive_pool.archive_hint, on the in-memory
Firestore double. Plus on-purpose breaks of both.

    python scripts/test/test_live_doc.py        (NOMUT=1 skips the breaks)
"""
import os, sys, types, importlib.util
HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, HERE); sys.path.insert(0, SCRIPTS)
from fakestore import FakeFirestore, DocumentRef, DELETE_FIELD as DEL

_get = DocumentRef.get
def _counted(self):
    self._store.reads += 1
    return _get(self)
DocumentRef.get = _counted


def load(name, src):
    m = types.ModuleType(name); exec(compile(src, name, "exec"), m.__dict__); return m


def stub_firebase():
    fa = types.ModuleType("firebase_admin"); fa.credentials = types.SimpleNamespace(Certificate=lambda *a: None)
    fa.firestore = types.SimpleNamespace(SERVER_TIMESTAMP="TS", client=lambda: None); fa.initialize_app = lambda *a: None
    sys.modules["firebase_admin"] = fa


def suite(LD, AP):
    res = {}
    def ok(n, c, x=""):
        res[n] = bool(c)
        if not c and x: res[n + " ::"] = str(x)[:300]
    DOC = "seasons/2026/live/9"
    g = lambda st, a=None, h=None, w="__none__": {k: v for k, v in {"wk": 9, "status": st, "awayScore": a, "homeScore": h,
                                                                    "winner": w, "kickoff": 1, "spread": "x"}.items() if v is not None and v != "__none__"}
    games = {"G1": g("final", 24, 17, "DAL"), "G2": g("live", 7, 3), "G3": g("scheduled")}

    db = FakeFirestore()
    n = LD.sync_live(db, "2026", 9, delete_field=DEL, games=games)
    d = db.read(DOC)
    ok("1a no document yet: written whole, with only games that have a score", n == 2 and d and set(d["games"]) == {"G1", "G2"}, d)
    ok("1b an entry holds status and score (and the winner once final), nothing else", d and d["games"]["G1"] == {"status": "final", "awayScore": 24, "homeScore": 17, "winner": "DAL"}
       and d["games"]["G2"] == {"status": "live", "awayScore": 7, "homeScore": 3}, d and d["games"])
    ok("1c wk written as the week number", d and d["wk"] == 9, d)
    r0, w0 = db.reads, db.writes
    n = LD.sync_live(db, "2026", 9, delete_field=DEL, games=games)
    ok("2a nothing changed: one read, no write", n == 0 and db.reads - r0 == 1 and db.writes == w0, (n, db.reads - r0, db.writes - w0))
    # The Worker wrote a newer score for G2 that this run also sees; and another
    # writer's entry G9 (not in this run's games) must survive a merge.
    db.seed(DOC, {**db.read(DOC), "games": {**db.read(DOC)["games"]}})
    games2 = {**games, "G2": g("live", 14, 3)}
    w0 = db.writes
    n = LD.sync_live(db, "2026", 9, delete_field=DEL, games=games2)
    d = db.read(DOC)
    ok("2b one score changed: only that game written (a merge)", n == 1 and db.writes - w0 == 1 and d["games"].get("G2", {}).get("awayScore") == 14 and d["games"].get("G1", {}).get("winner") == "DAL", (n, d))
    # A Worker write that failed: the document is behind the games.
    db.seed(DOC, {"wk": 9, "games": {"G1": {"status": "live", "awayScore": 21, "homeScore": 17}, "G2": {"status": "live", "awayScore": 14, "homeScore": 3}}})
    LD.sync_live(db, "2026", 9, delete_field=DEL, games=games2)
    ok("2c a document behind the games is put right in one run", db.read(DOC)["games"].get("G1") == {"status": "final", "awayScore": 24, "homeScore": 17, "winner": "DAL"}, db.read(DOC))
    db.seed(DOC, {"wk": 8, "games": {"X": {"status": "final"}}})
    LD.sync_live(db, "2026", 9, delete_field=DEL, games=games2)
    ok("3a a document for another week is replaced whole", db.read(DOC)["wk"] == 9 and "X" not in db.read(DOC)["games"], db.read(DOC))
    db.seed(DOC, {**db.read(DOC), "wk": 8})
    LD.sync_live(db, "2026", 9, delete_field=DEL, games=games2)
    ok("3a2 even when its games happen to match: it says week 8, so it is rewritten for week 9", db.read(DOC)["wk"] == 9, db.read(DOC))
    games3 = {**games2, "G2": g("scheduled", 14, 3)}
    LD.sync_live(db, "2026", 9, delete_field=DEL, games=games3)
    ok("3b a game back to not started loses its entry", "G2" not in db.read(DOC)["games"] and "G1" in db.read(DOC)["games"], db.read(DOC))
    # REVIEW v1.76.0: the game documents read right before comparing, never
    # the run's older copy, and only merges.
    db.seed(DOC, {"wk": 9, "games": {"G1": {"status": "final", "awayScore": 24, "homeScore": 17, "winner": "DAL"}}, "x": "kept"})
    for gid, gv in {"G1": g("final", 24, 17, "DAL"), "G2": g("final", 14, 10, "DAL")}.items():
        db.seed(f"seasons/2026/games/{gid}", gv)
    stale = {"G1": g("final", 24, 17, "DAL"), "G2": g("live", 7, 0)}
    LD.sync_live(db, "2026", 9, delete_field=DEL, games=stale)
    d = db.read(DOC)
    ok("3d the Worker wrote FINAL after this run read the week: the final stays (the games are read again)", d["games"]["G2"]["status"] == "final", d["games"].get("G2"))
    ok("3e and it only merges: nothing else in the document is wiped", d.get("x") == "kept", d)
    db = FakeFirestore()
    db.seed(DOC, {"wk": 9, "games": "nonsense"})
    LD.sync_live(db, "2026", 9, delete_field=DEL, games=games2)
    ok("3c a damaged document is replaced whole", isinstance(db.read(DOC)["games"], dict) and len(db.read(DOC)["games"]) == 2, db.read(DOC))

    # archive_hint
    db = FakeFirestore()
    db.seed("pools/P1", {"name": "x"})
    ok("4a no archive at all: 'none'", AP.archive_hint(db, "P1") == "none" and db.read("pools/P1")["archive"] == "none" and db.read("pools/P1")["name"] == "x")
    db.seed("pools/P1/archive/a", {"state": "off"})
    ok("4b only an 'off' archive: 'none' (nobody can read it)", AP.archive_hint(db, "P1") == "none")
    db.seed("pools/P1/archive/b", {"state": "owner"})
    ok("4c an owner-only archive: 'owner'", AP.archive_hint(db, "P1") == "owner")
    db.seed("pools/P1/archive/c", {"state": "public"})
    ok("4d any public archive: 'public'", AP.archive_hint(db, "P1") == "public" and db.read("pools/P1")["archive"] == "public")
    # run(): --hints over every league, and a state change rewrites the hint
    db.seed("pools/P2", {"name": "y"})
    a = types.SimpleNamespace(hints=True, to=None, src=None, id=None, show=False, hide=False, off=False, remove=False, label="", note="")
    import io, contextlib
    with contextlib.redirect_stdout(io.StringIO()):
        AP.run(db, a)
    ok("4e --hints sets every league record", db.read("pools/P2")["archive"] == "none" and db.read("pools/P1")["archive"] == "public")
    a = types.SimpleNamespace(hints=False, to="P1", src=None, id="c", show=False, hide=False, off=True, remove=False, label="", note="")
    with contextlib.redirect_stdout(io.StringIO()):
        AP.run(db, a)
    ok("4f turning the public archive off rewrites the field ('owner' is left)", db.read("pools/P1")["archive"] == "owner", db.read("pools/P1"))
    a = types.SimpleNamespace(hints=False, to="P1", src=None, id="b", show=False, hide=False, off=False, remove=True, label="", note="")
    with contextlib.redirect_stdout(io.StringIO()):
        AP.run(db, a)
    ok("4g removing the last readable one: 'none'", db.read("pools/P1")["archive"] == "none", db.read("pools/P1"))
    # score_week wiring
    src = open(os.path.join(SCRIPTS, "score_week.py")).read()
    i_set = src.index("col.document(gid).set(patch, merge=True)")
    ok("5a score_week keeps its copy of the week current before syncing", src.index("current[gid] = {**old, **patch}") > i_set)
    ok("5b and syncs the scores document after the loop, never failing the run",
       src.index("n = sync_live(db, sid, week, current, delete_field=firestore.DELETE_FIELD)") > src.index("current[gid] = {**old, **patch}") and "!! live doc not updated" in src)
    return res


stub_firebase()
LSRC = open(os.path.join(SCRIPTS, "live_doc.py")).read()
ASRC = open(os.path.join(SCRIPTS, "archive_pool.py")).read()
base = suite(load("live_doc", LSRC), load("archive_pool", ASRC))
P = F = 0
for k, v in base.items():
    if k.endswith(" ::"): continue
    print(("  ok   " if v else "  FAIL ") + k + ("" if v else "  -> " + base.get(k + " ::", "")))
    P += v; F += (not v)
print(f"\n{P} passed, {F} failed")

BREAKS = [
    ("L1", "live_doc", "scheduled games written too", '    if not g or g.get("status") not in ("live", "final"):\n        return None\n', '    if not g:\n        return None\n', ["1a no document yet: written whole, with only games that have a score"]),
    ("L2", "live_doc", "written every run", "    if not out and same_week and cur is not None:\n        return 0\n", "", ["2a nothing changed: one read, no write"]),
    ("L3", "live_doc", "another week's document trusted", 'same_week = (cur or {}).get("wk") == wk', 'same_week = cur is not None', ["3a2 even when its games happen to match: it says week 8, so it is rewritten for week 9"]),
    ("L4", "live_doc", "a removed game never removed", "                out[gid] = delete_field       # a game back to not started, or another week's\n", "                pass\n", ["3b a game back to not started loses its entry"]),
    ("L6", "live_doc", "the run's old copy trusted", "    games = fresh if fresh else (games or {})", "    games = games or fresh or {}", ["3d the Worker wrote FINAL after this run read the week: the final stays (the games are read again)"]),
    ("L7", "live_doc", "a whole-document write", "    _ref(db, sid, wk).set(data, merge=True)", "    _ref(db, sid, wk).set(data)", ["3e and it only merges: nothing else in the document is wiped"]),
    ("L5", "live_doc", "a changed score not noticed", "any(h.get(k) != v for k, v in e.items())", "False", ["2b one score changed: only that game written (a merge)", "2c a document behind the games is put right in one run"]),
    ("A1", "archive_pool", "an owner-only archive reads as none", 'else "owner" if "owner" in states else "none"', 'else "none"', ["4c an owner-only archive: 'owner'"]),
    ("A2", "archive_pool", "a state change leaves the field stale", '        doc.set({"state": st}, merge=True)\n        archive_hint(db, a.to)\n', '        doc.set({"state": st}, merge=True)\n', ["4f turning the public archive off rewrites the field ('owner' is left)"]),
    ("A3", "archive_pool", "a removal leaves the field stale", "            doc.delete()\n            archive_hint(db, a.to)\n", "            doc.delete()\n", ["4g removing the last readable one: 'none'"]),
]
if not os.environ.get("NOMUT") and not F:
    print("\nOn-purpose breaks")
    caught = 0
    for bid, mod, what, a, b, want in BREAKS:
        src = LSRC if mod == "live_doc" else ASRC
        if src.count(a) != 1:
            print(f"  FAIL {bid} {what}: line not found once"); F += 1; continue
        s2 = src.replace(a, b)
        try:
            r = suite(load("live_doc", s2) if mod == "live_doc" else load("live_doc", LSRC), load("archive_pool", s2) if mod == "archive_pool" else load("archive_pool", ASRC))
        except Exception as e:
            r = {"__crash": str(e)}
        if all(r.get(n) is False for n in want):
            caught += 1; print(f"  ok   {bid} {what}: caught")
        else:
            F += 1; print(f"  FAIL {bid} {what}: NOT caught {r.get('__crash', '')}")
    print(f"\n{caught} of {len(BREAKS)} breaks caught")
sys.exit(1 if F else 0)
