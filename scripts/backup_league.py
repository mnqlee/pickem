"""Save every league to JSON, one file per league, so one league can be put
back exactly as it was (Safety, v1.57.0).

WHY. Firestore's own scheduled backups (on the pay-as-you-go plan) restore
the WHOLE database, which would undo every other league too. This keeps
each league on its own, so "undo what happened to Old Crew last night"
touches Old Crew and nothing else. scripts/restore_league.py reads these.

WHAT IS IN A FILE. The league record and everything under it the app uses:
members, picks, tiebreaks, standings, progress, reveals and private
(the alerts roster with push tokens, and the removed list). Times are kept
as times. It holds names and push tokens, so it is PRIVATE: never commit it
to a public repo. The nightly job keeps it as a private build file of the
private test-copy repo.

    python scripts/backup_league.py --season 2026 --out backups/2026-11-19
    python scripts/backup_league.py --season 2026 --pool ABC123 --out backups/x
"""
import argparse
import json
import os
import sys
from datetime import datetime, timezone

# Everything under a league that the app or the desk writes. Kept as a list
# (the client library cannot list subcollections in every setup), and the
# test fails if a collection the app writes is missing from it.
PARTS = ("members", "picks", "tiebreaks", "standings", "progress", "reveals", "private", "archive", "snapshots")
# Not kept: usage (anonymous app-open counts, no person in them, and they
# are only ever added to, so restoring them would undo nothing useful).
VERSION = 1


def _enc(v):
    if isinstance(v, datetime):
        t = v if v.tzinfo else v.replace(tzinfo=timezone.utc)
        return {"__time": t.astimezone(timezone.utc).isoformat()}
    if isinstance(v, dict):
        return {k: _enc(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_enc(x) for x in v]
    return v


def _dec(v):
    if isinstance(v, dict):
        if set(v) == {"__time"}:
            return datetime.fromisoformat(v["__time"])
        return {k: _dec(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_dec(x) for x in v]
    return v


def snapshot(db, pid):
    """One league as a plain dict: {pool: {...}, parts: {name: {docId: {...}}}}."""
    ref = db.collection("pools").document(pid)
    snap = ref.get()
    if not snap.exists:
        raise KeyError(f"no league {pid}")
    out = {"version": VERSION, "pool_id": pid, "taken": datetime.now(timezone.utc),
           "pool": snap.to_dict() or {}, "parts": {}}
    for part in PARTS:
        out["parts"][part] = {d.id: (d.to_dict() or {}) for d in ref.collection(part).stream()}
    return out


def save(snap, path):
    tmp = path + ".part"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(_enc(snap), f, ensure_ascii=False, sort_keys=True, indent=1)
    os.replace(tmp, path)             # never a half-written file under the real name


def load(path):
    with open(path, encoding="utf-8") as f:
        return _dec(json.load(f))


def backup(db, season, out, only=None, log=print):
    os.makedirs(out, exist_ok=True)
    done, failed = [], []
    for pool in db.collection("pools").where("season", "==", str(season)).stream():
        if only and pool.id != only:
            continue
        try:
            snap = snapshot(db, pool.id)
            save(snap, os.path.join(out, f"{pool.id}.json"))
            n = sum(len(v) for v in snap["parts"].values())
            done.append(pool.id)
            log(f"  {pool.id} ({snap['pool'].get('name', 'League')}): {n} records")
        except Exception as e:
            failed.append(pool.id)
            log(f"::error::could not save league {pool.id}: {type(e).__name__}: {e}")
    return done, failed


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--season", required=True)
    ap.add_argument("--out", required=True, help="folder to write one JSON file per league into")
    ap.add_argument("--pool", help="only this league")
    args = ap.parse_args()
    import firebase_admin
    from firebase_admin import credentials, firestore
    key = os.environ.get("FIREBASE_SERVICE_ACCOUNT_FILE") or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS") or "serviceAccount.json"
    firebase_admin.initialize_app(credentials.Certificate(key))
    done, failed = backup(firestore.client(), args.season, args.out, args.pool)
    print(f"Saved {len(done)} league(s) to {args.out}" + (f", {len(failed)} FAILED" if failed else ""))
    return 1 if failed or not done else 0


if __name__ == "__main__":
    sys.exit(main())
