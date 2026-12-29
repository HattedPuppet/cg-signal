from __future__ import annotations

from datetime import datetime
from difflib import SequenceMatcher
import html
import re
from typing import Any

from .classification import (
    ASCII_STOPWORDS,
    EVENT_TERM_GROUPS,
    apply_article_classification,
    classify_lane,
    classify_topic,
    classify_software,
    classify_topics,
    score_relevance,
)

def normalized_title(value: str) -> str:
    value = html.unescape(value).lower()
    value = re.sub(r"https?://\S+", " ", value)
    value = re.sub(r"[^\w\u3040-\u30ff\u3400-\u9fff]+", " ", value, flags=re.UNICODE)
    return re.sub(r"\s+", " ", value).strip()


def word_tokens(value: str) -> set[str]:
    tokens = set(re.findall(r"[a-z0-9][a-z0-9.+-]{2,}|[\u3040-\u30ff\u3400-\u9fff]{2,}", normalized_title(value)))
    return {token for token in tokens if token not in ASCII_STOPWORDS}


def ascii_signature(value: str) -> set[str]:
    tokens = set(re.findall(r"[a-z][a-z0-9.+-]{2,}|\d+(?:\.\d+)+", value.lower()))
    return {token.strip("-+.") for token in tokens if token.strip("-+.") not in ASCII_STOPWORDS}


def event_signatures(value: str) -> set[str]:
    normalized = value.lower()
    return {
        label
        for label, terms in EVENT_TERM_GROUPS
        if any(term in normalized for term in terms)
    }


class _StoryFeatures:
    """Comparison data lives for one clustering pass, never in the feed cache."""

    def __init__(self, article: dict[str, Any]):
        self.url = article["url"]
        self.date = datetime.fromisoformat(article["published_at"])
        self.refs = set(article.get("_refs", []))
        self.title = normalized_title(article["title"])
        self.words = word_tokens(self.title)
        self.ascii = ascii_signature(article["title"])
        self.events = event_signatures(article["title"])
        self.matcher = SequenceMatcher(None, "", self.title)


def same_story(left: dict[str, Any], right: dict[str, Any]) -> bool:
    if left["url"] == right["url"]:
        return True
    return _matches(_StoryFeatures(left), _StoryFeatures(right))


def _matches(left: _StoryFeatures, right: _StoryFeatures) -> bool:
    if left.url == right.url:
        return True
    if abs((left.date - right.date).total_seconds()) > 5 * 86400:
        return False
    if not left.refs.isdisjoint(right.refs) or left.title == right.title:
        return True

    if min(len(left.title), len(right.title)) >= 16:
        # Keep the representative on the right: SequenceMatcher is directional
        # and reuses its index for seq2. Both quick ratios are upper bounds.
        matcher = right.matcher
        matcher.set_seq1(left.title)
        if matcher.real_quick_ratio() >= 0.84 and matcher.quick_ratio() >= 0.84 and matcher.ratio() >= 0.84:
            return True

    shared = left.words & right.words
    if len(shared) >= 4 and len(shared) / len(left.words | right.words) >= 0.68:
        return True

    # Japanese/English coverage often shares product names and version numbers.
    ascii_shared = left.ascii & right.ascii
    if not ascii_shared:
        return False
    version_match = any(any(character.isdigit() for character in token) for token in ascii_shared)
    distinctive = sum(len(token) >= 6 for token in ascii_shared)
    event_shared = left.events & right.events
    event_noise = {
        "announcement", "announces", "creator", "developer", "official", "industry",
        "latest", "major", "release", "released", "update", "version",
    }
    event_entities = {token for token in ascii_shared if len(token) >= 4 and token not in event_noise}
    if event_shared and (len(event_entities) >= 2 or version_match):
        return True
    # Three shared tokens keeps common product/version pairs from collapsing an
    # unrelated tutorial published near a release announcement.
    return len(ascii_shared) >= 3 and (version_match or distinctive >= 2)


def public_article(article: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in article.items() if not key.startswith("_") and key != "timestamp"}


def cluster_articles(articles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    clusters: list[dict[str, Any]] = []
    for article in sorted(articles, key=lambda item: item["timestamp"], reverse=True):
        features = _StoryFeatures(article)
        match: dict[str, Any] | None = None
        for cluster in clusters:
            if abs(article["timestamp"] - cluster["_primary"]["timestamp"]) > 5 * 86400:
                continue
            if _matches(features, cluster["_features"]):
                match = cluster
                break

        if match is None:
            clusters.append({"_primary": article, "_features": features, "_members": [article]})
            continue

        match["_members"].append(article)
        primary = match["_primary"]
        if not primary.get("image") and article.get("image"):
            primary["image"] = article["image"]
        if len(article.get("summary", "")) > len(primary.get("summary", "")):
            primary["summary"] = article["summary"]

    output: list[dict[str, Any]] = []
    for cluster in clusters:
        members = cluster["_members"]
        primary = dict(cluster["_primary"])
        unique_sources: dict[str, dict[str, Any]] = {}
        for member in members:
            unique_sources[member["source_id"]] = member
        related = [
            {
                "title": member["title"],
                "url": member["url"],
                "source": member["source"],
                "source_id": member["source_id"],
                "accent": member["accent"],
                "published_at": member["published_at"],
            }
            for member in members
            if member["id"] != primary["id"]
        ]
        public = public_article(primary)
        public["related"] = related
        public["source_count"] = len(unique_sources)
        public["cluster_size"] = len(members)
        public["sources"] = [
            {
                "id": member["source_id"],
                "name": member["source"],
                "accent": member["accent"],
            }
            for member in unique_sources.values()
        ]
        output.append(apply_article_classification(public))
    return output
