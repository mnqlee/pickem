#!/usr/bin/env python3
"""switch_v185.py (moving live onto the league build), against the in-memory
Firestore stand-in, on a small made-up league shaped exactly like live's:
a pool record with no seats, joins, races, notice or archive hint; members,
picks, tiebreakers and standings as the old app wrote them; no copies.

Proves: look writes nothing; write adds the league index, the schedule, the
roster and standings copies, every started week's reveals and the archive
hint, and changes nothing that was there; verify passes on the result and
fails on each kind of mismatch; a pick for a game not yet kicked off is
never put in the reveals. Part 2 breaks switch_v185.py on purpose and the
named checks must fail. (rehearse_v185.py runs the same on a copy of the
real league.)

Run: python scripts/test/test_switch_v185.py      (NOMUT=1 skips part 2)
"""
import copy, json, importlib.util, io, os, sys, tempfile, types, contextlib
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

SRC = open(os.path.join(SCRIPTS, "switch_v185.py"), encoding="utf-8").read()
UTC = timezone.utc
NOW = datetime.now(UTC)
D = timedelta(days=1)


def load(src):
    f = tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8")
    f.write(src); f.close()
    spec = importlib.util.spec_from_file_location("sw185_" + str(abs(hash(src))), f.name)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


def world():
    db = FakeFirestore()
    db.seed("pools/P1", {"name": "Weekly NFL Pick'em", "season": "2026", "joinCode": "MAIN26", "ownerUid": "u_lee",
                         "scoringHistory": [{"mode": "confidence", "week": 1}]})
    db.seed("joinCodes/MAIN26", {"poolId": "P1"})
    for i, (u, n) in enumerate((("u_lee", "Lee"), ("u_ann", "Ann"), ("u_bob", "Bob"))):
        db.seed(f"pools/P1/members/{u}", {"name": n, "code": "MAIN26", "joinedAt": NOW - 90 * D + i * D, "photo": None,
                                           **({"rivals": ["u_ann"]} if u == "u_bob" else {})})
        db.seed(f"pools/P1/standings/{u}", {"name": n, "pts": 30 + i, "weeks": {"1": 10 + i, "2": 20}, "hits": 5, "perfectWeeks": [], "updatedAt": NOW - D})
    db.seed("pools/P1/standings/_weeks", {"1": {"pts": 12, "winners": [{"uid": "u_bob", "name": "Bob"}], "seconds": [], "secondPts": 0}})
    db.seed("pools/P1/private/roster", {"u_lee": {"name": "Lee", "tz": "Asia/Tokyo"}})
    g = lambda gid, wk, kick, **x: db.seed(f"seasons/2026/games/{gid}", {"wk": wk, "kickoff": kick, "away": gid.split("_")[2], "home": gid.split("_")[3], **x})
    g("2026_W1_AAA_BBB", 1, NOW - 20 * D, status="final", winner="AAA", awayScore=21, homeScore=7, spread="AAA -3")
    g("2026_W2_CCC_DDD", 2, NOW - 13 * D, status="final", winner="DDD", awayScore=3, homeScore=10)
    g("2026_W3_EEE_FFF", 3, NOW + 2 * D, status="scheduled", spread="EEE -1")
    db.seed("seasons/2026/games/2026_W3_BAD_DOC", {"spread": "X"})      # a malformed document: no kickoff, no week
    for u in ("u_lee", "u_ann", "u_bob"):
        db.seed(f"pools/P1/picks/{u}_2026_W1_AAA_BBB", {"uid": u, "gameId": "2026_W1_AAA_BBB", "wk": 1, "winner": "AAA", "weight": 2, "revealAt": NOW - 20 * D, "updatedAt": NOW - 21 * D})
        db.seed(f"pools/P1/picks/{u}_2026_W2_CCC_DDD", {"uid": u, "gameId": "2026_W2_CCC_DDD", "wk": 2, "winner": "CCC", "weight": 1, "revealAt": NOW - 13 * D, "updatedAt": NOW - 14 * D})
        db.seed(f"pools/P1/picks/{u}_2026_W3_EEE_FFF", {"uid": u, "gameId": "2026_W3_EEE_FFF", "wk": 3, "winner": "EEE", "weight": 1, "revealAt": NOW + 2 * D, "updatedAt": NOW - D})
    # A pick cleared before kickoff stays as a document with no team: it is not a pick.
    db.seed("pools/P1/picks/u_ann_2026_W2_CCC_DDD", {"uid": "u_ann", "gameId": "2026_W2_CCC_DDD", "wk": 2, "winner": None, "weight": None, "revealAt": NOW - 13 * D})
    db.seed("pools/P1/tiebreaks/u_ann_1", {"uid": "u_ann", "wk": 1, "gameId": "2026_W1_AAA_BBB", "total": 30, "revealAt": NOW - 20 * D})
    return db


def S(db):
    return {"/".join(k): v for k, v in db.docs.items()}


def run(m, fn, db):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        r = getattr(m, fn)(db, "2026")
    return r, out.getvalue()


def suite(m):
    res = {}
    def ok(n, c, x=""):
        res[n] = bool(c)
        if not c and x: res[n + " ::"] = x
    db = world(); before = copy.deepcopy(S(db))
    r, t = run(m, "look", db)
    ok("look says what is missing", "MISSING" in t and "3 entries missing" in t, t[-300:])
    ok("look writes nothing", S(db) == before)
    r, t = run(m, "verify", db)
    ok("verify fails before the switch", r == 1 and "the schedule document is missing" in t, t[-300:])
    r, t = run(m, "write", db)
    after = S(db)
    ok("write adds everyone to the league index", all(f"plays/{u}/leagues/P1" in after for u in ("u_lee", "u_ann", "u_bob")), t[-300:])
    ok("the index entry keeps when they joined", after.get("plays/u_bob/leagues/P1", {}).get("at") == before["pools/P1/members/u_bob"]["joinedAt"])
    sch = after.get("seasons/2026/meta/schedule") or {}
    ok("write adds the schedule, every proper game and only those", sorted(g["id"] for g in sch.get("games", [])) == ["2026_W1_AAA_BBB", "2026_W2_CCC_DDD", "2026_W3_EEE_FFF"], sch)
    ok("write adds the roster copy, every member", sorted((after.get("pools/P1/snapshots/roster") or {}).get("members", {})) == ["u_ann", "u_bob", "u_lee"])
    ok("write adds the standings copy, every row", sorted((after.get("pools/P1/snapshots/standings") or {}).get("rows", {})) == ["_weeks", "u_ann", "u_bob", "u_lee"])
    rv1, rv2 = after.get("pools/P1/reveals/1") or {}, after.get("pools/P1/reveals/2") or {}
    ok("write adds each started week's reveals, and a cleared pick is not one", rv1.get("count") == 3 and rv2.get("count") == 2 and "u_ann" not in (rv2.get("picks") or {}), [rv1.get("count"), rv2.get("count")])
    ok("a revealed tiebreaker is in its week", (rv1.get("tbs") or {}).get("u_ann") == [30, "2026_W1_AAA_BBB"], rv1.get("tbs"))
    ok("a week not kicked off gets no reveals: no pick is shown early", "pools/P1/reveals/3" not in after)
    ok("write adds the archive hint", (after.get("pools/P1") or {}).get("archive") == "none")
    ok("write changes nothing that was there (the league record gains only its hint and its room)",
       all(after.get(k) == v for k, v in before.items() if k != "pools/P1") and {a: b for a, b in after["pools/P1"].items() if a not in ("archive", "maxPlayers")} == before["pools/P1"])
    ok("a league with no room set gets 40, never fewer than it has", (after.get("pools/P1") or {}).get("maxPlayers") == 40)
    r, t = run(m, "verify", db)
    ok("verify passes after the switch", r == 0 and "ALL CHECKS PASSED" in t, t[-500:])
    def tamper(path, f):
        d = copy.deepcopy(db.docs[tuple(path.split("/"))]); keep = db.docs[tuple(path.split("/"))]
        f(d); db.docs[tuple(path.split("/"))] = d
        r, t = run(m, "verify", db); db.docs[tuple(path.split("/"))] = keep
        return r, t
    r, t = tamper("pools/P1/snapshots/standings", lambda d: d["rows"]["u_ann"].__setitem__("pts", 99))
    ok("verify fails on a standings copy one row off", r == 1 and "standings row(s) differ" in t, t[-300:])
    r, t = tamper("pools/P1/snapshots/roster", lambda d: d["members"]["u_bob"].__setitem__("name", "Bobby"))
    ok("verify fails on a roster copy with a different name", r == 1 and "roster copy differs" in t, t[-300:])
    r, t = tamper("pools/P1/reveals/1", lambda d: d["picks"]["u_lee"].__setitem__("2026_W1_AAA_BBB", ["BBB", 2]))
    ok("verify fails on a revealed pick with the wrong team", r == 1 and "week 1 reveals differ" in t, t[-300:])
    r, t = tamper("seasons/2026/meta/schedule", lambda d: d["games"][0].__setitem__("winner", "ZZZ"))
    ok("verify fails on a schedule game that differs", r == 1 and "differ in the schedule" in t, t[-300:])
    r, t = tamper("seasons/2026/games/2026_W2_CCC_DDD", lambda d: d.__setitem__("awayScore", 99))
    ok("verify fails when a game changed after the copy was made", r == 1 and "differ in the schedule" in t, t[-300:])
    keep = db.docs.pop(("plays", "u_ann", "leagues", "P1"), None)
    r, t = run(m, "verify", db)
    if keep is not None: db.docs[("plays", "u_ann", "leagues", "P1")] = keep
    ok("verify fails when someone is missing from the index", r == 1 and "missing from the league index" in t, t[-300:])
    keep = db.docs.pop(("joinCodes", "MAIN26"))
    r, t = run(m, "verify", db); db.docs[("joinCodes", "MAIN26")] = keep
    ok("verify fails when the join code no longer leads to the league", r == 1 and "does not lead to it" in t, t[-300:])
    r, t = run(m, "write", db); r2, t2 = run(m, "verify", db)
    ok("safe to run twice", r == 0 and r2 == 0, t2[-300:])
    ok("no em dash in anything printed", "—" not in t + t2)
    import contextlib as _c, io as _io
    _o = _io.StringIO()
    with _c.redirect_stdout(_o):
        rr = m.verify(db, "2025", log=print)
    ok("verify with a season that has no league fails and says so", rr == 1 and "no league found for season 2025" in _o.getvalue(), _o.getvalue()[-200:])
    db2 = world(); db2.docs[("pools", "P1")] = {**db2.docs[("pools", "P1")], "maxPlayers": 50}
    run(m, "write", db2)
    ok("a room already set is never changed", db2.docs[("pools", "P1")].get("maxPlayers") == 50, db2.docs[("pools", "P1")].get("maxPlayers"))
    # The key must be for the project named: live and the test copy never mixed.
    import tempfile
    d = tempfile.mkdtemp(); kf = os.path.join(d, "k.json")
    with open(kf, "w") as f: json.dump({"project_id": "proj-alpha"}, f)
    said = []
    ok("a key for another project is refused before anything is read", m.key_matches(kf, "proj-beta", log=said.append) is False and "STOPPED" in " ".join(said), said)
    ok("the right project is named and allowed", m.key_matches(kf, "proj-alpha", log=said.append) is True and "Project: proj-alpha" in said[-1], said)
    ok("a missing key file is refused", m.key_matches(os.path.join(d, "none.json"), "proj-beta", log=said.append) is False, said)
    return res


BREAKS = [
    ("S1", "the index is not written", "    backfill_plays.write(db, season, todo, log=lambda m: log(\"  league index: \" + m))\n", "",
     ["write adds everyone to the league index"]),
    ("S2", "reveals for every week, started or not", "        if k is not None and k <= now and isinstance(g.get(\"wk\"), int):", "        if k is not None and isinstance(g.get(\"wk\"), int):",
     ["a week not kicked off gets no reveals: no pick is shown early"]),
    ("S3", "verify ignores standings values", "            off = [u for u in rows if _norm((st.get(\"rows\") or {}).get(u)) != _norm(rows[u])]", "            off = []",
     ["verify fails on a standings copy one row off"]),
    ("S4", "verify ignores roster values", "            check(_norm(rd.get(\"members\") or {}) == _norm(members), f\"{pid}: the roster copy differs from the member records\")\n", "",
     ["verify fails on a roster copy with a different name"]),
    ("S5", "verify ignores revealed teams", "            check(_norm(got) == _norm(want), ", "            check(True or _norm(got) == _norm(want), ",
     ["verify fails on a revealed pick with the wrong team"]),
    ("S6", "verify only counts schedule games", "        diff = [gid for gid, g in usable.items() if gid in sg and _norm({k: v for k, v in sg[gid].items() if k != \"id\"}) != _norm(g)]", "        diff = []",
     ["verify fails on a schedule game that differs", "verify fails when a game changed after the copy was made"]),
    ("S7", "verify does not look at the index", "        check(not missing, f\"{pid}: {len(missing)} member(s) missing from the league index\")\n", "",
     ["verify fails when someone is missing from the index"]),
    ("S8", "verify does not look at the join code", "            check(jc.exists and (jc.to_dict() or {}).get(\"poolId\") == pid, f\"{pid}: its join code {code} does not lead to it\")\n", "",
     ["verify fails when the join code no longer leads to the league"]),
    ("S10", "any key is taken", "    if have != project:\n", "    if False:\n",
     ["a key for another project is refused before anything is read"]),
    ("S11", "no room set", "            db.collection(\"pools\").document(pid).set({\"maxPlayers\": cap}, merge=True)\n", "",
     ["a league with no room set gets 40, never fewer than it has", "verify passes after the switch"]),
    ("S12", "room over a number already set", "        if not (isinstance(p.get(\"maxPlayers\"), int) and p[\"maxPlayers\"] > 0):\n", "        if True:\n",
     ["a room already set is never changed"]),
    ("S13", "no league counts as passed", "    check(bool(pools), f\"no league found for season {season}\")\n", "",
     ["verify with a season that has no league fails and says so"]),
    ("S9", "no archive hint", "        h = archive_pool.archive_hint(db, pid)\n", "        h = None\n",
     ["write adds the archive hint"]),
]

P_ = F_ = 0
def say(good, name, extra=""):
    global P_, F_
    if good: P_ += 1; print("  ok   " + name)
    else: F_ += 1; print("  FAIL " + name + (("  -> " + str(extra)[:300]) if extra else ""))

print("1. The switch-over script as it is")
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
            say(False, f"{bid} {what}", f"crashed instead of failing its checks: {e}"); continue
        missed = [x for x in expect if r.get(x) is not False]
        say(not missed, f"{bid} {what}: caught by {len(expect)} named check(s)", "NOT caught by: " + " | ".join(missed))
print(f"\n{P_} passed, {F_} failed")
sys.exit(1 if F_ else 0)
