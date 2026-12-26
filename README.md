# CG Signal

A private, local RSS dashboard for CG and game-development news. It combines
CG and game publications, production breakdowns, animation-industry reporting,
graphics research, Japanese developer interviews, and official Unreal Engine
and Blender updates in one responsive timeline. Likely duplicate coverage is
folded into a single story card.

## Start the dashboard

On the configured Windows computer, open **CG Signal** from the Start menu. The
shortcut starts the dashboard silently if needed, then opens
`http://127.0.0.1:4310` in the default browser. Repeated clicks reuse the same
local server. Use **CG Signal - Stop** from the Start menu when you want to shut
it down.

For a portable fallback, double-click `run-dashboard.bat` or run
`launch-dashboard.ps1`. To recreate the Start menu shortcuts after moving the
project, run `install-shortcuts.ps1` once.

Alternatively, run:

```powershell
python server.py
```

### Local SQLite backups

Desktop history can be captured as a verified, atomic SQLite snapshot. A
manual snapshot is written beneath `.backups/` (or to an explicit destination).
On first launch after this update, CG Signal automatically migrates the live
schema 1 database to schema 2 in place. The migration preserves articles,
history, saved IDs, configured sources, muted sources, and the state timestamp,
but permanently discards notes, reactions, read/manual archive flags, feedback
context, reduced-source state, and other non-saved state. New backups normalize
schema 1 only in a temporary copy before publishing a schema 2 snapshot, so
those discarded fields are omitted. New backups publish manifest format 2 with a
schema 2 database. Exact legacy format 1/schema 1 snapshots remain accepted and
are staged and verified before migration. An old schema 1 binary rejects a schema 2 database;
downgrade requires a separately retained pre-upgrade schema 1
database or format 1 snapshot and cannot include changes made after upgrade.
Backing up a live schema 1 database normalizes a temporary copy to format 2/schema 2
and discards obsolete fields; the live database remains unchanged during backup:

```powershell
python server.py backup
python server.py backup --destination C:\path\to\backups
```

Inspect a snapshot before changing live history, then explicitly confirm
the restore:

```powershell
python server.py restore .backups\20260812T120000Z-ab12cd34
python server.py restore .backups\20260812T120000Z-ab12cd34 --confirm
```

Restore preview is read-only. A confirmed restore requires the dashboard to
already be stopped. When a live database exists, the command first creates and
verifies a `pre-restore` recovery snapshot, stages the candidate beside the
live database, and verifies it again after replacement. If post-install
verification fails, that verified recovery snapshot is restored atomically.
Schema 1 restores are staged and migrated to schema 2 before installation;
obsolete state is discarded while articles, saved IDs, sources, and muted
sources are preserved.
When no live database existed, a failed post-install verification removes the
failed installed database and its SQLite sidecars to restore the original
absence. Start the dashboard separately after a restore.

Snapshots contain the complete local SQLite history, including saved state,
custom source URLs, and full article history. They are private local
files: never sync or publish them. The manifest contains only structural
metadata, checksums, and row counts; its checksum detects corruption but does
not provide authentication or encryption.

The launcher uses Codex's bundled Python when available and otherwise looks for
Python 3 on the computer. The Python server itself has no third-party runtime
dependencies. No containers, accounts, API keys, or subscription fees are
required.

## Mobile companion

The public-safe mobile edition is built from `mobile/` and deployed through the
`Refresh mobile signal` GitHub Pages workflow. GitHub gathers the same feeds,
runs the existing classification and deduplication rules, and schedules a
hosted static feed refresh every 30 minutes. GitHub may delay scheduled runs;
the mobile app warns when the published feed is more than 90 minutes old. The workflow keeps HTTP validators and a
sanitized 100-day rolling history (up to 1,500 stories) in a repository-scoped
Actions cache, so a temporary publisher outage or a story rotating out of RSS
does not make recent coverage disappear. A cache miss publishes current
content only; the Windows PC does not need to be on.

Open [CG Signal Mobile](https://cg-signal-public.hattedpuppet.workers.dev/)
without signing in, then use the browser menu to add it to the home screen.
The [GitHub Pages reader](https://hattedpuppet.github.io/cg-signal/) has the same
feed. Each address keeps its own local data. You can pair the two public
readers or use the same public address in two browsers.

### Daily briefing feed

The 08:00 JST morning task reads [briefing.json](https://hattedpuppet.github.io/cg-signal/briefing.json).
Each mobile build selects all published story clusters from the 72 hours ending
at the feed's `generated_at`, including both boundaries. The newest stories
come first. Each includes the publisher, publication time, article URL, a short
RSS excerpt and links to related reporting. The task checks original sources
and event announcements independently.

Schema 1 reports `window_start`, the full published `feed_article_count`, the
recent `article_count` and any `unavailable_sources`. Zero recent stories is a
valid result. When Pages is inaccessible, the latest successful `main` run of
`Refresh mobile signal` also offers `cg-signal-briefing`, a ZIP containing
just `briefing.json`. Compare the parsed array length to `article_count` and
check the feed timestamp against the actual run time before reporting coverage.

### Reading on phones and desktops

Open the [public reader](https://cg-signal-public.hattedpuppet.workers.dev/)
without signing in or [open it in Japanese](https://cg-signal-public.hattedpuppet.workers.dev/?lang=ja).
The **日本語 / English** button switches the interface and remembers your
choice in this browser. The initial setting follows the browser language.
Article titles and excerpts stay in the publisher's language.

On phones, use the navigation at the bottom. At 1,000
pixels and wider, navigation and a preview of the last 24 hours sit beside
the feed. The separate local desktop dashboard keeps its own saved articles
in SQLite.

**今日の要点 / Daily brief** opens on the last 24 hours in both readers.
**Today** and **Yesterday** use Japan time. Check the mix of technical,
industry and business stories across the selected period. When two articles
address the same production decision, a short comparison links to both.
Up to three individual notes highlight practical constraints, measurements
and industry consequences beyond the titles. Tap a note to open the original.
If the feed supplies only headlines, the reader shows those separately.
The public release labels generated comparisons and notes. Each one requires
supporting text from each linked publisher. Check the originals before
relying on an interpretation. The brief respects hidden sources,
ignores temporary search and category filters, and works with a cached feed.
Opening it never calls an AI service. Check the feed timestamp for delays.

The mobile edition opens to **Latest Signal**, sorted newest first. Tap **Tech**
or **Industry** in the sticky header to switch directly between technical
articles and industry news. **All** and **Business** are also available.
The public reader remembers the section you last selected in Latest.
Within **Tech**, choose **Tutorials**, **Updates**, or **Research**. A story
can have both a software tag and a section, so a Blender tutorial appears
under both Blender and Tutorials. **All tech** also includes stories whose
format is unclear. The counts reflect your other filters.

Open **Filters** for **Last 24 hours**, **This month**, **Last 3 months**,
or **All available**, plus category and source choices. Search supports plain
text and hashtags. The reader also works offline after the first load.
Compact cards are the default; an existing comfortable-layout preference is
preserved. Stories load 40 at a time, automatically near the end or through
**Show more**. Filters, pins, and background checks reuse unchanged cards and
keep the reading position. The current view, filters, search, and article
position are remembered for the browser tab, including reloads.
Stories remain in one flat newest-first list without a separate recency board.
Calendar listings and publication dates more than 10 minutes ahead are excluded
from the news timeline, including cached and carried-forward entries. Actual
reporting about events remains eligible. Desktop history is not deleted.
**Check for updates** revalidates the published feed and can reuse an unchanged
download. This does not trigger the GitHub publisher. The app checks every five minutes and on
returning to the foreground. New arrivals wait behind a **new stories** button
instead of moving the list while you read; tap it to start at the latest story.
The status distinguishes feed publication time
from the newest story date, and Manage sources shows each source's last
successful check. Offline fallback is explicitly labeled.
Optional thumbnail failures do not block publishing current articles; available
verified previews are bundled and missing ones use the normal placeholder.
The header and filter drawer share one compact sticky surface: tap or swipe its
handle to pull the full controls out. A persistent Top button jumps directly to
the first visible article without a smooth-scroll delay.

**Pinned** keeps up to 1,500 links across updates and feed rollover. A full
list rejects new pins and keeps the oldest ones. Check filters and disabled
sources if an item appears to be missing. Publication windows never hide pins.

**Sync between your phone and PC** is optional. Open the public reader on both.
On the first, choose **Pinned → Sync devices → Create code**. On the second,
choose **Pinned → Sync devices → Enter code**, then confirm. A code works once
within ten minutes. Use only a code you created on your other device. Anyone
with a valid code can join the group and read or change its pins.

The first sync combines both lists. New pins and removals sync when online,
on return to the page and within a minute while open. Offline changes stay
local until the reader reconnects. **Sync now** checks immediately.
**Disconnect this browser** stops syncing and leaves the pins on that browser.
Other paired browsers keep sharing. If a device is lost, disconnect the remaining
devices and pair them again as a new group. Disconnecting does not revoke
access to data already received by the old group.

Creating a code starts encrypted storage on a separate Cloudflare Worker.
The browser keeps the group key in site storage. The server sees opaque
snapshots and request metadata, including size and timing. The server copy
expires after 180 days of inactivity. The signed-in catalog and local Windows
dashboard have independent bookmarks. [Sync details](mobile/README.md#paired-browser-sync).

**Keep a backup** even when paired. Clearing site data, browser eviction or
ending a private browsing session can remove local pins. To keep a copy or
switch devices, choose **Pinned → Back up pins** and save the JSON file.
On the destination, choose **Pinned → Restore pins**. This adds missing pins
without replacing existing ones. Keep the file private as it lists your
reading choices. Links point to publisher sites and omit full articles and
images. **Export pinned links** still produces plain text. Older ID-only
exports restore IDs and recover links when the article is available locally.
Use **Manage pins without links** in Pinned to select and confirm removal
of an individual unmatched ID if you need space.

Source selection never requires opening a separate discovery panel. The optional
**Manage sources** sheet is only for hiding or restoring sources on this device.

Mobile source enablement is also device-local: **Manage sources** can hide or
restore any source present in the hosted feed without changing the desktop or
uploading the preference. Newly hosted sources appear automatically. Custom
RSS URLs added only to the desktop remain desktop-only unless they are later
added to the repository's public feed configuration.

The export uses an explicit field allowlist. It never publishes the desktop
SQLite article history, saved IDs, or any `.cache` file. Learning
Library, History, and desktop source configuration remain desktop-only;
source preferences stay in the browser. Only pins are shared when paired.

### How the reader classifies stories

The local rules use headlines and RSS excerpts. A grouped story can inherit
another publisher's excerpt, so the Tech section uses only its headline.
Clear tutorials and player news stay local. For uncertain cases the public
publisher can use cached Qwen decisions. The optional `story_type_source`
field identifies `rules` or `model` when a story type is present.

Each refresh can send at most three batches of eight for classification.
Stories from the past 36 hours come first, especially those with missing Tech
sections or conflicting headline and excerpt signals. Spare space in the last
batch can cover harder stories up to seven days old. No extra request starts
for older items. Duplicate checks can use one separate request. A failed or
uncertain decision leaves the local classification in place.

If classification has an unused request, the publisher can use it for
reading notes at most once per eight hours while the cache is available.
Classification, duplicate checks and notes share the same conservative
estimate of 8,000 neurons per UTC day in
`.mobile-cache/ai-usage.json`. It reserves the full output limit and estimates
input tokens from UTF-8 length before each attempt. This is a local safeguard.
Losing the Actions cache can reset the estimate, and usage by other projects
is invisible to it. Check [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
before changing the model or limits.

### Building locally

To build the same deployment locally from the current feed cache:

```powershell
python mobile/build_mobile.py --source-json .cache/feed-cache.json
```

Pass `--previous-json path/to/feed.json` to exercise the same rolling-history
merge used by the Pages workflow.

The generated, disposable site is written to `mobile/dist/` and is ignored by
Git.

## Importing private technical notes on Windows

Put daily `cg-signal-notes-YYYY-MM-DD.md` files in a private inbox. For Git
sync, use a dedicated private repository and clone it outside this checkout.
Create the inbox files at the root of the private repository's default branch.
Use your existing Git credentials to clone it, then run these commands from
the cg-signal checkout in PowerShell:

```powershell
$inbox = Join-Path $HOME 'CG-Tech-Notes-Inbox'
$archive = Join-Path $HOME 'CG-Tech-Notes'
git clone https://github.com/YOUR-ACCOUNT/YOUR-PRIVATE-REPO.git $inbox
.\sync_tech_notes.ps1 -Inbox $inbox -Archive $archive -PullGit
.\sync_tech_notes.ps1 -Inbox $inbox -Archive $archive -PullGit -RegisterTask
```

For a folder already synced by a desktop client, set `$inbox` to that local
folder and omit `-PullGit`. Keep `$archive` outside the inbox and outside any
public checkout. The importer uses the date in each batch filename and keeps
one Markdown file per primary source URL in `$archive`. Open that folder in
Pi or tell Codex to search its Markdown files.

The Windows task runs at sign-in and every 15 minutes while signed in. Use
**CG Signal Technical Notes** in Task Scheduler to run it on demand, check
the last result, or remove it. Git pulls are fast-forward only. If Git cannot
authenticate in the background, check the clone's credentials in a regular
PowerShell session before retrying the task.

## How it behaves

- Feeds check quietly every 15 minutes while the dashboard is open and visible.
  An existing local feed is shown immediately while an expired cache refreshes
  in the background. **Check feeds** bypasses the cache and checks every source
  immediately.
- A small cache is stored in `.cache/feed-cache.json` so the last successful
  feed remains available during a temporary feed failure.
- Per-source snapshots and HTTP validators are stored in
  `.cache/feed-source-cache.json`. Refreshes send `If-None-Match` and
  `If-Modified-Since` when publishers support them, avoiding downloads and XML
  parsing for unchanged feeds. A failed source can reuse its last snapshot.
- Every gathered story is also retained in `.cache/cg-signal.db`, a local
  SQLite history. **History** searches this complete collection with paging, so
  articles remain findable after they disappear from a publisher's feed.
- Verified SQLite snapshots live in `.backups/`; they include history and
  saved/muted state but never feed caches, thumbnails, PID files, lock files, or
  browser state.
- Saved IDs and muted-source preferences are persisted transactionally in
  `.cache/cg-signal.db`; SQLite is authoritative. Full-history searches use the
  same state for `#is:saved` and `#is:new` filters.
- **Latest Signal** is the default chronological view and defaults to stories published **this month**. The publication
  window can be widened to the **last three months** (with month separators for
  scanning) or to all articles currently returned by the feeds. Older stories
  are not deleted: desktop **History** searches the complete local history.
- **Latest Signal** keeps the primary feed chronological and offers live
  category counts. Multi-tool stories can be found from every relevant software
  filter while appearing only once in the All Stories feed and retaining one
  clear primary card label.
- Desktop search lives in the sticky topbar, and the persistent Top button
  jumps directly to the first visible article for quick reading recovery.
- Desktop **View** switches between grid and list layouts. The left navigation
  and source panel can be collapsed into a drawer when you want more room for
  the feed.
- A divider identifies stories published since the previous visit. Keyboard
  triage uses `J`/`K` to move, `Enter` to open, and `S` to save.
- Saved stories form a durable Learning Library grouped by software/context and
  remain available after the live RSS window moves on.
- Search supports ordinary text plus combinable tags: `#unreal`, `#blender`,
  `#substance`, `#topic:animation`, `#source:"80 Level"`,
  `#is:saved`, and `#is:new`. Prefix a term with `-` to exclude it,
  such as `-#industry`; `#industry` selects Industry context and `#business`
  selects Business context.
- Individual sources can be temporarily filtered or muted. Clicking a source
  isolates it; clicking it again restores all
  sources, and Ctrl/Cmd-click combines sources. **Reset** restores all source
  settings. **Manage** opens a local source manager where RSS/Atom URLs can be
  tested, added, disabled, or re-enabled without editing code.
- Articles remain on their publishers' websites; the dashboard only shows RSS
  metadata and short excerpts.
- When a feed omits thumbnails, articles are published to the dashboard first.
  A separate background pass reads standard Open Graph preview images, updates
  the visible cards when ready, and caches validated JPEG/PNG/WebP bytes as
  app-owned content-addressed assets.
- Deduplication compares canonical links, shared outbound links, similar titles,
  and product/version signatures that often survive between Japanese and
  English headlines. Related coverage remains expandable beneath the lead card.
- Separate information-type filters keep **Tech & Development**, **Industry**,
  and **Business** exclusive. Player-facing game news and updates (including
  DLC, gacha, battle passes, in-game pricing, releases, and roadmaps) use the
  Industry lane; corporate matters such as M&A, earnings, stocks, workforce,
  funding, closures, executives, and legal or company-policy reporting use
  Business. The compact **Categories** row uses a single selection; choosing
  another category replaces the current one, while clicking the active category
  returns to **All categories**.
- Selecting **Production techniques** alone reveals a contextual subcategory row
  for modeling, materials, animation, rendering, VFX, technical art, pipelines,
  game development, production breakdowns, research, product updates, and
  assets/inspiration. The main category choices and their counts remain
  visible while refining. Subcategories use the same single-selection and
  click-again-to-reset behavior, and the row stays hidden elsewhere.
- The current category watchlist includes Unreal Engine, Unity, Blender,
  Substance 3D, Houdini, and AI terminology for grouping and
  relevance scoring.
  Substance Painter, Designer, and general Substance coverage share the single
  **Substance 3D** category. Unreal Engine and Blender also have first-party feeds; the other vendors do
  not currently expose reliable general RSS feeds, so their coverage comes from
  the editorial sources.

The hidden launcher records the active server in `.cache/server.pid`; the stop
shortcut only closes that local CG Signal process.

Saved items in the Windows dashboard stay local to the PC. Public browser
pins can sync with paired browsers. Source preferences stay on each device. The
project intent and product requirements are maintained in `PRD.md`.
