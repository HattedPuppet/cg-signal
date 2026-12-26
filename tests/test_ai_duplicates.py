import json
import unittest

from mobile import ai_duplicates as grouping


def release(index, title, **changes):
    return {"id": f"item-{index}", "url": f"https://public.test/{index}", "source_id": f"site-{index}",
            "source": f"Publisher {index}", "title": title, "summary": "An excerpt about the release.",
            "published_at": "2026-12-09T15:30:00+00:00", "related": [], "cluster_size": 1, **changes}


def feed(*articles):
    return {"articles": list(articles), "generated_at": "2026-12-09T16:00:00+00:00"}


def model(items, *, decision="same", **_):
    return {"model": grouping.MODEL, "choices": [{"finish_reason": "stop", "message": {
        "content": json.dumps({"decisions": dict.fromkeys(items, decision)})}}]}


class AutomaticGroupingTests(unittest.TestCase):
    def setUp(self):
        self.a = release(1, "Clip Studio Paint 5.2 released with new features")
        self.b = release(2, "CLIP STUDIO PAINT ５.２公開、新しい機能を追加")

    def test_group_uses_one_card_with_both_links_but_preserves_all_ids(self):
        original = feed(self.a, self.b)
        enriched = grouping.group(original, {}, model)
        self.assertEqual(enriched["ai_grouped_count"], 1)
        self.assertEqual([row["id"] for row in enriched["articles"]], [self.a["id"], self.b["id"]])
        head, saved = enriched["articles"]
        self.assertEqual(head["related"][0]["url"], self.b["url"])
        self.assertEqual(head["url"], self.a["url"])
        self.assertEqual([source["id"] for source in head["sources"]], [self.a["source_id"], self.b["source_id"]])
        self.assertEqual(saved["ai_grouped_into"], self.a["id"])
        self.assertNotIn("ai_grouped_into", self.b)

    def test_hard_gate_rejects_version_mismatches_previews_tutorials_and_same_source(self):
        for other in [release(3, "Clip Studio Paint 5.3 has been released"),
                      release(3, "Clip Studio Paint 5.2 beta released"),
                      release(3, "Clip Studio Paint 5.2 Beta2を公開"),
                      release(3, "Clip Studio Paint 5.2 Release Candidate2 released"),
                      release(3, "Clip Studio Paint 5.2 Candidate２を公開"),
                      release(3, "Clip Studio Paint 5.2 Test Build2 released"),
                      release(3, "Clip Studio Paint 5.2 Preview3 released"),
                      release(3, "Clip Studio Paint 5.2+build7 released"),
                      release(3, "Vendor: Clip Studio Paint 5.2 released"),
                      release(3, "別製品 Clip Studio Paint 5.2公開"),
                      release(3, "Clip Studio Paint 5.2-rc1 released"),
                      release(3, "Clip Studio Paint 5.2 RC1を公開"),
                      release(3, "Clip Studio Paint 5.2 リリース候補を公開"),
                      release(3, "Clip Studio Paint 5.2アルファ版を公開"),
                      release(3, "Clip Studio Paint 5.2 prerelease available"),
                      release(3, "Aseprite introduces 5.2 released"),
                      release(3, "Clip Studio Paint 5.2 tutorial released"),
                      release(3, "Aseprite 5.2 released"),
                      {**self.b, "source_id": self.a["source_id"]},
                      {**self.b, "published_at": "2026-12-06T00:00:00+00:00"},
                      {**self.b, "cluster_size": 2}]:
            with self.subTest(other=other):
                original = feed(self.a, other)
                result = grouping.group(original, {}, lambda *_args, **_kwargs: self.fail("should not call Qwen"))
                self.assertIs(result, original)

    def test_section_filter_is_never_replaced_by_grouping(self):
        cache = {}
        grouping.group(feed(self.a, self.b), cache, model)
        self.assertTrue(cache)
        section = {"id": "site-1-interviews", "publisher_id": self.a["source_id"]}
        marked = {**self.a, "sources": [{"id": self.a["source_id"]}, section]}
        for original in (feed(marked, self.b), feed(self.b, marked)):
            result = grouping.group(original, cache, lambda *_a, **_k: self.fail("no grouping request"))
            self.assertIs(result, original)

    def test_group_never_exceeds_nested_reader_limits(self):
        for field, value in (("source", "😀" * 151), ("source_id", "x" * 201), ("accent", "y" * 101)):
            for index in (0, 1):
                rows = [self.a.copy(), self.b.copy()]
                rows[index][field] = value
                original = feed(*rows)
                self.assertIs(grouping.group(original, {}, model), original)

    def test_generic_shared_verbs_are_not_product_matches(self):
        payload = feed(release(1, "Blender introduces 4.2 released"), release(2, "Aseprite introduces 4.2 released"))
        self.assertIs(grouping.group(payload, {}, lambda *_a, **_k: self.fail("should not call Qwen")), payload)

    def test_numeric_product_prefix_is_never_ignored(self):
        one = release(1, "2D Creative Studio 5.2 released")
        two = release(2, "3D Creative Studio 5.2 released")
        payload = feed(one, two)
        self.assertIs(grouping.group(payload, {}, lambda *_a, **_k: self.fail("should not call Qwen")), payload)

    def test_overlong_product_phrases_do_not_match_only_by_their_tail(self):
        one = release(1, "Foundry Creative Studio Color Motion Render Tool 4.2 released")
        two = release(2, "Autodesk Creative Studio Color Motion Render Tool 4.2 released")
        payload = feed(one, two)
        self.assertIs(grouping.group(payload, {}, lambda *_a, **_k: self.fail("should not call Qwen")), payload)

    def test_reposts_must_match_the_entire_public_summary(self):
        shared = "Public announcement boilerplate. " * 20
        a = {**self.a, "title": "A long shared title for a same-publisher repost scenario", "summary": shared + "One outcome."}
        b = {**self.b, "title": a["title"], "source_id": a["source_id"], "summary": shared + "Different outcome."}
        original = feed(a, b)
        self.assertIs(grouping.group(original, {}, lambda *_a, **_k: self.fail("should not call Qwen")), original)
        exactly = grouping.group(feed(a, {**b, "summary": a["summary"]}), {},
                                 lambda *_a, **_k: self.fail("exact repost does not call Qwen"))
        self.assertEqual(exactly["ai_grouped_count"], 1)

    def test_uncertain_invalid_or_unavailable_response_keeps_articles_separate(self):
        original = feed(self.a, self.b)
        for verdict in ("uncertain", "different", "unknown"):
            self.assertIs(grouping.group(original, {}, lambda items, **_: model(items, decision=verdict)), original)
        def offline(*args, **kwargs):
            raise OSError("offline")
        self.assertIs(grouping.group(original, {}, offline), original)

    def test_cached_pair_reusable_but_never_transitive_or_unbound(self):
        c = release(3, "Clip Studio Paint update 5.2 is available")
        cache = {}
        original = feed(self.a, self.b, c)
        first = grouping.group(original, cache, model)
        self.assertEqual(sum("ai_grouped_into" in row for row in first["articles"]), 1)
        again = grouping.group(original, cache, lambda *_args, **_kwargs: self.fail("cached pair should keep endpoints reserved"))
        self.assertEqual(first, again)
        changed = feed(self.a, {**self.b, "title": "Clip Studio Paint 5.2 beta released"})
        self.assertIs(grouping.group(changed, cache, lambda *_args, **_kwargs: self.fail("no valid candidate")), changed)


if __name__ == "__main__":
    unittest.main()
