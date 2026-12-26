# CG Signal Product Requirements Document

**Status:** Active local product  
**Last updated:** July 2026

## Product summary

CG Signal is a private, local dashboard for efficiently gathering high-value
CG, animation, and game-development information from many publishers without
opening each site individually. It reduces repeated coverage, separates
technical information from business reporting, and prioritizes stories around
the user's production tools and interests.

## Problem

Useful information is distributed across English and Japanese publications,
official product blogs, research sources, and developer interviews. Reviewing
each site individually is slow, prolific sources can overwhelm quieter ones,
and multiple publications often report the same underlying announcement.

The product must answer three questions quickly:

1. What deserves attention today?
2. Why is it relevant to the user's work?
3. What is worth saving for later?

## Product vision

Create a calm, trustworthy research dashboard that makes a broad chronological
feed easy to narrow, while keeping the original publishers one click away.

## Primary user

A CG and game-development practitioner who currently uses:

- Unreal Engine
- Substance 3D Painter
- Blender

And is actively interested in:

- Substance 3D Designer
- Houdini
- Spine

## Goals

- Minimize time spent scanning low-value or repeated stories.
- Surface practical workflows, techniques, releases, research, and production
  breakdowns related to the user's tools.
- Keep industry and business reporting available without letting it dominate
  technical research.
- Preserve useful material through saving and durable history.
- Make accumulated learning searchable through structured queries.
- Keep personal data local by default, require no account inside CG Signal,
  and remain free of ongoing API or SaaS costs.
- Make ranking understandable rather than presenting a black-box feed.
- Provide an always-available mobile reading surface without requiring the
  Windows PC to remain powered on.

## Non-goals

- Replacing publishers' full articles or bypassing their websites.
- Building a general-purpose social-media reader.
- Ingesting paid APIs such as the X API.
- Requiring cloud hosting for the desktop application or transmitting pins
  to a hosted service before the reader opts into sync.
- Requiring an account inside the reader, advertising, or behavioral tracking.
- Automatically publishing, messaging, or sharing content externally.

## Product principles

1. **Signal before volume:** adding sources is useful only when relevance and
   deduplication remain effective.
2. **Original source first:** every story opens on the publisher's website.
3. **Transparent prioritization:** show why an item was selected.
4. **Quiet by default:** repeated coverage is grouped into the active reading
   flow.
5. **Local by default:** personal state and optional intelligence remain on the
   user's computer.
6. **Graceful degradation:** cached feeds keep the dashboard
   useful during temporary source or local-server failures.

## Current functional requirements

### Feed gathering

- Gather supported RSS and Atom sources at most every 15 minutes unless a
  manual refresh is requested.
- Continue serving the last successful cache when individual feeds fail.
- Use publisher `ETag` and `Last-Modified` validators where available and reuse
  the last per-source snapshot after a temporary failure.
- Publish parsed articles before retrieving missing standard preview images;
  thumbnail discovery must run as a non-critical background stage.
- Support English and Japanese titles, summaries, dates, and classifications.
- Treat publication dates as news metadata, not event start dates. Exclude
  calendar records and dates more than 10 minutes ahead from the timeline before
  source limits; reapply eligibility when consuming caches and mobile history.
  Preserve durable desktop history rather than deleting old records.

### Organization and deduplication

- Fold likely duplicate coverage into one lead card.
- Retain links to related reports beneath the lead story.
- Separate information type into exclusive **Tech & Development**, **Industry**,
  and **Business** lanes. Player-facing game news (including DLC, gacha, battle
  passes, in-game pricing, releases, and roadmaps) belongs in Industry; corporate
  matters such as M&A, earnings, stocks, workforce, funding, closures,
  executives, and legal or company-policy reporting belongs in Business.
- Support software/context, production-subcategory, information-type, source,
  search and saved filters.
- Keep **Latest Signal** strictly newest-first with no relevance threshold,
  result cap, or hidden re-ranking. Default desktop and hosted mobile to
  Latest. Offer a publication window using the current calendar month, a
  three-calendar-month window, and an all-current-feed escape hatch without
  deleting older articles. Group the three-month view with month separators so
  recent coverage is easy to scan.
- Improve bilingual deduplication by requiring a shared event type and
  distinctive entities when English and Japanese titles have little literal
  overlap.

### Latest facets

- Present the primary feed in chronological, newest-first order. Publication
  window changes directly control which chronological articles are visible.
- Provide one visible **Categories** selector containing only non-empty groups,
  with live counts that respond to the other active filters.
- Classify software/context under Unreal Engine, Unity, Blender, Substance 3D,
  Houdini, AI, **Production techniques**, **Industry context**, or
  **Business context**. Substance
  Painter, Substance Designer, and generic Substance coverage must share the
  Substance 3D category. Keep watchlist categories visible even when their
  current filtered count is zero.
- Classify production topics under modeling, materials, animation, rendering,
  VFX, technical art, pipelines, game development, breakdowns, research,
  releases, or assets/inspiration, with a clear fallback for unmatched
  production coverage.
- Reveal production subcategories only when **Production techniques** is the
  sole selected category. Hide and clear them for software, industry, and
  business
  categories to keep the filter area compact.
- Keep every main category choice and its unrefined count visible while a
  Production techniques subcategory is active.
- Retain all detected software and production-topic tags. Multi-tool articles
  must match every relevant category filter while keeping one primary card label
  and one card in the unfiltered feed.
- Prefer software mentions in titles over incidental summary mentions when
  choosing the primary label.
- Allow exactly one active category and one active Production techniques
  subcategory. Selecting another option replaces the current selection;
  selecting the active option resets that row to its **All** state. Clicking an
  already-active **All** option has no further effect.
- Keep saved stories available in the Learning Library.
- Do not expose broad inferred subject filters such as Engines, 3D Art, Tools,
  Game Development, or Industry when their classification is unreliable.

### Search and triage

- Keep desktop search in the sticky topbar and provide a persistent fast jump
  to the first visible article.
- Search article titles, summaries, sources, classifications, related coverage,
  and relevance reasons.
- Support AND-combined hashtags for common software plus structured
  `#software:`, `#topic:`, `#source:`, and `#is:` operators.
- Support quoted values and exclusions prefixed by `-`.
- Mark stories published since the previous visit without reordering the feed.
- Support keyboard triage with J/K, Enter, and S while ignoring shortcuts
  in text-entry controls.

### Learning Library and history

- Save stories into a durable Learning Library grouped by primary software or
  context.
- Retain gathered article metadata in a durable local history after articles
  rotate out of their publishers' RSS feeds.
- Provide paginated full-history search using the same text, hashtag,
  information-type, and source filters as the current feed.
- Populate the Learning Library and History views from durable history rather
  than limiting them to the current RSS window.
- Persist saved IDs and muted-source preferences in the local server's data
  directory; SQLite is authoritative.
- On first launch after the schema transition, migrate the live schema 1
  database to schema 2 in place while preserving articles, history, saved IDs,
  configured sources, muted sources, and the state timestamp. It permanently discards
  notes, reactions, read/manual archive flags, feedback context,
  reduced-source state, and other non-saved state. New backups publish manifest format 2
  with schema 2 databases. Exact legacy format 1/schema 1 snapshots
  remain accepted and are staged and verified before migration. Backing up a
  live schema 1 database normalizes a temporary copy to format 2/schema 2 and
  discards obsolete fields; downgrade requires a separately retained pre-upgrade
  schema 1 database or format 1 snapshot and cannot carry post-upgrade changes.

### Source and refresh controls

- Allow a source to be temporarily filtered, muted, or restored.
- Make a normal source click isolate that source, a repeated click restore all,
  and Ctrl/Cmd-click combine multiple sources.
- Provide an interface to add custom RSS or Atom URLs, test a feed before or
  after adding it, and disable or re-enable built-in and custom sources.
- Preserve historical articles when their source is disabled.
- Check feeds every 15 minutes while the visible dashboard is open, retain the
  current board on a background failure, and announce newly arrived stories.

### Local application experience

- Start silently from the installed Windows shortcut.
- Remain usable as a responsive browser application and installable PWA.
- Require no containers, third-party Python packages, accounts, or API keys for
  the core server.

### Hosted mobile companion

- Generate a static mobile feed from the same supported sources,
  classification, relevance, and deduplication rules as the desktop app.
- Schedule hosted feed refreshes every 30 minutes through GitHub so availability
  does not depend on the user's PC. Treat execution timing as best-effort; warn
  when the published feed is more than 90 minutes old. Show feed publication,
  newest-story, and per-source successful-check times distinctly.
- Check the published feed every five minutes while mobile is visible and offer
  an explicit manual check. Neither operation forces an upstream publisher update.
- Publish current articles despite optional thumbnail failure or timeout, and
  label offline service-worker fallback rather than treating cached HTTP 200 as
  proof of an online refresh.
- Provide Latest Signal and Pinned views, plus information-type and category
  filtering, source selection, publication-window filtering, text and hashtag
  search.
- Offer Japanese and English interface controls in the public reader and
  desktop dashboard. Preserve the original publisher text.
- Show the mix of technical and industry coverage in a skimmable Daily brief.
  Link both sides of a supported comparison and up to three useful details
  beyond the headlines. Label AI output and excerpts, respect hidden sources and
  include the feed timestamp, a rolling 24-hour view and Japan calendar days.
  Show a side preview on wide public screens and keep bottom navigation on phones.
- Keep mobile stories in one flat newest-first chronology without a separate
  recency board. Default to compact cards while retaining an existing layout
  preference. Render 40 stories initially, then load more near the list end or
  through an accessible explicit button.
- Reuse unchanged story cards and preserve the reading anchor through filtering,
  pinning, view switches, and tab reloads. Remember view, filters, and search for
  the current tab without uploading reading state.
- Stage new arrivals behind a filter-aware new-stories button rather than
  replacing the list while the reader is active. Accepting updates starts at
  the newest matching story; publication status uses the downloaded snapshot.
- Keep search in the mobile header and expose information type, category, and
  source controls as touch-sized inline choices in the feed, with clear
  active-state indication and no required discovery drawer.
- Keep source management optional: selecting a source is always one tap in the
  feed, while the local manager is reserved for hiding or restoring sources.
- Keep All, Tech, Industry and Business visible in the sticky header. Within
  Tech, offer separate views for tutorials, updates and research. Keep category,
  source and publication windows, including the last 24 hours, in the drawer.
- Retain pinned links in the public reader after updates and feed rollover.
  Keep local copies, warn at capacity, and support both a
  plain-text export and a restorable backup that preserves existing pins.
- Offer one-time pairing between public phone and desktop browsers for
  encrypted sync. Combine existing pins, propagate additions and removals,
  retry after reconnect, and preserve each local copy on disconnect.
- Provide a persistent fast-jump action that lands on the first visible article
  rather than animating to the document origin.
- Let each phone enable or disable hosted sources independently, storing the
  disposable preference only in that browser and providing an Enable all reset.
- Automatically expose every source present in the hosted feed to mobile source
  management; keep desktop-only custom RSS URLs local unless explicitly added
  to a future public feed configuration.
- Support Android home-screen installation and retain the most recently opened
  feed for temporary offline access.
- Keep History, Learning Library, and saved state exclusive to the
  Windows application. The public desktop and phone views share pins only
  after pairing. Source preferences stay in each browser.

### Feed status and degraded feeds

- Lead directly with search, filters, and stories on desktop and mobile. Keep
  update status compact and inline instead of using an onboarding or summary
  hero.
- Summarize source failures concisely (for example, “12 sources unavailable ·
  showing cached stories”) and expose the source names through an accessible
  expandable detail.
- Export only explicitly allowlisted public RSS-derived fields. Never publish
  `.cache`, the SQLite database, or desktop state.

## Core user journey

1. Open CG Signal from the Start menu.
2. Review Latest Signal, narrow it by publication window, information type, and
   category, and optionally refine Production techniques.
3. Open valuable stories on the original site.
4. Save evergreen learning material.
5. Use text or hashtag search for deeper exploration.

## Privacy, cost, and data constraints

- No telemetry, advertising, or external user profile.
- No paid APIs or recurring SaaS dependency.
- Feed metadata, preview-image cache, SQLite article history, source
  configuration, and saved/muted state remain under the local project directory.
- SQLite snapshots contain the complete local history and custom source URLs,
  and must never be synced or published. Snapshot
  manifests contain only structural metadata, checksums, and row counts;
  checksums detect corruption but are not authentication or encryption.
- The hosted mobile artifact may contain current public RSS metadata and
  excerpts, but no personal state or long-term history.
- Optional future models must be opt-in, local, and removable without breaking
  the core feed.

## Success measures

Success is evaluated through the user's experience rather than remote
analytics:

- Duplicate announcements rarely require opening more than one card.
- Latest Signal stays chronological while categories and contextual production
  subcategories reliably narrow it without duplicating cards.
- Saved material remains retrievable after browser restarts.
- Historical articles remain searchable after the live RSS feed has rotated.
- Feed failures do not prevent access to the last successful feed.
- The dashboard remains useful when all optional intelligence features are off.

## Quality requirements

- Software and production-topic classification, relevance, state normalization,
  feed parsing, thumbnail discovery, source configuration, history search, and
  deduplication behavior must have automated regression tests.
- State writes must be bounded, validated, and atomic.
- Controls must have accessible names and keyboard-focus behavior.
- The UI must remain usable at desktop and mobile widths.

## Roadmap

### Near term

- Carefully selected official YouTube RSS sources.
- Verified local SQLite backup and restore for accumulated article history.
  Snapshots are atomic, integrity/count checked, and remain local.

### Optional intelligence

- **Local language model — high potential usefulness:** improve Japanese-English
  summaries, semantic deduplication, flexible tagging, and personalized daily
  synthesis. It must remain optional because model downloads, RAM/VRAM use, and
  slower refreshes are meaningful costs even without a subscription.
## Open decisions

- What local hardware budget is acceptable for optional summarization and
  speech generation.
