"""Fill the "leagues I play in" index for everyone already in a league
(v1.59.0).

WHY. From v1.59.0 the league desk keeps plays/{uid}/leagues/{poolId} so
"Your leagues" can list every league a person plays in. The desk writes it
on every join and every new league from then on. People who joined before
that have no entry yet. The app heals the league each person has open, but
a second league they joined earlier would stay hidden until this runs.

WHAT IT DOES. For every league of the season, one entry per member:
  plays/{uid}/leagues/{poolId}  { season, at }   (at = when they joined)
It only ADDS entries. It never removes one and never touches a league,
a member, a pick or anything else. Safe to run twice: an entry that is
already there is left exactly as it is.

    python scripts/backfill_plays.py --season 2026            look, change nothing
    python scripts/backfill_plays.py --season 2026 --write    write the missing entries
"""
import argparse
import os
import sys
from datetime import datetime, timezone

BATCH = 400   # Firestore allows 500 writes per batch


def plan(db, season):
    """[(uid, pool_id, joined_at)] for every member that has no index entry yet."""
    todo = []
    for pool in db.collection("pools").where("season", "==", str(season)).stream():
        for m in pool.reference.collection("members").stream():
            ref = db.collection("plays").document(m.id).collection("leagues").document(pool.id)
            if not ref.get().exists:
                d = m.to_dict() or {}
                todo.append((m.id, pool.id, d.get("joinedAt")))
    return todo


def write(db, season, todo, log=print):
    n = 0
    for i in range(0, len(todo), BATCH):
        b = db.batch()
        for uid, pid, at in todo[i:i + BATCH]:
            ref = db.collection("plays").document(uid).collection("leagues").document(pid)
            b.set(ref, {"season": str(season), "at": at or datetime.now(timezone.utc)})
            n += 1
        b.commit()
    log(f"Wrote {n} entr{'y' if n == 1 else 'ies'}.")
    return n


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--season", required=True)
    ap.add_argument("--write", action="store_true", help="write the missing entries (default: only look)")
    args = ap.parse_args()
    import firebase_admin
    from firebase_admin import credentials, firestore
    key = os.environ.get("FIREBASE_SERVICE_ACCOUNT_FILE") or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS") or "serviceAccount.json"
    firebase_admin.initialize_app(credentials.Certificate(key))
    db = firestore.client()
    todo = plan(db, args.season)
    leagues = len({p for _, p, _ in todo}); people = len({u for u, _, _ in todo})
    print(f"{len(todo)} missing entr{'y' if len(todo) == 1 else 'ies'}: {people} player(s) across {leagues} league(s).")
    if not args.write:
        print("Nothing was changed. Run again with --write to add them.")
        return 0
    write(db, args.season, todo)
    return 0


if __name__ == "__main__":
    sys.exit(main())
