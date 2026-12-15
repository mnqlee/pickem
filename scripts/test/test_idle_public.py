#!/usr/bin/env python3
"""v1.78.0 a public pool gives back the seats of players who have stopped.

score_week.py, once a week is over, removes from each PUBLIC pool anyone
with no picks in each of the last three finished weeks (idle_public).
Proves, against the in-memory Firestore stand-in:
  * three weeks in a row with picked 0: removed, the same as leaving: the
    membership goes, the league keeps them as a former player (idle) with
    their name, the roster copies lose them, the index says they left;
  * two weeks off, or a pick in any of the three: kept;
  * weeks before someone joined never count (no record, no removal);
  * a private league is never touched; nor is a week still being played;
  * the other players and their standings are untouched.
Then breaks score_week.py on purpose and the named checks must fail.

Run: python scripts/test/test_idle_public.py      (NOMUT=1 skips part 2)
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
from fakestore import FakeFirestore, DELETE_FIELD, Increment
sys.modules["firebase_admin.firestore"].DELETE_FIELD = DELETE_FIELD
sys.modules["firebase_admin.firestore"].Increment = Increment

SRC = open(os.path.join(SCRIPTS, "score_week.py"), encoding="utf-8").read()
UTC = timezone.utc
T = datetime(2026, 11, 16, 1, 0, tzinfo=UTC)
WK = 11
GAMES = [("2026_W11_BUF_MIA", "BUF", "MIA", 24, 17), ("2026_W11_KC_DEN", "KC", "DEN", 20, 23)]


def load(src):
    f = tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8")
    f.write(src); f.close()
    spec = importlib.util.spec_from_file_location("sw_" + str(abs(hash(src))), f.name)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


def rec(picked):
    return {"pts": 0, "hits": 0, "mode": "confidence", "perfect": False, "picked": picked}


def league(db, pid, public):
    db.seed(f"pools/{pid}", {"season": "2026", "name": pid, "public": public, "ownerUid": "" if public else "boss",
                             "joins": [{"uid": f"{pid}_gone", "name": "Gone"}, {"uid": f"{pid}_keep", "name": "Keep"}]})
    people = {
        "gone": {"9": rec(0), "10": rec(0)},             # 9 and 10 off; this week (11) they pick nothing either
        "keep": {"9": rec(2), "10": rec(2)},             # picks every week
        "two": {"9": rec(3), "10": rec(0)},              # only two weeks off (10 and 11)
        "late": {"10": rec(0)},                          # joined in week 10
        "old": {"9": {"pts": 0, "hits": 0}, "10": {"pts": 0, "hits": 0}},   # records from before the count
        "newbie": {"9": rec(0), "10": rec(0)},           # joined after week 9 kicked off (the scorer wrote 0s anyway)
        "back": {"9": rec(0), "10": rec(0), "12": rec(2)},   # picked again in week 12; week 11 scored again later
    }
    roster = {}
    for who, weeks in people.items():
        u = f"{pid}_{who}"
        db.seed(f"pools/{pid}/members/{u}", {"name": who.title(), "joinedAt": T - timedelta(days=10 if who == "newbie" else 40)})
        db.seed(f"pools/{pid}/standings/{u}", {"name": who.title(), "weeks": weeks, "pts": 0})
        db.seed(f"plays/{u}/leagues/{pid}", {"season": "2026", "public": public})
        roster[u] = {"name": who.title()}
    db.seed(f"pools/{pid}/snapshots/roster", {"v": 1, "count": len(roster), "members": roster})
    db.seed(f"pools/{pid}/private/roster", {u: {"email": "x"} for u in roster})
    # this week's picks: keep picks both games; two, gone, late, old pick nothing
    for gid, away, home, a, h in GAMES:
        db.seed(f"pools/{pid}/picks/{pid}_keep_{gid}", {"uid": f"{pid}_keep", "gameId": gid, "wk": WK, "winner": away, "weight": 1 if gid.endswith("MIA") else 2})


def world(final=True):
    db = FakeFirestore()
    for k, (gid, away, home, a, h) in enumerate(GAMES):
        g = {"wk": WK, "away": away, "home": home, "kickoff": T + timedelta(hours=k), "awayScore": a, "homeScore": h}
        if final or k == 0:
            g.update({"status": "final", "winner": away if a > h else home})
        else:
            g.update({"status": "in"})
        db.seed(f"seasons/2026/games/{gid}", g)
    db.seed("seasons/2026/meta/schedule", {"games": [{"id": f"g{w}", "wk": w, "kickoff": T - timedelta(days=7 * (WK - w))} for w in range(1, 19)]})
    league(db, "PUB", True)
    league(db, "PRV", False)
    return db


def suite(sw):
    res = {}
    def ok(name, cond, extra=""):
        res[name] = bool(cond)
        if not cond and extra: res[name + " ::"] = str(extra)[:300]
    db = world()
    with contextlib.redirect_stdout(io.StringIO()):
        sw.score_pools(db, "2026", WK)
    m = lambda pid, w: db.read(f"pools/{pid}/members/{pid}_{w}") is not None
    pd = db.read("pools/PUB") or {}
    ok("three weeks with no picks in a public pool: the seat is given back", not m("PUB", "gone"))
    ok("someone who picks is kept", m("PUB", "keep"))
    ok("two weeks off is not three", m("PUB", "two"))
    ok("weeks before someone joined do not count", m("PUB", "late"))
    ok("old records with no picked count never remove anyone", m("PUB", "old"))
    ok("a week that started before they joined never counts against them", m("PUB", "newbie"))
    ok("an old week scored again never removes someone who has picked since", m("PUB", "back"))
    f = (pd.get("former") or {}).get("PUB_gone") or {}
    ok("the league keeps them as a former player, with their name, marked idle", f.get("name") == "Gone" and f.get("idle") is True and f.get("del") is False and isinstance(f.get("at"), datetime), f)
    ok("they come off the join list", [j.get("uid") for j in pd.get("joins") or []] == ["PUB_keep"], pd.get("joins"))
    ro = db.read("pools/PUB/snapshots/roster") or {}
    ok("the roster copy loses them and its count goes down by one", "PUB_gone" not in (ro.get("members") or {}) and ro.get("count") == 6, ro)
    ok("no more reminders: off the private roster", "PUB_gone" not in (db.read("pools/PUB/private/roster") or {}))
    pl = db.read("plays/PUB_gone/leagues/PUB") or {}
    ok("the index says they left", pl.get("left") is True and pl.get("idle") is True and pl.get("public") is True, pl)
    st = db.read("pools/PUB/standings/PUB_gone") or {}
    ok("their past weeks stay in the standings", set((st.get("weeks") or {}).keys()) >= {"9", "10", "11"}, st)
    ok("a private league is never touched", all(m("PRV", w) for w in ("gone", "keep", "two", "late", "old")) and not (db.read("pools/PRV") or {}).get("former"))
    # a week still being played
    db2 = world(final=False)
    with contextlib.redirect_stdout(io.StringIO()):
        sw.score_pools(db2, "2026", WK)
    ok("nobody is removed while the week is still being played", db2.read("pools/PUB/members/PUB_gone") is not None)
    # Week 2: not three weeks yet
    db3 = FakeFirestore(); league(db3, "PUB", True)
    ok("before Week 3 nobody can have missed three weeks", sw.idle_public(db3, "PUB", 2, delete_field=DELETE_FIELD, increment=Increment) == [])
    # a join lands between the read and the write: the count is added to, not set
    db5 = world()
    real = db5.batch
    def joined_first():
        b = real(); c0 = b.commit
        def commit():
            r = db5.read("pools/PUB/snapshots/roster"); r["count"] = r["count"] + 1; db5.seed("pools/PUB/snapshots/roster", r)
            c0()
        b.commit = commit; return b
    with contextlib.redirect_stdout(io.StringIO()):
        sw.score_pools(db5, "2026", WK)
    db5.batch = joined_first
    db5.seed("pools/PUB/members/PUB_keep", {"name": "Keep", "joinedAt": T - timedelta(days=40)})
    db5.seed("pools/PUB/standings/PUB_two", {"name": "Two", "weeks": {"9": rec(0), "10": rec(0), "11": rec(0)}})
    sw.idle_public(db5, "PUB", WK, delete_field=DELETE_FIELD, increment=Increment)
    ok("a join that lands while seats are given back is not lost from the count", (db5.read("pools/PUB/snapshots/roster") or {}).get("count") == 6, db5.read("pools/PUB/snapshots/roster"))
    db4 = world()
    db4.seed("pools/PRV/standings/PRV_gone", {"name": "Gone", "weeks": {"9": rec(0), "10": rec(0), "11": rec(0)}, "pts": 0})
    ok("asked directly about a private league, it removes nobody", sw.idle_public(db4, "PRV", WK, delete_field=DELETE_FIELD, increment=Increment) == [] and db4.read("pools/PRV/members/PRV_gone") is not None)
    return res


BREAKS = [
    ("D1", "private leagues too", '    if pd.get("public") is not True or week < IDLE_WEEKS:\n        return []', '    if week < IDLE_WEEKS:\n        return []', ["asked directly about a private league, it removes nobody"]),
    ("D2", "two weeks is enough", "        keys = [str(w) for w in range(last - IDLE_WEEKS + 1, last + 1)]", "        keys = [str(w) for w in range(last - 1, last + 1)]", ["two weeks off is not three"]),
    ("D3", "a missing week counts as missed", 'if all(isinstance(ws.get(k), dict) and ws[k].get("picked") == 0 for k in keys):', 'if all(not isinstance(ws.get(k), dict) or ws[k].get("picked") == 0 for k in keys):', ["weeks before someone joined do not count"]),
    ("D4", "no former record", '    patch = {"former": {u: {"name": str(members[u].get("name") or "")[:40], "at": at, "del": False, "idle": True} for u in gone}}', '    patch = {}', ["the league keeps them as a former player, with their name, marked idle"]),
    ("D5", "the roster copy keeps them", '            b.set(roster_ref, {"members": {u: dfield for u in inr}, "count": inc(-len(inr))}, merge=True)\n', '            pass\n', ["the roster copy loses them and its count goes down by one"]),
    ("D11", "the count is set, not added to", '"count": inc(-len(inr))}', '"count": max(0, len(mem) - len(inr))}', ["a join that lands while seats are given back is not lost from the count"]),
    ("D12", "weeks before joining count", '        if joined is not None and any(starts.get(int(k)) is not None and starts[int(k)] < joined for k in keys):\n            continue\n', '', ["a week that started before they joined never counts against them"]),
    ("D13", "only the week being scored", "        last = max([week] + nums)", "        last = week", ["an old week scored again never removes someone who has picked since"]),
    ("D6", "mid-week removal", 'if (pool.to_dict() or {}).get("public") is True and len(finals) == len(games):', 'if (pool.to_dict() or {}).get("public") is True:', ["nobody is removed while the week is still being played"]),
    ("D7", "the index not told", '        b.set(db.collection("plays").document(u).collection("leagues").document(pid),\n              {"season": str(pd.get("season") or ""), "at": at, "left": True, "gone": False, "public": True, "idle": True})\n', '', ["the index says they left"]),
    ("D8", "membership kept", "        b.delete(pref.collection(\"members\").document(u))\n", "", ["three weeks with no picks in a public pool: the seat is given back"]),
    ("D9", "still reminded", "    if drop:\n        b.set(priv_ref, {u: dfield for u in drop}, merge=True)\n", "", ["no more reminders: off the private roster"]),
    ("D10", "join list keeps them", '        patch["joins"] = [j for j in joins if not (isinstance(j, dict) and j.get("uid") in gone)]', '        pass', ["they come off the join list"]),
]

P_ = F_ = 0
def say(good, name, extra=""):
    global P_, F_
    if good: P_ += 1; print("  ok   " + name)
    else: F_ += 1; print("  FAIL " + name + (("  -> " + str(extra)) if extra else ""))

print("1. Idle seats in public pools, as they are")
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
            say(False, f"{bid} {what}", "crashed: " + str(e)[:160]); continue
        missed = [x for x in expect if r.get(x) is not False]
        say(not missed, f"{bid} {what}: caught by {len(expect)} named check{'s' if len(expect) > 1 else ''}", "NOT caught by: " + " | ".join(missed))
print(f"\n{P_} passed, {F_} failed")
sys.exit(1 if F_ else 0)
