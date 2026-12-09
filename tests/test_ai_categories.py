from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from mobile import ai_categories as ai

NOW = datetime(2026, 12, 9, 15, tzinfo=timezone.utc)


def story(index, **changes):
    return {"id": f"story{index}", "title": f"Blender Plug-in {index} released", "url": f"https://public.test/{index}",
            "source": "Public test feed", "source_id": "test", "topic": "3D & Art", "published_at": NOW.isoformat(),
            "summary": "The new tool ships with additional rendering controls.", "lane": "Industry",
            "software_group": "Industry context", "software_tags": [], "topic_tags": [], "related": [], **changes}


def feed(*stories):
    return {"generated_at": NOW.isoformat(), "articles": list(stories)}


def response(decisions):
    return {"success": True, "result": {"model": ai.MODEL, "choices": [{"finish_reason": "stop", "message": {
        "content": json.dumps({"decisions": decisions}), "refusal": None,
    }}]}}


class AiCategoriesTests(unittest.TestCase):
    def test_changes_only_recognized_grounded_labels_and_keeps_tools_order_and_ids(self):
        original = feed(story(1), story(2, title="Studio is hiring Blender artists", software_group="Blender",
                                       software_tags=["Blender"]), story(3), story(4))
        result = ai.classify(original, {}, lambda items, **_: response({
            "a01": {"type": ai.TOOLS, "quote": "Plug-in 1 released"},
            "a02": {"type": ai.BUSINESS, "quote": "hiring Blender artists"},
            "a03": {"type": ai.TOOLS, "quote": "Not in title or summary"},
            "a04": {"type": ai.UNKNOWN, "quote": ""},
        }))
        rows = result["articles"]
        self.assertEqual([row["id"] for row in rows], [f"story{i}" for i in range(1, 5)])
        self.assertEqual([row["url"] for row in rows], [row["url"] for row in original["articles"]])
        self.assertEqual(rows[0]["lane"], "Tech & Development")
        self.assertEqual(rows[0]["software_group"], "Production techniques")
        self.assertEqual(rows[1]["software_group"], "Blender")
        self.assertEqual(rows[1]["software_tags"], ["Blender"])
        self.assertEqual(rows[2:], original["articles"][2:])
        self.assertEqual(original["articles"][0]["lane"], "Industry")

    def test_old_unknown_and_cache_hits_dont_use_model_and_cluster_excerpt_is_omitted(self):
        first = story(1, related=[{"url": "https://public.test/related"}])
        old = story(2, published_at=(NOW - timedelta(days=2)).isoformat())
        unknown = story(3)
        first_data = ai.evidence_for(first)
        self.assertEqual(first_data["excerpt"], "")
        self.assertEqual(ai.evidence_for(story(4, cluster_size=2, related=[]))["excerpt"], "")
        cache = {ai.cache_key(first_data): ai.TOOLS, ai.cache_key(ai.evidence_for(unknown)): ai.UNKNOWN}
        def fail(*args, **kwargs):
            self.fail("Should not run inference")
        enriched = ai.classify(feed(first, old, unknown), cache, fail)
        self.assertEqual(enriched["articles"][0]["story_type"], ai.TOOLS)
        self.assertNotIn("story_type", enriched["articles"][1])
        self.assertNotIn("story_type", enriched["articles"][2])

    def test_budget_is_three_batches_of_eight_and_invalid_response_falls_back(self):
        original = feed(*(story(index) for index in range(40)))
        sizes = []
        def run(items, *, timeout):
            self.assertLessEqual(timeout, 14)
            sizes.append(len(items))
            return response({key: {"type": ai.TOOLS, "quote": "Plug-in"} for key in items})
        labels = ai.classify(original, {}, run)
        self.assertEqual(sizes, [8, 8, 8])
        self.assertEqual(sum("story_type" in article for article in labels["articles"]), 24)
        self.assertEqual(ai.classify(original, {}, lambda *_args, **_kwargs: {"success": False}), original)

    def test_release_copy_keeps_bookmark_records_byte_identical(self):
        original = feed(story(1))
        row = {**story(1), "lane": "Tech & Development", "story_type": ai.TOOLS}
        enriched = feed(row)
        with TemporaryDirectory() as temp:
            source = Path(temp) / "source"
            source.mkdir()
            (source / "feed.json").write_text(json.dumps(original), encoding="utf-8")
            (source / "briefing.json").write_text('{"example":true}', encoding="utf-8")
            (source / "catalog-records").mkdir()
            key = hashlib.sha256(b'["test","https://public.test/1"]').hexdigest()
            # Keep even a record at the lookup size cap unchanged.
            bookmark = b'{"payload":"' + b"a" * (32768 - len(b'{"payload":""}')) + b'"}'
            (source / "catalog-records" / f"{key}.json").write_bytes(bookmark)
            output = Path(temp) / "publish"
            ai.create_release(source, output, enriched)
            self.assertEqual(json.loads((source / "feed.json").read_bytes()), original)
            self.assertEqual(json.loads((output / "feed.json").read_bytes()), enriched)
            self.assertEqual((output / "briefing.json").read_bytes(), (source / "briefing.json").read_bytes())
            self.assertEqual((output / "catalog-records" / f"{key}.json").read_bytes(), bookmark)

    def test_inference_uses_only_cloudflare_public_text_and_does_not_follow_redirects(self):
        with patch.object(ai.http.client, "HTTPSConnection") as connect:
            result = connect.return_value.getresponse.return_value
            result.status = 302
            with self.assertRaisesRegex(ValueError, "HTTP 302"):
                ai.infer("a" * 32, "test-placeholder-token", {"a01": ai.evidence_for(story(1))}, timeout=5)
            connect.assert_called_once_with("api.cloudflare.com", timeout=5)
            call = connect.return_value.request.call_args
            self.assertEqual(call.args[1], f"/client/v4/accounts/{'a'*32}/ai/run/{ai.MODEL}")
            body = json.loads(call.kwargs["body"])
            data = json.loads(body["messages"][1]["content"])
            self.assertEqual(set(data["a01"]), {"title", "excerpt"})
            self.assertNotIn("test-placeholder-token", str(body))
            result.read.assert_not_called()
            connect.return_value.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
