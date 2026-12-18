"""Build private catalog request bodies from an already collected feed snapshot.

This adapter does not collect, upload, write local files, or read app state.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from .article_policy import article_is_publishable
from .config import CLASSIFICATION_REVISION, FEED_SCHEMA_VERSION
from .feeds import canonical_url
from .storage import normalized_http_url

BATCH_SIZE = 25


def _timestamp(value: Any, field: str) -> str:
    try:
        parsed = datetime.fromisoformat(value)
        if parsed.tzinfo is not None:
            return parsed.astimezone(timezone.utc).isoformat(timespec="microseconds")
    except (TypeError, ValueError, OverflowError):
        pass
    raise ValueError(f"{field} must be a timestamp with a timezone")


def _text(article: dict[str, Any], field: str, bound: int, *, required: bool = True) -> str:
    value = article.get(field, "" if not required else None)
    if (
        not isinstance(value, str) or (required and not value.strip())
        or len(value) > bound or "\x00" in value
    ):
        raise ValueError(f"invalid article {field}")
    return value


def _tags(article: dict[str, Any], field: str) -> list[str]:
    value = article.get(field, [])
    if not isinstance(value, list) or len(value) > 32 or any(
        not isinstance(tag, str) or not tag.strip() or len(tag) > 120 or "\x00" in tag
        for tag in value
    ):
        raise ValueError(f"invalid article {field}")
    return list(value)


def catalog_payloads(snapshot: Any) -> list[dict[str, Any]]:
    """Validate and project the snapshot into versioned Collector API payloads."""
    if not isinstance(snapshot, dict) or snapshot.get("feed_schema_version") != FEED_SCHEMA_VERSION:
        raise ValueError("unsupported feed snapshot schema")
    if snapshot.get("classification_revision") != CLASSIFICATION_REVISION:
        raise ValueError("unsupported feed classification revision")
    if snapshot.get("stale") is not False:
        raise ValueError("a fresh collector snapshot is required")
    snapshot_at = _timestamp(snapshot.get("generated_at"), "generated_at")
    observed = datetime.fromisoformat(snapshot_at)
    articles = snapshot.get("articles")
    if not isinstance(articles, list):
        raise ValueError("feed snapshot must contain an articles list")

    by_key: dict[tuple[str, str], dict[str, Any]] = {}
    for article in articles:
        if not article_is_publishable(article, now=observed):
            raise ValueError("snapshot contains an ineligible article")
        source_id = _text(article, "source_id", 200)
        raw_url = _text(article, "url", 2048)
        url = canonical_url(normalized_http_url(raw_url, "article URL"))
        if not url or len(url) > 2048 or any(
            char.isspace() or ord(char) < 32 or ord(char) == 127 or char == "\\" for char in raw_url
        ):
            raise ValueError("invalid article URL")
        record = {
            "source_id": source_id,
            "url": url,
            "collector_id": _text(article, "id", 200),
            "source_name": _text(article, "source", 300),
            "title": _text(article, "title", 5000),
            "published_at": _timestamp(article["published_at"], "published_at"),
            "lane": _text(article, "lane", 120),
            "topic": _text(article, "topic", 120, required=False),
            "topic_tags": _tags(article, "topic_tags"),
            "software_tags": _tags(article, "software_tags"),
        }
        key = (source_id, url)
        if key in by_key and by_key[key] != record:
            raise ValueError("snapshot contains conflicting records for a source URL")
        by_key[key] = record

    records = list(by_key.values())
    return [
        {"version": 1, "snapshot_at": snapshot_at, "records": records[start:start + BATCH_SIZE]}
        for start in range(0, len(records), BATCH_SIZE)
    ]
