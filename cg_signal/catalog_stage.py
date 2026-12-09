"""Freeze a public-source import for review; send it only with explicit approval."""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from .catalog_import_plan import MAX_FIRST_IMPORT, plan_first_import
from .catalog_transport import CatalogDeliveryError, deliver_reviewed_import
from .config import CLASSIFICATION_REVISION, FEED_SCHEMA_VERSION, FEEDS, RuntimePaths
from .dedupe import cluster_articles
from .feeds import FeedService

STAGING_ORIGIN = "https://cg-signal-catalog-staging.hattedpuppet.workers.dev"


def freeze_public_source(source_id: str, output: Path, *, limit: int = 10) -> tuple[Path, dict]:
    source = next((candidate for candidate in FEEDS if candidate["id"] == source_id), None)
    if source is None:
        raise ValueError("choose a built-in public source ID")
    publisher = urlsplit(source["site"]).hostname
    if publisher is None:
        raise ValueError("the selected source does not have an exact publisher hostname")
    with TemporaryDirectory(prefix="cg-signal-approved-source-") as directory:
        sample = FeedService(RuntimePaths.for_root(Path(directory))).fetch_source(source)
    if not sample["ok"]:
        raise ValueError("the public source did not return a usable snapshot")
    snapshot = {
        "feed_schema_version": FEED_SCHEMA_VERSION, "classification_revision": CLASSIFICATION_REVISION,
        "stale": False, "generated_at": datetime.now(timezone.utc).isoformat(),
        "articles": cluster_articles(sample["articles"]),
    }
    review = plan_first_import(snapshot, approved_hosts={source_id: frozenset({publisher})}, limit=limit)
    manifest = {**review["manifest"], "publisher_feed": source["feed"], "proposed_origin": STAGING_ORIGIN}
    folder = output / manifest["payload_sha256"][:12]
    folder.mkdir(parents=True, exist_ok=False)
    (folder / "payload.json").write_bytes(review["payload"])
    (folder / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return folder, manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    prepare = subcommands.add_parser("prepare", help="prepare a locally stored payload; do not upload")
    prepare.add_argument("--source", required=True)
    prepare.add_argument("--limit", type=int, default=10, choices=range(1, MAX_FIRST_IMPORT + 1), metavar="1–50")
    prepare.add_argument("--output", type=Path, required=True, help="use an ignored or out-of-repository path")
    apply = subcommands.add_parser("apply", help="submit an approved payload only to the private staging origin")
    apply.add_argument("payload", type=Path)
    apply.add_argument("--approved-sha256", required=True)
    args = parser.parse_args()
    try:
        if args.command == "prepare":
            folder, manifest = freeze_public_source(args.source, args.output, limit=args.limit)
            print(json.dumps({"folder": str(folder), **manifest}, indent=2))
        else:
            with args.payload.open("rb") as artifact:
                payload = artifact.read(4 * 1024 * 1024 + 1)
            print(json.dumps(deliver_reviewed_import(
                payload, approved_sha256=args.approved_sha256, origin=STAGING_ORIGIN,
                client_id=os.environ.get("CG_SIGNAL_STAGE_CLIENT_ID", ""),
                client_secret=os.environ.get("CG_SIGNAL_STAGE_CLIENT_SECRET", ""),
            )))
    except (CatalogDeliveryError, OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
