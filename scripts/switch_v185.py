"""Move a season's leagues onto the v1.85.0 build: look, write, then prove it.

WHY. The live pool was made before the league build. The new app and desk
read several one-document copies (the schedule, each league's roster and
standings, each week's revealed picks) and an index of the leagues each
person plays in. Every one of them falls back to the old reads when it is
missing, so nothing breaks without them, but every open costs ten times
the reads and the commissioner screens have nothing to list. This writes
them all, in one command, using the same functions the scorer and the desk
use afterwards to keep them current.

IT ONLY ADDS. No member, pick, tiebreaker, standing, game or league record
is changed or removed. Every document written is a copy or an index that
the old app never reads, so going back to the old app needs nothing undone.

THREE MODES (LIVE_PROJECT is the live Firebase project id, as in firebase.json)
    python scripts/switch_v185.py --season 2026 --project LIVE_PROJECT            look: say what is missing, change nothing
    python scripts/switch_v185.py --season 2026 --project LIVE_PROJECT --write    write what is missing (safe to run twice)
    python scripts/switch_v185.py --season 2026 --project LIVE_PROJECT --verify   prove every copy matches what it copies

--verify reads everything and compares field for field: the schedule against
every game, each roster against every member, each standings copy against
every standings row, each week's reveals against every pick and tiebreaker
revealed by then, the index against every member, and each league's join
code. It ends with ALL CHECKS PASSED, or lists what does not match and exits
with 1. It writes nothing.
"""
import argparse
import json
import os
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def _dt(t):
    if t is None:
        return None
    if isinstance(t, datetime):
        return t if t.tzinfo else t.replace(tzinfo=timezone.utc)
    try:
        return datetime.fromtimestamp(t.timestamp(), timezone.utc)
    except Exception:
        return None


def _norm(v):
    """A value as plain data, so a copy and its source compare equal whatever
    timestamp type the client library handed back."""
    if isinstance(v, dict):
        return {k: _norm(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_norm(x) for x in v]
    d = _dt(v) if (isinstance(v, datetime) or hasattr(v, "timestamp")) and not isinstance(v, (int, float, bool, str)) else None
    return d.isoformat() if d else v


DEFAULT_MAX_PLAYERS = 40   # worker/league.js MAX_PLAYERS: a new league's room


def pools_of(db, season):
    return [(p.id, p.to_dict() or {}) for p in db.collection("pools").where("season", "==", str(season)).stream()]


def sid_of(season):
    try:
        from score_week import season_parts
        return season_parts(season)[0]
    except Exception:
        return str(season)


def weeks_started(db, sid, now):
    """Every week with at least one game already kicked off."""
    ws = set()
    for d in db.collection("seasons").document(sid).collection("games").stream():
        g = d.to_dict() or {}
        k = _dt(g.get("kickoff"))
        if k is not None and k <= now and isinstance(g.get("wk"), int):
            ws.add(g["wk"])
    return sorted(ws)


def look(db, season, log=print):
    import backfill_plays
    sid = sid_of(season)
    sref = db.collection("seasons").document(sid)
    todo = backfill_plays.plan(db, season)
    log(f"Season {season}")
    log(f"  league index (plays): {len(todo)} entr{'y' if len(todo) == 1 else 'ies'} missing")
    log(f"  schedule document: {'there' if sref.collection('meta').document('schedule').get().exists else 'MISSING'}")
    now = datetime.now(timezone.utc)
    weeks = weeks_started(db, sid, now)
    for pid, p in pools_of(db, season):
        pr = db.collection("pools").document(pid)
        have = [w for w in weeks if pr.collection("reveals").document(str(w)).get().exists]
        log(f"  league {pid} ({p.get('name', '')}):")
        log(f"    roster copy: {'there' if pr.collection('snapshots').document('roster').get().exists else 'MISSING'}")
        log(f"    standings copy: {'there' if pr.collection('snapshots').document('standings').get().exists else 'MISSING'}")
        log(f"    reveals: {len(have)} of {len(weeks)} started week(s)")
        log(f"    archive hint: {p.get('archive', 'MISSING')}")
        log(f"    room for: {p['maxPlayers'] if isinstance(p.get('maxPlayers'), int) else 'NOT SET (reads as 60)'}")
    return 0


def write(db, season, log=print):
    import backfill_plays, schedule_doc, roster_doc, standings_doc, reveal_doc, archive_pool
    sid = sid_of(season)
    now = datetime.now(timezone.utc)
    log(f"Writing season {season}")
    todo = backfill_plays.plan(db, season)
    backfill_plays.write(db, season, todo, log=lambda m: log("  league index: " + m))
    n = schedule_doc.build_schedule(db, sid)
    log(f"  schedule document: {n} games")
    for pid, p in pools_of(db, season):
        roster_doc.rebuild(db, pid)
        m = len(roster_doc.members(db, pid))
        s = standings_doc.rebuild(db, pid)
        log(f"  league {pid}: roster copy {m} member(s), standings copy {s} row(s)")
        h = archive_pool.archive_hint(db, pid)
        log(f"  league {pid}: archive hint {h}")
        # v1.86.0 (Fable's review, finding 13): a league from before the
        # field reads "of 60"; the app's leagues hold 40. Never lower than
        # the players already in, and never over a number already set.
        if not (isinstance(p.get("maxPlayers"), int) and p["maxPlayers"] > 0):
            cap = max(DEFAULT_MAX_PLAYERS, m)
            db.collection("pools").document(pid).set({"maxPlayers": cap}, merge=True)
            log(f"  league {pid}: room for {cap} players")
    weeks = weeks_started(db, sid, now)
    reveal_doc.build_season(db, season, sid, weeks, full=True, log=lambda m: log(m), now=now)
    log("Done. Now run it again with --verify.")
    return 0


def verify(db, season, log=print):
    sid = sid_of(season)
    now = datetime.now(timezone.utc)
    bad = []
    def check(ok, what):
        if not ok:
            bad.append(what)
        return ok
    sref = db.collection("seasons").document(sid)

    # 1. The schedule document carries every game, field for field.
    games = {d.id: (d.to_dict() or {}) for d in sref.collection("games").stream()}
    usable = {k: v for k, v in games.items() if v.get("kickoff") and "wk" in v}
    sd = sref.collection("meta").document("schedule").get()
    if check(sd.exists, "the schedule document is missing"):
        doc = sd.to_dict() or {}
        sg = {g.get("id"): g for g in (doc.get("games") or [])}
        check(set(sg) == set(usable), f"the schedule has {len(sg)} games, the season has {len(usable)}")
        check(doc.get("count") == len(sg), "the schedule's count does not match its games")
        diff = [gid for gid, g in usable.items() if gid in sg and _norm({k: v for k, v in sg[gid].items() if k != "id"}) != _norm(g)]
        check(not diff, f"{len(diff)} game(s) differ in the schedule: {', '.join(sorted(diff)[:5])}")
    log(f"  schedule: {len(usable)} games checked")

    weeks = weeks_started(db, sid, now)
    pools = pools_of(db, season)
    # v1.86.0 (audit finding 13) a mistyped season finds no league: say so, never "passed".
    check(bool(pools), f"no league found for season {season}")
    for pid, p in pools:
        pr = db.collection("pools").document(pid)
        members = {d.id: (d.to_dict() or {}) for d in pr.collection("members").stream()}

        # 2. Everyone in the league is in the league index.
        missing = [u for u in members if not db.collection("plays").document(u).collection("leagues").document(pid).get().exists]
        check(not missing, f"{pid}: {len(missing)} member(s) missing from the league index")

        # 3. The roster copy is every member, exactly.
        r = pr.collection("snapshots").document("roster").get()
        if check(r.exists, f"{pid}: the roster copy is missing"):
            rd = r.to_dict() or {}
            check(rd.get("v") == 1 and rd.get("count") == len(members), f"{pid}: the roster copy counts {rd.get('count')}, the league has {len(members)}")
            check(_norm(rd.get("members") or {}) == _norm(members), f"{pid}: the roster copy differs from the member records")

        # 4. The standings copy is every standings row, exactly.
        rows = {d.id: (d.to_dict() or {}) for d in pr.collection("standings").stream()}
        s = pr.collection("snapshots").document("standings").get()
        if check(s.exists, f"{pid}: the standings copy is missing"):
            st = s.to_dict() or {}
            check(st.get("v") == 1 and st.get("count") == len(rows), f"{pid}: the standings copy counts {st.get('count')}, there are {len(rows)} rows")
            off = [u for u in rows if _norm((st.get("rows") or {}).get(u)) != _norm(rows[u])]
            check(not off, f"{pid}: {len(off)} standings row(s) differ in the copy: {', '.join(off[:5])}")

        # 5. Each started week's reveals: every pick and guess revealed by
        #    `through` is in it, with its team and stake, and nothing else is.
        for w in weeks:
            rv = pr.collection("reveals").document(str(w)).get()
            if not check(rv.exists, f"{pid}: week {w} has no reveals document"):
                continue
            d = rv.to_dict() or {}
            through = _dt(d.get("through"))
            want, wtb = {}, {}
            held = 0
            for x in pr.collection("picks").where("wk", "==", w).stream():
                v = x.to_dict() or {}
                ra = _dt(v.get("revealAt"))
                if ra is None or not v.get("uid") or not v.get("gameId") or ra > (through or now):
                    continue
                if v.get("winner") is None:
                    continue
                want.setdefault(v["uid"], {})[v["gameId"]] = [v["winner"], v.get("weight") or 0]
            for x in pr.collection("tiebreaks").where("wk", "==", w).stream():
                v = x.to_dict() or {}
                ra = _dt(v.get("revealAt"))
                if ra is None or not v.get("uid") or not isinstance(v.get("total"), int) or ra > (through or now):
                    continue
                wtb[v["uid"]] = [v["total"], v.get("gameId")]
            got = d.get("picks") or {}
            check(_norm(got) == _norm(want), f"{pid}: week {w} reveals differ from the picks ({sum(len(g) for g in got.values())} vs {sum(len(g) for g in want.values())})")
            check(d.get("count") == sum(len(g) for g in got.values()), f"{pid}: week {w} reveals count does not match its picks")
            check(_norm(d.get("tbs") or {}) == _norm(wtb), f"{pid}: week {w} revealed tiebreakers differ")
            check(through is not None and through <= now, f"{pid}: week {w} reveals reach past now")
        log(f"  league {pid}: {len(members)} members, {len(rows)} standings rows, {len(weeks)} week(s) of reveals checked")

        # 6. The archive hint and the join code.
        check(p.get("archive") in ("none", "owner", "public"), f"{pid}: no archive hint")
        mp = p.get("maxPlayers")
        check(isinstance(mp, int) and mp >= len(members), f"{pid}: room for {mp!r} players, it has {len(members)}")
        code = str(p.get("joinCode") or "")
        if code:
            jc = db.collection("joinCodes").document(code).get()
            check(jc.exists and (jc.to_dict() or {}).get("poolId") == pid, f"{pid}: its join code {code} does not lead to it")
        check(not p.get("ownerUid") or p.get("ownerUid") in members, f"{pid}: whoever runs it is not a member")

    if bad:
        log("\nNOT MATCHING:")
        for b in bad:
            log("  " + b)
        return 1
    log("\nALL CHECKS PASSED")
    return 0


def key_matches(key, project, log=print):
    """Live and the test copy are never mixed up: the key's own project must
    be the one named on the command line. Only its project name is read."""
    try:
        with open(key, encoding="utf-8") as f:
            have = str(json.load(f).get("project_id") or "")
    except (OSError, ValueError) as e:
        log(f"Cannot read the key file {key}: {type(e).__name__}. Nothing was read or written.")
        return False
    if have != project:
        log(f"STOPPED: the key is for project {have or '(none)'}, not {project}. Nothing was read or written.")
        return False
    log(f"Project: {have}")
    return True


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--season", required=True)
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--write", action="store_true")
    g.add_argument("--verify", action="store_true")
    ap.add_argument("--project", required=True,
                    help="the Firebase project this must run against; it stops if the key is for another")
    a = ap.parse_args()
    key = os.environ.get("FIREBASE_SERVICE_ACCOUNT_FILE") or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS") or "serviceAccount.json"
    if not key_matches(key, a.project):
        return 2
    import firebase_admin
    from firebase_admin import credentials, firestore
    firebase_admin.initialize_app(credentials.Certificate(key))
    db = firestore.client()
    if a.write:
        return write(db, a.season)
    if a.verify:
        return verify(db, a.season)
    return look(db, a.season)


if __name__ == "__main__":
    sys.exit(main())
