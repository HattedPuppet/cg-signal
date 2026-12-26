import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from cg_signal.config import FEEDS, RuntimePaths
from cg_signal.feeds import FeedService
from mobile.build_mobile import sanitize_article


class SourceConfigurationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        paths = RuntimePaths.for_root(Path(self.temporary.name))
        self.service = FeedService(paths)
        self.repository = self.service.repository

    def tearDown(self):
        self.temporary.cleanup()

    def test_builtin_and_custom_sources_can_be_managed(self):
        self.assertEqual(len(self.repository.list_source_configs()), len(FEEDS))
        added = self.repository.add_source_config({
            "name": "Example CG",
            "feed": "https://example.com/feed.xml",
            "site": "https://example.com/",
        })
        self.assertFalse(added["is_builtin"])
        self.assertTrue(added["enabled"])
        disabled = self.repository.set_source_enabled(added["id"], False)
        self.assertFalse(disabled["enabled"])
        self.assertNotIn(added["id"], {item["id"] for item in self.repository.list_source_configs(True)})
        with self.assertRaisesRegex(ValueError, "already configured"):
            self.repository.add_source_config({"name": "Duplicate", "feed": added["feed"]})

    def test_only_http_feed_urls_are_accepted(self):
        with self.assertRaisesRegex(ValueError, "HTTP or HTTPS"):
            self.repository.add_source_config({"name": "Unsafe", "feed": "file:///tmp/feed.xml"})

    def test_automaton_is_a_builtin_source(self):
        source = next(item for item in FEEDS if item["id"] == "automaton")
        self.assertEqual(source["feed"], "https://automaton-media.com/feed/")
        self.assertEqual(source["site"], "https://automaton-media.com/")
        self.assertEqual(source["limit"], 20)

    def test_interview_feed_changes_without_resetting_source_preferences(self):
        source_id = "automaton-interviews"
        previous = next(source for source in FEEDS if source["id"] == source_id)
        with patch("cg_signal.storage.FEEDS", ({**previous, "feed": "https://example.org/old/"},)):
            self.repository.set_source_enabled(source_id, False)

        source = FeedService(self.service.paths).repository.source_config(source_id)
        self.assertFalse(source["enabled"])
        self.assertTrue(source["is_builtin"])
        self.assertEqual(source["site"], "https://automaton-media.com/category/articles/interviewsjp/")
        self.assertEqual(source["feed"], source["site"] + "feed/")
        self.assertEqual(source["limit"], 20)

    def test_existing_custom_feed_at_replacement_url_survives_restart(self):
        source = next(source for source in FEEDS if source["id"] == "automaton-interviews")
        with patch("cg_signal.storage.FEEDS", ({**source, "feed": "https://example.org/old/"},)):
            previous = self.repository.set_source_enabled(source["id"], False)
            custom = self.repository.add_source_config({"name": "My interviews", "feed": source["feed"]})

        reopened = FeedService(self.service.paths).repository
        self.assertEqual(reopened.source_config(custom["id"]), custom)
        self.assertEqual(reopened.source_config(source["id"]), previous)
        self.assertEqual([row["id"] for row in reopened.list_source_configs(True)
                          if row["feed"] == source["feed"]], [custom["id"]])

    def test_interview_uses_one_publisher_link_and_stable_id_across_feed_rotation(self):
        main = self.repository.source_config("automaton")
        section = self.repository.source_config("automaton-interviews")
        url = "https://automaton-media.com/articles/interviewsjp/example"
        item = (f"<item><title>Studio lighting workflow</title><link>{url}/</link>"
                "<description>New lighting techniques</description>"
                f"<pubDate>{datetime.now(timezone.utc).isoformat()}</pubDate></item>")

        def refresh(sources, active):
            def get(feed, **kwargs):
                content = item if feed in active else ""
                xml = f"<rss><channel>{content}</channel></rss>".encode()
                return SimpleNamespace(status=200, body=xml, headers={})

            with (patch.object(self.repository, "list_source_configs", return_value=sources),
                  patch.object(self.service.http, "get", side_effect=get),
                  patch.object(self.service, "schedule_thumbnail_enrichment")):
                articles = self.service.refresh_feed()["articles"]
            self.assertEqual(len(articles), 1)
            return articles[0]

        original = refresh([main], {main["feed"]})
        for active in ({main["feed"], section["feed"]}, {section["feed"]}):
            with self.subTest(active=active):
                row = refresh([section, main], active)
                for field in ("id", "source_id", "url", "source_count", "cluster_size", "related"):
                    self.assertEqual(row[field], original[field])
                self.assertEqual({source["id"] for source in row["sources"]}, {"automaton", "automaton-interviews"})
                self.assertEqual(sanitize_article(row)["sources"][-1]["publisher_id"], main["id"])

        standalone = refresh([section], {section["feed"]})
        self.assertEqual(standalone["id"], original["id"])
        self.assertEqual(standalone["source_id"], "automaton-interviews")
        self.assertEqual(standalone["url"], url)

    def test_interview_link_keeps_its_section_in_mixed_coverage(self):
        sources = [self.repository.source_config(key)
                   for key in ("automaton", "automaton-interviews", "blender-developers")]
        main, section, other = sources
        interview_url = "https://automaton-media.com/articles/interviewsjp/example"
        now = datetime.now(timezone.utc)

        def get(feed, **kwargs):
            primary = feed == other["feed"]
            link = "https://code.blender.org/other" if primary else interview_url
            stamp = (now if primary else now - timedelta(hours=1)).isoformat()
            xml = (f"<rss><channel><item><title>Studio lighting workflow</title><link>{link}</link>"
                   "<description>New lighting techniques</description>"
                   f"<pubDate>{stamp}</pubDate></item></channel></rss>").encode()
            return SimpleNamespace(status=200, body=xml, headers={})

        with (patch.object(self.repository, "list_source_configs", return_value=sources),
              patch.object(self.service.http, "get", side_effect=get),
              patch.object(self.service, "schedule_thumbnail_enrichment")):
            row, = self.service.refresh_feed()["articles"]
        self.assertEqual(row["source_id"], other["id"])
        self.assertEqual(row["related"][0]["source_id"], section["id"])
        public = sanitize_article(sanitize_article(row))
        self.assertEqual(public["source_count"], 2)
        self.assertEqual(public["cluster_size"], 2)
        self.assertEqual(public["sources"][-1]["publisher_id"], main["id"])
        link, = public["related"]
        self.assertEqual(link["url"], interview_url)
        self.assertEqual(link["source"], section["name"])
        self.assertEqual(self.repository.query_history(source_ids=[section["id"]])["total"], 1)

    def test_denfaminicogamer_is_a_builtin_source(self):
        source = next(item for item in FEEDS if item["id"] == "denfaminicogamer")
        self.assertEqual(source["name"], "Denfaminicogamer")
        self.assertEqual(source["feed"], "https://news.denfaminicogamer.jp/feed")
        self.assertEqual(source["site"], "https://news.denfaminicogamer.jp/")
        self.assertEqual(source["limit"], 20)


if __name__ == "__main__":
    unittest.main()
