import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from cg_signal import qwen_shadow as pilot


def response(decisions):
    return {"model": pilot.MODEL, "choices": [{"finish_reason": "stop", "message": {
        "content": json.dumps({"decisions": decisions}), "refusal": None,
    }}]}


class QwenShadowTests(unittest.TestCase):
    def setUp(self):
        self.corpus = {"pairs": [
            {"id": "p1", "gold": "same", "left": {"title": "Example Studio announces Model Kit 4.5"},
             "right": {"title": "Example StudioがModel Kit 4.5を発表"}},
            {"id": "p2", "gold": "uncertain", "left": {"title": "An unnamed publisher hints at a launch"},
             "right": {"title": "A game may arrive this winter"}},
        ], "categories": [
            {"id": "a1", "gold": "Needs review", "article": {"title": "A difficult headline"}},
        ]}
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.path = self.root / "labels.json"

    def load(self):
        self.path.write_text(json.dumps(self.corpus), encoding="utf-8")
        return pilot.load_cases(self.path)

    def test_request_body_excludes_gold_and_has_stable_unique_batch_names(self):
        cases = self.load()
        batches = list(pilot.request_batches(cases))
        self.assertEqual(len(batches), 2)
        self.assertEqual(batches, list(pilot.request_batches(cases)))
        for _, _, _, body in batches:
            user = json.loads(json.loads(body)["messages"][1]["content"])
            self.assertTrue(all("gold" not in row for row in user))
        self.corpus["pairs"][0]["left"]["excerpt"] = "Different evidence."
        self.assertNotEqual(batches[0][0], next(pilot.request_batches(self.load()))[0])

    def test_rejects_extra_fields_duplicate_ids_and_invalid_dates(self):
        original = self.corpus["pairs"][0]["left"]
        for extra in ({"url": "https://example.invalid"}, {"published_at": "not a date"},
                      {"published_at": "2026-01-02T03:04:05"}, {"excerpt": "x" * 281}):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                self.corpus["pairs"][0]["left"] = {**original, **extra}
                self.load()
        self.corpus["pairs"][0]["left"] = original
        self.corpus["categories"][0]["id"] = "p1"
        with self.assertRaisesRegex(ValueError, "unique ID"):
            self.load()

    def test_response_rejects_truncation_wrong_model_and_duplicate_or_unknown_ids(self):
        _, rows, kind, _ = next(pilot.request_batches(self.load()))
        good = {"p1": "same", "p2": "uncertain"}
        self.assertEqual(pilot.response_decisions({"result": response(good)}, rows, kind), good)
        invalid = [response({"p1": "same"}), response({**good, "replacement": "different"}),
                   response({**good, "p2": "proceed"}), {**response(good), "model": "mock"}]
        truncated = response(good)
        truncated["choices"][0]["finish_reason"] = "length"
        invalid.append(truncated)
        duplicate = response(good)
        duplicate["choices"][0]["message"]["content"] = '{"decisions":{"p1":"same","p1":"uncertain","p2":"same"}}'
        invalid.append(duplicate)
        for reply in invalid:
            with self.subTest(body=reply), self.assertRaises(ValueError):
                pilot.response_decisions(reply, rows, kind)

    def test_score_distinguishes_unsafe_guesses_from_known_false_matches(self):
        cases = self.load()
        for stem, _, kind, _ in pilot.request_batches(cases):
            reply = {"p1": "same", "p2": "same"} if kind == "pairs" else {"a1": "Needs review"}
            (self.root / f"{stem}.response.json").write_text(json.dumps(response(reply)), encoding="utf-8")
        result = pilot.score(cases, self.root)
        self.assertEqual(result["mode"], "shadow")
        self.assertEqual(result["summary"]["pairs"]["qwen"], {
            "cases": 2, "correct": 1, "needs_review": 0, "true_matches": 1,
            "false_matches": 0, "unsafe_uncertain_matches": 1,
        })
        self.assertEqual(result["summary"]["categories"]["qwen"]["correct"], 1)


if __name__ == "__main__":
    unittest.main()
