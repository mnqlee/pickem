#!/usr/bin/env python3
"""v1.72.0 PLAYERS WHO LEFT, THROUGH THE REAL SCORER (Fable's list n19, slice 3).

    python scripts/test/former_sim.py          # exits 1 on failure
    python scripts/test/former_sim.py --mut    # also breaks the scorer on purpose

A player who leaves keeps their picks, so nobody else's place changes, and
the phone keeps counting them. The scorer must count exactly the same
people, or a week re-scored after a correction names a different winner
than the app shows. The league record's `former` map names them; a deleted
account is "Former player"; they get no result push.
"""

import contextlib
import io
import os
import sys
import types
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from fakestore import FakeFirestore                      # noqa: E402

fb = types.ModuleType("firebase_admin")
fb._apps = {}
fb.initialize_app = lambda *a, **k: None
fb.credentials = types.ModuleType("firebase_admin.credentials")
fb.credentials.Certificate = lambda *a, **k: None
fb.firestore = types.ModuleType("firebase_admin.firestore")
fb.firestore.client = lambda *a, **k: None
msg = types.ModuleType("firebase_admin.messaging")
msg.send = lambda *a, **k: "ok"
for n in ("Message", "Notification", "WebpushConfig", "WebpushFCMOptions", "WebpushNotification"):
    setattr(msg, n, lambda **k: k)
fb.messaging = msg
for k, v in {"firebase_admin": fb, "firebase_admin.credentials": fb.credentials,
             "firebase_admin.firestore": fb.firestore, "firebase_admin.messaging": msg}.items():
    sys.modules[k] = v

SEASON, POOL = "2026", "p"
START = datetime(2026, 9, 10, tzinfo=timezone.utc)


def run(score_week):
    db = FakeFirestore()
    games = [("2026_W1_A_B", "B"), ("2026_W1_C_D", "C")]
    for i, (gid, win) in enumerate(games):
        a, h = gid.split("_")[2], gid.split("_")[3]
        db.seed(f"seasons/{SEASON}/games/{gid}", {"wk": 1, "away": a, "home": h,
                "kickoff": START + timedelta(hours=i), "status": "final",
                "awayScore": 20 if win == a else 10, "homeScore": 20 if win == h else 10, "winner": win})
    db.seed(f"pools/{POOL}", {"season": SEASON, "name": "Crew", "ownerUid": "u_a",
            "scoringHistory": [{"week": 1, "mode": "confidence"}],
            "former": {"u_c": {"name": "Cal", "at": 1, "del": False},
                       "u_d": {"name": "Dee", "at": 1, "del": True},
                       "u_e": {"name": "Never Played", "at": 1, "del": False},
                       "u_b": {"name": "Bob Old", "at": 1, "del": False},   # left, then came back
                       "bad": "not a map",
                       # deleted WHILE this run went: still in members as the run read them
                       "u_x": {"name": None, "at": 1, "del": True}}})
    for u, n in (("u_a", "Ann"), ("u_b", "Bob"), ("u_x", "Xavier")):
        db.seed(f"pools/{POOL}/members/{u}", {"name": n})
    db.seed(f"pools/{POOL}/private/roster", {"u_a": {"tokens": ["t1"]}, "u_b": {"tokens": ["t2"]}, "u_x": {"tokens": ["tx"]},
                                              "u_c": {"tokens": ["stale"]}})
    # (uid, [pick for game 0, pick for game 1], weights)
    picks = {"u_a": (["B", "D"], [2, 1]),       # 1 right, the 2
             "u_b": (["A", "D"], [2, 1]),       # none right
             "u_c": (["B", "C"], [2, 1]),       # both right: the week's winner
             "u_d": (["A", "C"], [2, 1]),       # 1 right, the 1
             "u_x": (["B", "C"], [2, 1])}       # both right: shares the week with Cal
    for u, (ws, rk) in picks.items():
        for (gid, _), w, r in zip(games, ws, rk):
            db.seed(f"pools/{POOL}/picks/{u}_{gid}", {"uid": u, "wk": 1, "gameId": gid,
                    "winner": w, "weight": r, "updatedAt": START})
    with contextlib.redirect_stdout(io.StringIO()):
        reports = score_week.score_pools(db, SEASON, 1)
    return db, reports


def checks(score_week):
    db, reports = run(score_week)
    out = {}
    st = lambda u: db.read(f"pools/{POOL}/standings/{u}") or {}
    pay = lambda r: score_week.pay(r, 2)
    out["1 a player who left is still scored, under their own name"] = st("u_c").get("name") == "Cal" and st("u_c").get("pts") == pay(2) + pay(1)
    out["2 a deleted account is scored as Former player"] = st("u_d").get("name") == "Former player" and st("u_d").get("pts") == pay(1)
    wk = (db.read(f"pools/{POOL}/standings/_weeks") or {}).get("1") or {}
    wn = sorted((w["uid"], w["name"]) for w in (wk.get("winners") or []))
    out["3 the week's winner is the same one the phone shows, even though they left"] = ("u_c", "Cal") in wn
    out["4 second place counts them too"] = wk.get("seconds") == [{"uid": "u_d", "name": "Former player"}]
    rep = next((r for r in reports if r.get("pool") == POOL), {})
    res = {r["uid"]: r for r in (rep.get("results") or [])}
    out["5 nobody who left gets a result push"] = "u_c" in res and res["u_c"]["tokens"] == [] and res["u_d"]["tokens"] == [] and res["u_a"]["tokens"] == ["t1"]
    out["6 someone who came back is scored once, under their name now"] = st("u_b").get("name") == "Bob" and list(res).count("u_b") == 1
    out["7 a bad former entry is ignored"] = "bad" not in res
    out["8 an account deleted while the run went: no name on its standings, the week's winners, or the result push"] = (
        st("u_x").get("name") == "Former player" and ("u_x", "Former player") in wn and "Xavier" not in str(wk)
        and "Xavier" not in rep.get("winners", []) and res.get("u_x", {}).get("tokens") == [])
    out["9 the season standings copy names no deleted account"] = "Xavier" not in str(db.read(f"pools/{POOL}/snapshots/standings") or {}) and bool(db.read(f"pools/{POOL}/snapshots/standings"))
    return out


def main():
    import score_week
    ok = True
    for n, v in checks(score_week).items():
        print(("  ok   " if v else "  FAIL ") + n)
        ok &= v
    if "--mut" in sys.argv:
        src = open(os.path.join(ROOT, "scripts", "score_week.py")).read()
        muts = [("S1", "people who left are not scored",
                 '    for fu, f in (pd.get("former") or {}).items():\n        if fu in members',
                 '    for fu, f in ({}).items():\n        if fu in members',
                 ["1 a player who left is still scored, under their own name", "3 the week's winner is the same one the phone shows, even though they left"]),
                ("S2", "a deleted account keeps a name",
                 'nm = "Former player" if f.get("del") else', 'nm = "Former player" if False else',
                 ["2 a deleted account is scored as Former player"]),
                ("S3", "someone who came back is overwritten",
                 "        if fu in members or not isinstance(f, dict):", "        if not isinstance(f, dict):",
                 ["6 someone who came back is scored once, under their name now"]),
                ("S4", "a stale roster entry still pushes to someone who left",
                 'entry = {} if members[uid].get("former") else (roster_doc.get(uid) or {})', 'entry = roster_doc.get(uid) or {}',
                 ["5 nobody who left gets a result push"]),
                ("S5", "a delete during the run leaves the name", "                gone = scrub_deleted(db, pool.id)\n", "                gone = set()\n",
                 ["8 an account deleted while the run went: no name on its standings, the week's winners, or the result push", "9 the season standings copy names no deleted account"]),
                ("S6", "the season copy is not rebuilt", "        snap_ref.set(standings_doc.document(standings_doc.current_rows(db, pid)))", "        pass",
                 ["9 the season standings copy names no deleted account"])]
        muts[1] = ("S2", "a deleted account keeps a name (both the scoring and the sweep)",
                   [('nm = "Former player" if f.get("del") else', 'nm = "Former player" if False else'), ("                gone = scrub_deleted(db, pool.id)\n", "                gone = set()\n")],
                   None, ["2 a deleted account is scored as Former player"])
        for mid, what, find, rep, want in muts:
            pairs = find if isinstance(find, list) else [(find, rep)]
            if any(src.count(f) != 1 for f, _ in pairs):
                print(f"  FAIL {mid} {what}: find string must match exactly once"); ok = False; continue
            msrc = src
            for f, r in pairs:
                msrc = msrc.replace(f, r)
            mod = types.ModuleType("score_week_mut")
            mod.__file__ = os.path.join(ROOT, "scripts", "score_week.py")
            exec(compile(msrc, mod.__file__, "exec"), mod.__dict__)
            r = checks(mod)
            missed = [c for c in want if r.get(c) is not False]
            print(("  ok   " if not missed else "  FAIL ") + f"{mid} {what}: caught" + ("" if not missed else "  <- NOT caught by: " + " | ".join(missed)))
            ok &= not missed
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
