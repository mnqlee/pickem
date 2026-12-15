"""Each week's revealed picks as ONE document: pools/{pool}/reveals/{wk}.

WHY. Every app open read everyone's revealed picks one document each:
27 players x 5 kicked-off games is 135 reads on a Sunday open, and a
finished week's Grid 27 x 14 = 378. The app now reads this one document
and asks Firestore live only for picks revealed AFTER it (see revealDoc
in firebase-init.js).

WHAT IT HOLDS.
    wk        the week
    through   every pick with revealAt <= through is in `picks`
    picks     {uid: {gameId: [winner, weight]}}   (cleared picks left out)
    count     how many entries `picks` holds, so a damaged document is
              detected and ignored by the app
    tbs       v1.76.0: the week's tiebreakers with revealAt <= through, as
              {uid: [total, gameId]}, and tbCount, checked the same way.
              The app reads them here instead of one document per player.
    held      v1.76.0: how many picks or tiebreakers at or before the
              cutoff were left out because their game's kickoff moved later
              (they can still change). The app skips its live read when
              this is 0 and no kickoff falls after `through`, so it must
              never say 0 while something was held back.
    builtAt

THE ONE RULE THAT KEEPS IT HONEST. A pick can still change until its
game kicks off (firestore.rules), so `through` is never allowed to reach a
pick whose game has not kicked off. Normally revealAt IS the kickoff, so
that never bites. It does when a kickoff moves later after people picked
(a flexed game): their picks keep the old revealAt and can still be
edited. Then `through` stops just before the earliest such pick and the
app reads those live, exactly as it did before this document existed.
If a game ALREADY covered here later moves its kickoff out, the document
is rebuilt from scratch rather than patched.

`through` also stays MARGIN behind the clock, so a pick written in the
last moments before a kickoff on a slow connection is never missed.

COST TO KEEP IT. A full build reads the week's revealed picks once. After
that each run reads this document, the week's kickoffs (the schedule
document, one read) and only the picks revealed since `through` (usually
none: one read), and writes only when something changed. Built for every
pool of the season. Never fails a scoring run: see score_week.py.

    python scripts/reveal_doc.py --season 2026 --week 9
    python scripts/reveal_doc.py --season 2026 --through-week 9   (backfill)
"""
from datetime import datetime, timedelta, timezone

MARGIN = timedelta(seconds=90)
EPS = timedelta(milliseconds=1)


def _ref(db, pid, wk):
    return db.collection("pools").document(pid).collection("reveals").document(str(wk))


def _dt(t):
    """Firestore timestamps come back as datetimes; tolerate millis."""
    if t is None:
        return None
    if isinstance(t, datetime):
        return t if t.tzinfo else t.replace(tzinfo=timezone.utc)
    if hasattr(t, "timestamp"):
        return datetime.fromtimestamp(t.timestamp(), timezone.utc)
    return datetime.fromtimestamp(float(t) / 1000, timezone.utc)


def week_kickoffs(db, sid, wk):
    """{gameId: kickoff} for the week. The schedule document first (one
    read); the games themselves if it is missing or broken."""
    snap = db.collection("seasons").document(str(sid)).collection("meta").document("schedule").get()
    cur = snap.to_dict() if snap.exists else None
    games = (cur or {}).get("games")
    if isinstance(games, list) and (cur or {}).get("count") == len(games):
        return {g["id"]: _dt(g.get("kickoff")) for g in games if g.get("wk") == wk and g.get("id")}
    return {d.id: _dt((d.to_dict() or {}).get("kickoff"))
            for d in db.collection("seasons").document(str(sid)).collection("games")
                       .where("wk", "==", wk).stream()}


def _valid(cur, wk):
    if not cur or cur.get("wk") != wk or _dt(cur.get("through")) is None:
        return False
    picks = cur.get("picks")
    if not isinstance(picks, dict):
        return False
    n = 0
    for gs in picks.values():
        if not isinstance(gs, dict):
            return False
        for p in gs.values():
            if not isinstance(p, list) or not p or p[0] is None:
                return False
            n += 1
    if cur.get("count") != n:
        return False
    # v1.76.0: a document without tiebreakers is valid (an older one) but is
    # rebuilt whole, so they are added from the start of the week.
    tbs = cur.get("tbs")
    if not isinstance(tbs, dict) or cur.get("tbCount") != len(tbs):
        return False
    return all(isinstance(t, list) and len(t) == 2 for t in tbs.values())


def build_reveals(db, pid, wk, kickoffs, now=None, full=False):
    """Bring pools/{pid}/reveals/{wk} up to date. Returns "unchanged",
    "patched" or "rebuilt"."""
    now = now or datetime.now(timezone.utc)
    cutoff = now - MARGIN
    ref = _ref(db, pid, wk)
    snap = ref.get()
    cur = snap.to_dict() if snap.exists else None

    def moved_out(gid):
        k = kickoffs.get(gid)
        return k is not None and k > now          # not kicked off: still editable

    incremental = (not full) and _valid(cur, wk) and not any(
        moved_out(gid) for gs in cur["picks"].values() for gid in gs) and not any(
        moved_out(t[1]) for t in cur["tbs"].values())
    if incremental:
        lo = _dt(cur["through"])
        picks = {u: dict(gs) for u, gs in cur["picks"].items()}
        tbs = {u: list(t) for u, t in cur["tbs"].items()}
    else:
        lo, picks, tbs = None, {}, {}

    q = db.collection("pools").document(pid).collection("picks").where("wk", "==", wk)
    if lo is not None:
        q = q.where("revealAt", ">", lo)
    q = q.where("revealAt", "<=", cutoff)
    found = []
    for d in q.stream():
        v = d.to_dict() or {}
        ra = _dt(v.get("revealAt"))
        if ra is None or not v.get("uid") or not v.get("gameId"):
            continue
        found.append((ra, v))

    # v1.76.0 the week's tiebreakers, split at the same moment.
    tq = db.collection("pools").document(pid).collection("tiebreaks").where("wk", "==", wk)
    if lo is not None:
        tq = tq.where("revealAt", ">", lo)
    tq = tq.where("revealAt", "<=", cutoff)
    tfound = []
    for d in tq.stream():
        v = d.to_dict() or {}
        ra = _dt(v.get("revealAt"))
        if ra is None or not v.get("uid") or not v.get("gameId") or not isinstance(v.get("total"), int):
            continue
        tfound.append((ra, v))

    # The earliest pick or tiebreaker that can still change stops the
    # document there.
    through = cutoff
    for ra, v in found + tfound:
        if moved_out(v["gameId"]):
            through = min(through, ra - EPS)
    if lo is not None and through < lo:          # cannot happen; be safe
        return build_reveals(db, pid, wk, kickoffs, now, full=True)
    held = sum(1 for ra, v in found + tfound if ra > through)

    for ra, v in sorted(tfound, key=lambda x: x[0]):
        if ra <= through:
            tbs[v["uid"]] = [v["total"], v["gameId"]]

    for ra, v in sorted(found, key=lambda x: x[0]):
        if ra > through:
            continue
        u, g = v["uid"], v["gameId"]
        if v.get("winner") is None:              # a cleared pick
            picks.get(u, {}).pop(g, None)
            if u in picks and not picks[u]:
                del picks[u]
            continue
        picks.setdefault(u, {})[g] = [v["winner"], v.get("weight") or 0]

    count = sum(len(gs) for gs in picks.values())
    # Nothing new revealed: leave it. A `through` that lags behind the clock
    # costs the app nothing, because the live part only ever returns picks
    # revealed after it, and there are none, or they would be in `picks`.
    if incremental and picks == cur["picks"] and tbs == cur["tbs"] and cur.get("held") == held:
        return "unchanged"
    ref.set({"wk": wk, "through": through, "picks": picks, "count": count,
             "tbs": tbs, "tbCount": len(tbs), "held": held,
             "builtAt": datetime.now(timezone.utc)})
    return "patched" if incremental else "rebuilt"


def drop_uid(db, pid, uid):
    """Take one player out of every reveals document of a pool. For
    remove_member.py, which deletes their picks: the builder only ever adds
    what it finds, so without this a removed player's picks would stay in
    the documents. Returns the weeks changed."""
    changed = []
    for d in db.collection("pools").document(pid).collection("reveals").stream():
        v = d.to_dict() or {}
        picks = v.get("picks")
        tbs = v.get("tbs")
        hit = False
        if isinstance(picks, dict) and uid in picks:
            picks.pop(uid)
            v["picks"] = picks
            v["count"] = sum(len(gs) for gs in picks.values() if isinstance(gs, dict))
            hit = True
        if isinstance(tbs, dict) and uid in tbs:     # v1.76.0
            tbs.pop(uid)
            v["tbs"] = tbs
            v["tbCount"] = len(tbs)
            hit = True
        if hit:
            d.reference.set(v)
            changed.append(v.get("wk"))
    return changed


def rebuild_weeks(db, season, sid, pid, weeks, log=print):
    """Rebuild one pool's documents for these weeks from scratch (after a
    restore puts picks back)."""
    for wk in sorted(set(weeks)):
        how = build_reveals(db, pid, wk, week_kickoffs(db, sid, wk), full=True)
        log(f"  reveals doc: pool {pid} week {wk}: {how}")


def build_season(db, season, sid, weeks, full=False, log=print, now=None):
    """Every pool of `season`, every week in `weeks`. Returns {(pid, wk): how}."""
    out = {}
    pools = [p.id for p in db.collection("pools").where("season", "==", str(season)).stream()]
    for wk in weeks:
        kick = week_kickoffs(db, sid, wk)
        for pid in pools:
            how = build_reveals(db, pid, wk, kick, now=now, full=full)
            out[(pid, wk)] = how
            log(f"  reveals doc: pool {pid} week {wk}: {how}")
    return out


if __name__ == "__main__":
    import argparse, os
    import firebase_admin
    from firebase_admin import credentials, firestore
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", required=True)
    ap.add_argument("--week", type=int)
    ap.add_argument("--through-week", type=int, help="build weeks 1 to N (backfill)")
    ap.add_argument("--full", action="store_true", help="rebuild from scratch")
    a = ap.parse_args()
    if not (a.week or a.through_week):
        ap.error("pass --week N or --through-week N")
    key = os.environ.get("FIREBASE_SERVICE_ACCOUNT_FILE", "serviceAccount.json")
    firebase_admin.initialize_app(credentials.Certificate(key))
    db = firestore.client()
    try:
        from score_week import season_parts
        sid = season_parts(a.season)[0]
    except Exception:
        sid = a.season
    weeks = [a.week] if a.week else list(range(1, a.through_week + 1))
    build_season(db, a.season, sid, weeks, full=a.full)
    print("Done.")
