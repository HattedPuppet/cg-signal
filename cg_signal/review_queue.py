"""Build a local, advisory review queue from an already-public CG Signal release."""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import html
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

from .dedupe import ascii_signature
from .qwen_shadow import CATEGORY_LABELS, PAIR_LABELS, article, read_json, request_batches, response_decisions

MAX_FEED_BYTES = 16_000_000
LOOKBACK_STORIES = 360
PAIR_LIMIT = 24
CATEGORY_LIMIT = 16
PAIR_REVIEW = {"same", "different", "uncertain"}
STOP = {"release", "released", "launch", "2026", "2027", "version", "update", "available", "game", "studio",
        "first", "official", "trailer", "shows", "using", "made", "making", "create", "creating"}


def wire(value) -> bytes:
    return json.dumps(value, ensure_ascii=True, separators=(",", ":"), sort_keys=True).encode("ascii")


def fingerprint(value) -> str:
    return hashlib.sha256(wire(value)).hexdigest()


def public_url(value) -> str:
    if (not isinstance(value, str) or len(value) > 2048 or not value.startswith(("https://", "http://")) or
            re.search(r"[\s\x00-\x1f\x7f\\]", value)):
        return ""
    try:
        parsed = urlsplit(value)
        if not parsed.hostname or parsed.username is not None or parsed.password is not None:
            return ""
        if parsed.port is not None and not 1 <= parsed.port <= 65535:
            return ""
    except ValueError:
        return ""
    return value


def safe_date(value) -> str:
    if not isinstance(value, str) or len(value) > 64:
        return ""
    try:
        date = datetime.fromisoformat(value)
        return date.astimezone(timezone.utc).isoformat() if date.tzinfo else ""
    except (ValueError, OverflowError):
        return ""


def public_story(value, *, clustered: bool = False) -> dict | None:
    if not isinstance(value, dict):
        return None
    url, title = public_url(value.get("url")), value.get("title")
    if not url or not isinstance(title, str) or not title.strip() or "\x00" in title:
        return None
    excerpt = value.get("summary", "")
    if (clustered or not isinstance(excerpt, str) or "\x00" in excerpt or excerpt.endswith((".jpg", ".png"))
            or excerpt.strip() in {"3D人-3dnchu-", ""}):
        excerpt = ""
    record = {"title": title.strip()[:500], "excerpt": excerpt[:230], "url": url}
    date = safe_date(value.get("published_at"))
    if date:
        record["published_at"] = date
    return record


def build_queue(feed: dict) -> dict:
    if not isinstance(feed, dict) or not isinstance(feed.get("articles"), list):
        raise ValueError("Expected the public CG Signal feed")
    generated = safe_date(feed.get("generated_at"))
    if not generated:
        raise ValueError("Missing public feed generation timestamp")
    sample, present, grouped = [], set(), []
    for raw in feed["articles"][:LOOKBACK_STORIES]:
        if not isinstance(raw, dict):
            continue
        related = raw.get("related")
        related = related if isinstance(related, list) else []
        lead = public_story(raw, clustered=bool(related))
        if not lead or lead["url"] in present:
            continue
        present.add(lead["url"])
        source = raw.get("source_id")
        sample.append((lead, source if isinstance(source, str) else ""))
        for entry in related[:3]:
            other = public_story(entry, clustered=True)
            if other and lead["url"] != other["url"]:
                grouped.append((lead, other))
    # High overlap on uncommon English/product tokens finds plausible English/Japanese candidates.
    signatures = [ascii_signature(story["title"]) - STOP for story, _ in sample]
    frequency = Counter(token for signature in signatures for token in signature)
    similar = []
    for i, (left, left_source) in enumerate(sample):
        for j in range(i + 1, len(sample)):
            right, right_source = sample[j]
            if "published_at" not in left or "published_at" not in right:
                continue
            elapsed = abs((datetime.fromisoformat(left["published_at"]) - datetime.fromisoformat(right["published_at"])).total_seconds())
            if elapsed > 5 * 86400:
                continue
            shared = signatures[i] & signatures[j]
            score = sum(1 / frequency[token] for token in sorted(shared) if frequency[token] <= 12)
            rare_entity = (left_source and right_source and left_source != right_source and
                           any(len(token) >= 7 and frequency[token] <= 3 for token in shared))
            if (len(shared) >= 2 and score >= .35) or rare_entity:
                similar.append((score, i, j))
    pairs, keys = [], set()
    def append_pair(left, right, origin):
        key = tuple(sorted((left["url"], right["url"])))
        if key not in keys and len(pairs) < PAIR_LIMIT:
            keys.add(key)
            pairs.append({"id": f"p{len(pairs)+1:03d}", "left": left, "right": right, "origin": origin})
    for left, right in grouped[:PAIR_LIMIT // 2]:
        append_pair(left, right, "Already grouped")
    for _, i, j in sorted(similar, key=lambda row: (-row[0], row[1], row[2])):
        append_pair(sample[i][0], sample[j][0], "Separate cards; shared headline terms")
    # Sample broadly across sources rather than asking the model about only the busiest publisher.
    categories, by_source = [], Counter()
    for item, source in sample:
        if by_source[source] < 2 and len(categories) < CATEGORY_LIMIT:
            categories.append({"id": f"a{len(categories)+1:03d}", "article": item})
            by_source[source] += 1
    if not categories:
        raise ValueError("No usable public stories in the sample")
    return {"version": 1, "published_at": generated, "pairs": pairs, "categories": categories}


def batches(queue: dict):
    model_input = {}
    for kind, fields in (("pairs", ("left", "right")), ("categories", ("article",))):
        model_input[kind] = [
            {"id": row["id"], **{field: article({k: v for k, v in row[field].items() if k != "url"}) for field in fields}}
            for row in queue[kind]
        ]
    return request_batches(model_input)


def suggestions(queue: dict, directory: Path) -> tuple[dict, list[str]]:
    known, unavailable = {}, []
    for stem, cases, kind, _ in batches(queue):
        path = directory / f"{stem}.response.json"
        try:
            known.update(response_decisions(read_json(path), cases, kind))
        except (OSError, ValueError, RecursionError):
            unavailable.append(stem)
    return known, unavailable


def load_reviews(queue: dict, path: Path | None) -> dict:
    if path is None:
        return {}
    value = read_json(path)
    if (not isinstance(value, dict) or set(value) != {"version", "queue", "decisions"} or
            value["version"] != 1 or value["queue"] != fingerprint(queue) or not isinstance(value["decisions"], dict)):
        raise ValueError("Reviews do not match this queue")
    allowed = {row["id"]: PAIR_REVIEW for row in queue["pairs"]}
    allowed.update({row["id"]: CATEGORY_LABELS for row in queue["categories"]})
    for item_id, selection in value["decisions"].items():
        if item_id not in allowed or not isinstance(selection, str) or selection not in allowed[item_id]:
            raise ValueError("Invalid human decision in review file")
    return value["decisions"]


def render(queue: dict, ai: dict, missing: list[str], reviews: dict) -> str:
    esc = html.escape
    def cover(story):
        url = public_url(story["url"])
        title = esc(story["title"])
        heading = f'<a href="{esc(url)}" target="_blank" rel="noopener noreferrer">{title}</a>' if url else title
        return f'<div><h3>{heading}</h3><p>{esc(story["excerpt"])}</p></div>'
    def controls(row, choices):
        key = row["id"]
        current = reviews.get(key, "")
        options = ''.join(f'<option value="{esc(value)}"{" selected" if value == current else ""}>{esc(value)}</option>' for value in choices)
        return (f'<p><strong>Qwen:</strong> {esc(ai.get(key, "Unavailable"))}</p>'
                f'<label>Your decision <select data-id="{esc(key)}"><option value="">Not reviewed</option>{options}</select></label>')
    content = []
    pair_choices = ("same", "different", "uncertain")
    category_choices = sorted(CATEGORY_LABELS - {"Needs review"}) + ["Needs review"]
    def disagreement(row):
        expected = "same" if row["origin"] == "Already grouped" else "different"
        return ai.get(row["id"]) in ({"same", "different", "uncertain"} - {expected})
    for kind, heading, choices in (("pairs", "Duplicate candidates", pair_choices), ("categories", "Category candidates", category_choices)):
        content.append(f'<h2>{heading} ({len(queue[kind])})</h2>')
        rows = sorted(queue[kind], key=lambda row: (row["id"] in reviews, kind == "pairs" and not disagreement(row)))
        for row in rows:
            stories = cover(row["left"]) + cover(row["right"]) if kind == "pairs" else cover(row["article"])
            hint = (f'<p>{"<strong>Review first:</strong> " if disagreement(row) else ""}{esc(row["origin"])}</p>'
                    if kind == "pairs" else "")
            content.append(f'<article><small>{esc(row["id"])}</small>{hint}<div class="stories">{stories}</div>{controls(row, choices)}</article>')
    return f'''<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>CG Signal | Local review queue</title>
<style>body{{font:16px/1.5 system-ui;max-width:65rem;margin:2rem auto;padding:0 1rem;color-scheme:light dark}}article{{border:1px solid #888;border-radius:.5rem;padding:1rem;margin:1rem 0}}h3{{margin:.3rem 0}}.stories{{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr));gap:1rem}}p{{margin:.4rem 0}}button,select{{font:inherit}}button{{margin:1rem 0}}[role=status]{{min-height:1.5em}}</style>
<body data-queue="{fingerprint(queue)}"><main><h1>CG Signal: local review queue</h1>
<p>Public snapshot: {esc(queue['published_at'])}. Suggestions and decisions do not change the live feed.</p>
<p>{len(missing)} Qwen response batches missing or invalid. You can still review manually.</p>
<p>Download your decisions before closing this page. Browser storage is not used.</p>
<button type="button" id="export">Download decisions</button><p id="status" role="status"></p>
{''.join(content)}</main>
<script>
document.querySelector('#export').addEventListener('click', () => {{
  const decisions = Object.fromEntries([...document.querySelectorAll('select[data-id]')]
    .filter(item => item.value).map(item => [item.dataset.id, item.value]));
  const body = JSON.stringify({{version: 1, queue: document.body.dataset.queue, decisions}}, null, 2);
  const url = URL.createObjectURL(new Blob([body], {{type: 'application/json'}}));
  const link = document.createElement('a'); link.href = url; link.download = 'cg-signal-review-decisions.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  document.querySelector('#status').textContent = `Exported ${{Object.keys(decisions).length}} decisions.`;
}});
</script></body></html>'''


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    prepare = sub.add_parser("prepare")
    prepare.add_argument("public_feed", type=Path)
    prepare.add_argument("directory", type=Path)
    report = sub.add_parser("render")
    report.add_argument("directory", type=Path)
    report.add_argument("--reviews", type=Path)
    args = parser.parse_args()
    try:
        if args.action == "prepare":
            with args.public_feed.open("rb") as source:
                raw = source.read(MAX_FEED_BYTES + 1)
            if len(raw) > MAX_FEED_BYTES:
                raise ValueError("Public release is too large")
            queue = build_queue(json.loads(raw.decode("utf-8-sig")))
            args.directory.mkdir(parents=True, exist_ok=False)
            (args.directory / "queue.json").write_bytes(wire(queue))
            for stem, _, _, body in batches(queue):
                (args.directory / f"{stem}.request.json").write_bytes(body)
        else:
            queue = read_json(args.directory / "queue.json")
        ai, missing = suggestions(queue, args.directory)
        reviews = load_reviews(queue, getattr(args, "reviews", None))
        path = args.directory / "review.html"
        path.write_text(render(queue, ai, missing, reviews), encoding="utf-8")
        print(f"{len(queue['pairs'])} pairs, {len(queue['categories'])} categories, {len(ai)} suggestions: {path}")
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
