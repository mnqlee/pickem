"""A week's scores as ONE document: seasons/{season}/live/{wk} (v1.76.0).

WHY. A phone open during a week underway listened to all 15 or 16 game
documents of the week, 15 reads on every open. The phone already has every
game from the schedule document, so it now listens to this one document
and lays its scores over that copy (liveWeek in firebase-init.js): 1 read.

WHAT IT HOLDS.
    wk        the week
    games     {gameId: {status, awayScore, homeScore, winner}}, only games
              that have a score or a status other than scheduled
    updatedAt

WHO WRITES IT. worker/live.js writes each score it writes to a game here
too, in the same minute. score_week.py calls sync_live() every run, which
reads this document (one read) and writes only the games whose entry
differs from the game documents, so a Worker write that failed, or a week
from before this document existed, is put right within one scoring run.

The game documents stay the truth. The app goes back to reading them
whenever this document is missing while a game is on, refused, or for
another week.
"""
from datetime import datetime, timezone

FIELDS = ("status", "awayScore", "homeScore", "winner")


def _ref(db, sid, wk):
    return db.collection("seasons").document(str(sid)).collection("live").document(str(wk))


def entry(g):
    """What the document holds for one game, or None for a game with
    nothing to show yet."""
    if not g or g.get("status") not in ("live", "final"):
        return None
    return {k: g.get(k) for k in FIELDS if k in g}


def sync_live(db, sid, wk, games=None, delete_field=None):
    """Bring the week's scores document in line with its game documents.

    REVIEW v1.76.0: the game documents are read HERE, right before the
    comparison (15 or 16 reads, server side), not taken from the copy
    score_week read at the start of its run, which the Worker may have
    overtaken since (writing a stale "live 7-0" back over its FINAL). And it
    only ever MERGES: a whole-document write could wipe an entry the Worker
    added a moment earlier. An entry to remove is written as delete_field
    (firestore.DELETE_FIELD). `games` is accepted for tests and ignored when
    the collection can be read. Returns how many entries were written."""
    try:
        fresh = {d.id: d.to_dict() or {} for d in db.collection("seasons").document(str(sid))
                 .collection("games").where("wk", "==", wk).stream()}
    except Exception:
        fresh = None
    games = fresh if fresh else (games or {})
    want = {gid: e for gid, g in games.items() if (e := entry(g)) is not None}
    snap = _ref(db, sid, wk).get()
    cur = snap.to_dict() if snap.exists else None
    same_week = (cur or {}).get("wk") == wk
    have = (cur or {}).get("games") if same_week else None
    if not isinstance(have, dict):
        have = {}
        rewrite = cur is not None             # another week's, or damaged: every entry rewritten
    else:
        rewrite = False

    def differs(gid, e):
        h = have.get(gid)
        return rewrite or not isinstance(h, dict) or any(h.get(k) != v for k, v in e.items())
    out = {gid: e for gid, e in want.items() if differs(gid, e)}
    if delete_field is not None:
        old = (cur or {}).get("games") if isinstance((cur or {}).get("games"), dict) else {}
        for gid in old:
            if gid not in want:
                out[gid] = delete_field       # a game back to not started, or another week's
    if not out and same_week and cur is not None:
        return 0
    data = {"wk": wk, "updatedAt": datetime.now(timezone.utc), "games": out}
    if cur is not None and not isinstance(cur.get("games"), dict):
        # A damaged games field: a merge replaces a non-map whole, so there
        # is nothing in it to delete.
        data["games"] = {k: v for k, v in out.items() if v is not delete_field}
    _ref(db, sid, wk).set(data, merge=True)
    return sum(1 for v in out.values() if v is not delete_field)
