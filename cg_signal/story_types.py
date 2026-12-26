"""Editorial signals shared by lane selection and the public Tech filters."""
from __future__ import annotations

import re
import unicodedata


TOOLS = "Tools & Updates"
TUTORIALS = "Tutorials & Breakdowns"
RESEARCH = "Research & Techniques"

TECHNICAL_PRODUCT_TERMS = (
    "blender", "fab", "gamemaker", "godot", "houdini", "maya", "nuke",
    "spine 2d", "substance 3d", "substance designer", "substance painter",
    "unity", "unreal", "unreal engine", "zbrush", "uefn", "clip studio paint",
)

# A topic such as AI, animation or Unity doesn't by itself specify the kind of
# story. Look for the reporting angle in the headline before using an excerpt.
_PAPER = re.compile(
    r"\b(?:research(?:ers?)?|novel method|experiment (?:with|in)|benchmark study)\b"
    r"|論文|新手法|研究(?:者|成果|事例|チーム|コード|を|が|で|$)|比較実験"
)
_BREAKDOWN = re.compile(
    r"\b(?:tutorials?|breakdowns?|making[- ]of|behind the scenes|case stud(?:y|ies)|"
    r"filming process|production process|learning content|art and tech of)\b"
    r"|チュートリアル|メイキング|制作(?:事例|工程|過程|手法|の裏側|の舞台裏)|実装方法"
    r"|(?:作|つく)り(?:方|かた)|描き(?:方|分け)|技法書|指南書|講演(?:資料|動画|アーカイブ)|活用事例|設計(?:思想|哲学)"
    r"|(?:手法|方法|技術|仕組み|裏技|実装|最適化|制作|モデリング).{0,12}解説|(?:開発|撮影|制作|復刻)の舞台裏"
    r"|(?:映像|ゲーム|3d|cg)制作.{0,30}(?:学べる|試してみた)"
    r"|\b(?:animation work|how to (?:implement|animate|model)|(?:rendering|vfx|shader) workflow)\b"
    r"|\b(?:motion capture|vfx|lighting|shaders?|rigging|rendering|compositing)"
    r"(?: techniques?| work| optimization)? (?:for|used in)\b"
    r"|^(?:how|making|creating|building)\b.{0,80}\b(?:shader|trailer|rig|lighting|vfx|animation)\b"
)
_GUIDE = re.compile(r"書籍|新著|入門書|教科書|解説書|実践ガイド")
_GUIDE_SUBJECT = re.compile(
    r"ゲーム(?:デザイン|制作|開発)|3dcg|プログラミング|モデリング|レンダリング|シェーダー|リギング|アニメーション撮影"
)
_INSTRUCTION = re.compile(
    r"^(?:(?:here['’]s |see )?how |making |building |creating |recreating |crafting |learn )"
    r"|\b(?:workflow|pipeline|behind the vfx|visual effects of|on the vfx of)\b"
    r"|解説|学べる|を学ぶ|教科書|実践ガイド|撮影の裏側|制作体制|試してみた|手法を|基調講演|開発秘話"
)
_TOOL = re.compile(
    r"\b(?:plug-?ins?|add-?ons?|asset packs?|toolkits?|sdk|software|tools?)\b"
    r"|アドオン|プラグイン|アセットパック|ライブラリ|ゲームエンジン|ゲーム開発フレームワーク"
    r"|ツール|ソフトウェア|3dプリンタ|(?:制作|開発)(?:エディタ|エンジン)|ゲーム投稿サービス"
    r"|(?:3d|cg|制作|開発|編集|アニメ|描画)ソフト"
    r"|(?:アセット|3dモデル|素材|モデルパック)(?:集|パック|セット)?\s*[『「]"
    r"|ミドルウェア|ペイントアプリ|液タブ|ツクール(?!製)"
    r"|ai\s*(?:モデル|エージェント)|生成ai|(?:画像|動画|音声|3d)生成|エージェントスキル"
    r"|(?:chatgpt|gemini|claude|copilot).{0,24}(?:新機能|エージェント|プレビュー)"
    r"|(?:小説|コード|スクリプト).{0,16}エディタ|\b(?:animation app|3d printing|clip studio paint)\b"
)
_VERSIONED_PRODUCT = re.compile(
    r"(?<![a-z0-9])(?:" + "|".join(map(re.escape, TECHNICAL_PRODUCT_TERMS)) + r")\s*(?:v(?:er(?:sion)?)?\.?\s*)?\d"
)
_UPDATE = re.compile(
    r"\b(?:releases?|released|updates?|launch(?:es|ed)?|beta|preview|available|out now|adds?)\b"
    r"|リリース|公開|登場|配布|提供開始|配信開始|体験版|発売|発表|新機能|無料化|追加|刷新|対応|アップデート|更新|アプデ|ベータ"
    r"|\d+\.\d+(?:\.\d+)?\s*\||無料コンテンツ"
)


def headline_text(title: str) -> str:
    return unicodedata.normalize("NFKC", title).casefold().strip()


def has_tool_noun(headline: str) -> bool:
    """An explicit tool noun is stronger evidence than an engine version."""
    return bool(_TOOL.search(headline))


def explicit_tech_angle(headline: str) -> str | None:
    """Use only strong signals here. This also affects the broad lane."""
    if _PAPER.search(headline):
        return RESEARCH
    if _BREAKDOWN.search(headline) or (_GUIDE.search(headline) and _GUIDE_SUBJECT.search(headline)):
        return TUTORIALS
    if has_tool_noun(headline) or _VERSIONED_PRODUCT.search(headline):
        return TOOLS
    return None


def tech_story_type(title: str, summary: str = "") -> str | None:
    """Refine an already technical story, independently of its software tags."""
    headline = headline_text(title)
    angle = explicit_tech_angle(headline)
    if angle in (RESEARCH, TUTORIALS):
        return angle
    if _INSTRUCTION.search(headline):
        return TUTORIALS
    if angle == TOOLS or _UPDATE.search(headline):
        return TOOLS
    excerpt = headline_text(summary)
    if _PAPER.search(excerpt):
        return RESEARCH
    if _BREAKDOWN.search(excerpt) or _INSTRUCTION.search(excerpt):
        return TUTORIALS
    if (has_tool_noun(excerpt) or re.search(r"\d+\.\d+", headline)) and _UPDATE.search(excerpt):
        return TOOLS
    return None
