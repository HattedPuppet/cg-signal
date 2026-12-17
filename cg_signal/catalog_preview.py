"""Package an original mobile build for a local Cloudflare parity rehearsal.

Use a build made by the public mobile exporter, not a desktop backup or raw
feed cache. This command only reads and writes local files; it cannot deploy,
query the private app, or upload a snapshot. The catalog batches are separate
from the asset directory and are not served by the Worker.
"""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from mobile.build_mobile import (
    MAX_MOBILE_ARTICLES, briefing_snapshot, bundle_thumbnails, parsed_datetime, sanitize_feed,
)

from .catalog_handoff import catalog_payloads
from .config import CLASSIFICATION_REVISION, FEED_SCHEMA_VERSION, FEEDS

MAX_FEED_BYTES = 16 * 1024 * 1024


def wire(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def _site_host(url: str) -> str:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.netloc != parsed.hostname:
        raise ValueError("Expected an exact HTTPS publisher hostname")
    return parsed.hostname


def _check_scope(feed: dict, publishers: tuple[dict, ...]) -> None:
    by_id = {row["id"]: row for row in publishers}
    # Multiple feed sections may use the same publisher name or hostname.
    hosts_by_name: dict[str, set[str]] = {}
    for row in publishers:
        hosts_by_name.setdefault(row["name"], set()).add(_site_host(row["site"]))
    sources = feed["sources"]
    if len(sources) != len(by_id) or {row["id"] for row in sources} != by_id.keys():
        raise ValueError("Expected exactly the built-in public source list")
    for row in sources:
        approved = by_id[row["id"]]
        if row["name"] != approved["name"] or _site_host(row["site"]) != _site_host(approved["site"]):
            raise ValueError("Unexpected publisher attribution")
    if not set(feed["unavailable_sources"]).issubset(hosts_by_name):
        raise ValueError("Unexpected source in availability notice")
    for row in feed["articles"]:
        approved = by_id.get(row["source_id"])
        if not approved or row["source"] != approved["name"] or _site_host(row["url"]) != _site_host(approved["site"]):
            raise ValueError("Article is outside the built-in public publisher list")
        if row["source_site"] and _site_host(row["source_site"]) != _site_host(approved["site"]):
            raise ValueError("Unexpected article publisher site")
        for source in row["sources"]:
            candidate = by_id.get(source["id"])
            if not candidate or source["name"] != candidate["name"] or (
                source["site"] and _site_host(source["site"]) != _site_host(candidate["site"])
            ):
                raise ValueError("Related source is outside the built-in public publisher list")
        for related in row["related"]:
            if _site_host(related["url"]) not in hosts_by_name.get(related["source"], ()):
                raise ValueError("Related article is outside the built-in public publisher list")


def prepare_preview(original: Path, output: Path, *, publishers: tuple[dict, ...] = FEEDS) -> dict:
    """Create a new asset directory, review manifest, and replayable v1 batches."""
    if output.exists() or output.is_symlink():
        raise ValueError("Use a new output directory")
    with (original / "feed.json").open("rb") as source:
        raw = source.read(MAX_FEED_BYTES + 1)
    if len(raw) > MAX_FEED_BYTES:
        raise ValueError("Mobile feed exceeds the rehearsal size limit")
    original_feed = json.loads(raw.decode("utf-8"))
    if (not isinstance(original_feed, dict) or original_feed.get("feed_schema_version") != FEED_SCHEMA_VERSION
            or original_feed.get("classification_revision") != CLASSIFICATION_REVISION):
        raise ValueError("Expected a current-schema, built mobile feed")
    original_articles = original_feed.get("articles")
    generated_at = parsed_datetime(original_feed.get("generated_at"))
    if (not generated_at or not isinstance(original_articles, list) or not 1 <= len(original_articles) <= MAX_MOBILE_ARTICLES):
        raise ValueError("Expected a dated, bounded mobile feed")
    # Reapply the original field and article policy checks; reject any loss of
    # stories rather than silently calling a reduced catalog equivalent.
    feed = sanitize_feed(original_feed, now=generated_at)
    if len(feed["articles"]) != len(original_articles):
        raise ValueError("Mobile feed contains invalid or ineligible articles")
    _check_scope(feed, publishers)
    batches = catalog_payloads({**feed, "stale": False})
    keys = {(entry["source_id"], entry["url"], entry["collector_id"]) for batch in batches for entry in batch["records"]}
    article_keys = [(entry["source_id"], entry["url"], entry["id"]) for entry in feed["articles"]]
    if len(keys) != len(article_keys) or len({entry["id"] for entry in feed["articles"]}) != len(article_keys) or keys != set(article_keys):
        raise ValueError("Snapshot IDs or canonical URLs do not match bookmark keys")

    output.mkdir(parents=True, exist_ok=False)
    assets = output / "assets"
    assets.mkdir()
    thumbnail_root = original.absolute() / "thumbnails"
    final = bundle_thumbnails(feed, assets, thumbnail_root if thumbnail_root.exists() else None,
                              thumbnail_anchor=original.absolute())
    missing_previews = sum(bool(before["image"]) and not after["image"]
                           for before, after in zip(feed["articles"], final["articles"], strict=True))
    if missing_previews:
        final["thumbnails_incomplete"] = True
    briefing = briefing_snapshot(final)
    feed_body, briefing_body, batches_body = wire(final), wire(briefing), wire(batches)
    (assets / "feed.json").write_bytes(feed_body)
    (assets / "briefing.json").write_bytes(briefing_body)
    (output / "batches.json").write_bytes(batches_body)
    per_source = Counter(article["source_id"] for article in final["articles"])
    manifest = {
        "kind": "public-mobile-preview-v1", "generated_at": final["generated_at"],
        "sources": {source["id"]: {"ok": source["ok"], "lead_articles": per_source[source["id"]]}
                    for source in final["sources"]},
        "articles": len(final["articles"]), "briefing_articles": briefing["article_count"],
        "thumbnail_assets": len(list((assets / "thumbnails").iterdir())), "missing_previews": missing_previews,
        "sha256": {name: hashlib.sha256(body).hexdigest() for name, body in
                   (("feed.json", feed_body), ("briefing.json", briefing_body), ("batches.json", batches_body))},
    }
    # The build refuses incomplete output without a readable manifest. Write it
    # last rather than renaming a directory of files still being scanned by Windows.
    (output / "manifest.json").write_bytes(wire(manifest))
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--original", type=Path, required=True, help="directory from mobile/build_mobile.py")
    parser.add_argument("--output", type=Path, required=True, help="new ignored/out-of-repository directory")
    args = parser.parse_args()
    try:
        print(json.dumps(prepare_preview(args.original, args.output), indent=2))
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
