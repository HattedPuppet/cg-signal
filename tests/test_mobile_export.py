import hashlib
import importlib.util
import json
import re
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

from cg_signal.thumbnails import store_thumbnail, validate_thumbnail_bytes


MODULE_PATH = Path(__file__).resolve().parents[1] / "mobile" / "build_mobile.py"
SPEC = importlib.util.spec_from_file_location("build_mobile", MODULE_PATH)
build_mobile = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(build_mobile)


class MobileExportTests(unittest.TestCase):
    def test_refreshes_compatible_history_without_trusting_stale_labels(self):
        current = {**self.fixture(), "classification_version": 5}
        previous = self.fixture()
        row = previous["articles"][0]
        row.update(id="old", title="Unity 7 Beta is here", summary="New rendering controls",
                   lane="Industry", software_group="Industry context", url="https://example.com/old",
                   published_at="2026-07-15T09:00:00+00:00", story_type="stale", story_type_source="model")
        result = build_mobile.merge_feed_history(
            current, previous, now=datetime(2026, 7, 16, 10, tzinfo=timezone.utc),
        )
        self.assertEqual(result["carried_forward_count"], 1)
        self.assertEqual(result["classification_revision"], 5)
        self.assertEqual([a["id"] for a in result["articles"]], ["article-1", "old"])
        older = result["articles"][1]
        self.assertEqual(older["lane"], "Tech & Development")
        self.assertEqual(older["software_group"], "Unity")
        self.assertEqual(older["topic_tags"], [])
        self.assertEqual(older["story_type"], "Tools & Updates")
        self.assertEqual(older["story_type_source"], "rules")
        self.assertEqual(row["lane"], "Industry")

    def test_public_tech_sections_use_headline_even_without_production_tags(self):
        payload = self.fixture()
        item = payload["articles"][0]
        item.update(topic_tags=[], story_type="fake", story_type_source="model")
        payload["articles"].extend([
            {**item, "id": "mixed", "url": "https://example.com/mixed",
             "title": "A conversation with VFX artists", "cluster_size": 2,
             "topic_tags": ["VFX, simulation & procedural", "Research & emerging tech"],
             "summary": "Other publisher's research paper"},
            {**item, "id": "news", "url": "https://example.com/news",
             "lane": "Industry", "title": "A game tutorial"},
        ])
        with tempfile.TemporaryDirectory() as directory:
            folder = build_mobile.build_site(Path(directory) / "site", payload)
            rows = json.loads((folder / "feed.json").read_bytes())["articles"]
        self.assertEqual(rows[0]["story_type"], "Tutorials & Breakdowns")
        self.assertEqual(rows[0]["story_type_source"], "rules")
        self.assertEqual(rows[0]["topic_tags"], [])
        self.assertEqual(rows[1]["topic_tags"], ["VFX, simulation & procedural"])
        for row in rows[1:]:
            self.assertNotIn("story_type", row)
            self.assertNotIn("story_type_source", row)

    def fixture(self):
        return {
            "classification_version": 4,
            "generated_at": "2026-07-16T10:00:00+00:00",
            "duplicates_collapsed": 2,
            "archive_count": 999,
            "saved": ["private-id"],
            "notes": {"private-id": "never publish this"},
            "articles": [
                {
                    "id": "article-1",
                    "title": "Blender workflow",
                    "url": "https://example.com/article",
                    "summary": "A public RSS excerpt",
                    "published_at": "2026-07-16T09:00:00+00:00",
                    "source": "Example",
                    "source_id": "example",
                    "lane": "Tech & Development",
                    "software_group": "Blender",
                    "software_tags": ["Blender"],
                    "topic_tags": ["Modeling & sculpting"],
                    "priority_score": 88,
                    "private_note": "do not copy",
                    "related": [{"source": "Other", "title": "Coverage", "url": "https://other.example", "secret": "no"}],
                    "sources": [{"id": "example", "name": "Example", "accent": "#fff", "feed": "https://example.com/private-feed"}],
                }
            ],
            "sources": [
                {
                    "id": "example",
                    "name": "Example",
                    "site": "https://example.com",
                    "feed": "https://example.com/feed.xml",
                    "accent": "#fff",
                    "ok": True,
                    "count": 1,
                    "etag": '"private-request-validator"',
                }
            ],
            "warnings": ["Example: connection detail that should stay private"],
        }

    def test_public_payload_uses_an_explicit_allowlist(self):
        result = build_mobile.sanitize_feed(self.fixture())
        serialized = str(result)
        self.assertEqual(result["schema_version"], 2)
        self.assertEqual(result["unique_count"], 1)
        self.assertNotIn("saved", result)
        self.assertNotIn("archive_count", result)
        self.assertNotIn("never publish this", serialized)
        self.assertNotIn("private_note", serialized)
        self.assertNotIn("feed.xml", serialized)
        self.assertNotIn("private-request-validator", serialized)
        self.assertNotIn("connection detail", serialized)
        self.assertEqual(result["unavailable_sources"], ["Example"])

    def test_build_publishes_a_public_bookmark_record_and_matching_briefing(self):
        payload = self.fixture()
        payload["generated_at"] = "2026-07-16x12:00:00+02:00"
        article = payload["articles"][0]
        article["title"] = "制作ワークフロー"
        article["url"] = "https://example.com/制作"
        article["topic"] = "x" * 121
        payload["articles"].extend([
            {**article, "id": "unsafe", "url": "https://example.com/literal space"},
            {**article, "id": "x" * 201, "url": "https://example.com/long-id"},
            {**article, "source_id": "x" * 201, "url": "https://example.com/long-source-id"},
            {**article, "source": "x" * 301, "url": "https://example.com/long-source-name"},
            {**article, "id": "bad-host", "url": "https://%zz/"},
        ])
        key = b'[' + json.dumps(article["source_id"]).encode() + b',' + json.dumps(article["url"], ensure_ascii=False).encode() + b']'
        with tempfile.TemporaryDirectory() as directory:
            output = build_mobile.build_site(Path(directory) / "site", payload)
            feed = json.loads((output / "feed.json").read_text(encoding="utf-8"))
            path = output / "catalog-records" / f"{hashlib.sha256(key).hexdigest()}.json"
            raw = path.read_text(encoding="utf-8")
            record = json.loads(raw)
            self.assertEqual(record["collector_id"], feed["articles"][0]["id"])
            self.assertEqual(record["title"], article["title"])
            self.assertEqual(record["published_at"], "2026-07-16T09:00:00.000000+00:00")
            self.assertNotIn("private_note", raw)
            self.assertNotIn("excerpt", record)
            self.assertEqual(len(record["topic"]), 120)
            self.assertEqual(feed["generated_at"], "2026-07-16T10:00:00+00:00")
            self.assertEqual(len(feed["articles"]), 6)
            self.assertTrue(all(item["cloud_bookmarkable"] is False for item in feed["articles"][1:]))
            self.assertEqual(list((output / "catalog-records").glob("*.json")), [path])
            briefing = json.loads((output / "briefing.json").read_text(encoding="utf-8"))
            self.assertEqual(briefing["generated_at"], feed["generated_at"])
            self.assertEqual(briefing["articles"][0]["id"], record["collector_id"])

    def test_uncatalogable_dates_and_duplicate_keys_do_not_break_public_release(self):
        payload = self.fixture()
        article = payload["articles"][0]
        payload["articles"].extend([
            {**article, "id": "duplicate-for-same-url"},
            {**article, "id": "overflow", "url": "https://example.com/old", "published_at": "0001-01-01T00:00:00+01:00"},
        ])
        with tempfile.TemporaryDirectory() as directory:
            output = build_mobile.build_site(Path(directory) / "site", payload)
            feed = json.loads((output / "feed.json").read_text(encoding="utf-8"))
            self.assertEqual(len(feed["articles"]), 3)
            self.assertTrue(all(item["cloud_bookmarkable"] is False for item in feed["articles"]))
            self.assertEqual(list((output / "catalog-records").glob("*.json")), [])

    def test_invalid_briefing_timestamp_does_not_replace_existing_output(self):
        payload = self.fixture()
        for bad_timestamp in (None, "not a timestamp", "0001-01-02T00:00:00+00:00", "0001-01-04T00:00:00+01:00", "", 123, "x" * 129):
            with self.subTest(timestamp=bad_timestamp), tempfile.TemporaryDirectory() as directory:
                payload["generated_at"] = bad_timestamp
                output = Path(directory)
                keep = output / "keep.txt"
                keep.write_text("previous release", encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "valid feed timestamp"):
                    build_mobile.build_site(output, payload)
                self.assertEqual(keep.read_text(encoding="utf-8"), "previous release")

    def test_sanitizer_normalizes_null_nested_values_and_drops_bad_urls(self):
        payload = self.fixture()
        payload["articles"][0]["software_tags"] = None
        payload["articles"][0]["topic_tags"] = ["Blender", 7]
        payload["articles"][0]["related"] = [None, {"title": "missing URL"}]
        payload["articles"][0]["sources"] = ["wrong", {"id": "example", "name": "Example", "site": "javascript:bad"}]
        payload["sources"] = [None, {"id": "example", "name": "Example", "site": "file:///private"}]
        result = build_mobile.sanitize_feed(payload)
        article = result["articles"][0]
        self.assertEqual(article["software_tags"], [])
        self.assertEqual(article["topic_tags"], ["Blender"])
        self.assertEqual(article["related"], [])
        self.assertEqual(article["sources"], [])
        self.assertEqual(result["sources"], [])
        self.assertNotIn("javascript:", str(result))
        self.assertNotIn("file:", str(result))

    def test_sanitizer_and_renderers_do_not_emit_remote_thumbnail_urls(self):
        payload = self.fixture()
        payload["articles"][0]["image"] = "https://cdn.example.test/card.jpg"
        result = build_mobile.sanitize_feed(payload)
        self.assertEqual(result["articles"][0]["image"], "")
        desktop = (MODULE_PATH.parents[1] / "static" / "app.js").read_text(encoding="utf-8")
        mobile = (MODULE_PATH.parent / "site" / "app.js").read_text(encoding="utf-8")
        self.assertIn("function safeImageUrl", desktop)
        self.assertIn("function safeImageUrl", mobile)

    def test_sanitizer_caps_collections_at_shared_validator_limits(self):
        payload = self.fixture()
        payload["warnings"] = []
        payload["articles"] = [
            {
                **payload["articles"][0],
                "id": f"article-{index}",
                "url": f"https://example.com/article-{index}",
            }
            for index in range(build_mobile.MAX_MOBILE_ARTICLES + 1)
        ]
        payload["sources"] = [
            {
                "id": f"source-{index}",
                "name": f"Source {index}",
                "site": f"https://source-{index}.example",
                "accent": "#fff",
                "ok": True,
                "count": index,
            }
            for index in range(build_mobile.MAX_MOBILE_SOURCES + 1)
        ]
        payload["unavailable_sources"] = [
            f"Unavailable {index}"
            for index in range(build_mobile.MAX_MOBILE_UNAVAILABLE_SOURCES + 1)
        ]

        result = build_mobile.sanitize_feed(payload)

        self.assertEqual(len(result["articles"]), build_mobile.MAX_MOBILE_ARTICLES)
        self.assertEqual(result["articles"][0]["id"], "article-0")
        self.assertEqual(result["articles"][-1]["id"], "article-1499")
        self.assertEqual(len(result["sources"]), build_mobile.MAX_MOBILE_SOURCES)
        self.assertEqual(result["sources"][0]["id"], "source-0")
        self.assertEqual(result["sources"][-1]["id"], "source-299")
        self.assertEqual(
            len(result["unavailable_sources"]),
            build_mobile.MAX_MOBILE_UNAVAILABLE_SOURCES,
        )
        self.assertEqual(result["unavailable_sources"][-1], "Unavailable 299")

        domain = (MODULE_PATH.parents[1] / "static" / "domain.mjs").read_text(encoding="utf-8")
        self.assertIn(f"MAX_FEED_ARTICLES = {build_mobile.MAX_MOBILE_ARTICLES}", domain)
        self.assertIn(f"MAX_FEED_SOURCES = {build_mobile.MAX_MOBILE_SOURCES}", domain)

    def test_build_copies_only_mobile_assets_and_sanitized_feed(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "site"
            build_mobile.build_site(output, self.fixture())
            self.assertTrue((output / "index.html").is_file())
            self.assertTrue((output / "feed.json").is_file())
            self.assertTrue((output / "domain.mjs").is_file())
            self.assertTrue((output / "feed-list.mjs").is_file())
            self.assertFalse((output / "user-state.json").exists())
            self.assertFalse((output / "cg-signal.db").exists())

    def test_briefing_matches_the_final_public_feed_and_its_72_hour_window(self):
        current = self.fixture()
        story = current["articles"][0]
        related = {
            "source": "Other", "title": "Related coverage", "url": "https://other.example/news",
            "published_at": "2026-07-12T09:00:00Z",
        }
        story.update({
            "summary": "技" * 300, "published_at": current["generated_at"],
            "related": [{**related, "private_note": "never publish this"}],
        })
        previous = self.fixture()
        previous["articles"] = [
            {**story, "id": label, "url": f"https://example.com/{label}", "published_at": published, "related": []}
            for label, published in (
                ("outside", "2026-07-13T09:59:59Z"),
                ("boundary", "2026-07-13T19:00:00+09:00"),
                ("ahead", "2026-07-16T10:01:00Z"),
            )
        ]
        merged = build_mobile.merge_feed_history(
            current, previous, now=datetime(2026, 7, 16, 10, tzinfo=timezone.utc),
        )
        with tempfile.TemporaryDirectory() as temporary:
            output = build_mobile.build_site(Path(temporary) / "site", merged)
            full_feed = json.loads((output / "feed.json").read_text(encoding="utf-8"))
            briefing = json.loads((output / "briefing.json").read_text(encoding="utf-8"))
        self.assertEqual(briefing["schema_version"], 1)
        self.assertEqual(briefing["generated_at"], full_feed["generated_at"])
        self.assertEqual(briefing["window_start"], "2026-07-13T10:00:00+00:00")
        self.assertEqual(briefing["feed_article_count"], len(full_feed["articles"]))
        self.assertEqual(briefing["feed_article_count"], 4)
        self.assertEqual(briefing["article_count"], 2)
        self.assertEqual([item["id"] for item in briefing["articles"]], ["article-1", "boundary"])
        item = briefing["articles"][0]
        self.assertEqual(item["url"], story["url"])
        self.assertEqual(item["source"], story["source"])
        self.assertEqual(item["excerpt"], "技" * build_mobile.BRIEFING_EXCERPT_LENGTH)
        self.assertEqual(item["related"], [related])
        self.assertEqual(briefing["unavailable_sources"], ["Example"])
        self.assertNotIn("image", item)
        self.assertNotIn("private", str(briefing))

    def test_briefing_allows_a_quiet_window(self):
        payload = self.fixture()
        payload["articles"][0]["published_at"] = "2026-07-01T10:00:00Z"
        briefing = build_mobile.briefing_snapshot(build_mobile.sanitize_feed(payload))
        self.assertEqual(briefing["feed_article_count"], 1)
        self.assertEqual(briefing["article_count"], 0)
        self.assertEqual(briefing["articles"], [])

    def test_mobile_bundle_copies_only_verified_referenced_thumbnails(self):
        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary) / "http"
            validated = validate_thumbnail_bytes(b"\x89PNG\r\n\x1a\nmobile", "image/png")
            reference = store_thumbnail(cache / "thumbnails", validated)
            payload = self.fixture()
            payload["articles"][0]["image"] = reference
            output = Path(temporary) / "site"
            build_mobile.build_site(output, payload, thumbnail_root=cache / "thumbnails")
            emitted = json.loads((output / "feed.json").read_text(encoding="utf-8"))
            self.assertEqual(emitted["articles"][0]["image"], reference)
            self.assertEqual((output / reference).read_bytes(), validated.body)

            (cache / "thumbnails" / Path(reference).name).unlink()
            build_mobile.build_site(output, payload, thumbnail_root=cache / "thumbnails")
            emitted = json.loads((output / "feed.json").read_text(encoding="utf-8"))
            self.assertEqual(emitted["articles"][0]["image"], "")
            self.assertFalse((output / reference).exists())

    def test_mobile_bundle_keeps_referenced_thumbnails_beyond_legacy_cap(self):
        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary) / "http"
            output = Path(temporary) / "site"
            thumbnail_root = cache / "thumbnails"
            thumbnail_root.mkdir(parents=True)
            payload = self.fixture()
            articles = []
            for index in range(501):
                body = b"\x89PNG\r\n\x1a\n" + index.to_bytes(4, "big")
                validated = validate_thumbnail_bytes(body, "image/png")
                reference = validated.reference
                (thumbnail_root / Path(reference).name).write_bytes(validated.body)
                articles.append({
                    **payload["articles"][0],
                    "id": f"article-{index}",
                    "url": f"https://example.com/article-{index}",
                    "image": reference,
                })
            payload["articles"] = articles

            build_mobile.build_site(output, payload, thumbnail_root=thumbnail_root)

            emitted = json.loads((output / "feed.json").read_text(encoding="utf-8"))
            self.assertEqual(len(emitted["articles"]), 501)
            self.assertEqual(sum(bool(article["image"]) for article in emitted["articles"]), 501)
            self.assertEqual(len(list((output / "thumbnails").iterdir())), 501)

    def test_mobile_bundle_spends_byte_budget_on_newer_articles_first(self):
        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary) / "http"
            output = Path(temporary) / "site"
            thumbnail_root = cache / "thumbnails"
            thumbnail_root.mkdir(parents=True)
            payload = self.fixture()
            old = validate_thumbnail_bytes(b"\x89PNG\r\n\x1a\nold", "image/png")
            new = validate_thumbnail_bytes(b"\x89PNG\r\n\x1a\nnew", "image/png")
            assert old and new
            (thumbnail_root / Path(old.reference).name).write_bytes(old.body)
            (thumbnail_root / Path(new.reference).name).write_bytes(new.body)
            payload["articles"] = [
                {
                    **payload["articles"][0],
                    "id": "older",
                    "url": "https://example.com/older",
                    "published_at": "2026-07-16T08:00:00+00:00",
                    "image": old.reference,
                },
                {
                    **payload["articles"][0],
                    "id": "newer",
                    "url": "https://example.com/newer",
                    "published_at": "2026-07-16T10:00:00+00:00",
                    "image": new.reference,
                },
            ]

            with mock.patch.object(build_mobile, "MAX_MOBILE_THUMBNAIL_BYTES", len(new.body)):
                build_mobile.build_site(output, payload, thumbnail_root=thumbnail_root)

            emitted = json.loads((output / "feed.json").read_text(encoding="utf-8"))
            self.assertEqual(
                [article["image"] for article in emitted["articles"]],
                ["", new.reference],
            )
            self.assertFalse((output / old.reference).exists())
            self.assertTrue((output / new.reference).is_file())

    def test_mobile_bundle_rejects_symlinked_thumbnail_root_without_touching_sentinel(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            anchor = base / "http"
            anchor.mkdir()
            external = base / "external"
            external.mkdir()
            sentinel = external / "sentinel.txt"
            sentinel.write_text("keep", encoding="utf-8")
            root = anchor / "thumbnails"
            try:
                root.symlink_to(external, target_is_directory=True)
            except (OSError, NotImplementedError):
                self.skipTest("directory symlinks are unavailable")
            with self.assertRaises(ValueError):
                build_mobile.bundle_thumbnails(
                    self.fixture(),
                    base / "output",
                    root,
                    thumbnail_anchor=anchor,
                )
            self.assertEqual(sentinel.read_text(encoding="utf-8"), "keep")
            self.assertFalse((base / "output").exists())

    def test_gather_and_build_keep_persistent_thumbnail_anchor(self):
        from cg_signal.feeds import FeedService

        with tempfile.TemporaryDirectory() as temporary:
            request_cache = Path(temporary) / "persistent-http"
            output = Path(temporary) / "site"
            payload = self.fixture()
            body = b"\x89PNG\r\n\x1a\nfrom-gather"

            def fake_build_feed(service, *, force=False):
                validated = validate_thumbnail_bytes(body, "image/png")
                reference = store_thumbnail(
                    service.paths.thumbnail_dir,
                    validated,
                    expected_anchor=service.paths.thumbnail_anchor,
                )
                result = dict(payload)
                result["articles"] = [dict(payload["articles"][0], image=reference)]
                return result

            with mock.patch.object(FeedService, "build_feed", fake_build_feed):
                gathered = build_mobile.gather_feed(request_cache)

            reference = gathered["articles"][0]["image"]
            self.assertTrue((request_cache / "thumbnails" / Path(reference).name).is_file())
            build_mobile.build_site(
                output,
                gathered,
                thumbnail_root=request_cache / "thumbnails",
                thumbnail_anchor=request_cache,
            )
            emitted = json.loads((output / "feed.json").read_text(encoding="utf-8"))
            self.assertEqual(emitted["articles"][0]["image"], reference)
            self.assertEqual((output / reference).read_bytes(), body)

    def test_gather_feed_publishes_text_when_thumbnail_refresh_times_out(self):
        payload = self.fixture()
        payload["thumbnails_refreshing"] = True
        with (
            tempfile.TemporaryDirectory() as temporary,
            mock.patch("cg_signal.feeds.FeedService.build_feed", return_value=payload),
            mock.patch("cg_signal.feeds.FeedService.wait_for_thumbnail_refresh", return_value=False) as wait,
            mock.patch("cg_signal.feeds.FeedService.read_cache", return_value=payload),
        ):
            result = build_mobile.gather_feed(Path(temporary) / "http")
        self.assertEqual(result["articles"], payload["articles"])
        self.assertTrue(result["thumbnails_incomplete"])
        wait.assert_called_once_with(timeout_seconds=build_mobile.MOBILE_THUMBNAIL_WAIT_SECONDS)

    def test_gather_feed_publishes_text_when_thumbnail_cache_is_incomplete(self):
        payload = self.fixture()
        payload["thumbnails_refreshing"] = True
        with (
            tempfile.TemporaryDirectory() as temporary,
            mock.patch("cg_signal.feeds.FeedService.build_feed", return_value=payload),
            mock.patch("cg_signal.feeds.FeedService.wait_for_thumbnail_refresh", return_value=True),
            mock.patch("cg_signal.feeds.FeedService.read_cache", return_value=payload),
        ):
            result = build_mobile.gather_feed(Path(temporary) / "http")
        self.assertEqual(result["articles"], payload["articles"])
        self.assertTrue(result["thumbnails_incomplete"])

    def test_gather_feed_returns_completed_thumbnail_cache(self):
        payload = self.fixture()
        payload["thumbnails_refreshing"] = True
        refreshed = {**payload, "thumbnails_refreshing": False, "generated_at": "completed"}
        with (
            tempfile.TemporaryDirectory() as temporary,
            mock.patch("cg_signal.feeds.FeedService.build_feed", return_value=payload),
            mock.patch("cg_signal.feeds.FeedService.wait_for_thumbnail_refresh", return_value=True),
            mock.patch("cg_signal.feeds.FeedService.read_cache", return_value=refreshed),
        ):
            self.assertEqual(
                build_mobile.gather_feed(Path(temporary) / "http"),
                refreshed,
            )

    def test_interview_section_recovers_older_public_permalinks_without_double_counting(self):
        current = self.fixture()
        main = {"id": "automaton", "name": "AUTOMATON"}
        section = {"id": "automaton-interviews", "name": "AUTOMATON Interviews"}
        current["sources"].extend([main, section])
        previous = self.fixture()
        older = {**previous["articles"][0], "id": "older", "source_id": main["id"],
                 "source": main["name"], "sources": [main], "related": [],
                 "url": "https://automaton-media.com/articles/interviewsjp/example"}
        previous["articles"] = [
            older,
            {**older, "id": "ordinary", "url": "https://automaton-media.com/articles/reportjp/example"},
            {**older, "id": "elsewhere", "url": "https://example.org/articles/interviewsjp/example"},
        ]
        for _ in range(2):
            previous = build_mobile.merge_feed_history(
                current, previous, now=datetime(2026, 7, 16, 10, tzinfo=timezone.utc),
            )
            rows = {row["id"]: row for row in previous["articles"]}
            self.assertEqual(len(rows), 4)
            self.assertEqual(rows["older"]["source_count"], 1)
            self.assertEqual([s["id"] for s in rows["older"]["sources"]], [main["id"], section["id"]])
            counts = {s["id"]: s["count"] for s in previous["sources"]}
            self.assertEqual(counts[main["id"]], 3)
            self.assertEqual(counts[section["id"]], 1)

    def test_history_merge_keeps_current_sources_before_historical_sources(self):
        current = self.fixture()
        current["sources"] = [
            {"id": f"current-{index}", "name": f"Current {index}", "site": "https://example.com"}
            for index in range(build_mobile.MAX_MOBILE_SOURCES)
        ]
        previous = self.fixture()
        previous["sources"] = [
            {"id": f"history-{index}", "name": f"History {index}", "site": "https://example.com"}
            for index in range(build_mobile.MAX_MOBILE_SOURCES)
        ]
        merged = build_mobile.merge_feed_history(current, previous)
        self.assertEqual(len(merged["sources"]), build_mobile.MAX_MOBILE_SOURCES)
        self.assertTrue(all(source["id"].startswith("current-") for source in merged["sources"]))

    def test_scheduled_build_restores_only_the_public_request_cache(self):
        project_root = MODULE_PATH.parents[1]
        workflow = (
            project_root / ".github" / "workflows" / "mobile-pages.yml"
        ).read_text(encoding="utf-8")
        ignore = (project_root / ".gitignore").read_text(encoding="utf-8")

        self.assertIn("pull_request:", workflow)
        self.assertIn("needs: test", workflow)
        self.assertIn(
            "if: ${{ !cancelled() && github.event_name != 'pull_request' && needs.build.result == 'success' }}",
            workflow,
        )
        self.assertIn("format('cg-signal-pr-{0}', github.event.pull_request.number)", workflow)
        self.assertIn("|| 'cg-signal-mobile-pages'", workflow)
        self.assertIn("uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9", workflow)
        self.assertIn("path: .mobile-cache", workflow)
        self.assertIn("--request-cache-dir .mobile-cache/http", workflow)
        self.assertIn("--previous-json .mobile-cache/history/feed.json", workflow)
        self.assertIn("discard_history", workflow)
        self.assertIn(".mobile-cache/http/image-index.json", workflow)
        self.assertIn(".mobile-cache/http/thumbnails", workflow)
        self.assertIn("permissions: {}", workflow)
        self.assertIn("persist-credentials: false", workflow)
        self.assertNotIn("configure-pages", workflow)
        self.assertNotIn("curl ", workflow)
        self.assertIn(".mobile-cache/", ignore)

    def test_previous_public_feed_fills_transient_gaps_with_bounded_history(self):
        current = self.fixture()
        previous = {
            "classification_version": 4,
            "generated_at": "2026-07-15T10:00:00+00:00",
            "articles": [
                {
                    "id": "article-2",
                    "title": "A retained Houdini story",
                    "url": "https://example.com/retained",
                    "published_at": "2026-07-10T09:00:00+00:00",
                    "source": "Example",
                    "source_id": "example",
                    "private_note": "must still be removed",
                },
                {
                    "id": "duplicate-url",
                    "title": "Duplicate of the current story",
                    "url": "https://example.com/article",
                    "published_at": "2026-07-15T09:00:00+00:00",
                    "source": "Example",
                    "source_id": "example",
                },
                {
                    "id": "expired",
                    "title": "Outside the rolling history",
                    "url": "https://example.com/expired",
                    "published_at": "2025-01-01T09:00:00+00:00",
                    "source": "Example",
                    "source_id": "example",
                },
            ],
            "sources": current["sources"],
        }

        result = build_mobile.merge_feed_history(
            current,
            previous,
            now=datetime(2026, 7, 16, 10, tzinfo=timezone.utc),
        )

        self.assertEqual(
            [article["id"] for article in result["articles"]],
            ["article-1", "article-2"],
        )
        self.assertEqual(result["carried_forward_count"], 1)
        self.assertEqual(result["sources"][0]["count"], 2)
        self.assertNotIn("private_note", str(result))

    def test_previous_classification_version_is_not_carried_forward(self):
        current = self.fixture()
        previous = {
            "classification_version": 1,
            "generated_at": "2026-07-15T10:00:00+00:00",
            "articles": [
                {
                    "id": "stale-label",
                    "title": "Limited-time gacha event",
                    "url": "https://example.com/stale",
                    "published_at": "2026-07-15T09:00:00+00:00",
                    "source": "Example",
                    "source_id": "example",
                    "lane": "Tech & Development",
                }
            ],
            "sources": current["sources"],
        }

        result = build_mobile.merge_feed_history(
            current,
            previous,
            now=datetime(2026, 7, 16, 10, tzinfo=timezone.utc),
        )

        self.assertEqual([article["id"] for article in result["articles"]], ["article-1"])
        self.assertEqual(result["classification_version"], 4)
        self.assertEqual(result["carried_forward_count"], 0)

    def test_mobile_history_cannot_reintroduce_future_or_calendar_entries(self):
        current = self.fixture()
        previous = self.fixture()
        previous["articles"] = [
            {**current["articles"][0], "id": "future", "published_at": "2099-08-23T00:00:00Z", "url": "https://example.com/future"},
            {**current["articles"][0], "id": "calendar", "source_id": "game-developer", "url": "https://www.gamedeveloper.com/events/gamescom"},
            {**current["articles"][0], "id": "broken-url", "source_id": "game-developer", "url": "https://www.gamedeveloper.comen.chinajoy.net/"},
            {**current["articles"][0], "id": "retained", "published_at": "2026-07-15T09:00:00+00:00", "url": "https://example.com/retained"},
        ]
        merged = build_mobile.merge_feed_history(current, previous, now=datetime(2026, 7, 16, 10, tzinfo=timezone.utc))
        self.assertEqual([article["id"] for article in merged["articles"]], ["article-1", "retained"])
        self.assertEqual(merged["carried_forward_count"], 1)
        self.assertEqual(merged["newest_article_at"], current["articles"][0]["published_at"])

    def test_sanitizer_rejects_ineligible_articles_before_its_item_budget(self):
        payload = self.fixture()
        payload["articles"] = [
            {**payload["articles"][0], "id": "future", "published_at": "2099-08-23T00:00:00Z"},
            payload["articles"][0],
        ]
        with mock.patch.object(build_mobile, "MAX_MOBILE_ARTICLES", 1):
            sanitized = build_mobile.sanitize_feed(payload)
        self.assertEqual([article["id"] for article in sanitized["articles"]], ["article-1"])

    def test_public_source_freshness_is_exported_without_request_details(self):
        payload = self.fixture()
        payload["sources"][0].update({
            "last_success_at": "2026-07-15T09:00:00+00:00", "used_stale_cache": True,
            "etag": "private-validator", "last_error": "private-request-detail",
        })
        result = build_mobile.sanitize_feed(payload)
        self.assertEqual(result["sources"][0]["last_success_at"], "2026-07-15T09:00:00+00:00")
        self.assertTrue(result["sources"][0]["used_stale_cache"])
        self.assertNotIn("private-validator", str(result))
        self.assertNotIn("private-request-detail", str(result))

    def test_mobile_offline_cache_requires_current_feed_schema(self):
        javascript = (MODULE_PATH.parent / "site" / "app.js").read_text(encoding="utf-8")
        self.assertIn("FEED_SCHEMA_VERSION", javascript)
        self.assertIn("payload?.feed_schema_version === FEED_SCHEMA_VERSION", javascript)
        self.assertIn("function feedPayloadIsCompatible(payload)", javascript)
        self.assertIn("feedPayloadIsStructurallyCompatible(payload)", javascript)
        self.assertNotIn("CLASSIFICATION_VERSION", javascript)

    def test_mobile_shell_revision_is_bumped_with_lane_schema(self):
        site = MODULE_PATH.parent / "site"
        html = (site / "index.html").read_text(encoding="utf-8")
        javascript = (site / "app.js").read_text(encoding="utf-8")
        worker = (site / "sw.js").read_text(encoding="utf-8")
        self.assertIn('type="module"', html)
        revision = re.search(r'app\.js\?v=(\d+-v(\d+))"', html)
        self.assertIsNotNone(revision)
        version, sequence = revision.groups()
        self.assertGreaterEqual(int(sequence), 41)
        self.assertNotIn("daily-brief", html + javascript + worker)
        self.assertIn(f"styles.css?v={version}", html)
        self.assertIn(f'register("./sw.js?v={version}")', javascript)
        self.assertIn(f'const CACHE_NAME = "cg-signal-mobile-v{sequence}"', worker)
        for asset in ("app.js", "styles.css", "sw.js"):
            self.assertIn(f"{asset}?v={version}", worker)
        selector = (MODULE_PATH.parents[1] / "static" / "mobile-view.mjs").read_text(encoding="utf-8")
        for module in ("domain.mjs", "mobile-view.mjs", "feed-list.mjs", "language.mjs", "reader-controls.mjs", "pins.mjs"):
            specifier = f'"./{module}?v={version}"'
            self.assertIn(f"from {specifier}", javascript)
            self.assertIn(specifier, worker)
        self.assertIn(f'from "./domain.mjs?v={version}"', selector)
        self.assertIn(f'import("./pairing.mjs?v={version}")', javascript)
        for name in ("pin-sync.mjs", "pairing.mjs", "devices.mjs"):
            self.assertIn(f'"./{name}?v={version}"', worker)
        self.assertIn('fetch("./feed.json", { cache: "no-cache", credentials: "omit", signal: controller.signal })', javascript)
        self.assertNotIn("reload(", javascript)
        self.assertIn(".then(async (response) =>", worker)
        self.assertIn("const cache = await caches.open(CACHE_NAME);", worker)
        self.assertIn("await cache.put(event.request, response.clone());", worker)
        self.assertIn('headers.set("X-CG-Signal-Offline", "1")', worker)

    def test_mobile_shell_keeps_inline_controls_reachable(self):
        site = MODULE_PATH.parent / "site"
        html = (site / "index.html").read_text(encoding="utf-8")
        javascript = (site / "app.js").read_text(encoding="utf-8")
        styles = (site / "styles.css").read_text(encoding="utf-8")
        self.assertNotIn('id="explore-button"', html)
        self.assertNotIn('id="explore-panel"', html)
        self.assertEqual(html.count("data-search-input"), 1)
        self.assertEqual(html.count("data-source-select"), 0)
        self.assertEqual(html.count("data-category-list"), 1)
        self.assertIn('id="source-list"', html)
        self.assertIn('class="search-box header-search"', html)
        self.assertNotIn('<select id="source-select"', html)
        self.assertIn('data-source-option', javascript)
        self.assertIn("function syncControlValues()", javascript)
        self.assertNotIn("function openExplore", javascript)
        self.assertIn(".source-button", styles)
        self.assertIn(".header-search", styles)
        self.assertIn('id="scroll-top-button"', html)
        self.assertIn('id="density-toggle"', html)
        self.assertIn('id="filter-drawer-handle"', html)
        self.assertIn('id="filter-drawer-content"', html)
        self.assertIn("scrollIntoView({ behavior: \"auto\", block: \"center\" })", javascript)
        self.assertIn("story-card:not(.skeleton)", javascript)
        self.assertNotIn('window.scrollTo({ top: 0, behavior: "smooth"', javascript)
        self.assertIn("setFilterDrawerExpanded", javascript)
        self.assertIn('cg-signal-mobile:density', javascript)
        self.assertIn('storyList.classList.toggle("is-compact"', javascript)
        self.assertIn('document.addEventListener("pointerdown"', javascript)
        self.assertIn('elements.filterDrawer.contains(event.target)', javascript)
        self.assertIn("pointerdown", javascript)
        self.assertIn('class="app-header-row"', html)
        self.assertIn("position: sticky", styles)
        self.assertIn(".filter-drawer { padding: 5px 0; }", styles)
        self.assertIn(".filter-drawer.is-collapsed", styles)
        self.assertIn(".app-header .filter-drawer-handle", styles)
        self.assertIn("rgba(255,255,255,.1)", styles)
        self.assertIn(".scroll-top-button", styles)
        self.assertIn(".story-list.is-compact", styles)
        self.assertIn("grid-template-columns: 102px minmax(0, 1fr)", styles)
        self.assertIn("grid-template-columns: repeat(4, 1fr)", styles)
        self.assertIn("margin: 4px 0 0", styles)
        self.assertNotIn('class="hero"', html)
        self.assertNotIn('id="story-total"', html)
        self.assertNotIn('id="repeat-total"', html)
        self.assertNotIn('id="recent-total"', html)
        self.assertNotIn("Today’s board", html)
        self.assertNotIn("Today's board", html)
        self.assertNotIn("Stay current", html)
        self.assertNotIn("Keep moving", html)
        self.assertIn('class="update-row feed-update-row"', html)
        self.assertNotIn("storyTotal", javascript)
        self.assertNotIn("cg-signal-mobile:visited", javascript)

    def test_mobile_source_management_is_device_local(self):
        site = MODULE_PATH.parent / "site"
        html = (site / "index.html").read_text(encoding="utf-8")
        javascript = (site / "app.js").read_text(encoding="utf-8")
        styles = (site / "styles.css").read_text(encoding="utf-8")
        self.assertIn('id="source-manager-panel"', html)
        self.assertIn('class="source-manage-button"', html)
        self.assertNotIn('id="result-count"', html)
        self.assertIn('id="enable-all-sources"', html)
        self.assertNotIn("Add RSS", html)
        self.assertIn('disabledSources: "cg-signal-mobile:disabled-sources"', javascript)
        self.assertIn("function persistDisabledSources()", javascript)
        self.assertNotIn("if (article.source_id) return !state.disabledSources", javascript)
        self.assertIn("function renderSourceManager()", javascript)
        self.assertNotIn("resultCount", javascript)
        self.assertIn("localStorage.removeItem(storageKeys.disabledSources)", javascript)
        self.assertIn(".source-manager-panel", styles)
        self.assertIn(".source-manage-button", styles)
        self.assertIn(".source-manager-item.is-enabled", styles)

    def test_mobile_feed_has_pins_and_no_daily_brief_or_read_tracking(self):
        site = MODULE_PATH.parent / "site"
        html = (site / "index.html").read_text(encoding="utf-8")
        javascript = (site / "app.js").read_text(encoding="utf-8")
        styles = (site / "styles.css").read_text(encoding="utf-8")
        self.assertIn('data-view="pinned"', html)
        self.assertIn('id="pinned-total"', html)
        self.assertNotIn('id="brief-panel"', html)
        self.assertNotIn('id="briefing-listen"', html)
        self.assertNotIn('id="unread-count"', html)
        self.assertIn('pinned: "cg-signal-mobile:pinned"', javascript)
        self.assertNotIn("currentIds.has(id)", javascript)
        self.assertNotIn("state.read", javascript)
        self.assertNotIn("data-read-id", javascript)
        self.assertNotIn("data-open-brief", html)
        self.assertNotIn("installDailyBrief", javascript)
        self.assertNotIn(".brief-panel", styles)
        self.assertIn('id="backup-pins"', html)
        self.assertIn('id="restore-pins"', html)
        self.assertIn("data-pin-id", javascript)

    def test_mobile_shell_has_a_recent_publication_window(self):
        site = MODULE_PATH.parent / "site"
        html = (site / "index.html").read_text(encoding="utf-8")
        javascript = (site / "app.js").read_text(encoding="utf-8")
        styles = (site / "styles.css").read_text(encoding="utf-8")
        service_worker = (site / "sw.js").read_text(encoding="utf-8")
        self.assertIn('data-time-window="month"', html)
        self.assertIn('data-time-window="quarter"', html)
        self.assertIn('data-time-window="all"', html)
        self.assertIn('timeWindow: "cg-signal-mobile:time-window"', javascript)
        self.assertIn('id="new-stories"', html)
        self.assertIn('id="more-stories"', html)
        self.assertIn("function readCachedFeed()", javascript)
        self.assertIn("applyFeed(cached)", javascript)
        self.assertIn("./domain.mjs", service_worker)
        self.assertIn("fetch(event.request)", service_worker)
        self.assertIn("feedList.render(articles", javascript)
        self.assertNotIn("function articleRecencyBucket(article)", javascript)
        self.assertIn('data-time-window="day"', html)
        self.assertIn('day: "Last 24 hours"', javascript)
        self.assertNotIn("Last 3 days", javascript)
        self.assertNotIn(".recency-section", styles)

    def test_public_reader_policies_cover_both_publications(self):
        html = (MODULE_PATH.parent / "site" / "index.html").read_text(encoding="utf-8")
        policy = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"', html)
        self.assertIsNotNone(policy)
        self.assertLess(policy.start(), html.index("<link"))
        self.assertIn('<meta name="referrer" content="no-referrer"', html)
        public = MODULE_PATH.parents[1] / "cloudflare" / "public"
        headers = (public / "_headers").read_text(encoding="utf-8")
        csp = re.search(r"Content-Security-Policy: (.+)", headers).group(1)
        self.assertEqual(policy.group(1), csp.replace("frame-ancestors 'none'; ", ""))
        for rule in ("default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
                     "form-action 'none'", "script-src 'self'", "style-src 'self'", "worker-src 'self'"):
            self.assertIn(rule, csp.split("; "))
        self.assertNotRegex(csp, r"unsafe-|\*|data:|blob:")
        self.assertIn("https://cg-signal-pin-sync.hattedpuppet.workers.dev/v1/", csp)
        self.assertIn("https://cg-signal-pin-sync.hattedpuppet.workers.dev/v2/", csp)
        self.assertEqual((public / "_redirects").read_text(encoding="utf-8").splitlines(), [
            "/feed.json https://hattedpuppet.github.io/cg-signal/feed.json 302",
            "/thumbnails/* https://hattedpuppet.github.io/cg-signal/thumbnails/:splat 302",
        ])

    def test_mobile_bottom_navigation_uses_latest_and_pinned(self):
        html = (MODULE_PATH.parent / "site" / "index.html").read_text(encoding="utf-8")
        javascript = (MODULE_PATH.parent / "site" / "app.js").read_text(encoding="utf-8")
        styles = (MODULE_PATH.parent / "site" / "styles.css").read_text(encoding="utf-8")
        self.assertIn(".bottom-nav", styles)
        self.assertIn('data-view="latest"', html)
        self.assertIn('data-view="pinned"', html)
        self.assertIn('view: saved.view === "pinned" ? "pinned" : "latest"', javascript)
        self.assertIn("grid-template-columns: repeat(2, minmax(0, 1fr));", styles)


if __name__ == "__main__":
    unittest.main()
