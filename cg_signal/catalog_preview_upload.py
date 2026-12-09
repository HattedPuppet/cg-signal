"""Deliver and reconcile a separately approved public mobile snapshot on staging only."""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
from typing import Any

from mobile.build_mobile import MAX_MOBILE_ARTICLES

from .catalog_handoff import catalog_payloads
from .catalog_import_plan import CATALOG_FIELDS
from .catalog_preview import MAX_FEED_BYTES, _check_scope, wire
from .catalog_stage import STAGING_ORIGIN
from .catalog_transport import CatalogDeliveryError, deliver_snapshot
from .config import FEEDS


def _read(path: Path, limit: int) -> bytes:
    with path.open("rb") as file:
        body = file.read(limit + 1)
    if len(body) > limit:
        raise ValueError("Reviewed preview file exceeds its size limit")
    return body


def _matches(body: bytes, fingerprint: Any) -> bool:
    return (isinstance(fingerprint, str) and bool(re.fullmatch(r"[0-9a-f]{64}", fingerprint))
            and hmac.compare_digest(hashlib.sha256(body).hexdigest(), fingerprint))


def approved_preview(folder: Path, fingerprint: str) -> tuple[dict, list[dict]]:
    """Rebuild the approved batch projection before an upload or reconciliation."""
    raw = _read(folder / "manifest.json", 64 * 1024)
    if not _matches(raw, fingerprint):
        raise ValueError("Preview manifest does not match the approved fingerprint")
    manifest = json.loads(raw)
    if (not isinstance(manifest, dict) or manifest.get("kind") != "public-mobile-preview-v1"
            or type(manifest.get("articles")) is not int or not 1 <= manifest["articles"] <= MAX_MOBILE_ARTICLES
            or not isinstance(manifest.get("sha256"), dict)):
        raise ValueError("Invalid reviewed preview manifest")
    checksums = manifest["sha256"]
    feed_body = _read(folder / "assets" / "feed.json", MAX_FEED_BYTES)
    if not _matches(feed_body, checksums.get("feed.json")):
        raise ValueError("Preview feed does not match the approved manifest")
    feed = json.loads(feed_body)
    if (not isinstance(feed, dict) or not isinstance(feed.get("articles"), list)
            or len(feed["articles"]) != manifest["articles"] or feed.get("generated_at") != manifest.get("generated_at")):
        raise ValueError("Invalid reviewed preview feed")
    _check_scope(feed, FEEDS)
    snapshot = {**feed, "stale": False}
    batches = catalog_payloads(snapshot)
    if sum(len(batch["records"]) for batch in batches) != manifest["articles"]:
        raise ValueError("Reviewed preview does not have unique catalog keys")
    batch_body = _read(folder / "batches.json", MAX_FEED_BYTES)
    if not _matches(batch_body, checksums.get("batches.json")) or batch_body != wire(batches):
        raise ValueError("Preview batches do not match the approved feed projection")
    return snapshot, batches


def deliver_preview(folder: Path, fingerprint: str, *, client_id: str, client_secret: str) -> dict[str, int]:
    snapshot, _ = approved_preview(folder, fingerprint)
    return deliver_snapshot(snapshot, origin=STAGING_ORIGIN, client_id=client_id, client_secret=client_secret)


def reconcile_preview(folder: Path, fingerprint: str, d1_export: Path) -> dict[str, int]:
    _, batches = approved_preview(folder, fingerprint)
    raw = json.loads(_read(d1_export, MAX_FEED_BYTES))
    expected = {(record["source_id"], record["url"]): {**record, "snapshot_at": batch["snapshot_at"]}
                for batch in batches for record in batch["records"]}
    if (not isinstance(raw, list) or len(raw) != 1 or not isinstance(raw[0], dict)
            or raw[0].get("success") is not True or not isinstance(raw[0].get("results"), dict)):
        raise ValueError("Expected the raw result of the read-only staging query")
    result = raw[0]["results"]
    columns, rows = result.get("columns"), result.get("rows")
    if columns != [*CATALOG_FIELDS, "snapshot_at"] or not isinstance(rows, list):
        raise ValueError("Staging export columns do not match the review projection")
    matched = different = extra = 0
    seen = set()
    for values in rows:
        if not isinstance(values, list) or len(values) != len(columns) or any(not isinstance(value, str) for value in values):
            raise ValueError("Invalid staging export row")
        row = dict(zip(columns, values, strict=True))
        key = (row["source_id"], row["url"])
        if key in seen:
            raise ValueError("Duplicate catalog key in staging export")
        seen.add(key)
        if key not in expected:
            extra += 1
            continue
        for field in ("topic_tags", "software_tags"):
            row[field] = json.loads(row[field])
        if row == expected[key]:
            matched += 1
        else:
            different += 1
    missing = len(expected) - matched - different
    if missing or different:
        raise ValueError(f"Do not deploy: {missing} reviewed catalog rows are missing and {different} differ")
    return {"matched": matched, "unchanged_outside_snapshot": extra}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prepared", type=Path)
    parser.add_argument("--approved-manifest-sha256", required=True)
    parser.add_argument("--verify-from", type=Path, help="reconcile a local staging D1 export; do not upload")
    args = parser.parse_args()
    try:
        if args.verify_from:
            result = reconcile_preview(args.prepared, args.approved_manifest_sha256, args.verify_from)
        else:
            result = deliver_preview(args.prepared, args.approved_manifest_sha256,
                                     client_id=os.environ.get("CG_SIGNAL_STAGE_CLIENT_ID", ""),
                                     client_secret=os.environ.get("CG_SIGNAL_STAGE_CLIENT_SECRET", ""))
        print(json.dumps(result))
    except (CatalogDeliveryError, OSError, TypeError, KeyError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
