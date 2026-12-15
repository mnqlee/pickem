"""Save one season's shared documents to JSON (v1.85.0, read-only).

WHY. backup_league.py keeps each league; this keeps what every league reads
from the season itself: seasons/{season}/games/*, seasons/{season}/meta/*
and seasons/{season}/live/*, plus the joinCodes documents that point at the
season's leagues. Together the two files are a full copy of a season, which
is what the v1.85.0 switch-over is rehearsed on before it touches live.

WHAT IS IN IT. Games (teams, kickoffs, scores, spreads), the schedule and
lines documents, the weekly live documents, and code -> league lookups. No
names, no emails, no picks, no push tokens: nothing about any person.

READ-ONLY. It writes one JSON file on this computer and nothing anywhere
else.

    python scripts/export_season.py --season 2026 --out backups/live-2026-12-09/season-2026.json
"""
import argparse
import json
import os
import sys
from datetime import datetime, timezone


def _enc(v):
    if isinstance(v, datetime):
        t = v if v.tzinfo else v.replace(tzinfo=timezone.utc)
        return {"__time": t.astimezone(timezone.utc).isoformat()}
    if isinstance(v, dict):
        return {k: _enc(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_enc(x) for x in v]
    if hasattr(v, "timestamp") and not isinstance(v, (int, float, str, bool)):
        try:
            return {"__time": datetime.fromtimestamp(v.timestamp(), timezone.utc).isoformat()}
        except Exception:
            pass
    return v


def export(db, season):
    sref = db.collection("seasons").document(str(season))
    out = {"version": 1, "season": str(season), "taken": datetime.now(timezone.utc),
           "season_doc": (sref.get().to_dict() or {}) if sref.get().exists else None, "parts": {}}
    for part in ("games", "meta", "live"):
        out["parts"][part] = {d.id: (d.to_dict() or {}) for d in sref.collection(part).stream()}
    pools = [p.id for p in db.collection("pools").where("season", "==", str(season)).stream()]
    codes = {}
    for c in db.collection("joinCodes").stream():
        d = c.to_dict() or {}
        if d.get("poolId") in pools:
            codes[c.id] = d
    out["joinCodes"] = codes
    out["pools"] = pools
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--season", required=True)
    ap.add_argument("--out", required=True, help="the JSON file to write")
    args = ap.parse_args()
    import firebase_admin
    from firebase_admin import credentials, firestore
    key = os.environ.get("FIREBASE_SERVICE_ACCOUNT_FILE") or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS") or "serviceAccount.json"
    firebase_admin.initialize_app(credentials.Certificate(key))
    snap = export(firestore.client(), args.season)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(_enc(snap), f, ensure_ascii=False, sort_keys=True, indent=1)
    n = {k: len(v) for k, v in snap["parts"].items()}
    print(f"Saved season {args.season}: {n['games']} games, {n['meta']} meta, {n['live']} live, "
          f"{len(snap['joinCodes'])} join code(s) to {args.out}")
    return 0 if n["games"] else 1


if __name__ == "__main__":
    sys.exit(main())
