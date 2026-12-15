"""The league's roster in ONE document (read fix step 6, v1.60.0).

WHY. The app listened to pools/{p}/members/* on every open: one read per
player, 27 at 27 players, 60 in a full league. It now listens to
pools/{p}/snapshots/roster instead: 1 read when the app opens, 1 more each
time anyone joins, renames or picks a rival.

THE DOCUMENT
  pools/{p}/snapshots/roster
    { v: 1, count: <number of members>,
      members: { <uid>: <that member document, field for field> },
      builtAt: <time> }
The member documents stay the truth. The app checks the copy (the version,
the count, and that the person reading is in it) and falls back to reading
every member document if it does not add up.

WHO KEEPS IT
  the league desk  adds a player in the same write that makes them a member,
                   and writes it whole when a league is started;
  the app          changes ONLY its own player's entry, in the same batch as
                   its own member document (a rename, a rival), and
                   firestore.rules allows nothing else;
  remove_member.py, seed_staging.py and backfill_snapshots.py rebuild it;
  restore_league.py restores it with everything else (snapshots/*).
"""
from datetime import datetime, timezone

DOC_ID = "roster"
VERSION = 1


def _ref(db, pid):
    return db.collection("pools").document(pid).collection("snapshots").document(DOC_ID)


def members(db, pid):
    return {d.id: (d.to_dict() or {}) for d in
            db.collection("pools").document(pid).collection("members").stream()}


def document(ms):
    return {"v": VERSION, "count": len(ms), "members": ms, "builtAt": datetime.now(timezone.utc)}


def drop(db, pid):
    """Delete the copy. The app then reads the member documents (always
    right) until it is rebuilt. Used before any change to the members that
    is not written together with the copy."""
    _ref(db, pid).delete()


def rebuild(db, pid):
    """Write the copy from the members as they are now, then check it: if
    anyone joined between the read and the write (their join added them to
    the OLD copy, which this write replaced), the members now outnumber the
    copy, and it is deleted rather than left short with a count that adds up."""
    ms = members(db, pid)
    _ref(db, pid).set(document(ms))
    if len(members(db, pid)) != len(ms):
        drop(db, pid)
        return -1
    return len(ms)
