#!/usr/bin/env python3
"""Backup and restore of one league (Safety, v1.57.0), against the in-memory
Firestore stand-in. Proves:
  * a backup holds the league record and every record under it, times kept
    as times, nested maps whole,
  * every collection the app or the desk writes under a league is covered,
  * a dry run (the default) changes nothing,
  * a restore puts the league back EXACTLY: changed picks go back, picks
    and players added since are removed, deleted standings come back,
  * the league as it was before the restore is saved first, and that copy
    can itself be restored,
  * no other league, and nothing outside the league, is touched,
  * a file for another league is refused.
Then part 2 breaks restore_league.py on purpose and the named checks must fail.

Run: python scripts/test/test_backup_restore.py      (NOMUT=1 skips part 2)
"""
import copy, importlib.util, io, os, re, sys, tempfile, contextlib, glob
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__)); SCRIPTS = os.path.dirname(HERE); ROOT = os.path.dirname(SCRIPTS)
sys.path.insert(0, HERE); sys.path.insert(0, SCRIPTS)
from fakestore import FakeFirestore
import backup_league as BK

RSRC = open(os.path.join(SCRIPTS, "restore_league.py"), encoding="utf-8").read()
T = datetime(2026, 11, 16, 18, 0, tzinfo=timezone.utc)


def load_restore(src):
    d = tempfile.mkdtemp(); p = os.path.join(d, "restore_league.py")
    open(p, "w", encoding="utf-8").write(src)
    spec = importlib.util.spec_from_file_location("rl_" + str(abs(hash(src))), p)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m


def world():
    db = FakeFirestore()
    for pid, name in (("L1", "Old Crew"), ("L2", "Joes Crew")):
        db.seed(f"pools/{pid}", {"season": "2026", "name": name, "ownerUid": "u_lee", "joinCode": pid + "CODE", "joins": [{"uid": "u_bob", "name": "Bob", "at": T}]})
        for u in ("u_lee", "u_bob"):
            db.seed(f"pools/{pid}/members/{u}", {"name": u[2:].title(), "joinedAt": T})
            db.seed(f"pools/{pid}/picks/{u}_G1", {"uid": u, "gameId": "G1", "wk": 11, "winner": "KC", "weight": 3, "revealAt": T})
            db.seed(f"pools/{pid}/standings/{u}", {"name": u, "weeks": {"10": {"pts": 40, "hits": 9}}, "pts": 40})
        db.seed(f"pools/{pid}/tiebreaks/u_lee_11", {"uid": "u_lee", "wk": 11, "total": 44, "revealAt": T})
        db.seed(f"pools/{pid}/private/roster", {"u_lee": {"name": "Lee", "tokens": ["t1"], "tz": "Asia/Tokyo", "prefs": {"open": True}}})
        db.seed(f"pools/{pid}/progress/11", {"u_lee": "G1"})
        db.seed(f"pools/{pid}/reveals/11", {"picks": {"u_lee": {"G1": {"w": "KC", "r": 3}}}, "count": 1})
    db.seed("seasons/2026/games/G1", {"wk": 11, "kickoff": T, "status": "final"})
    return db


def everything(db, prefix):
    return {k: copy.deepcopy(v) for k, v in db.docs.items() if "/".join(k).startswith(prefix)}


def unstamped(x):
    """v1.76.0: a restore stamps the league record with restoredAt (so phones
    re-read their picks). Everything else must match exactly."""
    out = copy.deepcopy(x)
    for k, v in out.items():
        if "/".join(k).count("/") == 1 and isinstance(v, dict):
            v.pop("restoredAt", None)
    return out


def suite(RL):
    res = {}
    def ok(n, c, x=""):
        res[n] = bool(c)
        if not c and x: res[n + " ::"] = str(x)[:300]
    db = world(); out = tempfile.mkdtemp()
    orig_l1, orig_l2, orig_games = everything(db, "pools/L1"), everything(db, "pools/L2"), everything(db, "seasons")
    with contextlib.redirect_stdout(io.StringIO()):
        done, failed = BK.backup(db, "2026", out)
    ok("every league in the season is saved, one file each", sorted(done) == ["L1", "L2"] and not failed and os.path.exists(os.path.join(out, "L1.json")), done)
    snap = BK.load(os.path.join(out, "L1.json"))
    ok("the file holds the league record and every record under it", snap["pool"]["name"] == "Old Crew" and len(snap["parts"]["picks"]) == 2
       and snap["parts"]["private"]["roster"]["u_lee"]["tokens"] == ["t1"] and snap["parts"]["reveals"]["11"]["count"] == 1, snap["parts"].keys())
    ok("times come back as times, nested ones too", snap["parts"]["picks"]["u_lee_G1"]["revealAt"] == T and snap["pool"]["joins"][0]["at"] == T)
    fi = os.path.join(ROOT, "firebase-init.js"); wk = glob.glob(os.path.join(ROOT, "worker", "*.js"))
    src = (open(fi, encoding="utf-8").read() if os.path.exists(fi) else "") + "".join(open(p, encoding="utf-8").read() for p in wk)
    used = set(re.findall(r"'pools', [A-Za-z.]+, '([A-Za-z]+)'", src)) | set(re.findall(r"pools/\$\{[a-z]+\}/([a-z]+)", src))
    missing = sorted(used - set(BK.PARTS) - {"usage"})
    ok("every collection the app or the desk writes under a league is in the backup", src and not missing, missing or "firebase-init.js not found")

    # Something goes wrong in L1: a pick changed, a pick and a player added, a standing deleted, the roster wiped.
    db.seed("pools/L1/picks/u_bob_G1", {"uid": "u_bob", "gameId": "G1", "wk": 11, "winner": "DEN", "weight": 9, "revealAt": T})
    db.seed("pools/L1/picks/u_eve_G1", {"uid": "u_eve", "gameId": "G1", "wk": 11, "winner": "KC", "weight": 1, "revealAt": T})
    db.seed("pools/L1/members/u_eve", {"name": "Eve"})
    db.seed("pools/L1/picks/u_lee_G1", {"uid": "u_lee", "gameId": "G1", "wk": 11, "winner": "KC", "weight": 3, "revealAt": T, "extra": "added since"})
    db.collection("pools").document("L1").collection("standings").document("u_bob").delete()
    db.seed("pools/L1/private/roster", {})
    db.seed("pools/L1", {"season": "2026", "name": "Renamed by mistake"})
    db.seed("pools/L2/picks/u_bob_G1", {"uid": "u_bob", "gameId": "G1", "wk": 11, "winner": "DEN", "weight": 2, "revealAt": T})
    l2_now = everything(db, "pools/L2")
    broken = everything(db, "pools/L1")

    p = RL.plan(db, snap)
    ok("the dry run says what would change", p["picks"] == {"put": 0, "change": 2, "delete": 1} and p["members"]["delete"] == 1 and p["standings"]["put"] == 1 and p["pool"] == "change", p)
    ok("and the dry run changes nothing", everything(db, "pools/L1") == broken)
    import fakestore as _fsm
    order = []; _set0 = _fsm.DocumentRef.set
    def _rec(self, data, merge=False):
        order.append(("/".join(self.path), "restoredAt" in (data or {}))); return _set0(self, data, merge)
    _fsm.DocumentRef.set = _rec
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            RL.restore(db, snap, out, stamp="X")
    finally:
        _fsm.DocumentRef.set = _set0
    ok("v1.76.0 the stamp is written after every record", bool(order) and order[-1] == ("pools/L1", True) and sum(1 for o in order if o[1]) == 1, order[-3:])
    stamp = (everything(db, "pools/L1").get(("pools", "L1")) or {}).get("restoredAt")
    ok("v1.76.0 and the league record is stamped restoredAt, for the phones", stamp is not None, str(stamp))
    ok("the league is put back exactly as it was backed up", unstamped(everything(db, "pools/L1")) == orig_l1,
       sorted(set(map("/".join, everything(db, "pools/L1"))) ^ set(map("/".join, orig_l1))))
    ok("no other league is touched (its own change since stays)", everything(db, "pools/L2") == l2_now)
    ok("nothing outside the league is touched", everything(db, "seasons") == orig_games)
    before = os.path.join(out, "L1.before-restore-X.json")
    ok("the league as it was before the restore is saved first", os.path.exists(before) and BK.load(before)["pool"]["name"] == "Renamed by mistake")
    with contextlib.redirect_stdout(io.StringIO()):
        RL.restore(db, BK.load(before), tempfile.mkdtemp(), stamp="Y")
    ok("and that copy undoes the restore", unstamped(everything(db, "pools/L1")) == broken)
    return res


BREAKS = [
    ("R1", "records added since are left behind", "            if doc.id not in want:\n                col.document(doc.id).delete(); d += 1\n", "            pass\n",
     ["the league is put back exactly as it was backed up"]),
    ("R2", "records are merged, not put back whole", "            col.document(did).set(data); n += 1", "            col.document(did).set(data, merge=True); n += 1",
     ["the league is put back exactly as it was backed up"]),
    ("R3", "no copy of the league before restoring", "        save(snapshot(db, pid), path)\n", "        pass\n",
     ["the league as it was before the restore is saved first"]),
    ("R4", "the league record itself is not put back", "    ref.set(snap[\"pool\"])\n", "", ["the league is put back exactly as it was backed up"]),
    ("R5", "v1.76.0 no restoredAt stamp", "    ref.set({\"restoredAt\": datetime.now(timezone.utc)}, merge=True)\n", "", ["v1.76.0 and the league record is stamped restoredAt, for the phones"]),
    ("R6", "v1.76.0 stamped before the picks are back", "    ref.set(snap[\"pool\"])\n", "    ref.set(snap[\"pool\"])\n    ref.set({\"restoredAt\": datetime.now(timezone.utc)}, merge=True)\n", ["v1.76.0 the stamp is written after every record"]),
]

P_ = F_ = 0
def say(g, n, x=""):
    global P_, F_
    if g: P_ += 1; print("  ok   " + n)
    else: F_ += 1; print("  FAIL " + n + (("  -> " + x) if x else ""))
print("1. Backup and restore, as they are")
base = suite(load_restore(RSRC))
for k, v in base.items():
    if not k.endswith(" ::"): say(v, k, base.get(k + " ::", ""))
if not os.environ.get("NOMUT"):
    print("\n2. Broken on purpose: the named checks must fail")
    for bid, what, find, rep, expect in BREAKS:
        if RSRC.count(find) != 1: say(False, f"{bid} {what}", "find did not match once"); continue
        try: r = suite(load_restore(RSRC.replace(find, rep)))
        except Exception as e: r = {}; print(f"       ({bid} crashed the suite: {e})")
        missed = [x for x in expect if r.get(x) is not False] if r else []
        say(not missed, f"{bid} {what}: caught by {len(expect)} named check(s)", "NOT caught by: " + " | ".join(missed))
print(f"\n{P_} passed, {F_} failed"); sys.exit(1 if F_ else 0)
