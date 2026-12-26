import html from "../../../static/index.html?raw";
import css from "../../../static/styles.css?raw";
import app from "../../../static/app.js?raw";
import adapter from "../../../static/cloud-dashboard.mjs?raw";
import language from "../../../static/language.mjs?raw";
import brief from "../../../static/daily-brief.mjs?raw";
import briefStyles from "../../../static/daily-brief.css?raw";
import domain from "../../../static/domain.mjs?raw";
import { bookmarkToastCss, bookmarkToastMarkup, privateAssetResponse } from "./mobile-assets.ts";

const shell = html
  .replace(/<meta name="cg-signal-api-token"[^>]*>/, '<meta name="cg-signal-cloud-desktop" content="1" />')
  .replace(/<link rel="(?:alternate icon|manifest)"[^>]*>/g, "")
  .replace('href="/styles.css"', 'href="/desktop/styles.css"')
  .replace('href="/daily-brief.css"', 'href="/desktop/daily-brief.css"')
  .replace('src="/app.js"', 'src="/desktop/app.js"')
  .replace("A private local dashboard", "A signed-in desktop dashboard")
  .replace("<span>History</span>", "<span>Snapshot history</span>")
  .replace('aria-label="Check all feeds for new articles now" title="Bypass the 15-minute cache and check every source"', 'aria-label="Check for a newer snapshot" title="Check the current published snapshot"')
  .replace("<span>Check feeds</span>", "<span>Check snapshot</span>")
  .replace('>Manage</button>', '>Status</button>')
  .replace("Local feed controls", "Published source health")
  .replace("Manage RSS sources", "RSS source status")
  .replace("Add an RSS or Atom feed, verify it before saving, or temporarily disable noisy sources.", "Status from the loaded snapshot. Add, test, or disable collection sources in the original local desktop app.")
  .replace('<form id="source-form" class="source-form">', '<form id="source-form" class="source-form" hidden>')
  .replace("Disabled sources remain in your article history and can be restored at any time.", "You can mute sources in this dashboard for the current tab without changing collection.")
  .replace(/<div class="sidebar-privacy">[\s\S]*?<\/div>\s*<\/div>/,
    `<div class="sidebar-privacy"><span class="privacy-mark" aria-hidden="true">◎</span><div>
      <strong>Private desktop preview</strong><p>Reviewed snapshot, not live RSS. Saved stories sync with the phone reader.</p>
      <div class="cloud-desktop-links"><a href="/catalog">Text catalog</a>
        <a href="/briefing.json">Morning briefing</a><a href="/api/v1/saved" download="cg-signal-saved.json">Export saves</a>
        <a href="/catalog/saved/restore">Restore saves</a><a href="/cdn-cgi/access/logout">Sign out</a></div>
    </div></div>`)
  .replace('<div id="notice"', `<p class="cloud-desktop-badge cloud-snapshot-label">Private desktop preview · Reviewed snapshot, not live RSS.</p>
    <nav class="cloud-desktop-compact-nav" aria-label="Private catalog tools"><a href="/catalog">Text catalog</a><a href="/api/v1/saved" download="cg-signal-saved.json">Export saves</a><a href="/catalog/saved/restore">Restore saves</a><a href="/cdn-cgi/access/logout">Sign out</a></nav>
    <p id="cloud-history-scope" class="cloud-desktop-badge" hidden>Searches this snapshot and older saved articles, not your local archive. <a href="/catalog">Search the full cloud catalog</a>.</p>
    ${bookmarkToastMarkup()}<div id="notice"`);
const styles = `${css}\n${bookmarkToastCss}\n
.cloud-desktop-badge { margin: .4rem 0 .8rem; font-size: .85rem; }
.cloud-desktop-badge a, .cloud-desktop-links a, .cloud-desktop-compact-nav a { color: inherit; text-underline-offset: .16em; }
.cloud-desktop-links { display: grid; gap: .2rem; margin-top: .5rem; }
.cloud-desktop-compact-nav { display: none; gap: .6rem; flex-wrap: wrap; font-size: .85rem; }
@media (max-width: 850px) { .cloud-desktop-compact-nav { display: flex; } }
.cloud-desktop-signed-out { max-width: 38rem; margin: 15vh auto; padding: 1.5rem; }
`;
const js = "text/javascript; charset=utf-8";
const assets = new Map<string, [string, string]>([
  ["/desktop", ["text/html; charset=utf-8", shell]],
  ["/desktop/", ["text/html; charset=utf-8", shell]],
  ["/desktop/styles.css", ["text/css; charset=utf-8", styles]],
  ["/desktop/language.mjs", [js, language]],
  ["/desktop/daily-brief.mjs", [js, brief]], ["/desktop/daily-brief.css", ["text/css; charset=utf-8", briefStyles]],
  ["/desktop/app.js", [js, app]],
  ["/desktop/cloud-dashboard.mjs", [js, adapter]],
  ["/desktop/domain.mjs", [js, domain]],
]);

export function desktopAsset(path: string, live = false): [string, string] | undefined {
  const asset = assets.get(path);
  if (!live || !asset || (path !== "/desktop" && path !== "/desktop/")) return asset;
  return [asset[0], asset[1].replace(/<p class="cloud-desktop-badge cloud-snapshot-label">[^<]*<\/p>/, "")
    .replace("Private desktop preview", "Private desktop reader").replace("Reviewed snapshot, not live RSS. ", "")
    .replaceAll('<a href="/catalog">Text catalog</a>', "")
    .replace(' <a href="/catalog">Search the full cloud catalog</a>.', "")];
}

export function desktopAssetResponse([type, body]: [string, string]): Response {
  return privateAssetResponse(body, type);
}
