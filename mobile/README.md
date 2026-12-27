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

At 1,000 CSS pixels and above the public reader places **Latest**,
**Pinned** and pin tools beside the feed. On smaller screens navigation
stays at the bottom. Switch the interface with **日本語 / English**, or
open `?lang=ja` or `?lang=en`. The preference is local. Publisher text
stays in its original language. Use **Filters → Last 24 hours** to see
recent articles. The separate `briefing.json` export remains available.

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
profiles or sites. Backups never include the sync key.

### Paired browser sync

Public reading requires no login. Only the top-level
[dedicated Cloudflare site](https://cg-signal-public.hattedpuppet.workers.dev/)
pairs browsers. An unpaired reader makes no sync requests until you create a
code or ask to join. Pair each browser profile you want to use, including a
standalone phone web app if it has separate storage. GitHub Pages retains
local pins and exports. Move pins between sites with **Back up pins** and
**Restore pins**. **Forget old sync key** on Pages removes only its old
sync session. It cannot revoke an earlier copy of that key.

**New groups** have one main browser and up to seven additional browsers.
Only the main browser can create an invitation, approve a request, see the
device list or remove a device. Use a code you created on your own main
browser. Enter it on the other device, compare the six digits and approve
on the main browser only if the numbers match. Never share a code. An
approved browser can read and change the whole list.

The main browser creates the encrypted backup when you create a code.
The single-use 100-bit code lasts ten minutes. A new code replaces the
previous one. The browser derives a separate invitation token and AES-GCM
key using Web Crypto HKDF. The code stays out of URLs, browser storage and
network requests. Copying a code puts it on the clipboard. A request binds
one applicant and contains its encrypted wrapping secret. Before approval
it transfers no pin list or snapshot key to the applicant and uploads no
pins from the applicant. The confirmation number identifies that request.
Closing a waiting tab may require a fresh code.

A non-extractable 256-bit HKDF seed in IndexedDB derives a distinct access
token and wrapping key per device. The stored session in
`cg-signal-mobile:pin-sync-v1` keeps the group ID, device ID and last
confirmed pin metadata. A second non-secret copy of the device ID stays
in `cg-signal-mobile:pin-device-v2` until browser key deletion succeeds.
Each removal attempt targets only that ID, including after a reload or a
retry from another tab. The relay receives bearer credentials over HTTPS
and stores their digests. It sees membership, sizes, timing and revisions.
Pins have the same link metadata as a backup. AES-GCM protects both the
snapshot and individually wrapped snapshot keys, using fresh 96-bit IVs
and separate authenticated contexts. The owner also seals each peer's
wrapping secret for future key changes. No private catalog or AI service
receives pins. Use a trusted browser. Someone with access to an unlocked
profile or a script running on the same origin can still read local pins
and use that browser's authority.

**Remove** on the main browser changes the snapshot key and revision and
blocks the removed device in the same transaction. The other browsers
receive new encrypted key envelopes. Earlier downloads remain readable.
**Disconnect this browser** only stops local sync. Disconnecting the
main browser also loses management of that group. If it is lost, start a
new group from your trusted browsers after disconnecting each one.

**Earlier groups** on Cloudflare keep their old shared key and can still
read and update their own snapshot. Creating or joining an earlier group
is disabled. To enable device management, back up pins on trusted devices,
sync once, disconnect each and pair them again as a fresh group. Old and
new groups are separate. Prior copies of a shared key retain access to the
old group until it expires.

On first pairing the two lists are combined. After that only additions and
removals since the acknowledged set are applied to the current remote copy.
Each paired client records the IDs being changed before sending a write.
If an acknowledgement goes missing, the latest local choice for those IDs
survives a reload. Writers supply the revision. A conflict rereads and
merges before retrying. Disconnect stops sync immediately, even offline,
and clears the browser's pairing keys. If key deletion is blocked, the
reader saves a stop marker and offers **Retry key removal**. If the browser
blocks both saving and removing the session, only this tab is paused.
Allow storage and retry before reloading or closing it.
An unapproved request expires without granting access.
The active reader checks every minute and on focus, return online or edits.
An unchanged check returns no snapshot. Missing, unreadable or corrupt
snapshots and merges above 1,500 IDs or 2 MiB encrypted are never treated as
an empty list. Sync pauses and the local backup remains available. Even
if the very first merge is too large, the approved browser retains its ID
so it can be identified in the main device's list. A sync
group expires after 180 days of inactivity. Recovery uses a local backup
or a device that still holds the pins. Clearing site data removes the key
and local pins on that browser.

The private catalog uses its existing signed-in storage. It has no pairing
controls or public sync requests. The Windows dashboard keeps its SQLite
saves, custom sources and local notes separate.
