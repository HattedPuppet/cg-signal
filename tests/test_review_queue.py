import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from cg_signal import review_queue as queue
from cg_signal.qwen_shadow import MODEL

DATE = "2026-12-09T14:00:00+00:00"


def story(index, title, date=DATE, **extra):
    return {"title": title, "url": f"https://example.test/{index}", "source_id": f"source-{index}",
            "published_at": date, "summary": "A short public excerpt", **extra}


class ReviewQueueTests(unittest.TestCase):
    def fixture(self):
        return {"generated_at": DATE, "articles": [
            story(1, "LePoly manager release", related=[story(2, "Different pipeline showcase")]),
            story(3, "LePoly asset manager announced in Japan"),
            story(4, "LePoly old workflow", "2026-11-01T00:00:00+00:00"),
            story(5, "Official trailer release first"),
        ]}

    def test_groups_existing_and_unmerged_candidates_and_discards_cluster_excerpt(self):
        result = queue.build_queue(self.fixture())
        self.assertEqual([row["origin"] for row in result["pairs"]],
                         ["Already grouped", "Separate cards; shared headline terms"])
        self.assertEqual(result["pairs"][0]["left"]["excerpt"], "")
        self.assertEqual(result["pairs"][1]["right"]["excerpt"], "A short public excerpt")
        self.assertEqual(len(result["categories"]), 4)

    def test_titles_are_stripped_before_truncation(self):
        feed = self.fixture()
        feed["articles"][0]["title"] = " " * 510 + "LePoly manager release"
        result = queue.build_queue(feed)
        self.assertEqual(result["categories"][0]["article"]["title"], "LePoly manager release")
        self.assertTrue(list(queue.batches(result)))

    def test_model_input_excludes_urls_and_candidate_origins(self):
        result = queue.build_queue(self.fixture())
        for _, cases, _, body in queue.batches(result):
            inputs = json.loads(json.loads(body)["messages"][1]["content"])
            self.assertEqual({row["id"] for row in inputs}, {row["id"] for row in cases})
            self.assertNotIn(b"example.test", body)
            self.assertNotIn(b"Already grouped", body)

    def test_missing_and_untrusted_model_responses_do_not_add_suggestions(self):
        result = queue.build_queue(self.fixture())
        with TemporaryDirectory() as scratch:
            directory = Path(scratch)
            stem, _, _, _ = next(queue.batches(result))
            response = directory / f"{stem}.response.json"
            response.write_text(json.dumps({"model": "wrong-model"}), encoding="utf-8")
            self.assertEqual(queue.suggestions(result, directory)[0], {})
            response.write_text('[' * 20_000 + '0' + ']' * 20_000, encoding="utf-8")
            self.assertEqual(queue.suggestions(result, directory), ({}, [key for key, *_ in queue.batches(result)]))
            response.write_text(json.dumps({"model": MODEL, "choices": [{"finish_reason": "stop", "message": {
                "content": '{"decisions":{"p001":"different","p002":"uncertain"}}',
            }}]}), encoding="utf-8")
            found, missing = queue.suggestions(result, directory)
            self.assertEqual(found, {"p001": "different", "p002": "uncertain"})
            self.assertEqual(len(missing), 1)

    def test_review_files_are_bound_to_queue_and_allowed_decisions(self):
        result = queue.build_queue(self.fixture())
        value = {"version": 1, "queue": queue.fingerprint(result), "decisions": {"p001": "uncertain"}}
        with TemporaryDirectory() as scratch:
            path = Path(scratch) / "reviews.json"
            for wrong in ({**value, "queue": "stale"}, {**value, "decisions": {"p001": "Tools & Updates"}},
                          {**value, "decisions": {"missing-id": "same"}}):
                path.write_bytes(queue.wire(wrong))
                with self.assertRaises(ValueError):
                    queue.load_reviews(result, path)
            path.write_bytes(queue.wire(value))
            self.assertEqual(queue.load_reviews(result, path), value["decisions"])

    def test_html_escapes_untrusted_titles_and_never_accepts_javascript_links(self):
        payload = self.fixture()
        payload["articles"][0]["title"] = '<script>alert(1)</script>'
        payload["articles"].append({"title": "Bad link", "url": "javascript:alert(1)"})
        result = queue.build_queue(payload)
        report = queue.render(result, {}, [], {})
        self.assertIn('&lt;script&gt;alert(1)&lt;/script&gt;', report)
        self.assertNotIn('<script>alert(1)', report)
        self.assertNotIn('javascript:alert', report)
        self.assertIn("default-src 'none'", report)
        self.assertIn("do not change the live feed", report)


if __name__ == "__main__":
    unittest.main()
