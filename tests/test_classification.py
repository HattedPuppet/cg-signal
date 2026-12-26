import unittest

from cg_signal.classification import classify_lane
from cg_signal.story_types import RESEARCH, TOOLS, TUTORIALS, tech_story_type


class LaneClassificationTests(unittest.TestCase):
    def test_player_news_and_merchandise_do_not_become_production_stories(self):
        cases = (
            ("A VFX T-shirt is now available", "A special edition for fans"),
            ("The VFX shortlist for the awards", "An executive announced the nominees"),
            ("宿屋経営シミュレーションゲーム『森の宿』体験版が登場", "街づくりも楽しめる"),
            ("初の移植版『空の旅』が発売", "新しい描画技術を採用"),
            ("『島』DLCが登場", "新規制作した3Dモデルを追加"),
            ("新作ゲームが早期アクセス開始", "開発会社の社長が事業についても語った"),
            ("Studio confirms a new sequel", "The original had two million copies sold"),
            ("RPG update adds a new level", "The developers used Unreal Engine 5"),
            ("リアリティ番組『The Big Experiment』のトレーラーが公開", "来月放送開始"),
            ("Explore a cave in this Paper Castle-inspired platformer", ""),
        )
        for title, summary in cases:
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, summary, "80-level"), "Industry")

    def test_technical_subject_and_format_are_independent_of_software_and_publisher(self):
        cases = (
            ("Unity 7 Beta is here", "The release includes new features", TOOLS),
            ("Blenderのアドオンが公開", "最新のツールは利用規約にも対応", TOOLS),
            ("ゲーム制作ツールの大型アプデ", "Godotを採用しオンライン対応", TOOLS),
            ("水面シミュレーション用プラグインが公開", "", TOOLS),
            ("Blender 5.3 shader tutorial", "Plugin update available", TUTORIALS),
            ("VFX breakdown of a simulation game trailer", "A DLC release", TUTORIALS),
            ("シミュレーションゲームの制作工程を解説", "社長が講演", TUTORIALS),
            ("『街』の移植版で使った最適化手法を解説", "", TUTORIALS),
            ("書籍『背景の描き分け』が発売", "背景制作の入門書", TUTORIALS),
            ("UE5向け動画生成AIの論文が公開", "新しいモデルが登場", RESEARCH),
            ("New research on real-time rendering", "A new tool is available", RESEARCH),
        )
        for title, summary, section in cases:
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, summary, "gamebusiness"), "Tech & Development")
                self.assertEqual(tech_story_type(title, summary), section)
        self.assertIsNone(tech_story_type("An evening with Blender artists"))

    def test_engine_versions_and_quoted_titles_do_not_determine_the_subject(self):
        for title in (
            "『Blender 5.3』正式リリース",
            "『Blender5.3』正式リリース",
            "『Houdini 21.0』正式リリース",
            "『Houdini 21.0』体験版を配信",
            "『Maya 2027』体験版の配信を開始",
            "Steamで無料3Dモデリングツール『Clay』配信開始",
            "作家によるBlender向けアドオン「Stone」がリリース",
            "『Maya 2027』正式リリース",
            "『ZBrush』を配信開始",
            "無料ツール『Rig Kit』を配信開始",
            "3Dモデリングツール『My App』発売",
            "環境アセット『Stone Walls』を配信開始",
            "ゲーム用アセット『Grass』を配信開始",
            "3Dソフト『Clay』発売",
            "ゲーム開発関連ツールのリリースまとめ",
            "ゲームエンジン『Godot 5.0』正式リリース",
            "Blender用無料アドオン『Fast Rig』を配信開始",
            "ゲーム開発ツール『Art Kit』アップデート配信",
            "Unity 7で開発したアドオン『Rig Kit』正式リリース",
            "New game animation tools released",
            "Unreal Engine 5 game development toolkit released",
            "Unity 7 game engine gets a new patch",
        ):
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, "", "automaton"), "Tech & Development")
                self.assertEqual(tech_story_type(title), TOOLS)
        for title in (
            "Unreal Engine 5 game gets a release date",
            "Unreal Engine 5 RPG gets a new patch",
            "Unreal Engine 5 RPG 'Crimson Desert' gets a new patch",
            "Unreal Engine 5 RPG Crimson Desert gets a release date",
            "Unreal Engine 5 RPG Crimson Desert announces its beta",
            "New trailer for a Unity 7-powered indie game",
            "Unreal Engine 5 Game Is Coming to Steam in Early Access",
            "Co-op shooter built in Unity 7 launches next month",
            "Unity 7-powered RPG comes to Steam",
            "Unity 7で開発した『空の島』正式リリース",
            "Unity 7で開発した「空の島」正式リリース",
            "Unity 7で開発した『空の島』がリリース",
            "Godot 4によるローグライク『空の島』正式リリース",
            "『島』大型アプデでゲームエンジンを刷新",
            "3Dモデルをなでられるアプリ『海辺』配信開始",
        ):
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, "Rendering powered by a new tool", "80-level"), "Industry")

    def test_production_subject_outweighs_event_words(self):
        for title in (
            "Source code released for the indie game",
            "Shader optimization for the next RPG patch",
            "VFX techniques for the new RPG trailer",
            "Motion capture for a game trailer",
            "Motion capture for the new gameplay trailer",
            "How a shader was made for a new gameplay trailer",
            "Making the game trailer in Unreal Engine 5",
            "ゲームの体験版に合わせてHoudiniでのVFX制作を解説",
        ):
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, "", "80-level"), "Tech & Development")

    def test_event_and_book_announcements_depend_on_what_they_offer(self):
        cases = (
            ("制作会社の採用基準を聞ける中途向け転職イベントが開催", "Business"),
            ("ゲームの開発環境を紹介する合同採用イベント", "Business"),
            ("エンジニアの採用コストを企業に調査", "Business"),
            ("復刻ゲームが権利問題で一時販売停止", "Business"),
            ("会員の個人情報が漏えい", "Business"),
            ("Registration opens for SIGGRAPH Asia", "Industry"),
            ("Games made in Unreal Engine 5 nominated at the Game Awards", "Industry"),
            ("ツクールで作ったゲームを大募集。フェスで試遊も", "Industry"),
            ("ゲーム業界イベントでの講演タイムテーブル発表", "Industry"),
            ("ゲーム制作ツールがLive2Dをサポート。作品コンテストも開催", "Tech & Development"),
            ("書籍『ゲームデザイン入門』が発売", "Tech & Development"),
            ("ゲームデザインを教える新著『考える力』が発売", "Tech & Development"),
            ("書籍『島の冒険』公式ファンブック発売", "Industry"),
            ("『海辺』攻略本がセール中。開発秘話も収録", "Industry"),
            ("背景アートの書籍『ゲーム用の木のつくり方』が発売", "Tech & Development"),
            ("SIGGRAPH Asia research paper on lighting", "Tech & Development"),
            ("ゲーム業界イベントの講演資料を公開", "Tech & Development"),
        )
        for title, lane in cases:
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, "", "gamemakers"), lane)

    def test_business_evidence_can_outweigh_technical_or_player_terms(self):
        for title in ("Blender developer announces layoffs", "VFX studio is shutting down",
                      "制作会社がエンジニアの採用活動を開始", "『島』の累計販売本数が100万本を突破",
                      "ゲームエンジン開発会社を子会社化", "New game passes 2 million copies sold",
                      "デザイン企業が海外支社を設立", "開発会社が大手の傘下入り",
                      "How the Unreal Engine EULA is changing", "ゲーム業界の従業員数を調査"):
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, "", "80-level"), "Business")

    def test_official_unreal_release_is_technical(self):
        self.assertEqual(
            classify_lane("Unreal Engine 5.8 is now available", "Rendering and workflow features", "unreal-engine"),
            "Tech & Development",
        )

    def test_substance_workflow_is_technical(self):
        self.assertEqual(
            classify_lane("Substance Designer workflow breakdown", "A procedural material technique tutorial", "80-level"),
            "Tech & Development",
        )

    def test_layoff_report_is_industry(self):
        self.assertEqual(
            classify_lane("Animation studio announces layoffs", "The company is restructuring its business", "cartoon-brew"),
            "Business",
        )

    def test_explicit_jobs_story_overrides_technical_source_tie(self):
        self.assertEqual(
            classify_lane("Top job picks for artists", "New studio openings and careers", "80-level"),
            "Business",
        )

    def test_japanese_earnings_report_is_industry(self):
        self.assertEqual(
            classify_lane("ゲーム会社が決算を発表", "売上と利益、市場の見通しを説明", "gamebusiness"),
            "Business",
        )

    def test_strong_technical_story_overrides_business_source_prior(self):
        self.assertEqual(
            classify_lane("Houdini VFX workflow breakdown", "Rendering tutorial and pipeline technique", "gamebusiness"),
            "Tech & Development",
        )

    def test_gacha_event_is_not_technical(self):
        self.assertEqual(
            classify_lane(
                "新キャラ登場の期間限定ガチャイベントを開催",
                "ピックアップキャンペーンをゲーム内で実施",
                "automaton",
            ),
            "Industry",
        )

    def test_gacha_upgrade_materials_stay_in_industry_lane(self):
        self.assertEqual(
            classify_lane(
                "期間限定ガチャ開催、育成素材をプレゼント",
                "ゲーム内イベントで新キャラを入手できるキャンペーン",
                "automaton",
            ),
            "Industry",
        )

    def test_limited_event_game_assets_stay_in_industry_lane(self):
        self.assertEqual(
            classify_lane(
                "Limited-time event adds free game assets",
                "The content update includes new characters and materials",
                "automaton",
            ),
            "Industry",
        )

    def test_singular_asset_in_limited_events_is_industry(self):
        cases = (
            ("Limited event offers a character asset", "Players can claim it this week"),
            ("期間限定イベントでアセットを配布", "新キャラ向けの報酬として受け取れる"),
        )
        for title, summary in cases:
            with self.subTest(title=title):
                self.assertEqual(
                    classify_lane(title, summary, "automaton"),
                    "Industry",
                )

    def test_player_facing_materials_are_industry_but_tool_materials_are_technical(self):
        cases = (
            ("Limited event offers a character material", "Players can claim it this week", "Industry"),
            ("Content update adds materials", "The event starts tomorrow", "Tech & Development"),
        )
        for title, summary, expected in cases:
            with self.subTest(title=title):
                self.assertEqual(
                    classify_lane(title, summary, "automaton"),
                    expected,
                )

    def test_asset_breakdown_remains_technical_despite_event_context(self):
        self.assertEqual(
            classify_lane(
                "Breakdown of assets made for a limited-time game event",
                "A technical workflow explains the modeling and rendering process",
                "80-level",
            ),
            "Tech & Development",
        )

    def test_consumer_game_update_is_not_technical(self):
        self.assertEqual(
            classify_lane(
                "『ぽこ あ ポケモン』水中実装の無料大型アプデ、8月5日配信へ",
                "DLC第1弾で新しい街とキャラクターが登場",
                "automaton",
            ),
            "Industry",
        )

    def test_consumer_game_launch_is_not_technical(self):
        self.assertEqual(
            classify_lane(
                "New co-op RPG is out now",
                "The release date trailer introduces its playable characters",
                "80-level",
            ),
            "Industry",
        )

    def test_source_prior_cannot_classify_a_no_signal_story(self):
        self.assertEqual(
            classify_lane(
                "A beautiful new fantasy adventure is announced",
                "Players explore a mysterious world together",
                "automaton",
            ),
            "Industry",
        )

    def test_engine_mention_does_not_override_a_consumer_game_event(self):
        self.assertEqual(
            classify_lane(
                "Unreal Engine game launches a limited-time gacha event",
                "The update adds new characters and a season pass",
                "automaton",
            ),
            "Industry",
        )

    def test_research_conference_is_technical(self):
        self.assertEqual(
            classify_lane(
                "SIGGRAPH neural rendering research",
                "The conference paper explains a new industry lighting technique",
                "siggraph",
            ),
            "Tech & Development",
        )

    def test_game_ai_explanation_is_technical(self):
        self.assertEqual(
            classify_lane(
                "Game AI expert explains where AI belongs in development",
                "A technical discussion of artificial intelligence and its risks",
                "80-level",
            ),
            "Tech & Development",
        )

    def test_asset_and_tool_release_is_technical(self):
        self.assertEqual(
            classify_lane(
                "Free Blender asset pack and procedural material add-on released",
                "The tool adds a production-ready environment workflow",
                "80-level",
            ),
            "Tech & Development",
        )

    def test_promotional_addon_article_remains_technical(self):
        self.assertEqual(
            classify_lane(
                "Blenderに階層ノードビューを実装するアドオンが登場、限定セール中",
                "Nukeライクな制作ツールの機能を紹介",
                "3dnchu",
            ),
            "Tech & Development",
        )

    def test_japanese_production_conference_is_technical(self):
        self.assertEqual(
            classify_lane(
                "CEDEC講演資料を公開",
                "開発チームがレンダリング技術と制作ワークフローを解説",
                "gamemakers",
            ),
            "Tech & Development",
        )

    def test_japanese_iteration_production_feature_is_technical(self):
        self.assertEqual(
            classify_lane(
                "ショートアニメ制作、アイデア出しとくり返しによるイテレーション制作スタイル",
                "チームの制作工程を紹介する特集",
                "cgworld",
            ),
            "Tech & Development",
        )

    def test_representative_live_feed_titles(self):
        cases = (
            (
                "オープンソースGUIライブラリ「raygui」、新版でAPI刷新",
                "gamemakers",
                "Tech & Development",
            ),
            (
                "『ウマ娘』から学ぶ創造的翻訳術【CEDEC2026】",
                "gamebusiness",
                "Tech & Development",
            ),
            (
                "森をテーマにした3Dモデルパック『Mini Forest』を無料公開",
                "gamemakers",
                "Tech & Development",
            ),
            ("Remote Asset Libraries", "blender-developers", "Tech & Development"),
            (
                "Capcom is Aiming to Release a Resident Evil Game Every Year",
                "80-level",
                "Industry",
            ),
            (
                "大規模ゲーム開発へ最大15億円補助する経産省の支援事業",
                "gamemakers",
                "Business",
            ),
        )
        for title, source_id, expected in cases:
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, "", source_id), expected)

    def test_closure_word_requires_programming_context(self):
        self.assertEqual(
            classify_lane(
                "Animation studio closures accelerate",
                "Companies face layoffs and difficult market conditions",
                "cartoon-brew",
            ),
            "Business",
        )

    def test_game_product_events_are_industry(self):
        cases = (
            ("DLC expansion roadmap announced", "Players get a new story chapter"),
            ("The new battle pass launches next week", "In-game pricing is unchanged"),
            ("Limited gacha banner adds playable characters", "A seasonal event starts Friday"),
            ("Game release date moves to October", "The player roadmap adds two updates"),
        )
        for title, summary in cases:
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, summary, "automaton"), "Industry")

    def test_corporate_matters_are_business(self):
        cases = (
            ("EA to acquire Respawn", "The publisher plans to acquire the studio"),
            ("Microsoft acquires a game studio", "The deal expands its first-party portfolio"),
            ("Sony acquired a developer", "The transaction closed this quarter"),
            ("Publisher announces acquisition", "The merger closes this quarter"),
            ("Studio reports quarterly earnings", "Revenue and profit beat guidance"),
            ("Game company cuts its workforce", "Hundreds of employees are laid off"),
            ("CEO steps down after a lawsuit", "The company updates its policy"),
        )
        for title, summary in cases:
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, summary, "gamebusiness"), "Business")

    def test_technical_company_explainer_stays_technical(self):
        self.assertEqual(
            classify_lane(
                "Company explains its real-time rendering pipeline",
                "A technical breakdown covers shader optimization and workflow",
                "gamebusiness",
            ),
            "Tech & Development",
        )

    def test_corporate_events_override_incidental_technical_terms(self):
        cases = (
            (
                "Studio layoffs hit the technical art team",
                "The workforce reduction follows a restructuring breakdown",
            ),
            (
                "Publisher acquisition changes the studio pipeline",
                "The merger closes after regulatory review",
            ),
        )
        for title, summary in cases:
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, summary, "gamebusiness"), "Business")

    def test_context_qualified_studio_closures_are_business(self):
        cases = (
            ("Animation studio closure announced", "Operations will end this month"),
            ("Publisher closes its studio", "The location will cease operations"),
            ("Company closures continue", "Two subsidiaries will stop operating"),
        )
        for title, summary in cases:
            with self.subTest(title=title):
                self.assertEqual(classify_lane(title, summary, "cartoon-brew"), "Business")
        self.assertEqual(
            classify_lane(
                "Bundles and Closures",
                "An API implementation note for Blender developers",
                "blender-developers",
            ),
            "Tech & Development",
        )


if __name__ == "__main__":
    unittest.main()
