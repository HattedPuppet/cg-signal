import json
import unittest

from cg_signal import signal_pilot as pilot


class SignalPilotTests(unittest.TestCase):
    def setUp(self):
        self.corpus = json.loads((pilot.FIXTURES / "signal_quality.json").read_text(encoding="utf-8"))

    def test_baseline_and_episode_guard_report_separate_counts(self):
        counts = pilot.dedupe_report(self.corpus)["counts"]
        self.assertEqual(counts, {"same_story_pairs": 5, "different_story_pairs": 7,
                                  "existing_true_matches": 3, "existing_false_matches": 3,
                                  "guarded_true_matches": 3, "guarded_false_matches": 2})
        self.assertTrue(pilot.episode_conflict("Spotlight: Episode １０６", "スポットライト第105話"))
        self.assertFalse(pilot.episode_conflict("Spotlight: Episode 105", "スポットライト第１０５話"))
        self.assertFalse(pilot.episode_conflict("Episodes 105 and 106", "Episode 105"))

    def test_embedding_request_is_title_only_and_deduplicated(self):
        request = pilot.embedding_request(self.corpus)
        self.assertEqual(set(request), {"text"})
        self.assertEqual(len(set(request["text"])), len(request["text"]))
        self.assertLess(len(request["text"]), 24)
        self.assertFalse(any("https://" in title for title in request["text"]))

    def test_embeddings_suggest_review_without_replacing_existing_decisions(self):
        titles = pilot.candidate_titles(self.corpus)
        response = {"success": True, "result": {"data": [[2] + [0] * 1023 for _ in titles]}}
        vectors = pilot.embedding_vectors(self.corpus, response)
        report = pilot.dedupe_report(self.corpus, vectors)
        self.assertEqual(report["counts"]["suggested_true_matches"], 2)
        self.assertEqual(report["counts"]["suggested_false_matches"], 4)
        self.assertFalse(next(row for row in report["pairs"] if row["episode_conflict"])["suggest_for_review"])
        baseline = pilot.dedupe_report(self.corpus)
        self.assertEqual([row["existing_match"] for row in baseline["pairs"]],
                         [row["existing_match"] for row in report["pairs"]])

    def test_malformed_vectors_are_rejected(self):
        titles = pilot.candidate_titles(self.corpus)
        for row in ([1], [0] * 1024, [float("nan")] * 1024, [True] * 1024):
            with self.subTest(row=row[:1]), self.assertRaises(ValueError):
                pilot.embedding_vectors(self.corpus, {"data": [row] * len(titles)})
        with self.assertRaises(ValueError):
            pilot.embedding_vectors(self.corpus, {"data": []})
        with self.assertRaises(ValueError):
            pilot.embedding_vectors(self.corpus, {"success": False})

    def test_draft_categories_have_examples_in_both_languages_and_abstain(self):
        cases = json.loads((pilot.FIXTURES / "signal_pilot_categories.json").read_text(encoding="utf-8"))
        report = pilot.category_report(cases)
        self.assertEqual(report["total"], 17)
        self.assertEqual(report["correct"], 17)
        self.assertEqual(report["needs_review"], 2)
        self.assertEqual(pilot.category("Houdini"), pilot.UNKNOWN)


if __name__ == "__main__":
    unittest.main()
