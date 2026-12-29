# GitHub collector → private Cloudflare readers

GitHub Actions still collects RSS and publishes the sanitized feed to GitHub Pages. The private Cloudflare Worker reads that release on demand, after checking the existing Cloudflare Access reader token. It streams the feed, briefing and thumbnails from a fixed GitHub Pages path without forwarding cookies or Access assertions. It does not parse RSS, deploy on every collection, or run scheduled D1 imports. Publishing the feed requires no Cloudflare deployment credentials. Optional AI enrichment uses a scoped Workers AI token.

- Phone: https://cg-signal-catalog-staging.hattedpuppet.workers.dev/
- Desktop: https://cg-signal-catalog-staging.hattedpuppet.workers.dev/desktop
- Fallback (public, local pins only): https://hattedpuppet.github.io/cg-signal/

## Public mobile reader (no login)

https://cg-signal-public.hattedpuppet.workers.dev/ serves static files only. Pins stay local unless the user chooses to pair public browsers. Feed and thumbnail requests redirect to public GitHub Pages, so daily refreshes need no Cloudflare deployment. Do not attach private bindings or disable Access on the catalog Worker.

### Optional paired pins

The sync service is a separate Worker at `cg-signal-pin-sync.hattedpuppet.workers.dev`. Deploy it from `cloudflare/lab` using `cf deploy --mode pin-sync --profile cg-signal-pilot --dry-run`. Check the Worker name, its single SQLite-backed Durable Object class `PinStore` and rate limiter. For the approved release repeat without `--dry-run`. No private catalog, D1 database, API token binding, AI call, scheduled trigger or paid subscription is needed. Do not enable a paid plan if a quota is reached.

Only the exact public Cloudflare reader origin receives CORS access. The sync Worker also checks per-device bearer credentials and group membership. New groups allow one active invitation and up to eight devices. The Worker caps new groups at 64 and encrypted snapshots at 2 MiB. Earlier shared-key groups are isolated and cannot add devices. An IP rate limiter reduces bursts. This is a personal service. A caller who fills all slots can temporarily prevent new pairings. See the [Workers Free limits](https://developers.cloudflare.com/workers/platform/pricing/) and [Durable Objects Free limits](https://developers.cloudflare.com/durable-objects/platform/pricing/). A single visible browser checking every minute makes about 1,440 checks per full day, plus changes, invitation checks and preflights. The quotas are shared across the account. When unavailable, the reader keeps its local copy.

Deploy the sync Worker before the static files. Keep the existing Durable Object namespace and its object name. With disposable profiles and synthetic pins, verify that the number matches and no pins cross devices until the main browser approves. Check that removal ends access, future edits reach only retained devices and local pins remain available. Never log pairing codes, authorization headers or invitation tokens. For rollback, keep the v2 relay and its data intact. Use a reader compatible with the stored session version. A v1-only reader cannot manage new pairs.

### Static files

To refresh the public UI from a reviewed checkout with `cloudflare/lab` dependencies installed, run from the repository root in Bash. The isolated directory name sets the Worker name; verify `cg-signal-public` and no bindings before deploying.

```bash
cf="$PWD/cloudflare/lab/node_modules/.bin/cf"
work=$(mktemp -d) && out="$work/cg-signal-public" && mkdir -p "$out/site" || exit 1
cp mobile/site/{app.js,index.html,feed-list.mjs,pairing.mjs,manifest.json,styles.css,sw.js} \
   static/{domain.mjs,mobile-view.mjs,language.mjs,reader-controls.mjs,pins.mjs,pin-sync.mjs,devices.mjs,favicon.ico,icon-180.png,icon-192.png,icon-512.png} "$out/site/" || exit 1
cp cloudflare/public/{_headers,_redirects} "$out/site/" || exit 1
(cd "$out" && "$cf" deploy site --dry-run && grep '"name":"cg-signal-public"' .cloudflare/output/v1/workers/default/worker.config.json)
# After inspection:
(cd "$out" && "$cf" deploy site)
```

Check both `/` and `/?lang=ja` for the enforced Content Security Policy,
`frame-ancestors 'none'`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
Verify feed and thumbnail redirects and an offline reload with an existing pin.
The document also applies a CSP on GitHub Pages, where a meta element cannot
enforce framing restrictions. Use the dedicated Cloudflare address for pairing.

## Deployment on December 9, 2026

[PR #36](https://github.com/HattedPuppet/cg-signal/pull/36) passed independent review and CI. [GitHub run 48318224019](https://github.com/HattedPuppet/cg-signal/actions/runs/48318224019) published 1,500 stories and a 256-item briefing. A locally authenticated Worker read that exact live Pages release and saved a new article in a disposable D1. Staging version `f2a0a2e0-6b3c-4442-bd0d-f69f87e7b8b8` is serving 100% of traffic; previous reviewed-snapshot version `e0c39b11-269f-4797-b035-95900675567d` remains the rollback target. Signed-out reads redirected to Access, the writer returned 403, and the version preview returned 404. Real owner sign-in and a cross-device save still need an owner session.

## Phone installation

Staging version `00b5d172-5ddd-4a87-a9d9-78f4b247df72` adds a credentialed manifest request and uses the existing public GitHub Pages PNGs so the phone installer can fetch branding without the private session. The manifest, launch page and data still require Access. No service worker or offline data cache was added. Chromium reported no installability errors using a cookie-gated local Worker. The deployed reader, manifest, feed and saves still redirect signed-out clients to Access; the version preview returned 404. The previous live version (`f2a0a2e0-6b3c-4442-bd0d-f69f87e7b8b8`) is the rollback target for this install update.

Open the phone reader in Chrome on Android or Safari on iPhone, sign in, and choose **Add to Home screen**. On Android choose **Install** if offered. On iPhone, enable **Open as Web App** if offered. Installation itself has not been verified on a physical phone. Version `699e8b4e-994c-4489-beb3-22606b68d681` removes the private page's custom Install button without cancelling the browser's own prompt. Chromium still reports no installability errors.

## What to expect

The private views share existing D1 bookmarks. If a newly published article is not already in D1, saving it fetches the exact public lookup record from the same Pages release, validates the article key, stores the article, then saves the bookmark. Bookmark feedback appears in a temporary bottom notification without moving the feed. The live reader no longer links to the text archive; old `/catalog` URLs return signed-in readers to the phone reader. No stored articles or bookmarks are deleted. Local desktop history, local mobile pins, and private source configuration are not imported. The private site does not support offline reading.

The age shown in the reader is the collector's publication time, not the time you refreshed your browser. GitHub may delay its scheduled runs; refreshing the private reader does not run the collector. Owners can manually start [Refresh mobile signal](https://github.com/HattedPuppet/cg-signal/actions/workflows/mobile-pages.yml) on `main`; leave `discard_history` off for ordinary refreshes. If GitHub Pages is unavailable the private Worker reports a release failure rather than silently serving a dated snapshot.

## Deploy the reader from `cloudflare/lab`

With the existing staging settings and account profile installed, set `CG_SIGNAL_STAGING_GITHUB_RELEASE=1` and `CG_SIGNAL_STAGING_PHONE_VIEW=1` in the shell. Do not set `CG_SIGNAL_STAGING_PUBLIC_SNAPSHOT=1` at the same time. Run `mise exec -- npm run typecheck` and `mise exec -- node --test tests/private-catalog.test.mjs`. Run `mise exec -- npx --no-install cf deploy --profile cg-signal-pilot --mode private-staging --dry-run` and confirm the existing staging D1 and `LIVE_GITHUB_RELEASE=1`, then repeat without `--dry-run`. No Access settings, D1 migrations or new secrets are required. Do not use the native collector config to deploy this reader.

After deployment, check phone, desktop, feed, briefing, assets, and saved routes signed out; Access should deny all of them. In a signed-in browser, compare the displayed publication timestamp with the GitHub Pages feed and save a recently published article on one device. Check that it appears on the other, then remove the test bookmark. To roll back, redeploy the preceding staging Worker version; do not delete or replace the D1 database.
