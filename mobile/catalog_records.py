"""Publish bookmark lookup records derived only from the public feed."""
from collections import Counter
from datetime import datetime, timezone
from hashlib import sha256
import json
import re
from pathlib import Path
from typing import Any


def write_catalog_records(output: Path, feed: dict[str, Any]) -> None:
    directory = output / "catalog-records"
    directory.mkdir()
    keys = Counter((article["source_id"], article["url"]) for article in feed["articles"])
    for article in feed["articles"]:
        source_id, url = article["source_id"], article["url"]
        tags = article["topic_tags"] + article["software_tags"]
        if (
            keys[source_id, url] != 1 or not source_id.strip() or len(source_id) > 200 or len(article["id"]) > 200
            or len(article["source"]) > 300 or len(url) > 2048 or not url.startswith(("https://", "http://"))
            or re.search(r"[\s\x00-\x1f\x7f#\\]", url)
            or any("\0" in value for value in [source_id, article["id"], article["title"], article["source"], article["topic"], *tags])
        ):
            article["cloud_bookmarkable"] = False
            continue
        try:
            published = datetime.fromisoformat(article["published_at"])
            if published.tzinfo is None:
                published = published.replace(tzinfo=timezone.utc)
            canonical_date = published.astimezone(timezone.utc).isoformat(timespec="microseconds")
        except (ValueError, OverflowError):
            article["cloud_bookmarkable"] = False
            continue
        record = {
            "source_id": source_id, "url": url, "collector_id": article["id"],
            "source_name": article["source"], "title": article["title"],
            "published_at": canonical_date,
            "lane": article["lane"], "topic": article["topic"][:120],
            "topic_tags": article["topic_tags"], "software_tags": article["software_tags"],
        }
        key = json.dumps([source_id, url], ensure_ascii=False, separators=(",", ":"))
        name = sha256(key.encode("utf-8")).hexdigest()
        body = json.dumps(record, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(body) > 32 * 1024:
            article["cloud_bookmarkable"] = False
            continue
        (directory / f"{name}.json").write_bytes(body)
