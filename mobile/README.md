# CG Signal Mobile

This directory contains the public-safe static mobile companion.

- `site/` is the responsive installable web app.
- `build_mobile.py` gathers the normal feeds and writes a sanitized deployment
  to `dist/`.
- `dist/` is generated and must not be committed.

Only allowlisted RSS-derived fields enter `feed.json`. The builder uses an
isolated temporary cache, so desktop history, saved state, preferences,
and locally configured custom sources cannot be included accidentally.
The workflow keeps public publisher validators, per-source RSS snapshots, and
validated thumbnail bytes under `.mobile-cache/http`. This allows conditional
HTTP requests between runs without placing desktop state in the deployment
artifact.

The workflow keeps request state and a sanitized history snapshot in the
private, repository-scoped Actions cache (`.mobile-cache/http` and
`.mobile-cache/history/feed.json`). A cache miss builds from the current
snapshot only; no public Pages feed is downloaded for recovery. The merge
retains up to 1,500 allowlisted articles from the last 100 days, removes
duplicate URLs, and drops anything outside the public field allowlist again.
The publication policy is reapplied to fresh feeds, source snapshots, and
carried history so future/calendar entries cannot return through a cache.
Source metadata exposes only the last successful check and stale-cache status,
not request validators or error details.
Use the manual `discard_history` input to remove the carried history snapshot
and its thumbnail index/assets before a build while retaining HTTP validators
and feed validators.

The GitHub Pages workflow runs regression tests for code changes; scheduled
refreshes build the already-tested default branch. If no valid articles can be
gathered, the build fails and the previous working Pages deployment remains
available. Thumbnail enrichment is optional: a timeout or failure publishes
current articles with available verified images instead of freezing the feed.

The workflow targets a 30-minute refresh interval, not a timing guarantee. The
app revalidates the public feed every five minutes while visible, offers a
manual check, and warns once the published snapshot is over 90 minutes old.
Neither a phone refresh nor the manual button forces an RSS publisher update.
The service worker marks offline feed responses explicitly; existing pins and
source preferences survive shell/cache updates.

The shell uses compact cards by default while honoring an existing comfortable
layout preference. `site/feed-list.mjs` owns keyed cards, 40-story rendering
batches, and viewport anchors; the app owns filtering and staged feed updates.
Scroll near the end to load another batch, or use the accessible Show more
button. New arrivals are cached immediately but enter the visible list only
when the reader accepts the new-stories button. That button reflects the active
filters; publication status still describes the latest downloaded snapshot.
Tab-scoped session storage retains the view, filters, search, and reading
anchor across reloads. The public reader remembers the section selected in
Latest and the publication window between tabs. Tech filters use existing
story labels and fall back to topic tags. Articles without a match remain in All tech.

At 1,000 CSS pixels and above the public reader places navigation and daily
highlights beside the feed. On smaller screens navigation stays at the bottom.
Switch the interface with **日本語 / English**, or open `?lang=ja` or
`?lang=en`. The preference is local. Publisher text stays in its original
language. The shared `static/daily-brief.mjs` presents up to three linked
details from the loaded feed for the last 24 hours, today or yesterday in
Japan time. An offline copy works too.

When the existing category enrichment is enabled, `mobile/ai_brief.py` can
borrow one unused classification request after labels are assigned. It uses
the same daily estimate and limits attempts to once per eight hours via the
publisher's Actions cache. A cache miss can reset the estimate. No new model
credentials or reader-side requests are needed. The prompt gets only the
public title, excerpt and lane under temporary IDs. Each excerpt uses up
to 240 contiguous characters, favoring measurements and production constraints.
The same request can produce a comparison of two stories and individual notes.
A comparison requires a separate supporting quote from each story. The
publisher rechecks the text on each release. The reader rechecks both sources
against the selected period and source preferences. A match establishes
provenance but cannot prove the interpretation. Without AI the reader can
still compare named tools that share a workflow and select intact passages.

The overview considers all eligible stories in the window, including
headline-only items. If a supported comparison is unavailable, it can
instead group production coverage with two distinct angles. Industry
groups require three or more articles across at least two angles. Only
one group per lane is shown. Expand a group to check every original. The
counts refer to articles, so several reports may describe one event.
Grouping happens in the browser and needs no extra model calls.
No general trend is inferred from a software tag count.
The release copy alone carries these tips. Baseline history, the separate
`briefing.json` artifact and bookmark lookup records remain unchanged.

Public pins retain the `cg-signal-mobile:pinned` and
`cg-signal-mobile:pin-links` storage keys across releases. The service worker
rotates app caches independently. At 1,500 pins the reader declines new pins
without removing the oldest. Links to stories that left the feed appear only
in Pinned, even if the feed cache is missing.

**Pinned → Back up pins** downloads a JSON file containing IDs and available
link records, excluding images and excerpts. **Restore pins** validates it and
adds missing pins. The old ID-only JSON also works, but it needs matching
articles to recover their links. Plain-text export remains available for
reading. Back up before clearing site data or changing devices, browser
profiles or sites. Public pins never sync automatically.
