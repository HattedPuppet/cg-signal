import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from cg_signal import dedupe
from cg_signal.dedupe import cluster_articles, same_story
from cg_signal.feeds import canonical_url


def article(title: str, url: str, refs=None):
    now = datetime.now(timezone.utc).isoformat()
    return {
        "title": title,
        "url": url,
        "published_at": now,
        "_refs": refs or [],
    }


class DeduplicationTests(unittest.TestCase):
    def test_tracking_parameters_do_not_make_a_new_story(self):
        left = canonical_url("https://example.com/news?utm_source=mail&id=4")
        right = canonical_url("https://example.com/news?id=4")
        self.assertEqual(left, right)

    def test_nearly_identical_titles_are_grouped(self):
        left = article("Blender 5.2 LTS Has Been Released", "https://a.example/blender")
        right = article("Blender 5.2 LTS has officially been released!", "https://b.example/blender")
        self.assertTrue(same_story(left, right))

    def test_japanese_and_english_product_release_is_grouped(self):
        left = article("Blender 5.2 LTS Has Been Released", "https://a.example/release")
        right = article("Blender 5.2 LTSが正式リリース！新機能を紹介", "https://b.example/release")
        self.assertTrue(same_story(left, right))

    def test_product_tutorial_is_not_folded_into_release_news(self):
        left = article("Blender 5.2 LTS Has Been Released", "https://a.example/release")
        right = article("Blender 5.2 Geometry Nodes Tutorial", "https://b.example/tutorial")
        self.assertFalse(same_story(left, right))

    def test_japanese_and_english_retirement_report_is_grouped(self):
        left = article(
            "Dead Space creator Glen Schofield retires after 35 years",
            "https://a.example/retirement",
        )
        right = article(
            "『Dead Space』生みの親グレン・スコフィールド氏が業界から引退",
            "https://b.example/retirement",
        )
        self.assertTrue(same_story(left, right))

    def test_same_entity_different_event_is_not_grouped(self):
        left = article("Blender Foundation announces a new conference", "https://a.example/event")
        right = article("Blender 5.2 LTS has been released", "https://b.example/release")
        self.assertFalse(same_story(left, right))

    def test_cluster_features_are_computed_once_and_full_ratio_is_skipped_when_impossible(self):
        rows = [
            {**article(chr(97 + i) * 24, f"https://example.test/{i}"),
             "id": str(i), "source": "Test", "source_id": "test", "accent": "#123",
             "timestamp": i, "summary": ""}
            for i in range(20)
        ]
        with patch.object(dedupe, "event_signatures", wraps=dedupe.event_signatures) as events, \
                patch.object(dedupe.SequenceMatcher, "ratio", side_effect=AssertionError("unnecessary ratio")):
            result = cluster_articles(rows)
        self.assertEqual(events.call_count, len(rows))
        self.assertEqual([row["id"] for row in result], [row["id"] for row in reversed(rows)])

    def test_similar_title_after_dissimilar_candidates_still_matches(self):
        titles = ["abcdefghijklmnopqrst", "unrelated characters", "abcdefghijklmnopqrsx"]
        rows = [
            {**article(title, f"https://example.test/{i}"), "id": str(i), "timestamp": 3 - i,
             "source": "Test", "source_id": "test", "accent": "#123", "summary": ""}
            for i, title in enumerate(titles)
        ]
        result = cluster_articles(rows)
        self.assertEqual([row["id"] for row in result], ["0", "1"])
        self.assertEqual(result[0]["related"][0]["title"], titles[2])

    def test_shared_official_link_is_grouped(self):
        official = "https://vendor.example/product/announcement"
        left = article("A major update is here", "https://a.example/story", [official])
        right = article("大型アップデートが公開", "https://b.example/story", [official])
        self.assertTrue(same_story(left, right))


if __name__ == "__main__":
    unittest.main()
