"""Publish bookmark lookup records derived only from the public feed."""
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
from typing import Any


def write_catalog_records(output: Path, feed: dict[str, Any]) -> None:
    directory = output / "catalog-records"
    directory.mkdir()
    for article in feed["articles"]:
        source_id, url = article["source_id"], article["url"]
        if not source_id or len(url) > 2048 or any(char in url for char in ("#", "\\")):
            continue
        published = datetime.fromisoformat(article["published_at"])
        if published.tzinfo is None:
            continue
        record = {
            "source_id": source_id, "url": url, "collector_id": article["id"],
            "source_name": article["source"], "title": article["title"],
            "published_at": published.astimezone(timezone.utc).isoformat(timespec="microseconds"),
            "lane": article["lane"], "topic": article["topic"],
            "topic_tags": article["topic_tags"], "software_tags": article["software_tags"],
        }
        key = json.dumps([source_id, url], ensure_ascii=False, separators=(",", ":"))
        name = sha256(key.encode("utf-8")).hexdigest()
        (directory / f"{name}.json").write_text(
            json.dumps(record, ensure_ascii=False, separators=(",", ":")), encoding="utf-8",
        )
