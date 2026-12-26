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

## Public reader audit, 26 December 2026

The 14:38 UTC public snapshot contained 1,500 English and Japanese stories.
An assistant reviewed headlines with the published labels hidden, consulting
short excerpts for unclear cases and omitting grouped excerpts. The primary
subject sets the lane. For example, a game demo belongs in Industry, a
rendering tutorial in Tech, and a studio acquisition in Business.
Eighteen stories were too ambiguous to score.

The replay applied revision 5 to the same stories, reusing the model decisions
available in that snapshot with inference disabled. The reader's own filters
counted the results. The reference labels are editorial judgments from one
reviewer. Some articles with mixed angles could reasonably fit another lane.

| Measure | Published revision 4 | Revision 5 replay |
| --- | ---: | ---: |
| Lane agreement | 1,298 / 1,482 | 1,414 / 1,482 |
| Tech precision | 322 / 377 | 371 / 389 |
| Tech recall | 322 / 395 | 371 / 395 |
| Industry precision | 917 / 1,013 | 958 / 999 |
| Industry recall | 917 / 981 | 958 / 981 |
| Business recall | 59 / 106 | 85 / 106 |
| Tech cards outside all three sections, including ambiguous cards | 134 / 378 | 12 / 391 |

The first rule changes were developed on the newest 1,000 stories. On the
500 older stories, agreement went from 425 to 442 of 495 clear cases before
any follow-up fixes. The full replay above includes fixes informed by those
errors.

Two earlier sets of public-source stories provided checks of the local rules
without Qwen. After excluding overlapping headlines and test examples, the
August 10 export had 120 stories and the December 1 cache had 154. Four in
each set were ambiguous. The first pass on each set was scored before using
its errors to refine the rules.

| Rules only | Revision 4 | First pass | After fixes |
| --- | ---: | ---: | ---: |
| August 10 | 90 / 116 | 97 / 116 | 112 / 116 |
| December 1 | 109 / 150 | 115 / 150 | 123 / 150 |

The remaining misses include conference coverage, company news and production
stories. A story can be eligible for model review and still go unreviewed
because of age or limited capacity. Measure future accuracy on a fresh,
separately labeled release. The final scores include tuning on these stories.
Keep public excerpts and raw model responses out of Git.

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

## Optional automatic categories in the publisher

Once enabled, the GitHub build on `main` can classify up to 24 recently published stories per run. Qwen gets only public titles and short RSS excerpts; it does not receive private sources, saved items, article URL fields, or full articles. A public headline or excerpt can still contain a URL as text. For a clustered story the excerpt is omitted, because it may belong to another source. The model can abstain. An accepted category must be on the allowlist and accompanied by a quote present in the input. Exact citation is not proof of correct classification; this rollout changes labeling only, not what stories appear.

The published copy includes a `story_type` field for accepted labels, and maps it onto the existing three lane filters: Tools & Updates, Tutorials & Breakdowns, and Research & Techniques → Tech & Development; Game & Animation News → Industry; Business & Careers → Business. No software tags, article IDs, publisher links, ordering or duplicate clusters are changed. The bookmark lookup files remain byte-for-byte identical to the baseline, so saved-only archive cards may retain their original category. The existing publisher cache retains the deterministic baseline for rollback. Invalid decisions leave the baseline label in place. If the optional AI step cannot produce a valid copy, the normal release is uploaded instead.

### Activation and rollback

1. After the workflow change is reviewed and merged, create a [Workers AI account API token](https://developers.cloudflare.com/workers-ai/get-started/rest-api/) for the intended Cloudflare account. The local `cg-signal-ai` OAuth profile is not available to GitHub's runner. Do not copy that profile or reuse the Worker deploy credential.
2. In **GitHub → Settings → Secrets and variables → Actions**, save the scoped token as the `CG_SIGNAL_WORKERS_AI_TOKEN` repository secret. Set the `CG_SIGNAL_WORKERS_AI_ACCOUNT_ID` repository variable to the account ID, and set `CG_SIGNAL_AI_CATEGORIES` to `1` to opt in. The token is available only to the optional build step; neither the cache nor Pages receives it. Never commit or paste the token in chat. The shipped step runs only on `main`; repository secrets can still be referenced by someone who can modify trusted workflows. Keep repository write access restricted.
3. Run the existing **Refresh mobile signal** workflow on `main`. Leave `discard_history` off. Compare the publisher's validated story count with the number of articles whose `story_type_source` is `"model"` in the public JSON. Local rules also set `story_type`. Cached labels count as model decisions, so check the reservation log and Workers AI usage to identify new requests. The private Cloudflare reader uses the same release automatically. The project estimate cannot track the account's total usage.
4. To turn off AI categories, unset `CG_SIGNAL_AI_CATEGORIES` or set it to `0`, then rerun the publisher. The deterministic baseline was saved before enrichment, so the next release will not retain AI lane overrides. This does not alter bookmarks or disable collection.

## Optional automatic duplicate grouping

Set `CG_SIGNAL_AI_DUPLICATES` to `1` to enable grouping separately. The current feature is deliberately narrow: it collapses identical recent same-publisher reposts, and asks Qwen about at most six cross-publisher singleton pairs per run. A Qwen candidate must share an exact product phrase immediately preceding an explicit software version in both headlines. Preview versions, roundups, tutorials, existing groups and uncertain responses are excluded. A language pair that lacks these anchors stays separate. Each article can join only one pair; there is no transitive clustering.

The public release still contains the original rows in the same order with all IDs and lookup files intact. Updated readers omit the secondary from **Latest** and show its link under **Related coverage** on the lead. Readers keep previously pinned or saved articles addressable, and search can still find secondary coverage when the lead does not match. Unmodified readers and the briefing still see all of the original records. The grouping pass does not split pairs already merged by the deterministic collector. Set `CG_SIGNAL_AI_DUPLICATES` to `0` and rerun the publisher to remove the optional groups. Categorization and duplicate grouping use the same already-configured Workers AI credentials; no new permissions are needed.
