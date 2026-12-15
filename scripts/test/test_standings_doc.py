#!/usr/bin/env python3
"""The season's standings as ONE document (read fix step 4, v1.60.0),
against the in-memory Firestore stand-in. Proves:
  * a scoring run writes pools/{p}/snapshots/standings in the same batch,
    and every row in it equals the standings document it copies, the
    weekly awards (_weeks) included,
  * earlier weeks already in the standings are carried, not lost,
  * a second run of the same week leaves the two still equal,
  * removing a player takes them out of it, and undoing the removal puts
    them back,
  * a league that cannot be scored writes no standings document either.
Then part 2 breaks standings_doc.py / score_week.py on purpose and the named
checks must fail.

Run: python scripts/test/test_standings_doc.py      (NOMUT=1 skips part 2)
"""
import importlib.util, io, os, sys, tempfile, types, contextlib, copy
from datetime import datetime, timedelta, timezone

for n in ("firebase_admin", "firebase_admin.credentials", "firebase_admin.firestore",
          "firebase_admin.messaging", "requests"):
    sys.modules.setdefault(n, types.ModuleType(n))
for a in ("credentials", "firestore", "messaging"):
    setattr(sys.modules["firebase_admin"], a, sys.modules["firebase_admin." + a])

HERE = os.path.dirname(os.path.abspath(__file__)); SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, HERE); sys.path.insert(0, SCRIPTS)
from fakestore import FakeFirestore

SW = open(os.path.join(SCRIPTS, "score_week.py"), encoding="utf-8").read()
SD = open(os.path.join(SCRIPTS, "standings_doc.py"), encoding="utf-8").read()
RM = open(os.path.join(SCRIPTS, "remove_member.py"), encoding="utf-8").read()
BF = open(os.path.join(SCRIPTS, "backfill_snapshots.py"), encoding="utf-8").read()
RD = open(os.path.join(SCRIPTS, "roster_doc.py"), encoding="utf-8").read()
RD_OVERRIDE = [None]
UTC = timezone.utc
T = datetime(2026, 11, 16, 1, 0, tzinfo=UTC)
GAMES = [("2026_W11_BUF_MIA", "BUF", "MIA", 24, 17), ("2026_W11_KC_DEN", "KC", "DEN", 20, 23), ("2026_W11_SF_SEA", "SF", "SEA", 27, 24)]


def load(name, src, sd_src):
    d = tempfile.mkdtemp()
    open(os.path.join(d, "standings_doc.py"), "w", encoding="utf-8").write(sd_src)
    for extra in ("reveal_doc.py", "schedule_doc.py", "roster_doc.py"):
        p = os.path.join(SCRIPTS, extra)
        src_x = RD_OVERRIDE[0] if extra == "roster_doc.py" and RD_OVERRIDE[0] else open(p, encoding="utf-8").read()
        open(os.path.join(d, extra), "w", encoding="utf-8").write(src_x)
    f = os.path.join(d, name); open(f, "w", encoding="utf-8").write(src)
    sys.path.insert(0, d)
    for m in ("standings_doc", "reveal_doc", "schedule_doc", "roster_doc"): sys.modules.pop(m, None)
    spec = importlib.util.spec_from_file_location(name[:-3] + "_" + str(abs(hash(src + sd_src))), f)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m, d


def world(poison=False):
    db = FakeFirestore()
    for k, (gid, away, home, a, h) in enumerate(GAMES):
        db.seed(f"seasons/2026/games/{gid}", {"wk": 11, "away": away, "home": home, "status": "final",
                "awayScore": a, "homeScore": h, "winner": away if a > h else home, "kickoff": T + timedelta(hours=k)})
    for pid, name in (("L1", "Alpha"),) + ((("L2", "Bravo"),) if poison else ()):
        db.seed(f"pools/{pid}", {"season": "2026", "name": name})
        for i, uid in enumerate(("a", "b", "c")):
            u = f"{pid}_{uid}"
            db.seed(f"pools/{pid}/members/{u}", {"name": f"{name} {uid.upper()}"})
            db.seed(f"pools/{pid}/standings/{u}", {"name": f"{name} {uid.upper()}", "weeks": {"10": {"pts": 10 + i, "hits": 2, "mode": "confidence", "perfect": False}}, "pts": 10 + i, "hits": 2})
            for k, (gid, away, home, _a, _h) in enumerate(GAMES):
                db.seed(f"pools/{pid}/picks/{u}_{gid}", {"uid": u, "gameId": gid, "wk": 11, "winner": home if (i + k) % 2 else away, "weight": 3 - k})
            db.seed(f"pools/{pid}/tiebreaks/{u}_11", {"uid": u, "wk": 11, "gameId": GAMES[-1][0], "total": 40 + i})
        if pid == "L2":
            db.seed(f"pools/{pid}/tiebreaks/{pid}_c_11", {"uid": f"{pid}_c", "wk": 11, "gameId": GAMES[-1][0]})
    return db


def coll(db, pid):
    return {d.id: d.to_dict() for d in db.collection("pools").document(pid).collection("standings").stream()}


def suite(sw, sd_src, rm_src):
    res = {}
    def ok(n, c, x=""):
        res[n] = bool(c)
        if not c and x: res[n + " ::"] = str(x)[:400]
    db = world(poison=True)
    with contextlib.redirect_stdout(io.StringIO()):
        sw.score_pools(db, "2026", 11)
    doc = db.read("pools/L1/snapshots/standings")
    c = coll(db, "L1")
    ok("a scoring run writes the one-document standings", bool(doc) and doc.get("v") == 1)
    ok("every row equals the standings document it copies", bool(doc) and doc.get("rows") == c, (doc or {}).get("rows"))
    ok("the weekly awards (_weeks) are in it", bool(doc) and "_weeks" in (doc.get("rows") or {}))
    ok("its count says how many rows it holds", bool(doc) and doc.get("count") == len(c) == 4, (doc or {}).get("count"))
    ok("earlier weeks are carried, not lost", bool(doc) and all("10" in (r.get("weeks") or {}) and "11" in (r.get("weeks") or {}) for k, r in doc["rows"].items() if k != "_weeks"))
    ok("a league that cannot be scored writes no standings document", not db.read("pools/L2/snapshots/standings"))
    with contextlib.redirect_stdout(io.StringIO()):
        sw.score_pools(db, "2026", 11)
    doc2 = db.read("pools/L1/snapshots/standings")
    ok("a second run of the same week leaves the two equal", bool(doc2) and doc2.get("rows") == coll(db, "L1"))
    # removal and undo
    rm, _d = load("remove_member.py", rm_src, sd_src)
    found = rm.collect(db, "L1", "L1_b")
    with contextlib.redirect_stdout(io.StringIO()):
        rm.remove(db, "L1", "L1_b", found)
    d3 = db.read("pools/L1/snapshots/standings") or {}
    ok("removing a player takes them out of it", "L1_b" not in (d3.get("rows") or {}) and d3.get("rows") == coll(db, "L1"), list((d3.get("rows") or {}).keys()))
    r3 = db.read("pools/L1/snapshots/roster") or {}
    mem = lambda: {d.id: d.to_dict() for d in db.collection("pools").document("L1").collection("members").stream()}
    ok("roster: removing a player rebuilds the one-document roster without them", r3.get("members") == mem() and r3.get("count") == 2 and "L1_b" not in (r3.get("members") or {}), r3)
    with contextlib.redirect_stdout(io.StringIO()):
        rm.restore(db, {"pool": "L1", "uid": "L1_b", "data": rm._jsonable(found)})
    d4 = db.read("pools/L1/snapshots/standings") or {}
    ok("undoing the removal puts them back", "L1_b" in (d4.get("rows") or {}) and d4.get("rows") == coll(db, "L1"))
    r4 = db.read("pools/L1/snapshots/roster") or {}
    ok("roster: undoing the removal puts them back in the roster", r4.get("members") == mem() and r4.get("count") == 3, r4)
    # the backfill writes both, from what is there, for every league of the season
    bf, _d = load("backfill_snapshots.py", BF, sd_src)
    db.docs.pop(("pools", "L1", "snapshots", "roster"), None); db.docs.pop(("pools", "L1", "snapshots", "standings"), None)
    db.seed("pools/OLD", {"season": "2025", "name": "Old"}); db.seed("pools/OLD/members/x", {"name": "X"})
    with contextlib.redirect_stdout(io.StringIO()):
        bf.run(db, "2026", False)
    ok("backfill: looking changes nothing", not db.read("pools/L1/snapshots/roster"))
    with contextlib.redirect_stdout(io.StringIO()):
        bf.run(db, "2026", True)
    ok("backfill: writes both documents for each league of the season", (db.read("pools/L1/snapshots/roster") or {}).get("members") == mem() and (db.read("pools/L1/snapshots/standings") or {}).get("rows") == coll(db, "L1") and (db.read("pools/L2/snapshots/roster") or {}).get("count") == 3)
    ok("backfill: last season is left alone", not db.read("pools/OLD/snapshots/roster"))
    # someone joins between the rebuild's read and its write: the copy must not stay short
    rd = sys.modules["roster_doc"]; real = rd.members; calls = {"n": 0}
    def racy(db_, pid_):
        out = real(db_, pid_); calls["n"] += 1
        if calls["n"] == 1: db_.seed(f"pools/{pid_}/members/L1_late", {"name": "Late"})
        return out
    rd.members = racy
    try: rd.rebuild(db, "L1")
    finally: rd.members = real
    ok("roster: a join during a rebuild leaves no short copy behind (it is deleted)", not db.read("pools/L1/snapshots/roster"))
    # a removal that fails part way: the copies were cleared first
    rm2, _d2 = load("remove_member.py", rm_src, sd_src)
    with contextlib.redirect_stdout(io.StringIO()): bf.run(db, "2026", True)
    found2 = rm2.collect(db, "L1", "L1_c")
    rm2.drop_copies(db, "L1")
    ok("remove: the copies are cleared before anything else changes", not db.read("pools/L1/snapshots/roster") and not db.read("pools/L1/snapshots/standings"))
    return res


BREAKS = [
    ("S1", "score_week", "never written", "            pend.append(pending_write(db, pool.id, pend))\n", "", ["a scoring run writes the one-document standings"]),
    ("S2", "standings_doc", "this run's writes are left out", "    for ref, data, merge in pend:\n        p = _parts(ref)", "    for ref, data, merge in []:\n        p = _parts(ref)",
     ["every row equals the standings document it copies"]),
    ("S4", "standings_doc", "the count is wrong", '"count": len(rows),', '"count": len(rows) - 1,', ["its count says how many rows it holds"]),
    ("S5", "remove_member", "removal leaves the copy alone", "        from standings_doc import rebuild\n        rebuild(db, pid)\n    except Exception as e:\n        print(f\"  !! standings document not updated: {e}\")\n    try:\n        from roster_doc", "        pass\n    except Exception as e:\n        print(f\"  !! standings document not updated: {e}\")\n    try:\n        from roster_doc",
     ["removing a player takes them out of it"]),
    ("S8", "remove_member", "removal leaves the roster copy alone", "        from roster_doc import rebuild as rebuild_roster\n        rebuild_roster(db, pid)\n    except Exception as e:\n        print(f\"  !! roster document not updated: {e}\")\n\n\ndef drop_progress", "        pass\n    except Exception as e:\n        print(f\"  !! roster document not updated: {e}\")\n\n\ndef drop_progress",
     ["roster: removing a player rebuilds the one-document roster without them"]),
    ("S9", "remove_member", "undo leaves the roster copy alone", "    if True:\n        try:\n            from roster_doc import rebuild as rebuild_roster", "    if False:\n        try:\n            from roster_doc import rebuild as rebuild_roster",
     ["roster: undoing the removal puts them back in the roster"]),
    ("S10", "roster_doc", "a short copy after a racing join is kept", "    if len(members(db, pid)) != len(ms):\n        drop(db, pid)\n        return -1\n", "",
     ["roster: a join during a rebuild leaves no short copy behind (it is deleted)"]),
    ("S11", "remove_member", "copies not cleared first", "        try:\n            __import__(mod).drop(db, pid)", "        try:\n            pass",
     ["remove: the copies are cleared before anything else changes"]),
    ("S6", "remove_member", "undo leaves the copy alone", "    try:\n        from standings_doc import rebuild\n        rebuild(db, pid)\n    except Exception as e:\n        print(f\"  !! standings document not updated: {e}\")\n    if True:", "    if True:",
     ["undoing the removal puts them back"]),
    ("S7", "score_week", "written after the batch, outside it", "            pend.append(pending_write(db, pool.id, pend))\n", "            pending_write(db, pool.id, pend)[0].set({'v': 1, 'rows': {}, 'count': 0})\n",
     ["every row equals the standings document it copies"]),
]

P_ = F_ = 0
def say(good, name, extra=""):
    global P_, F_
    if good: P_ += 1; print("  ok   " + name)
    else: F_ += 1; print("  FAIL " + name + (("  -> " + str(extra)) if extra else ""))

def build(sw_src=SW, sd_src=SD, rm_src=RM):
    sw, _ = load("score_week.py", sw_src, sd_src)
    return suite(sw, sd_src, rm_src)

print("1. The one-document standings as it is")
base = build()
for k, v in base.items():
    if not k.endswith(" ::"): say(v, k, base.get(k + " ::", ""))
if not os.environ.get("NOMUT"):
    print("\n2. Broken on purpose: the named checks must fail")
    for bid, which, what, find, rep, expect in BREAKS:
        src = {"score_week": SW, "standings_doc": SD, "remove_member": RM, "roster_doc": RD}[which]
        if src.count(find) != 1: say(False, f"{bid} {what}", f"find matched {src.count(find)} times"); continue
        try:
            if which == "roster_doc":
                RD_OVERRIDE[0] = src.replace(find, rep); r = build()
            else:
                kw = {"score_week": "sw_src", "standings_doc": "sd_src", "remove_member": "rm_src"}[which]
                r = build(**{kw: src.replace(find, rep)})
        except Exception as e: say(False, f"{bid} {what}", f"crashed: {type(e).__name__}: {e}"); continue
        finally: RD_OVERRIDE[0] = None
        missed = [x for x in expect if r.get(x) is not False]
        say(not missed, f"{bid} {what}: caught by {len(expect)} named check(s)", "NOT caught by: " + " | ".join(missed))
print(f"\n{P_} passed, {F_} failed")
sys.exit(1 if F_ else 0)
