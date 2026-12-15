#!/usr/bin/env python3
"""Rehearse the v1.85.0 switch-over on a COPY of the live data, in memory.

    python scripts/test/rehearse_v185.py backups/live-2026-12-09/POOLID.json [backups/live-2026-12-09/season-2026.json]

Loads the league backup (backup_league.py) and, when given, the season
export (export_season.py) into the in-memory Firestore stand-in, then:

  1. switch_v185.py look, write, verify: every copy it writes must match
     what it copies, field for field, on the real data;
  2. writes it a SECOND time and verifies again (safe to run twice);
  3. proves it only ADDED: every document that existed before is unchanged;
  4. with the season export (real results): runs the new scorer over every
     finished week and proves no player's points, weeks, wins, seals,
     perfect weeks or places changed from what live has today.

Without the season export, the games are rebuilt from the picks (each
game's kickoff is its picks' reveal time) so steps 1 to 3 still run on the
real league; step 4 needs the real results and is skipped, and says so.
Nothing here touches the network or any real database.
"""
import copy, io, json, os, sys, types, contextlib
from datetime import datetime, timezone

for n in ("firebase_admin", "firebase_admin.credentials", "firebase_admin.firestore",
          "firebase_admin.messaging", "requests"):
    sys.modules.setdefault(n, types.ModuleType(n))
for a in ("credentials", "firestore", "messaging"):
    setattr(sys.modules["firebase_admin"], a, sys.modules["firebase_admin." + a])

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, HERE); sys.path.insert(0, SCRIPTS)
import fakestore
from fakestore import FakeFirestore
sys.modules["firebase_admin.firestore"].DELETE_FIELD = fakestore.DELETE_FIELD
sys.modules["firebase_admin.firestore"].Increment = fakestore.Increment
sys.modules["firebase_admin.firestore"].SERVER_TIMESTAMP = "SERVER_TIMESTAMP"

UTC = timezone.utc


def dec(v):
    if isinstance(v, dict):
        if set(v) == {"__time"}:
            return datetime.fromisoformat(v["__time"])
        return {k: dec(x) for k, x in v.items()}
    if isinstance(v, list):
        return [dec(x) for x in v]
    return v


def load(pool_path, season_path):
    db = FakeFirestore()
    P = dec(json.load(open(pool_path, encoding="utf-8")))
    pid, season = P["pool_id"], str(P["pool"].get("season") or "2026")
    db.seed(f"pools/{pid}", P["pool"])
    for part, docs in P["parts"].items():
        for did, data in docs.items():
            db.seed(f"pools/{pid}/{part}/{did}", data)
    real = False
    if season_path:
        S = dec(json.load(open(season_path, encoding="utf-8")))
        for part, docs in S["parts"].items():
            for did, data in docs.items():
                db.seed(f"seasons/{season}/{part}/{did}", data)
        for code, data in (S.get("joinCodes") or {}).items():
            db.seed(f"joinCodes/{code}", data)
        real = True
    else:
        games = {}
        for v in P["parts"]["picks"].values():
            g = games.setdefault(v["gameId"], {"wk": v["wk"], "kickoff": v["revealAt"]})
            if v["revealAt"] < g["kickoff"]:
                g["kickoff"] = v["revealAt"]
        for gid, g in games.items():
            a, h = gid.split("_")[2:4]
            db.seed(f"seasons/{season}/games/{gid}", {**g, "away": a, "home": h})
        if P["pool"].get("joinCode"):
            db.seed(f"joinCodes/{P['pool']['joinCode']}", {"poolId": pid})
    return db, pid, season, real


def everything(db):
    return {k: copy.deepcopy(v) for k, v in db.docs.items()} if hasattr(db, "docs") else copy.deepcopy(db._docs)


def quiet(fn, *a, **k):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        r = fn(*a, **k)
    return r, out.getvalue()


P_ = F_ = 0
def say(good, name, extra=""):
    global P_, F_
    if good: P_ += 1; print("  ok   " + name)
    else: F_ += 1; print("  FAIL " + name + (("  -> " + str(extra)[:400]) if extra else ""))


def main():
    if len(sys.argv) < 2:
        print(__doc__); return 2
    db, pid, season, real = load(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None)
    import switch_v185 as sw
    class View(dict):
        """The fake store's documents keyed by slash paths, read and written through."""
        def __init__(self): super().__init__((("/".join(k)), v) for k, v in db.docs.items())
    def S():
        return View()
    def put(k, v):
        db.docs[tuple(k.split("/"))] = v
    store = S()
    print(f"Rehearsal on league {pid}, season {season}: {sum(1 for k in store if k.startswith(f'pools/{pid}/members/'))} members, "
          f"{sum(1 for k in store if k.startswith(f'pools/{pid}/picks/'))} picks, "
          f"{sum(1 for k in store if k.startswith(f'seasons/{season}/games/'))} games ({'real results' if real else 'rebuilt from the picks'})")
    before = copy.deepcopy(S())

    r, text = quiet(sw.verify, db, season, log=print)
    say(r == 1 and "the schedule document is missing" in text, "before the switch, the check reports what is missing")
    r, text = quiet(sw.look, db, season, log=print)
    say("MISSING" in text and r == 0, "look reports the missing copies and writes nothing", text[-300:])
    say(S() == before, "look changed nothing")

    r, text = quiet(sw.write, db, season, log=print)
    say(r == 0, "write runs to the end", text[-400:])
    store = S()
    r, text = quiet(sw.verify, db, season, log=print)
    say(r == 0 and "ALL CHECKS PASSED" in text, "verify: every copy matches what it copies, on the real league", text[-800:])
    pk = f"pools/{pid}"
    changed = [k for k in before if k != pk and store.get(k) != before[k]]
    say(not changed, "it only ADDED: every document that was there before is exactly as it was", changed[:8])
    gained = {a: b for a, b in store[pk].items() if before[pk].get(a) != b}
    NEW = {"archive", "maxPlayers"}
    say(set(gained) <= NEW and {a: b for a, b in store[pk].items() if a not in NEW} == {a: b for a, b in before[pk].items() if a not in NEW},
        "the league record gains only its archive hint and its room (40), nothing else on it changes", gained)
    say(store[pk].get("maxPlayers") == 40, "the live pool now has room for 40, so tickets no longer read 'of 60'", store[pk].get("maxPlayers"))
    added = sorted(set(store) - set(before))
    from collections import Counter
    kinds = Counter(("plays/*/leagues" if k.startswith("plays/") else "/".join(k.split("/")[:-1]).replace(pid, "POOL")) for k in added)
    print("    added: " + ", ".join(f"{n} {k}" for k, n in sorted(kinds.items())))
    want = [f"seasons/{season}/meta/schedule", f"pools/{pid}/snapshots/roster", f"pools/{pid}/snapshots/standings"]
    say(all(k in store for k in want), "the schedule, roster and standings copies exist", [k for k in want if k not in store])
    mem = [k.split("/")[-1] for k in before if k.startswith(f"pools/{pid}/members/")]
    say(all(f"plays/{u}/leagues/{pid}" in store for u in mem), "every member is in the league index")

    snap1 = copy.deepcopy(S())
    r, text = quiet(sw.write, db, season, log=print)
    r2, text2 = quiet(sw.verify, db, season, log=print)
    store = S()
    say(r == 0 and r2 == 0, "safe to run twice: written again, still all matching", text2[-400:])
    strip = lambda d: {k: ({a: b for a, b in v.items() if a not in ("builtAt", "through")} if isinstance(v, dict) else v) for k, v in d.items()}
    say(strip(snap1) == strip(store), "the second run changed nothing but build times and how far the reveals reach")

    # A tampered copy must be caught by verify.
    rk = f"pools/{pid}/snapshots/standings"
    keep = copy.deepcopy(store[rk]); bad = copy.deepcopy(keep)
    some = next(u for u in bad["rows"] if u.startswith("u_"))
    bad["rows"][some]["pts"] = (bad["rows"][some].get("pts") or 0) + 1
    put(rk, bad)
    r, text = quiet(sw.verify, db, season, log=print)
    say(r == 1 and "standings row(s) differ" in text, "verify catches one standings point that differs")
    put(rk, keep)
    wks = sorted(int(k.split("/")[-1]) for k in store if k.startswith(f"pools/{pid}/reveals/"))
    if wks:
        vk = f"pools/{pid}/reveals/{wks[0]}"
        keep = copy.deepcopy(store[vk]); bad = copy.deepcopy(keep)
        u = next(iter(bad["picks"]))
        g = next(iter(bad["picks"][u]))
        bad["picks"][u][g] = [bad["picks"][u][g][0], (bad["picks"][u][g][1] or 0) + 1]
        put(vk, bad)
        r, text = quiet(sw.verify, db, season, log=print)
        say(r == 1 and f"week {wks[0]} reveals differ" in text, "verify catches one revealed stake that differs")
        put(vk, keep)
    r, text = quiet(sw.verify, db, season, log=print)
    say(r == 0, "and passes again once put back")

    if not real:
        print("\n  (skipped) scoring parity: needs the season export with the real results")
    else:
        import score_week
        rows0 = {k: copy.deepcopy(v) for k, v in store.items() if k.startswith(f"pools/{pid}/standings/")}
        games = [v for k, v in store.items() if k.startswith(f"seasons/{season}/games/")]
        done = sorted({g["wk"] for g in games if isinstance(g.get("wk"), int)} -
                      {g["wk"] for g in games if isinstance(g.get("wk"), int) and g.get("status") != "final"})
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            for w in done:
                score_week.score_pools(db, season, w)
        store = S()
        rows1 = {k: v for k, v in store.items() if k.startswith(f"pools/{pid}/standings/")}
        drop = lambda v: {a: b for a, b in v.items() if a not in ("updatedAt",)} if isinstance(v, dict) else v
        # What the new scorer ADDS to a week record, and nothing else: how many
        # games were picked ("picked"), and a zero week for a week with no
        # picks (live leaves that week out). Every number live has must match.
        ZERO = {"pts": 0, "hits": 0, "perfect": False, "picked": 0}
        def shape(v, other):
            v = drop(v) if isinstance(v, dict) else v
            if not isinstance(v, dict): return v
            v = copy.deepcopy(v); ws = v.get("weeks") or {}
            for wk in list(ws):
                rec = ws[wk]
                if isinstance(rec, dict): rec.pop("picked", None)
                if wk not in ((other or {}).get("weeks") or {}) and isinstance(rec, dict) and all(rec.get(a) == b for a, b in ZERO.items() if a != "picked"):
                    del ws[wk]
            return v
        added = [k for k in rows0 if drop(rows0[k]) != drop(rows1.get(k, {}))]
        diff = [k for k in rows0 if shape(rows0[k], rows0[k]) != shape(rows1.get(k, {}), rows0[k])]
        print(f"    the new scorer adds the picked count (and zero weeks) to {len(added)} of {len(rows0)} rows; points, hits, weeks won, perfect weeks and totals compared")
        def fdiff(a, b, pre=""):
            out = []
            for k in sorted(set(a) | set(b), key=str):
                x, y = a.get(k, "<none>"), b.get(k, "<none>")
                if isinstance(x, dict) and isinstance(y, dict): out += fdiff(x, y, pre + str(k) + ".")
                elif x != y: out.append(f"{pre}{k}: live {x!r} -> new {y!r}")
            return out
        if os.environ.get("PARITY_DETAIL"):
            for k in diff: print("   ", k.rsplit("/", 1)[1], rows0[k].get("name"), "|", "; ".join(fdiff(drop(rows0[k]), drop(rows1.get(k, {})))))
        say(not diff, f"scoring parity: the new scorer over weeks {done[0] if done else '-'} to {done[-1] if done else '-'} gives every player exactly the points, hits, week wins and perfect weeks live has", [(k, drop(rows0[k]), drop(rows1.get(k))) for k in diff[:2]])
        k0 = [k for k in sorted(rows0) if k.rsplit("/", 1)[1].startswith("u_") and (rows0[k].get("weeks") or {})][0]; bent = copy.deepcopy(rows1[k0]); w0 = sorted((bent.get("weeks") or {"x": {}}))[0]
        if isinstance(bent.get("weeks", {}).get(w0), dict): bent["weeks"][w0]["pts"] = (bent["weeks"][w0].get("pts") or 0) + 1
        bent2 = copy.deepcopy(rows1[k0]); bent2["pts"] = (bent2.get("pts") or 0) + 1
        say(shape(bent, rows0[k0]) != shape(rows0[k0], rows0[k0]) and shape(bent2, rows0[k0]) != shape(rows0[k0], rows0[k0]),
            "scoring parity: the comparison catches one point added to a week or to the season total")
        say(set(rows1) == set(rows0), "scoring parity: no standings row added or lost", sorted(set(rows1) ^ set(rows0))[:5])
        r, text = quiet(sw.verify, db, season, log=print)
        say(r == 0, "after scoring, every copy still matches", text[-400:])
    print(f"\n{P_} passed, {F_} failed")
    return 1 if F_ else 0


if __name__ == "__main__":
    sys.exit(main())
