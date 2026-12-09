"""Publish bookmark lookup records derived only from the public feed."""
from datetime import datetime, timezone
from hashlib import sha256
import json
import re
from pathlib import Path
from typing import Any


def write_catalog_records(output: Path, feed: dict[str, Any]) -> None:
    directory = output / "catalog-records"
    directory.mkdir()
    for article in feed["articles"]:
        source_id, url = article["source_id"], article["url"]
        tags = article["topic_tags"] + article["software_tags"]
        if (
            not source_id.strip() or len(source_id) > 200 or len(article["id"]) > 200
            or len(article["source"]) > 300 or len(url) > 2048 or not url.startswith(("https://", "http://"))
            or re.search(r"[\s\x00-\x1f\x7f#\\]", url)
            or any("\0" in value for value in [source_id, article["id"], article["title"], article["source"], article["topic"], *tags])
        ):
            article["cloud_bookmarkable"] = False
            continue
        published = datetime.fromisoformat(article["published_at"])
        if published.tzinfo is None:
            published = published.replace(tzinfo=timezone.utc)
        record = {
            "source_id": source_id, "url": url, "collector_id": article["id"],
            "source_name": article["source"], "title": article["title"],
            "published_at": published.astimezone(timezone.utc).isoformat(timespec="microseconds"),
            "lane": article["lane"], "topic": article["topic"][:120],
            "topic_tags": article["topic_tags"], "software_tags": article["software_tags"],
        }
        key = json.dumps([source_id, url], ensure_ascii=False, separators=(",", ":"))
        name = sha256(key.encode("utf-8")).hexdigest()
        (directory / f"{name}.json").write_text(
            json.dumps(record, ensure_ascii=False, separators=(",", ":")), encoding="utf-8",
        )
