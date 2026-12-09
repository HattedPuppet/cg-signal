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
