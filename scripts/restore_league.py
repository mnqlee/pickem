"""Put ONE league back exactly as a backup file has it (Safety, v1.57.0).

    python scripts/restore_league.py --file backups/2026-11-19/ABC123.json             look, change nothing
    python scripts/restore_league.py --file backups/2026-11-19/ABC123.json --restore   put it back

What --restore does, in order:
  1. Saves the league as it is NOW next to the backup (ABC123.before-restore-<time>.json),
     and stops if that cannot be written. So a restore can itself be undone.
  2. Writes every record in the backup back, whole (not merged), so a
     changed pick goes back to what it was.
  3. Deletes records that exist now but were not in the backup (a pick or a
     player added since), so the league really is as it was.
Only that league is touched. Other leagues, the schedule and sign-ins are
not. A file for a different league id than --pool (when given) is refused.
"""
import argparse
import os
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from backup_league import PARTS, snapshot, save, load


def plan(db, snap):
    """What a restore would change: {part: {"put": n, "change": n, "delete": n}}."""
    now = snapshot(db, snap["pool_id"]) if db.collection("pools").document(snap["pool_id"]).get().exists \
        else {"pool": None, "parts": {p: {} for p in PARTS}}
    out = {"pool": "same" if now["pool"] == snap["pool"] else ("put" if now["pool"] is None else "change")}
    for part in PARTS:
        want, have = snap["parts"].get(part, {}), now["parts"].get(part, {})
        out[part] = {"put": sum(1 for k in want if k not in have),
                     "change": sum(1 for k in want if k in have and have[k] != want[k]),
                     "delete": sum(1 for k in have if k not in want)}
    return out


def restore(db, snap, keep_dir, log=print, stamp=None):
    pid = snap["pool_id"]
    ref = db.collection("pools").document(pid)
    # 1. The league as it is now, first. No copy, no restore.
    if ref.get().exists:
        stamp = stamp or datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        path = os.path.join(keep_dir, f"{pid}.before-restore-{stamp}.json")
        save(snapshot(db, pid), path)
        log(f"  the league as it was before this restore: {path}")
    # 2 and 3.
    ref.set(snap["pool"])
    n = d = 0
    for part in PARTS:
        want = snap["parts"].get(part, {})
        col = ref.collection(part)
        for doc in col.stream():
            if doc.id not in want:
                col.document(doc.id).delete(); d += 1
        for did, data in want.items():
            col.document(did).set(data); n += 1
    # v1.76.0: restoredAt tells every phone that the picks it remembers may
    # be newer than the ones put back (myPicksRows in firebase-init.js reads
    # the week whole again when it changes). Stamped LAST (review): a phone
    # that read the week mid-restore would otherwise remember a half-restored
    # copy under the new stamp and never look again.
    ref.set({"restoredAt": datetime.now(timezone.utc)}, merge=True)
    log(f"  league {pid} put back: {n} record(s) written, {d} removed")
    return n, d


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--file", required=True)
    ap.add_argument("--pool", help="refuse unless the file is for this league")
    ap.add_argument("--restore", action="store_true", help="change it (default: only look)")
    args = ap.parse_args()
    snap = load(args.file)
    if args.pool and snap.get("pool_id") != args.pool:
        print(f"That file is for league {snap.get('pool_id')}, not {args.pool}. Nothing changed.")
        return 1
    import firebase_admin
    from firebase_admin import credentials, firestore
    key = os.environ.get("FIREBASE_SERVICE_ACCOUNT_FILE") or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS") or "serviceAccount.json"
    firebase_admin.initialize_app(credentials.Certificate(key))
    db = firestore.client()
    p = plan(db, snap)
    print(f"League {snap['pool_id']} ({(snap['pool'] or {}).get('name', 'League')}), backup taken {snap.get('taken')}")
    for part in PARTS:
        c = p[part]
        if any(c.values()):
            print(f"  {part}: {c['put']} to add back, {c['change']} to change back, {c['delete']} to remove")
    if not args.restore:
        print("Nothing was changed. Run again with --restore to put it back.")
        return 0
    restore(db, snap, os.path.dirname(os.path.abspath(args.file)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
