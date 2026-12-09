# Feed quality shadow pilot

This evaluation is not called by the publisher, desktop app or Cloudflare reader. It doesn't merge stories, change category filters, use private sources, or modify a deployment.

From the repository root:

```sh
python -m cg_signal.signal_pilot
python -m unittest discover -s tests -p 'test_signal*.py'
```

The report compares the current deduper and an experimental conflicting-episode guard on the existing labeled headline pairs. The fixture uses a fixed common date and no cross-reference links, so it tests headline matching, not complete collector coverage. The draft category decision rules use title evidence and can return **Needs review**. Their small, synthetic English/Japanese rubric examples check basic behavior, not accuracy on a held-out feed. Tool and subject tags aren't changed.

## Optional Cloudflare AI comparison

With the official `cf` CLI (or the pinned CLI in the Cloudflare lab) and an existing account/profile authorized to run Workers AI, use a local temporary directory. In Bash, from the repository root:

```sh
scratch=$(mktemp -d)
python -m cg_signal.signal_pilot --embedding-request > "$scratch/request.json"
cf ai run @cf/baai/bge-m3 --body "$(cat "$scratch/request.json")" > "$scratch/response.json"
python -m cg_signal.signal_pilot --embeddings "$scratch/response.json" --threshold 0.80
```

The request contains only the existing committed public headline fixture, in a fixed order. Use the response from that exact request; regenerate it after changing the corpus. Do not commit embedding responses or send desktop history, custom feeds or full article bodies. See [model schema and pricing](https://developers.cloudflare.com/workers-ai/models/bge-m3/).

An embedding suggestion is a **candidate for human review**, not a confirmed duplicate. The report counts correct suggestions and false suggestions separately, without overriding any existing match. Before considering live changes, label a separate unseen sample (including similar titles about different versions, events and tutorials), measure precision and missed matches, and review source attribution and bookmark continuity. Compare categories with human labels on that sample before relabeling the feed.

## Qwen pair and category review

This is a second, manual shadow evaluation. Write labels before inference. Include true duplicates, shared-subject stories that must stay separate, and pairs with genuinely insufficient evidence. Include ordinary categories and headlines for which **Needs review** is correct. Use only public RSS titles and short excerpts. If a clustered article's displayed excerpt may have come from another cluster member, omit it rather than misattribute it.

Use a labeled JSON corpus such as:

```json
{
  "pairs": [{"id":"pair-01","gold":"same","left":{"title":"Example Studio releases Model Kit 4.5"},"right":{"title":"Example StudioがModel Kit 4.5を公開"}}],
  "categories": [{"id":"category-01","gold":"Tools & Updates","article":{"title":"Example Studio releases Model Kit 4.5"}}]
}
```

Optional article fields: `excerpt` (up to 280 characters) and `published_at` (ISO 8601 with a time zone). Pair labels: `same`, `different`, `uncertain`. Category labels: `Tools & Updates`, `Tutorials & Breakdowns`, `Research & Techniques`, `Game & Animation News`, `Business & Careers`, `Needs review`. IDs should be neutral, not encode the expected answer. From the repository root, using Bash and a CLI profile with Workers AI permission:

```sh
scratch=$(mktemp -d)
python -m cg_signal.qwen_shadow prepare labels.json "$scratch/run"
for request in "$scratch"/run/*.request.json; do
  cf ai run @cf/qwen/qwen3.8-27b --profile cg-signal-ai --body "$(cat "$request")" \
    > "${request%.request.json}.response.json" || exit 1
done
python -m cg_signal.qwen_shadow score labels.json "$scratch/run"
```

The pinned project CLI also supports `--body "@$request"` if a large request is too long for an inline Windows argument. Only title/excerpt/date and the ID reach the model; labels remain local. The scorer rejects missing, truncated, wrong-model or invalid decisions and separately counts known false matches and proposed merges of an uncertain pair. Request filenames include a payload fingerprint to avoid accidentally scoring responses for a different batch. Keep raw responses and publisher excerpts out of Git.

### Holdout result (December 9 public release)

On a second hand-labeled sample, the headline rules matched 3/8 same-event pairs and wrongly matched 3/12 known different-event pairs. Qwen got all 20 determinate pairs right, but called one of the two ambiguous pairs a match and the other different; **it did not abstain on either**. The category rubric agreed with 8/30 human labels; Qwen agreed with 25/30 and assigned a category to all four roundup/ambiguous items labeled **Needs review**. The seven Qwen requests used about 526 neurons. This sample is small and includes repeated game franchises, so it cannot establish general precision or recall. Keep all Qwen decisions advisory; don't auto-merge or replace the live filters from this evidence.

## Local review queue for a public release

The unlabeled review queue does not ask for ground truth before creating candidates. It samples up to 360 recent public cards, audits a subset of already-grouped stories, looks for separate cards sharing uncommon headline terms within five days, and samples up to 16 cards across sources for category review. Candidate discovery is deliberately limited: it will miss some matches, particularly across languages without shared names or terms. If a card is already clustered, its combined excerpt is omitted from model input. The queue is not sent to the hosted readers, GitHub workflow, or database.

Prepare a local queue from the published Pages file (Bash; use a new directory per release):

```sh
scratch=$(mktemp -d)
curl --fail --silent --show-error https://hattedpuppet.github.io/cg-signal/feed.json -o "$scratch/feed.json"
python -m cg_signal.review_queue prepare "$scratch/feed.json" "$scratch/queue"
```

You can already open `review.html` and make decisions manually. To overlay Qwen suggestions, run the emitted requests (the pinned project CLI accepts `@file`; see the inline alternative above):

```sh
for request in "$scratch"/queue/*.request.json; do
  cf ai run @cf/qwen/qwen3.8-27b --profile cg-signal-ai --body "@$request" \
    > "${request%.request.json}.response.json" || exit 1
done
python -m cg_signal.review_queue render "$scratch/queue"
```

Open `review.html` locally. Duplicate pairs where the model disagrees with today's grouping or reports uncertainty are listed first. Its suggestions do not preselect your answers. **Download decisions** saves a file you can reopen with `python -m cg_signal.review_queue render "$scratch/queue" --reviews path/to/cg-signal-review-decisions.json`. The download matches only the original queue. There is no automatic submission or browser storage. Keep input files, Qwen responses, and review exports out of Git.
