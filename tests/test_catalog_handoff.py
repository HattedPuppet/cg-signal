from __future__ import annotations

import json
import tempfile
import unittest
from email.message import Message
from pathlib import Path
from unittest.mock import Mock, patch

from cg_signal.catalog_handoff import BATCH_SIZE, catalog_payloads
from cg_signal.config import RuntimePaths
from cg_signal.feeds import FeedService
from cg_signal.safe_http import SafeHttpResponse

def collector_snapshot() -> dict:
    source = {
        "id": "catalog-test", "name": "Synthetic Publisher", "accent": "#ffffff",
        "site": "https://catalog.example.test", "feed": "https://catalog.example.test/rss",
    }
    rss = """<rss><channel>
      <item><title>Blender rigging workflow</title>
        <link>https://catalog.example.test/rig?utm_source=test</link>
        <description>Rigging and animation in Blender.</description>
        <pubDate>2025-11-02T04:02:00Z</pubDate></item>
      <item><title>Blender rigging workflow</title>
        <link>https://catalog.example.test/rig</link>
        <pubDate>2025-11-02T04:02:00Z</pubDate></item>
      <item><title>Houdini の背景制作</title>
        <link>https://catalog.example.test/houdini</link>
        <description>Procedural environment in Houdini.</description>
        <pubDate>2025-11-02T04:01:00Z</pubDate></item>
    </channel></rss>""".encode("utf-8")
    headers = Message()
    headers["Content-Type"] = "application/rss+xml"
    http = Mock()
    http.get.return_value = SafeHttpResponse(200, headers, rss, source["feed"])
    with tempfile.TemporaryDirectory() as directory:
        service = FeedService(RuntimePaths.for_root(Path(directory)), http_client=http)
        with (
            patch.object(service.repository, "list_source_configs", return_value=[source]),
            patch.object(service, "schedule_thumbnail_enrichment"),
        ):
            snapshot = service.refresh_feed()
    http.get.assert_called_once()
    snapshot["generated_at"] = "2025-11-02T05:00:00Z"
    return snapshot


class CatalogHandoffTests(unittest.TestCase):
    def setUp(self):
        self.snapshot = collector_snapshot()

    def test_real_collector_pipeline_dedupes_classifies_and_preserves_attribution(self):
        self.assertEqual(self.snapshot["raw_count"], 3)
        self.assertEqual(self.snapshot["unique_count"], 2)
        self.snapshot["articles"][0].update({"note": "secret note", "image": "private-path"})
        (batch,) = catalog_payloads(self.snapshot)
        payload = json.dumps(batch)
        for excluded in ("secret note", "private-path", "utm_source", "Rigging and animation"):
            self.assertNotIn(excluded, payload)
        self.assertEqual(batch["version"], 1)
        self.assertEqual(batch["snapshot_at"], "2025-11-02T05:00:00.000000+00:00")
        self.assertEqual([
            (row["title"], row["url"], row["source_name"], row["software_tags"])
            for row in batch["records"]
        ], [
            ("Blender rigging workflow", "https://catalog.example.test/rig", "Synthetic Publisher", ["Blender"]),
            ("Houdini の背景制作", "https://catalog.example.test/houdini", "Synthetic Publisher", ["Houdini"]),
        ])

    def test_batches_are_bounded_and_reproducible(self):
        template = self.snapshot["articles"][0]
        self.snapshot["articles"] = [
            {**template, "id": str(index), "url": f"https://catalog.example.test/{index}"}
            for index in range(BATCH_SIZE + 1)
        ]
        batches = catalog_payloads(self.snapshot)
        self.assertEqual([len(batch["records"]) for batch in batches], [BATCH_SIZE, 1])
        self.assertEqual(batches, catalog_payloads(self.snapshot))

    def test_invalid_or_conflicting_snapshot_rejected_before_any_batches(self):
        article = self.snapshot["articles"][0]
        for updates in (
            {"stale": True}, {"generated_at": "2025-11-02"}, {"classification_revision": None},
            {"articles": [article, {**article, "title": "Conflicting title"}]},
            {"articles": [{**article, "published_at": "2099-11-02T06:00:00Z"}]},
            {"articles": [{**article, "url": "https://name:password@catalog.example.test/rig"}]},
        ):
            with self.subTest(updates=updates), self.assertRaises(ValueError):
                catalog_payloads({**self.snapshot, **updates})
