"""Prepare and summarize a limited first catalog import without I/O."""
from __future__ import annotations

from collections import Counter
import hashlib
import ipaddress
import json
import re
from typing import Any
from urllib.parse import urlsplit

from .catalog_handoff import BATCH_SIZE, catalog_payloads

MAX_FIRST_IMPORT = 50
CATALOG_FIELDS = (
    "source_id", "url", "collector_id", "source_name", "title", "published_at",
    "lane", "topic", "topic_tags", "software_tags",
)
_HOST = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+")


def _approved_host(host: str) -> bool:
    if not isinstance(host, str) or len(host) > 253 or not _HOST.fullmatch(host):
        return False
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return True
    return False


def _link_is_in_scope(value: Any, hosts: frozenset[str]) -> bool:
    if not isinstance(value, str) or any(
        char.isspace() or ord(char) < 32 or ord(char) == 127 or char in "?#\\" for char in value
    ):
        return False
    try:
        parsed = urlsplit(value)
        # Compare the authority, not a suffix. This also excludes user info
        # and explicit ports. The planner never contacts the publisher.
        return parsed.scheme == "https" and parsed.netloc.lower() in hosts
    except ValueError:
        return False


def plan_first_import(
    snapshot: Any, *, approved_hosts: dict[str, frozenset[str]], limit: int = MAX_FIRST_IMPORT,
) -> dict[str, Any]:
    """Return exact staged bodies plus a summary safe to review without URLs or titles."""
    if type(limit) is not int or not 1 <= limit <= MAX_FIRST_IMPORT:
        raise ValueError(f"first import limit must be between 1 and {MAX_FIRST_IMPORT}")
    if not approved_hosts or any(
        not isinstance(source, str) or not source.strip() or not hosts or
        not isinstance(hosts, frozenset) or not all(_approved_host(host) for host in hosts)
        for source, hosts in approved_hosts.items()
    ):
        raise ValueError("approved source IDs and exact HTTPS hostnames are required")
    if not isinstance(snapshot, dict) or not isinstance(snapshot.get("articles"), list):
        raise ValueError("expected a collector feed snapshot")

    selected = []
    excluded: Counter[str] = Counter()
    for article in snapshot["articles"]:
        if not isinstance(article, dict) or not isinstance(article.get("source_id"), str):
            raise ValueError("snapshot contains an invalid article source")
        hosts = approved_hosts.get(article["source_id"])
        if not hosts:
            excluded["source_not_approved"] += 1
        elif not _link_is_in_scope(article.get("url"), hosts):
            excluded["link_out_of_scope"] += 1
        else:
            selected.append(article)

    payloads = catalog_payloads({**snapshot, "articles": selected})
    records = sorted(
        (row for batch in payloads for row in batch["records"]),
        key=lambda row: (row["source_id"], row["url"]),
    )
    if not records:
        raise ValueError("no approved catalog records to import")
    if len(records) > limit:
        raise ValueError(f"{len(records)} eligible records exceed the approved limit of {limit}")
    if any(set(record) != set(CATALOG_FIELDS) for record in records):
        raise ValueError("collector fields differ from the first-import allowlist")
    batch_metadata = {key: payloads[0][key] for key in ("version", "snapshot_at")}
    batches = [
        {**batch_metadata, "records": records[start:start + BATCH_SIZE]}
        for start in range(0, len(records), BATCH_SIZE)
    ]
    # These bytes are the planned payload; hash them rather than any source
    # snapshot, which could contain additional local-only data.
    encoded = json.dumps(batches, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return {
        "manifest": {
            **batch_metadata,
            "record_fields": list(CATALOG_FIELDS),
            "records": len(records),
            "batches": len(batches),
            "per_source": dict(sorted(Counter(row["source_id"] for row in records).items())),
            "excluded": dict(sorted(excluded.items())),
            "payload_bytes": len(encoded),
            "payload_sha256": hashlib.sha256(encoded).hexdigest(),
        },
        "payload": encoded,
    }
