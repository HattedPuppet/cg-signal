"""Send explicit collector payloads to an approved Access-protected origin.

Not connected to scheduled collection. The caller owns the destination and
credentials, and can replay the same payloads after a partial run.
"""
from __future__ import annotations

import hashlib
import hmac
import http.client
import json
import re
import time
from typing import Any

from .catalog_handoff import BATCH_SIZE, catalog_payloads
from .catalog_import_plan import CATALOG_FIELDS, MAX_FIRST_IMPORT

_ROUTE = "/internal/catalog/snapshots"
_ORIGIN = re.compile(r"https://([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)")
_RETRYABLE = {408, 429, 500, 502, 503, 504}


class CatalogDeliveryError(RuntimeError):
    """Delivery stopped. A previously committed batch can safely be retried."""


def _post(host: str, headers: dict[str, str], body: bytes) -> tuple[int, bytes]:
    connection = http.client.HTTPSConnection(host, timeout=10)
    try:
        connection.request("POST", _ROUTE, body, headers)
        response = connection.getresponse()
        return response.status, response.read(4097) if response.status == 200 else b""
    finally:
        connection.close()


def deliver_snapshot(snapshot: Any, *, origin: str, client_id: str, client_secret: str) -> dict[str, int]:
    """Validate the entire snapshot, then send bounded batches without following redirects."""
    return _deliver(catalog_payloads(snapshot), origin=origin, client_id=client_id, client_secret=client_secret)


def deliver_reviewed_import(
    payload: bytes, *, approved_sha256: str, origin: str, client_id: str, client_secret: str,
) -> dict[str, int]:
    """Send the staged records only if the frozen payload matches the separately approved hash."""
    if (
        not isinstance(payload, bytes) or len(payload) > 4 * 1024 * 1024
        or not re.fullmatch(r"[0-9a-f]{64}", approved_sha256)
        or not hmac.compare_digest(hashlib.sha256(payload).hexdigest(), approved_sha256)
    ):
        raise ValueError("catalog import payload does not match the approved fingerprint")
    try:
        batches = json.loads(payload.decode("utf-8"))
    except (UnicodeError, ValueError) as exc:
        raise ValueError("invalid reviewed catalog payload") from exc
    if (
        not isinstance(batches, list) or not 0 < len(batches) <= 2
        or any(
            not isinstance(batch, dict) or set(batch) != {"version", "snapshot_at", "records"}
            or type(batch["version"]) is not int or batch["version"] != 1 or not isinstance(batch["snapshot_at"], str)
            or not isinstance(batch["records"], list) or not 0 < len(batch["records"]) <= BATCH_SIZE
            or any(not isinstance(record, dict) or set(record) != set(CATALOG_FIELDS) for record in batch["records"])
            for batch in batches
        )
        or sum(len(batch["records"]) for batch in batches) > MAX_FIRST_IMPORT
        or len({batch["snapshot_at"] for batch in batches}) != 1
    ):
        raise ValueError("invalid reviewed catalog batch structure")
    return _deliver(batches, origin=origin, client_id=client_id, client_secret=client_secret)


def _deliver(payloads: list[dict[str, Any]], *, origin: str, client_id: str, client_secret: str) -> dict[str, int]:
    target = _ORIGIN.fullmatch(origin)
    if not target or len(target[1]) > 253 or any(len(label) > 63 for label in target[1].split(".")):
        raise ValueError("catalog origin must be an explicit HTTPS hostname with no path or port")
    if any(not isinstance(value, str) or not re.fullmatch(r"[\x21-\x7e]{1,512}", value)
           for value in (client_id, client_secret)):
        raise ValueError("invalid or missing catalog service credentials")
    headers = {
        "Content-Type": "application/json",
        "CF-Access-Client-Id": client_id,
        "CF-Access-Client-Secret": client_secret,
    }
    bodies = [json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8") for payload in payloads]
    if any(len(body) > 2 * 1024 * 1024 for body in bodies):
        raise ValueError("catalog payload exceeds the request size limit")

    totals = {"received": 0, "changed": 0}
    for index, (payload, body) in enumerate(zip(payloads, bodies), start=1):
        for attempt in range(3):
            try:
                status, reply = _post(target[1], headers, body)
            except (OSError, http.client.HTTPException):
                if attempt == 2:
                    raise CatalogDeliveryError(f"Catalog batch {index} failed after transport retries") from None
            else:
                if status == 200:
                    if len(reply) > 4096:
                        raise CatalogDeliveryError(f"Unexpected acknowledgement for catalog batch {index}")
                    try:
                        result = json.loads(reply)
                    except (ValueError, UnicodeError):
                        raise CatalogDeliveryError(f"Invalid acknowledgement for catalog batch {index}") from None
                    if (not isinstance(result, dict) or type(result.get("received")) is not int
                            or result["received"] != len(payload["records"])
                            or type(result.get("changed")) is not int
                            or not 0 <= result["changed"] <= result["received"]):
                        raise CatalogDeliveryError(f"Unexpected acknowledgement for catalog batch {index}")
                    totals["received"] += result["received"]
                    totals["changed"] += result["changed"]
                    break
                if status not in _RETRYABLE or attempt == 2:
                    raise CatalogDeliveryError(f"Catalog batch {index} failed with HTTP {status}")
            time.sleep(0.5 * 2 ** attempt)
    return totals
