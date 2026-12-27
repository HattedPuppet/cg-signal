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
    def test_unclear_headlines_get_the_first_requests_without_reordering_the_feed(self):
        simple = [story(i, title=f"A new fantasy world {i}", summary="Watch the new gameplay trailer")
                  for i in range(26)]
        missing = story(27, title="An evening with Blender artists", lane="Tech & Development")
        mixed = story(28, title="An animator discusses her production team", summary="New interview")
        conflict = story(29, title="A new project", lane="Business", summary="The studio is hiring")
        original = feed(*simple, missing, mixed, conflict)
        requests = []
        def run(items, **_):
            requests.extend(data["title"] for data in items.values())
            return response({k: {"type": ai.NEWS, "quote": data["title"]} for k, data in items.items()})
        result = ai.classify(original, {}, run)
        self.assertEqual(requests[:3], [missing["title"], conflict["title"], mixed["title"]])
        self.assertEqual(len(requests), 24)
        self.assertEqual([a["id"] for a in result["articles"]], [a["id"] for a in original["articles"]])
        self.assertNotIn("story_type", result["articles"][25])

    def test_clear_consumer_and_tutorial_stories_stay_local_even_with_a_conflicting_cache(self):
        def offline(*args, **kwargs):
            self.fail("Unambiguous headlines should not consume a model slot")
        rows = [story(1, title="『海』DLCが本日配信", summary="3Dモデルも追加"),
                story(2, title="Blender shader tutorial", lane="Tech & Development",
                      story_type=ai.TUTORIALS, story_type_source="rules"),
                story(3, title="人気マンガのKindleセール", summary="全巻半額")]
        conflicting = {ai.cache_key(ai.evidence_for(row)): ai.BUSINESS for row in rows}
        self.assertEqual(ai.classify(feed(*rows), conflicting, offline), feed(*rows))
        self.assertEqual(ai.classify(feed(*rows), {}, offline), feed(*rows))

    def test_account_checks_shopping_offers_and_published_code_keep_their_local_lane(self):
        rows = [
            story(1, title="Steamで開発者の本人確認が高速化。審査遅れ解消に期待", summary="登録時の確認が数分に短縮"),
            story(2, title="Steam developer identity verification now takes minutes", summary=""),
            story(3, title="新春の福箱2027は元日から。PC全11モデルの価格と構成を紹介", summary="先着で販売"),
            story(4, title="PCパーツの福袋、抽選の応募方法と中身が公開", summary=""),
            story(5, title="開発終了のゲームのソースコードをGitHubで公開", summary="Unreal Engineのプロジェクトを配布",
                  lane="Tech & Development", story_type=ai.TOOLS, story_type_source="rules"),
        ]
        original = feed(*rows)
        bad_cache = {ai.cache_key(ai.evidence_for(row)): label for row, label in
                     zip(rows, [ai.TOOLS, ai.TOOLS, ai.BUSINESS, ai.BUSINESS, ai.NEWS])}
        for cache in ({}, bad_cache):
            self.assertEqual(ai.review_queue(original, cache), ({}, []))
            self.assertEqual(ai.classify(original, cache, lambda *a, **kw: self.fail("Unneeded call")), original)
        for ending in ("。", "！", "!", "、制作に活用可能"):
            with self.subTest(ending=ending):
                row = {**rows[-1], "title": rows[-1]["title"] + ending}
                self.assertIsNone(ai.review_priority(row, ai.evidence_for(row)))

    def test_related_tools_revenue_and_code_mentions_can_still_be_reviewed(self):
        rows = [
            story(1, title="開発者の本人確認を自動化するSDK公開", summary="連携機能を追加"),
            story(2, title="新春福袋の売上高を発表", lane="Business", summary=""),
            story(3, title="ゲームのソースコードが見つかり、開発が再始動", summary="復刻予定",
                  lane="Tech & Development", story_type=ai.TOOLS),
            story(4, title="ゲームのソースコードをGitHubで公開しないと表明", summary="",
                  lane="Tech & Development", story_type=ai.TOOLS),
            story(5, title="Studio never released its source code on GitHub", summary="",
                  lane="Tech & Development", story_type=ai.TOOLS),
        ]
        for row in rows:
            with self.subTest(title=row["title"]):
                self.assertIsNotNone(ai.review_priority(row, ai.evidence_for(row)))

    def test_backfill_uses_only_existing_batch_space_for_uncached_uncertain_stories(self):
        old = (NOW - timedelta(days=3)).isoformat()
        stale = story(40, published_at=(NOW - timedelta(days=8)).isoformat())
        future = story(41, published_at=(NOW + timedelta(hours=1)).isoformat())
        older = [story(i, published_at=old) for i in range(10, 20)]
        easy = story(42, title="Game trailer arrives", published_at=old)
        cache = {ai.cache_key(ai.evidence_for(older[0])): ai.UNKNOWN}
        recent = [story(i) for i in range(8)]
        def queued(count):
            articles = feed(*recent[:count], easy, future, stale, older[0], older[1], *older)
            return [item["title"] for _, item in ai.review_queue(articles, cache)[1]]
        self.assertEqual(queued(0), [])
        self.assertEqual(queued(8), [row["title"] for row in recent])
        self.assertEqual(queued(6), [row["title"] for row in recent[:6] + older[1:3]])

    def test_engine_game_news_stays_local_and_quoted_software_can_use_cached_labels(self):
        game = story(1, title="Unreal Engine 5 RPG gets a new patch")
        named = story(3, title="Unity 7で開発した『空の島』正式リリース")
        patch = story(4, title="Unreal Engine 5 RPG Crimson Desert gets a new patch")
        tool = story(2, title="Blender用無料アドオン『Fast Rig』を配信開始",
                     lane="Tech & Development", story_type=ai.TOOLS, story_type_source="rules")
        cached = {ai.cache_key(ai.evidence_for(row)): ai.TOOLS for row in (game, named, patch, tool)}
        result = ai.classify(feed(game, named, patch, tool), cached, lambda *_args, **_kwargs: self.fail("Unexpected call"))
        self.assertEqual(result["articles"][:3], [game, named, patch])
        self.assertEqual(result["articles"][3]["story_type_source"], "model")

    def test_trials_and_production_stories_preserve_technical_labels(self):
        from cg_signal.story_types import tech_story_type
        titles = ("『Maya 2027』体験版の配信を開始", "Steamで無料3Dモデリングツール『Clay』配信開始",
                  "Shader optimization for the next RPG patch", "Motion capture for a game trailer")
        for title in titles:
            with self.subTest(title=title):
                row = story(1, title=title, summary="", lane=ai.classify_lane(title, "", "test"),
                            story_type=tech_story_type(title), story_type_source="rules")
                self.assertEqual(row["lane"], "Tech & Development")
                if row["story_type"] != ai.TUTORIALS:
                    self.assertIsNotNone(ai.review_priority(row, ai.evidence_for(row)))

    def test_reservations_share_a_utc_limit_across_requests_and_preserve_cached_decisions(self):
        from mobile.ai_duplicates import PROMPT as group_prompt
        with TemporaryDirectory() as directory, patch("builtins.print"):
            path = Path(directory) / "ai-usage.json"
            items = {"a01": ai.evidence_for(story(1))}
            ai.reserve_neurons(path, items, prompt=group_prompt)
            record = json.loads(path.read_bytes())
            self.assertEqual(set(record), {"day", "reserved"})
            self.assertGreater(record["reserved"], 0)
            ai.reserve_neurons(path, items)
            self.assertGreater(json.loads(path.read_bytes())["reserved"], record["reserved"])
            record["reserved"] = ai.DAILY_NEURONS
            ai.write_cache(path, record)
            hits = {ai.cache_key(items["a01"]): ai.TOOLS}
            def limited(batch, **_):
                ai.reserve_neurons(path, batch)
                self.fail("A depleted estimate must stop inference")
            result = ai.classify(feed(story(1), story(2)), hits, limited)
            self.assertEqual(result["articles"][0]["story_type"], ai.TOOLS)
            self.assertEqual(result["articles"][1], story(2))
            self.assertEqual(json.loads(path.read_bytes()), record)
            ai.write_cache(path, {**record, "day": "2000-01-01"})
            ai.reserve_neurons(path, items)
            self.assertLess(json.loads(path.read_bytes())["reserved"], ai.DAILY_NEURONS)
            ai.write_cache(path, {"day": record["day"], "reserved": -1})
            with self.assertRaises(ValueError):
                ai.reserve_neurons(path, items)
            ai.write_cache(path, {"day": "invalid", "reserved": ai.DAILY_NEURONS})
            with self.assertRaises(ValueError):
                ai.reserve_neurons(path, items)

    def test_cached_model_labels_replace_rules_while_unknown_keeps_the_local_section(self):
        def offline(*args, **kwargs):
            self.fail("All decisions were cached")
        original = feed(*(story(i, lane="Tech & Development", story_type=ai.TOOLS,
                                story_type_source="rules") for i in range(2)))
        cache = {ai.cache_key(ai.evidence_for(row)): decision for row, decision in
                 zip(original["articles"], (ai.TUTORIALS, ai.UNKNOWN), strict=True)}
        first, second = ai.classify(original, cache, offline)["articles"]
        self.assertEqual((first["story_type_source"], first["story_type"]), ("model", ai.TUTORIALS))
        self.assertEqual((second["story_type_source"], second["story_type"]), ("rules", ai.TOOLS))
        self.assertEqual(original["articles"][0]["story_type_source"], "rules")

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

    def test_only_classification_uses_the_available_category_batches(self):
        with TemporaryDirectory() as directory:
            source = Path(directory) / "dist"
            output = source.parent / "output"
            source.mkdir()
            baseline = feed(story(1, story_type_source="model"))
            (source / "feed.json").write_text(json.dumps(baseline), encoding="utf-8")
            args = ["ai", "--source", str(source), "--output", str(output),
                    "--cache", str(source.parent / "labels.json")]

            def classify(data, labels, run):
                run({"a1": ai.evidence_for(data["articles"][0])}, timeout=5)
                return data

            with (patch("sys.argv", args), patch.dict("os.environ", {
                    "CG_SIGNAL_WORKERS_AI_ACCOUNT_ID": "a" * 32, "CG_SIGNAL_WORKERS_AI_TOKEN": "fixture-" * 4}),
                    patch.object(ai, "classify", classify), patch.object(ai, "infer", return_value=response({})) as infer,
                    patch.object(ai, "reserve_neurons") as reserve):
                ai.main()
            infer.assert_called_once()
            reserve.assert_called_once()
            self.assertEqual(reserve.call_args.args[0], source.parent / "ai-usage.json")
            self.assertEqual(infer.call_args.kwargs["prompt"], ai.PROMPT)
            self.assertEqual(json.loads((output / "feed.json").read_bytes()), baseline)
            self.assertFalse((source.parent / "ai-brief.json").exists())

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
