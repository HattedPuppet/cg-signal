"""Evaluate feed-quality candidates; never read or write the live catalog."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import re
import unicodedata

from .dedupe import same_story

FIXTURES = Path(__file__).resolve().parents[1] / "tests" / "fixtures"
MODEL = "@cf/baai/bge-m3"
VECTOR_SIZE = 1024
MAX_VECTOR_FILE = 2_000_000

BUSINESS = "Business & Careers"
RESEARCH = "Research & Techniques"
TUTORIALS = "Tutorials & Breakdowns"
TOOLS = "Tools & Updates"
NEWS = "Game & Animation News"
UNKNOWN = "Needs review"


def matches(text: str, pattern: str) -> bool:
    return bool(re.search(pattern, text))


def category(title: str) -> str:
    """Title-only pilot: classify the action, not the software mentioned."""
    text = unicodedata.normalize("NFKC", title).casefold()
    if matches(text, r"\b(layoffs?|acquisition|acquires?|acquired|earnings|hiring|job openings?|studio closure)\b|買収|人員削減|決算|スタッフ募集|求人"):
        return BUSINESS
    if matches(text, r"\b(research|paper|benchmark|novel method)\b|研究|論文|比較実験|新手法"):
        return RESEARCH
    if matches(text, r"\b(how to|tutorial|breakdown|making of|postmortem|behind the scenes)\b|作り方|チュートリアル|メイキング|制作事例|制作工程"):
        return TUTORIALS
    tools = matches(text, r"\b(plugin|plug-in|asset pack|sdk|blender|unreal engine|houdini|unity|maya|substance)\b|エンジン|プラグイン|素材集")
    update = matches(text, r"\b(releas(?:e|es|ed)|updates?|launch(?:es|ed)?|available|ships?|beta|adds?)\b|公開|配布|追加|リリース|アップデート")
    entertainment = matches(text, r"\b(game|film|animated series|animation festival|early access|gameplay trailer|theatrical trailer)\b|新作ゲーム|アニメ映画|早期アクセス|ゲームプレイ映像|劇場公開")
    # Game trailers and early access are strong news signals even if the headline mentions an engine.
    direct_news = matches(text, r"\b(early access|gameplay trailer|theatrical trailer)\b|早期アクセス|ゲームプレイ映像|劇場公開")
    if tools and update and not direct_news:
        return TOOLS
    if entertainment and (direct_news or update or matches(text, r"\b(announces?|announced|premiere|festival)\b|発表|開催|先行上映")):
        return NEWS
    return UNKNOWN


def candidate_titles(corpus: dict) -> list[str]:
    return list(dict.fromkeys(pair[side]["title"] for pair in corpus["dedupe_pairs"] for side in ("left", "right")))


def embedding_request(corpus: dict) -> dict:
    return {"text": candidate_titles(corpus)}


def embedding_vectors(corpus: dict, response: dict) -> dict[str, tuple[float, ...]]:
    if response.get("success") is False:
        raise ValueError("Workers AI did not return embeddings")
    result = response.get("result", response)
    titles = candidate_titles(corpus)
    data = result.get("data") if isinstance(result, dict) else None
    if not isinstance(data, list) or len(data) != len(titles):
        raise ValueError("Embedding count does not match the request")
    normalized = {}
    for title, row in zip(titles, data, strict=True):
        if (not isinstance(row, list) or len(row) != VECTOR_SIZE or
                any(type(value) not in (int, float) or not (-1e6 <= value <= 1e6) for value in row)):
            raise ValueError("Invalid bge-m3 embedding")
        norm = math.sqrt(sum(value * value for value in row))
        if not norm:
            raise ValueError("Cannot compare zero-length embeddings")
        normalized[title] = tuple(value / norm for value in row)
    return normalized


def episode_conflict(left: str, right: str) -> bool:
    """A different explicit episode number is evidence against a merge."""
    numbers = []
    for title in (left, right):
        text = unicodedata.normalize("NFKC", title).casefold()
        found = re.findall(r"\bepisode\s*#?\s*([0-9]{1,6})\b|第\s*([0-9]{1,6})\s*話", text)
        numbers.append({int(english or japanese) for english, japanese in found})
    return len(numbers[0]) == len(numbers[1]) == 1 and numbers[0] != numbers[1]


def dedupe_report(corpus: dict, vectors: dict | None = None, *, threshold: float = .80) -> dict:
    if not 0 <= threshold <= 1:
        raise ValueError("Threshold must be between zero and one")
    rows = []
    for index, pair in enumerate(corpus["dedupe_pairs"]):
        left, right = ({**pair[side], "url": f"https://{side}.fixture.invalid/{index}",
                        "published_at": "2026-08-11T12:00:00+00:00", "_refs": []} for side in ("left", "right"))
        existing_match = same_story(left, right)
        conflict = episode_conflict(left["title"], right["title"])
        row = {"id": pair["id"], "expected_same_story": pair["expected_same_story"], "existing_match": existing_match,
               "episode_conflict": conflict, "guarded_match": existing_match and not conflict}
        if vectors is not None:
            score = sum(a * b for a, b in zip(vectors[left["title"]], vectors[right["title"]], strict=True))
            row.update(similarity=round(score, 4), suggest_for_review=not existing_match and not conflict and score >= threshold)
        rows.append(row)
    positives = [row for row in rows if row["expected_same_story"]]
    negatives = [row for row in rows if not row["expected_same_story"]]
    counts = {
        "same_story_pairs": len(positives),
        "different_story_pairs": len(negatives),
        "existing_true_matches": sum(row["existing_match"] for row in positives),
        "existing_false_matches": sum(row["existing_match"] for row in negatives),
        "guarded_true_matches": sum(row["guarded_match"] for row in positives),
        "guarded_false_matches": sum(row["guarded_match"] for row in negatives),
    }
    if vectors is not None:
        counts.update(
            suggested_true_matches=sum(row["suggest_for_review"] for row in positives),
            suggested_false_matches=sum(row["suggest_for_review"] for row in negatives),
        )
    return {"model": MODEL if vectors is not None else None, "threshold": threshold if vectors is not None else None,
            "counts": counts, "pairs": rows}


def category_report(cases: list[dict]) -> dict:
    rows = [{"id": case["id"], "expected": case["category"], "candidate": category(case["title"])} for case in cases]
    return {"total": len(rows), "correct": sum(row["candidate"] == row["expected"] for row in rows),
            "needs_review": sum(row["candidate"] == UNKNOWN for row in rows), "cases": rows}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--embedding-request", action="store_true", help="print public fixture titles as a Workers AI request")
    source.add_argument("--embeddings", type=Path, help="score a bge-m3 response generated from this fixture request")
    parser.add_argument("--threshold", type=float, default=.80, help="candidate-only threshold, not a production merge rule")
    args = parser.parse_args()
    corpus = json.loads((FIXTURES / "signal_quality.json").read_text(encoding="utf-8"))
    if args.embedding_request:
        print(json.dumps(embedding_request(corpus), ensure_ascii=True))
        return
    try:
        vectors = None
        if args.embeddings:
            with args.embeddings.open("rb") as file:
                data = file.read(MAX_VECTOR_FILE + 1)
            if len(data) > MAX_VECTOR_FILE:
                raise ValueError("Embedding response is too large")
            response = json.loads(data)
            if not isinstance(response, dict):
                raise ValueError("Expected a Workers AI JSON object")
            vectors = embedding_vectors(corpus, response)
        cases = json.loads((FIXTURES / "signal_pilot_categories.json").read_text(encoding="utf-8"))
        report = {"mode": "shadow", "duplicates": dedupe_report(corpus, vectors, threshold=args.threshold),
                  "categories": category_report(cases)}
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(json.dumps(report, indent=2, ensure_ascii=True))


if __name__ == "__main__":
    main()
