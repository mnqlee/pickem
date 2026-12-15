"""The season schedule as ONE document: seasons/{season}/meta/schedule.

WHY. Every app open read the whole games collection to build the week
strip: 272 documents, about half of everything one open costs (measured by
scripts/test/reads-true.mjs). The app now reads this one document instead,
and still reads LIVE any week the document shows as underway, so a score
written straight to a game document (worker/live.js does that during
games) is never hidden behind it.

WHAT IT HOLDS. Every game document's fields exactly as stored, plus its id,
in one list, so the app gets back the same objects it got from the
collection. About 55 KB for a 272-game season; the limit is 1 MB.

COST TO KEEP IT. A full build reads every game once. After that,
patch_schedule() reads only this document (one read) and writes it only
when something actually changed, so a scoring run every five minutes on a
Sunday costs one read a run, not 272.

Used by import_schedule.py (full build after an import) and score_week.py
(patches from pull_scores and pull_lines).
"""
from datetime import datetime, timezone

DOC = ("meta", "schedule")


def _ref(db, season):
    return db.collection("seasons").document(str(season)).collection(DOC[0]).document(DOC[1])


def build_schedule(db, season):
    """Read every game and write the whole document. Returns the game count."""
    games = []
    for d in db.collection("seasons").document(str(season)).collection("games").stream():
        v = d.to_dict() or {}
        if not v.get("kickoff") or "wk" not in v:
            continue                     # a malformed doc the app would skip anyway
        games.append({"id": d.id, **v})
    games.sort(key=lambda g: (g["wk"], _ms(g["kickoff"]), g["id"]))
    _ref(db, season).set({"games": games, "count": len(games),
                          "builtAt": datetime.now(timezone.utc)})
    return len(games)


def patch_schedule(db, season, patches):
    """Merge {gameId: {field: value}} into the document.

    One read. No write when nothing changed. Rebuilds from the collection
    when the document is missing, malformed, or does not know a game id
    in the patch (a game added since the last build), so a patch can never
    leave the document describing a different season from the games.
    Returns "unchanged", "patched", or "rebuilt"."""
    if not patches:
        return "unchanged"
    snap = _ref(db, season).get()
    cur = snap.to_dict() if snap.exists else None
    games = (cur or {}).get("games")
    if not isinstance(games, list) or (cur or {}).get("count") != len(games):
        build_schedule(db, season)
        return "rebuilt"
    by = {g.get("id"): g for g in games}
    if any(gid not in by for gid in patches):
        build_schedule(db, season)
        return "rebuilt"
    changed = False
    for gid, patch in patches.items():
        g = by[gid]
        for k, v in patch.items():
            if g.get(k) != v:
                g[k] = v
                changed = True
    if not changed:
        return "unchanged"
    _ref(db, season).set({"games": games, "count": len(games),
                          "builtAt": datetime.now(timezone.utc)})
    return "patched"


def _ms(t):
    if hasattr(t, "timestamp"):
        return t.timestamp() * 1000
    return float(t or 0)


if __name__ == "__main__":
    # Build it by hand, once, for a season that already has games:
    #     python scripts/schedule_doc.py --season 2026
    # (After that, import_schedule.py and score_week.py keep it current.)
    import argparse, os
    import firebase_admin
    from firebase_admin import credentials, firestore
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", required=True)
    a = ap.parse_args()
    key = os.environ.get("FIREBASE_SERVICE_ACCOUNT_FILE", "serviceAccount.json")
    firebase_admin.initialize_app(credentials.Certificate(key))
    n = build_schedule(firestore.client(), a.season)
    print(f"Schedule doc built: {n} games in seasons/{a.season}/meta/schedule")
