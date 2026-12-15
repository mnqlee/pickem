"""Write the one-document roster and standings for every league of a
season (read fix, v1.60.0). Run once after the deploy; from then on the
desk, score_week.py and the scripts keep them current.

Safe to run any time and as often as you like: each document is rebuilt
from the member and standings documents, which it only reads. Nothing else
is touched.

    python scripts/backfill_snapshots.py --season 2026            look, change nothing
    python scripts/backfill_snapshots.py --season 2026 --write    write them
"""
import argparse
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import roster_doc
import standings_doc


def run(db, season, write, log=print):
    n = 0
    for pool in db.collection("pools").where("season", "==", str(season)).stream():
        name = (pool.to_dict() or {}).get("name", "League")
        if write:
            m = roster_doc.rebuild(db, pool.id)
            s = standings_doc.rebuild(db, pool.id)
            log(f"  {pool.id} ({name}): roster {m} member(s), standings {s} row(s)")
        else:
            log(f"  {pool.id} ({name}): would rebuild its roster and standings documents")
        n += 1
    return n


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--season", required=True)
    ap.add_argument("--write", action="store_true", help="write them (default: only look)")
    args = ap.parse_args()
    import firebase_admin
    from firebase_admin import credentials, firestore
    key = os.environ.get("FIREBASE_SERVICE_ACCOUNT_FILE") or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS") or "serviceAccount.json"
    firebase_admin.initialize_app(credentials.Certificate(key))
    n = run(firestore.client(), args.season, args.write)
    print(f"{n} league(s)." + ("" if args.write else " Nothing was changed. Run again with --write to write them."))
    return 0


if __name__ == "__main__":
    sys.exit(main())
