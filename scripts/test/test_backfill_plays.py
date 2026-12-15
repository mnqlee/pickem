#!/usr/bin/env python3
"""The "leagues I play in" backfill (v1.59.0), against the in-memory
Firestore stand-in. Proves:
  * every member of every league this season gets an entry, with the time
    they joined,
  * an entry already there is left exactly as it is,
  * last season's leagues are left alone,
  * nothing outside plays/ is written, and nothing is ever removed,
  * the default run changes nothing, and running twice adds nothing more.
Then part 2 breaks backfill_plays.py on purpose and the named checks must fail.

Run: python scripts/test/test_backfill_plays.py      (NOMUT=1 skips part 2)
"""
import copy, importlib.util, io, os, sys, tempfile, contextlib
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__)); SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from fakestore import FakeFirestore
SRC = open(os.path.join(SCRIPTS, "backfill_plays.py"), encoding="utf-8").read()
T = datetime(2026, 9, 1, 12, 0, tzinfo=timezone.utc); OLD = datetime(2026, 11, 1, tzinfo=timezone.utc)


def load(src):
    d = tempfile.mkdtemp(); p = os.path.join(d, "backfill_plays.py"); open(p, "w", encoding="utf-8").write(src)
    spec = importlib.util.spec_from_file_location("bf_" + str(abs(hash(src))), p)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m


def world():
    db = FakeFirestore()
    db.seed("pools/A", {"season": "2026", "name": "Old Crew"})
    db.seed("pools/B", {"season": "2026", "name": "Sunday Crew"})
    db.seed("pools/Z", {"season": "2025", "name": "Last Year"})
    for pid, uids in (("A", ["u_lee", "u_bob"]), ("B", ["u_bob", "u_cy"]), ("Z", ["u_old"])):
        for u in uids:
            db.seed(f"pools/{pid}/members/{u}", {"name": u[2:], "joinedAt": T, "code": pid})
    db.seed("plays/u_cy/leagues/B", {"season": "2026", "at": OLD, "keep": True})
    db.seed("pools/A/picks/u_lee_1", {"winner": "KC"})
    return db


def suite(m):
    res = {}
    def ok(n, c, x=""):
        res[n] = bool(c)
        if not c and x: res[n + " ::"] = x
    db = world(); before = copy.deepcopy(db.docs)
    todo = m.plan(db, "2026")
    ok("look only: nothing is written", db.docs == before)
    ok("it finds the three missing entries", sorted((u, p) for u, p, _ in todo) == [("u_bob", "A"), ("u_bob", "B"), ("u_lee", "A")], sorted((u, p) for u, p, _ in todo))
    with contextlib.redirect_stdout(io.StringIO()):
        m.write(db, "2026", todo)
    g = lambda u, p: db.read(f"plays/{u}/leagues/{p}")
    ok("every member of every league this season has an entry", all(g(u, p) for u, p in (("u_lee", "A"), ("u_bob", "A"), ("u_bob", "B"), ("u_cy", "B"))))
    ok("each entry carries the season and when they joined", g("u_bob", "A") == {"season": "2026", "at": T}, g("u_bob", "A"))
    ok("an entry already there is left exactly as it was", g("u_cy", "B") == {"season": "2026", "at": OLD, "keep": True}, g("u_cy", "B"))
    ok("last season's league is left alone", not g("u_old", "Z"))
    changed = {k for k in set(db.docs) | set(before) if db.docs.get(k) != before.get(k)}
    ok("nothing outside plays/ is written and nothing is removed", all(k[0] == "plays" for k in changed) and set(before) <= set(db.docs), sorted(changed))
    ok("running again finds nothing more to add", m.plan(db, "2026") == [])
    return res


BREAKS = [
    ("B1", "existing entries are overwritten", "            if not ref.get().exists:\n", "            if True:\n", ["an entry already there is left exactly as it was"]),
    ("B2", "every season is filled", '    for pool in db.collection("pools").where("season", "==", str(season)).stream():', '    for pool in db.collection("pools").stream():', ["last season's league is left alone"]),
    ("B3", "the join time is lost", '"at": at or datetime.now(timezone.utc)', '"at": datetime.now(timezone.utc)', ["each entry carries the season and when they joined"]),
    ("B4", "written under the league instead", 'ref = db.collection("plays").document(uid).collection("leagues").document(pid)\n            b.set', 'ref = db.collection("pools").document(pid).collection("plays").document(uid)\n            b.set', ["every member of every league this season has an entry", "nothing outside plays/ is written and nothing is removed"]),
]

P_ = F_ = 0
def say(good, name, extra=""):
    global P_, F_
    if good: P_ += 1; print("  ok   " + name)
    else: F_ += 1; print("  FAIL " + name + (("  -> " + str(extra)) if extra else ""))

print("1. The backfill as it is")
base = suite(load(SRC))
for k, v in base.items():
    if not k.endswith(" ::"): say(v, k, base.get(k + " ::", ""))
if not os.environ.get("NOMUT"):
    print("\n2. Broken on purpose: the named checks must fail")
    for bid, what, find, rep, expect in BREAKS:
        if SRC.count(find) != 1: say(False, f"{bid} {what}", f"find matched {SRC.count(find)} times"); continue
        try: r = suite(load(SRC.replace(find, rep)))
        except Exception as e: say(False, f"{bid} {what}", f"crashed: {e}"); continue
        missed = [x for x in expect if r.get(x) is not False]
        say(not missed, f"{bid} {what}: caught by {len(expect)} named check(s)", "NOT caught by: " + " | ".join(missed))
print(f"\n{P_} passed, {F_} failed")
sys.exit(1 if F_ else 0)
