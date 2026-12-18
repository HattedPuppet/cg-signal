from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import tempfile
import unittest

from cg_signal.catalog_preview import prepare_preview, wire
from cg_signal.config import FEEDS
from cg_signal.thumbnails import validate_thumbnail_bytes
from mobile.build_mobile import briefing_snapshot, build_site
from test_catalog_handoff import collector_snapshot


SOURCES = tuple(source for source in FEEDS if source["id"] in {"blender-developers", "cgworld"})


def preview_fixture(root: Path) -> Path:
    snapshot = collector_snapshot()
    now = datetime.now(timezone.utc)
    cache = root / "cache"
    thumbnails = cache / "thumbnails"
    thumbnails.mkdir(parents=True)
    png = Path(__file__).resolve().parents[1] / "static" / "icon-192.png"
    preview = validate_thumbnail_bytes(png.read_bytes(), "image/png")
    assert preview is not None
    (cache / preview.reference).write_bytes(preview.body)
    first, second = snapshot["articles"]
    for index, (article, source) in enumerate(zip((first, second), reversed(SOURCES), strict=True)):
        article.update({"source": source["name"], "source_id": source["id"], "source_site": source["site"],
                        "url": f"{source['site']}article-{index}", "id": f"story-{index}",
                        "published_at": now.isoformat(), "sources": [], "related": []})
    first["image"] = preview.reference
    first["related"] = [{"title": "Publisher follow-up", "source": second["source"],
                         "url": second["url"], "published_at": second["published_at"]}]
    first["source_count"] = 2
    snapshot.update({"generated_at": now.isoformat(), "sources": [{**source, "ok": True, "count": 1,
                                                                 "last_success_at": now.isoformat()} for source in SOURCES]})
    return build_site(root / "original", snapshot, thumbnail_root=thumbnails, thumbnail_anchor=cache)


class CatalogPreviewTests(unittest.TestCase):
    def test_preserves_original_feed_briefing_and_thumbnail_and_separates_the_batches(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            original = preview_fixture(root)
            preview = root / "prepared"
            manifest = prepare_preview(original, preview, publishers=SOURCES)
            assets = preview / "assets"
            self.assertEqual({file.name for file in assets.iterdir()}, {"feed.json", "briefing.json", "thumbnails"})
            for name in ("feed.json", "briefing.json"):
                self.assertEqual((assets / name).read_bytes(), (original / name).read_bytes())
            self.assertEqual(manifest["thumbnail_assets"], 1)
            self.assertEqual(manifest["missing_previews"], 0)
            self.assertEqual(manifest["briefing_articles"], 2)
            batches = json.loads((preview / "batches.json").read_bytes())
            self.assertEqual([row["collector_id"] for row in batches[0]["records"]], ["story-0", "story-1"])
            with self.assertRaisesRegex(ValueError, "new output directory"):
                prepare_preview(original, preview, publishers=SOURCES)

    def test_missing_thumbnail_allows_text_and_old_feed_produces_valid_empty_briefing(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            original = preview_fixture(root)
            for file in (original / "thumbnails").iterdir():
                file.unlink()
            feed = json.loads((original / "feed.json").read_bytes())
            for article in feed["articles"]:
                article["published_at"] = (datetime.now(timezone.utc) - timedelta(days=8)).isoformat()
            (original / "feed.json").write_bytes(wire(feed))
            preview = root / "prepared"
            manifest = prepare_preview(original, preview, publishers=SOURCES)
            self.assertEqual((manifest["thumbnail_assets"], manifest["missing_previews"]), (0, 1))
            result = json.loads((preview / "assets" / "feed.json").read_bytes())
            self.assertTrue(result["thumbnails_incomplete"])
            self.assertEqual(briefing_snapshot(result)["articles"], [])
            self.assertEqual(manifest["briefing_articles"], 0)

    def test_rejects_nonpublic_sources_and_wrong_or_inconsistent_publisher_urls(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            original = preview_fixture(root)
            path = original / "feed.json"
            baseline = path.read_bytes()
            modifications = [
                lambda feed: feed["sources"].pop(),
                lambda feed: feed["articles"][0].update({"url": "https://not-the-publisher.example/article"}),
                lambda feed: feed["articles"][0]["related"][0].update({"url": "https://other.example/secret"}),
                lambda feed: feed["articles"][0].update({"url": f"{SOURCES[1]['site']}article-0?utm_source=noncanonical"}),
            ]
            for alter in modifications:
                with self.subTest(alter=alter):
                    feed = json.loads(baseline)
                    alter(feed)
                    path.write_bytes(wire(feed))
                    output = root / "prepared"
                    with self.assertRaises(ValueError):
                        prepare_preview(original, output, publishers=SOURCES)
                    self.assertFalse(output.exists())
