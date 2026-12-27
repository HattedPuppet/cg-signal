from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from mobile import ai_brief as brief
from mobile import ai_categories as ai

NOW = datetime(2026, 12, 20, 15, tzinfo=timezone.utc)
INFO = {"title": "Animation tool released", "excerpt": "The rig can reuse a single camera to track each stride."}
TIP = {"id": "a1", "quote": "reuse a single camera", "ja": "カメラが一台あれば、歩幅を追跡できます。",
       "en": "The rig tracks each stride with one camera."}


def story(**changes):
    return {"id": "animation", "title": INFO["title"], "summary": INFO["excerpt"], "published_at": NOW.isoformat(),
            "lane": brief.TECH, "url": "https://example.test/animation", "source_id": "publisher", **changes}


def release(*articles, now=NOW):
    return {"generated_at": now.isoformat(), "articles": list(articles)}


def response(*tips):
    return {"result": {"model": ai.MODEL, "choices": [{"finish_reason": "stop", "message": {
        "content": json.dumps({"tips": tips})}}]}}


class ReadingTipsTests(unittest.TestCase):
    def test_evidence_must_add_detail_from_the_excerpt(self):
        self.assertTrue(brief.validated_tip(TIP, INFO))
        for changes in ({"quote": "not in the story"}, {"en": "It takes 53 cameras for each shot."},
                        {"quote": INFO["title"]}, {"ja": "<script>攻撃用のテスト</script>"},
                        {"en": "Read more at https://example.test"}, {"en": INFO["title"]}, {"ja": "あ" * 81},
                        {"extra": "ignored"}, {"en": None}):
            self.assertFalse(brief.validated_tip({**TIP, **changes}, INFO), changes)
        self.assertFalse(brief.validated_tip(TIP, {**INFO, "title": TIP["quote"]}))

    def test_no_headline_only_archival_duplicate_or_cross_publisher_evidence(self):
        rows = [story(summary=""), story(summary="3D人-3dnchu-"), story(cluster_size=2), story(related=[{}]),
                story(ai_grouped_into="other"), story(ai_group_lead=True),
                story(published_at=(NOW - timedelta(days=2)).isoformat()),
                story(published_at=(NOW + timedelta(minutes=1)).isoformat())]
        self.assertFalse(brief.candidates(release(*rows), NOW))
        pool = [story(id=str(i), priority_score=i, lane="Industry" if i % 2 else brief.TECH) for i in range(30)]
        selected = brief.candidates(release(*pool), NOW)
        self.assertEqual([row["id"] for row, _ in selected], ["28", "26", "24", "22", "20", "29", "27", "25"])

    def test_clipped_collector_tail_cannot_support_a_fresh_or_cached_note(self):
        for first, tail in [("動作環境はWindowsとLinuxです。", "試作ツールはすべての環境で商用利用が可能"),
                            ("Windows and Linux are supported.", "Commercial use is allowed without a license")]:
            summary = first + " " + "🎬" * (897 - len(first + tail)) + "。 " + tail
            self.assertEqual(len(summary), 900)
            info = brief.full_evidence(story(summary=summary))
            self.assertIn(first, info["excerpt"])
            self.assertNotIn(tail, brief.evidence_window(info))
            self.assertFalse(brief.validated_tip({**TIP, "quote": tail}, info))
            self.assertEqual(brief.full_evidence(story(summary=tail))["excerpt"], tail)

    def test_one_long_sentence_is_not_cut_at_the_model_budget_or_reused_from_cache(self):
        for phrase, missing in [("このアプリは商用利用が可能", "なのは有料版に限られます。"),
                                ("This app allows commercial use", " on the paid tier only.")]:
            summary = "x" * (240 - len(phrase)) + phrase + missing
            info = brief.full_evidence(story(summary=summary))
            self.assertEqual(brief.evidence_window(info), "")
            self.assertFalse(brief.candidates(release(story(summary=summary)), NOW))
            self.assertFalse(brief.validated_tip({**TIP, "quote": phrase}, info))

    def test_window_finds_specific_later_evidence_without_expanding_the_request(self):
        intro = "This release includes a new demo scene for artists. " * 8
        result = "A single RTX 4090 renders the sequence at 60 fps without a cache."
        rows = [story(summary=intro + result), story(id="promo", title="PCセール開催中", priority_score=100),
                story(id="industry", lane="Industry", summary="Every sale funds the archive. Revenue pays for digitization."),
                story(id="teaser", lane="Industry", priority_score=90)]
        pool = brief.candidates(release(*rows), NOW)
        self.assertEqual([row["id"] for row, _ in pool], ["animation", "industry", "teaser"])
        window = pool[0][1]["excerpt"]
        self.assertLessEqual(len(window), 240)
        self.assertIn(result, window)
        self.assertIn(window, rows[0]["summary"])
        self.assertFalse(brief.candidates(release(story(summary=intro + result, related=[{}])), NOW))

    def test_comparison_needs_distinct_current_sources_and_survives_only_while_both_match(self):
        other = story(id="scene", title="Scene reconstruction",
                      summary="It reconstructs a scene from footage instead of tracking a skeleton.")
        sources = [{"id": "a1", "quote": TIP["quote"]}, {"id": "a2", "quote": "reconstructs a scene"}]
        lead = {"ja": "カメラ映像から歩幅を追う方法と、シーンを復元する方法がある。",
                "en": "The camera can track a stride or reconstruct the scene.", "sources": sources}
        items = {"a1": INFO, "a2": brief.full_evidence(other)}
        self.assertTrue(brief.validated_lead(lead, items))
        for invalid in ([sources[0]] * 2, [sources[0]], [sources[0], {**sources[1], "id": "a3"}],
                        [sources[1], {**sources[0], "quote": sources[1]["quote"]}], [None, {}]):
            self.assertFalse(brief.validated_lead({**lead, "sources": invalid}, items))
        self.assertFalse(brief.validated_lead({**lead, "en": "There are 37 cameras for this project."}, items))
        with TemporaryDirectory() as directory:
            path = Path(directory) / "tips.json"
            first = story(summary=INFO["excerpt"] + " Camera routing is supported without a cable.", priority_score=99)
            feed = release(first, other)

            def run(items, **options):
                reply = response(TIP)
                reply["result"]["choices"][0]["message"]["content"] = json.dumps({"lead": lead, "tips": [TIP]})
                return reply

            current = brief.build_brief(feed, path, run)
            self.assertEqual([ref["id"] for ref in current["brief_leads"][0]["sources"]], ["animation", "scene"])
            self.assertEqual(brief.build_brief(feed, path, None), current)
            self.assertNotIn("brief_leads", brief.build_brief(release(first), path, None))
            for change in ({"cluster_size": 2}, {"summary": "Removed the quote."}, {"ai_grouped_into": "other"}):
                checked = brief.build_brief(release(first, {**other, **change}), path, None)
                self.assertEqual(checked, {"reading_tips": current["reading_tips"]})

    def test_two_valid_quotes_are_not_enough_for_an_unrelated_comparison(self):
        first = story(title="動物の動画から3Dモーションを復元する手法",
                      summary="背景の動きからカメラの回転を推定し、動物の動きを復元する。")
        other = story(id="particles", title="砂の粒子シミュレーター",
                      summary="紹介動画では、1粒ずつを球として扱い、粒子の衝突を計算する。別の作例はカメラで撮影した。")
        items = {row["id"]: brief.full_evidence(row) for row in [first, other]}
        lead = {"sources": [{"id": "animation", "quote": "背景の動きからカメラの回転を推定し"},
                            {"id": "particles", "quote": "1粒ずつを球として扱い"}],
                "ja": "片方はカメラの回転を推定し、もう一方は粒子を球として計算する。",
                "en": "One estimates camera rotation and the other treats each grain as a sphere."}
        self.assertFalse(brief.validated_lead(lead, items))
        with TemporaryDirectory() as directory:
            path = Path(directory) / "brief.json"
            brief.write_cache(path, {"leads": [lead], "attempt": NOW.isoformat()})
            self.assertEqual(brief.build_brief(release(first, other), path, self.fail), {})

        items["particles"] = {"title": "動画からシーンを復元",
                              "excerpt": "複数のカメラ映像から背景の形を復元できる。"}
        lead["sources"][1]["quote"] = "複数のカメラ映像から"
        lead.update(ja="同じカメラ映像でも、動物の動きと背景の形では復元するものが異なる。",
                    en="Camera footage can recover either an animal's movement or a scene's shape.")
        self.assertTrue(brief.validated_lead(lead, items))
        self.assertFalse(brief.validated_lead({**lead, "ja": "どちらも制作に便利な新しいツールです。"}, items))

    def test_unquoted_next_sentence_cannot_establish_a_topic_even_with_a_numeric_start(self):
        lead = {"sources": [{"id": "a", "quote": TIP["quote"]}, {"id": "b", "quote": "grain positions are recomputed"}],
                "en": "Both approaches rely on a camera to track motion.",
                "ja": "どちらの手法もカメラで動きを捉えます。"}
        for count in ("2", "Two"):
            second = {"title": "A tool for particles", "excerpt":
                      f"The grain positions are recomputed at each frame. {count} cameras were used for the demo."}
            self.assertFalse(brief.validated_lead(lead, {"a": INFO, "b": second}))

    def test_lighting_must_be_a_whole_production_term_in_each_story(self):
        lead = {"sources": [{"id": "a", "quote": "soft studio lighting"},
                            {"id": "b", "quote": "the animation studio"}],
                "ja": "制作スタジオの照明について異なる手法を紹介します。",
                "en": "Two approaches to studio lighting."}
        items = {"a": {"title": "A label", "excerpt": "Set up soft studio lighting."},
                 "b": {"title": "新しいLightingの設定", "excerpt": "A report from the animation studio."}}
        self.assertTrue(brief.validated_lead(lead, items))
        for title in ("Highlighting layoffs", "コピーライティングの講座", "シナリオライティング"):
            items["b"]["title"] = title
            self.assertFalse(brief.validated_lead(lead, items), title)

    def test_independent_bullets_are_not_one_quote_or_a_single_topic(self):
        first = "砂粒の衝突を1粒ごとに計算する"
        second = "紹介映像はカメラで撮影したもの"
        info = brief.full_evidence(story(summary=first + "\n" + second))
        self.assertEqual(info["excerpt"], first + "\n" + second)
        self.assertTrue(brief.quoted({"id": "b", "quote": first}, info))
        self.assertFalse(brief.quoted({"id": "b", "quote": info["excerpt"]}, info))
        lead = {"sources": [{"id": "a", "quote": TIP["quote"]}, {"id": "b", "quote": first}],
                "en": "Both techniques use a camera to capture the action.",
                "ja": "どちらの手法もカメラで動きを捉えます。"}
        self.assertFalse(brief.validated_lead(lead, {"a": INFO, "b": info}))

    def test_one_shared_request_then_cached_until_evidence_expires_or_changes(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "tips.json"
            requests = []

            def run(items, **options):
                self.assertEqual(set(items["a1"]), {"title", "excerpt", "lane"})
                self.assertNotIn("private", json.dumps(items))
                self.assertEqual(options["timeout"], 12)
                requests.append(items)
                return response(TIP, TIP, {**TIP, "id": "unknown"})

            published = story(notes="private")
            original = release(published)
            tips = brief.build_brief(original, path, run)
            self.assertEqual(tips, {"reading_tips": [{**TIP, "id": "animation"}]})
            updated = release(published, story(id="new"), now=NOW + timedelta(hours=7))
            self.assertEqual(brief.build_brief(updated, path, run), tips)
            self.assertEqual(brief.build_brief(updated, path, None), tips)
            self.assertEqual(brief.build_brief(release(story(summary="New excerpt")), path, run), {})
            self.assertEqual(brief.build_brief(release(published, now=NOW + timedelta(days=2)), path, run), {})
            self.assertEqual(len(requests), 1)

    def test_failures_are_bounded_and_dont_publish_unverified_copy(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "tips.json"
            attempts = []

            def run(*args, **kwargs):
                attempts.append(1)
                raise ValueError("Daily estimate exhausted")

            self.assertFalse(brief.build_brief(release(story()), path, run))
            self.assertFalse(brief.build_brief(release(story()), path, run))
            self.assertEqual(len(attempts), 1)
            later = release(story(), now=NOW + timedelta(hours=8))
            self.assertFalse(brief.build_brief(later, path, run))
            self.assertEqual(len(attempts), 2)
            self.assertFalse(brief.responses({"success": False, **response(TIP)}))
            self.assertFalse(brief.responses(response(TIP, TIP, TIP, TIP)))

    def test_tips_only_use_an_unspent_category_request_and_its_shared_reservation(self):
        for batches in (2, 3):
            with self.subTest(batches=batches), TemporaryDirectory() as directory:
                base = Path(directory) / "dist"
                base.mkdir()
                original = release(story(story_type_source="model"))
                (base / "feed.json").write_text(json.dumps(original), encoding="utf-8")
                output, cache = base.parent / "output", base.parent / "labels.json"
                args = ["ai", "--source", str(base), "--output", str(output), "--cache", str(cache)]

                def classify(feed, labels, run):
                    for _ in range(batches):
                        run({"a1": INFO}, timeout=5)
                    return feed

                with (patch("sys.argv", args), patch.dict("os.environ", {
                        "CG_SIGNAL_WORKERS_AI_ACCOUNT_ID": "a" * 32, "CG_SIGNAL_WORKERS_AI_TOKEN": "fixture-" * 4}),
                        patch.object(ai, "classify", classify), patch.object(ai, "infer", return_value=response(TIP)) as infer,
                        patch.object(ai, "reserve_neurons") as reserve):
                    ai.main()
                self.assertEqual(infer.call_count, 3)
                self.assertEqual(reserve.call_count, 3)
                self.assertTrue(all(c.args[0] == base.parent / "ai-usage.json" for c in reserve.call_args_list))
                self.assertEqual("reading_tips" in json.loads((output / "feed.json").read_bytes()), batches == 2)
                self.assertEqual(json.loads((base / "feed.json").read_bytes()), original)
