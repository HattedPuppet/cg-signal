import mobileHtml from "../../../mobile/site/index.html?raw";
import mobileCss from "../../../mobile/site/styles.css?raw";
import app from "../../../mobile/site/app.js?raw";
import view from "../../../static/mobile-view.mjs?raw";
import pins from "../../../static/pins.mjs?raw";
import list from "../../../mobile/site/feed-list.mjs?raw";
import language from "../../../static/language.mjs?raw";
import controls from "../../../static/reader-controls.mjs?raw";
import domain from "../../../static/domain.mjs?raw";
import icon from "../../../static/icon.svg?raw";
import icon180 from "../../../static/icon-180.png?inline";
import icon192 from "../../../static/icon-192.png?inline";
import icon512 from "../../../static/icon-512.png?inline";

const mobileShell = mobileHtml
  // This signed-in reader sends its own headers, including any snapshot image hosts.
  .replace(/<meta http-equiv="Content-Security-Policy"[^>]+>/, "")
  .replace('<meta name="referrer" content="no-referrer" />', "")
  .replace('<meta charset="utf-8" />', '<meta charset="utf-8" /><meta name="cg-signal-private" content="1" />')
  .replace(/<meta name="description"[^>]+>/, '<meta name="description" content="Your signed-in creative-tech catalog." />')
  .replace('<title>CG Signal Mobile</title>', '<title>CG Signal — Private Catalog</title>')
  .replace('href="./favicon.ico"', 'href="./icon.svg" type="image/svg+xml"')
  .replace(' sizes="any"', '')
  .replace('<link rel="manifest" href="./manifest.json" />',
    '<link rel="manifest" href="./manifest.json" crossorigin="use-credentials" />')
  .replace('aria-label="CG Signal Mobile home"', 'aria-label="CG Signal private catalog home"')
  .replace('<small>Mobile</small>', '<small>Private</small>')
  .replace(/<section id="pin-tools"[\s\S]*?<\/section>/, "")
  .replace(/\s*<button id="install-button"[^>]*>[\s\S]*?<\/button>/, "")
  .replace('Older stories stay available on desktop', 'Choose how much of the catalog to show')
  .replace('In this browser', 'For this session')
  .replace('Choose which published sources appear on this device. These preferences stay in your browser and are never sent to GitHub or your desktop.',
    'Choose which catalog sources to display in this tab. This does not change collection or remove any articles.')
  .replace(/<section class="mobile-boundary"[\s\S]*?<\/section>/, `
      <section class="mobile-boundary private-boundary" aria-label="Private catalog tools">
        <span aria-hidden="true">◎</span><div>
          <strong>Private Cloudflare catalog</strong>
          <p>Saved articles sync between your signed-in devices. The feed is not stored for offline use.</p>
          <div class="catalog-links">
            <a href="./api/v1/saved" download="cg-signal-saved.json">Export saved</a>
            <a href="./catalog/saved/restore">Restore saved</a>
            <a href="./catalog">Text view</a>
            <a href="./cdn-cgi/access/logout">Sign out</a>
          </div>
        </div>
      </section>`);

const privateCss = `
/* Cloudflare catalog-only: better contrast and spacing for the support links. */
.private-boundary strong { font-size: .85rem; }
.private-boundary p { font-size: .75rem; }
.catalog-links { display: flex; flex-wrap: wrap; gap: .5rem .9rem; margin-top: .55rem; }
.catalog-links a { color: inherit; text-underline-offset: .16em; font-size: .76rem; font-weight: 650; }
.staging-context { margin: .65rem 12px 0; color: var(--muted); font-size: .78rem; }
.story-related { color: var(--muted); font-size: .8rem; margin: .45rem 0; }
.story-related summary { cursor: pointer; }
.story-related ul { margin: .4rem 0; padding-inline-start: 1.2rem; }
.story-related li + li { margin-top: .35rem; }
.story-related a { color: var(--ink); text-underline-offset: .16em; }
`;

const shell = mobileShell.replace('<div id="notice"', '<p class="staging-context">Private preview · Coverage is limited to sources already in this catalog.</p><div id="notice"');
const snapshotShell = mobileShell
  .replace('name="cg-signal-private" content="1"', 'name="cg-signal-private" content="snapshot"')
  .replace('<a href="./catalog">Text view</a>', '<a href="./desktop">Desktop dashboard</a><a href="./catalog">Text view</a><a href="./briefing.json">Morning briefing JSON</a>')
  .replace('<div id="notice"', '<p class="staging-context">Private preview · A reviewed public feed snapshot, not live collection.</p><div id="notice"');
// Android's installer can download icons separately without Access cookies.
// Reuse the existing public branding PNGs; the manifest and launch URL stay private.
const publicIcons = "https://hattedpuppet.github.io/cg-signal";
const installIcons = [180, 192, 512].map(size => `${publicIcons}/icon-${size}.png`);
const manifest = (live = false) => JSON.stringify({
  id: "/", name: "CG Signal — Private Catalog", short_name: "CG Signal", start_url: "/", scope: "/", display: "standalone",
  background_color: "#161a16", theme_color: "#161a16", prefer_related_applications: false,
  icons: [192, 512].map(size => ({ src: `${live ? publicIcons : ""}/icon-${size}.png`, sizes: `${size}x${size}`, type: "image/png", purpose: "any" })),
});

export function bookmarkToastMarkup() {
  return '<div id="bookmark-toast" class="bookmark-toast" role="status" aria-atomic="true"></div>';
}

export const bookmarkToastCss = `
.bookmark-toast {
  position: fixed;
  z-index: 210;
  inset-inline-start: 50%;
  inset-block-end: calc(16px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  width: max-content;
  max-width: calc(100vw - 32px);
  box-sizing: border-box;
  padding: 10px 15px;
  border: 1px solid #596860;
  border-radius: 10px;
  background: #1b2420;
  color: #fff;
  box-shadow: 0 6px 22px rgba(0, 0, 0, .24);
  font: 600 .875rem/1.4 system-ui, sans-serif;
  text-align: center;
  pointer-events: none;
}
.bookmark-toast:empty { opacity: 0; }
`;

const js = "text/javascript; charset=utf-8";
const textAssets = new Map<string, [string, string]>([
  ["/", ["text/html; charset=utf-8", shell]], ["/styles.css", ["text/css; charset=utf-8", mobileCss + privateCss + bookmarkToastCss]],
  ["/language.mjs", [js, language]],
  ["/reader-controls.mjs", [js, controls]],
  ["/app.js", [js, app]], ["/mobile-view.mjs", [js, view]], ["/feed-list.mjs", [js, list]], ["/pins.mjs", [js, pins]], ["/domain.mjs", [js, domain]],
  ["/manifest.json", ["application/manifest+json; charset=utf-8", manifest()]], ["/icon.svg", ["image/svg+xml", icon]],
]);
const images = new Map([["/icon-180.png", icon180], ["/icon-192.png", icon192], ["/icon-512.png", icon512]]);

export function hasMobileAsset(path: string): boolean {
  return textAssets.has(path) || images.has(path);
}

export function mobileAsset(path: string, hasSnapshot = false, live = false): Response {
  const home = live ? snapshotShell.replace('<p class="staging-context">Private preview · A reviewed public feed snapshot, not live collection.</p>', '')
    .replace('<a href="./catalog">Text view</a>', "")
    .replace('rel="apple-touch-icon" href="./icon-180.png"', `rel="apple-touch-icon" href="${installIcons[0]}"`) : snapshotShell;
  const text = path === "/" && hasSnapshot ? ["text/html; charset=utf-8", home]
    : path === "/manifest.json" && live ? ["application/manifest+json; charset=utf-8", manifest(true)] : textAssets.get(path);
  const image = images.get(path);
  const [type, data] = text ?? ["image/png", image?.split(",", 2)[1] ?? ""];
  const body = text ? data : Uint8Array.from(atob(data), character => character.charCodeAt(0));
  return privateAssetResponse(body, type, live && path === "/" ? installIcons : []);
}

export function privateAssetResponse(body: string | Uint8Array<ArrayBuffer>, type: string, extraImages: readonly string[] = []): Response {
  return new Response(body, { headers: {
    "Content-Type": type,
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src ${["'self'", ...extraImages].join(" ")}; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    "Referrer-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
  } });
}
