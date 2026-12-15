"""The whole season's standings for one league in ONE document (read fix,
step 4, v1.60.0).

WHY. The app read pools/{p}/standings/* on every open: one read per
player, 27 at 27 players, 60 in a full league. score_week.py now also
keeps pools/{p}/snapshots/standings, the same rows in one document, and the
app reads that instead: 1 read, at any league size.

THE DOCUMENT
  pools/{p}/snapshots/standings
    { v: 1, rows: { <uid or _weeks>: <that standings document> },
      count: <number of rows>, builtAt: <time> }
It is a copy, never the truth: the standings documents stay exactly as they
were, and the app falls back to them if this document is missing or does
not add up. Members can read snapshots/*; nobody but the service account
writes it (firestore.rules).

WHO KEEPS IT
  score_week.py  writes it in the SAME batch as the standings it scored, so
                 the two can never disagree after a scoring run;
  remove_member.py and seed_staging.py rebuild it after they delete or put
                 back a standings row;
  restore_league.py restores it with everything else (snapshots/*).
"""
import copy
from datetime import datetime, timezone

DOC_ID = "standings"
VERSION = 1


def _ref(db, pid):
    return db.collection("pools").document(pid).collection("snapshots").document(DOC_ID)


def _merge(base, patch):
    """Firestore's merge=True: nested maps merge, everything else replaces."""
    for k, v in patch.items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            _merge(base[k], v)
        else:
            base[k] = copy.deepcopy(v)
    return base


def _parts(ref):
    p = getattr(ref, "path", "")
    return list(p) if isinstance(p, (list, tuple)) else str(p).split("/")


def document(rows):
    return {"v": VERSION, "rows": rows, "count": len(rows), "builtAt": datetime.now(timezone.utc)}


def current_rows(db, pid):
    return {d.id: (d.to_dict() or {}) for d in
            db.collection("pools").document(pid).collection("standings").stream()}


def with_pending(db, pid, pend):
    """The rows as they will be once `pend` (score_week.py's list of
    (ref, data, merge) writes for this league) has been committed."""
    rows = current_rows(db, pid)
    for ref, data, merge in pend:
        p = _parts(ref)
        if len(p) == 4 and p[0] == "pools" and p[1] == pid and p[2] == "standings":
            uid = p[3]
            rows[uid] = _merge(rows.get(uid) or {}, data) if merge else copy.deepcopy(data)
    return rows


def pending_write(db, pid, pend):
    """(ref, data, merge) to add to the same batch."""
    return (_ref(db, pid), document(with_pending(db, pid, pend)), False)


def drop(db, pid):
    """Delete the copy; the app then reads the standings documents."""
    _ref(db, pid).delete()


def rebuild(db, pid):
    """Write the document from the standings as they are now."""
    rows = current_rows(db, pid)
    _ref(db, pid).set(document(rows))
    return len(rows)
