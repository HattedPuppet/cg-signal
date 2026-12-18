interface ArticlePreview {
  source_id: string;
  saved?: boolean;
  title: string;
  source_name: string;
  published_at: string;
  topic: string;
  topic_tags: string[];
  software_tags: string[];
  publisherLink?: string;
}

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string) => text.replace(/[&<>"']/g, character => entities[character]);

function article(item: ArticlePreview, query: string, savedOnly: boolean, textView: boolean): string {
  const date = item.published_at.slice(0, 10);
  const terms = [...new Set([item.topic, ...item.software_tags, ...item.topic_tags].filter(Boolean))].slice(0, 12);
  return `<li><article>
    <p class="byline">${escape(item.source_name)} <span aria-hidden="true">·</span> <time datetime="${escape(date)}">${escape(date)}</time></p>
    <h2>${item.publisherLink ? `<a href="${escape(item.publisherLink)}" rel="noreferrer">${escape(item.title)}</a>` : escape(item.title)}</h2>
    ${terms.length ? `<ul class="tags" aria-label="Tags">${terms.map(tag => `<li>${escape(tag)}</li>`).join("")}</ul>` : ""}
    ${item.publisherLink ? `<form class="bookmark" action="/catalog/saved" method="post">
      <input type="hidden" name="source_id" value="${escape(item.source_id)}">
      <input type="hidden" name="url" value="${escape(item.publisherLink)}">
      <input type="hidden" name="q" value="${escape(query)}">
      ${savedOnly ? '<input type="hidden" name="saved" value="1">' : ""}
      ${textView ? '<input type="hidden" name="text_view" value="1">' : ""}
      <button name="action" value="${item.saved ? "unsave" : "save"}">${item.saved ? "Remove from saved" : "Save article"}</button>
    </form>` : ""}
  </article></li>`;
}

export function catalogPage({ materials, nextCursor, query, savedOnly = false, path = "/", desktopPreview = false, error }: {
  materials: ArticlePreview[];
  nextCursor: string | null;
  query: string;
  savedOnly?: boolean;
  path?: "/" | "/catalog";
  desktopPreview?: boolean;
  error?: string;
}): Response {
  const params = new URLSearchParams({ q: query });
  if (savedOnly) params.set("saved", "1");
  if (nextCursor) params.set("cursor", nextCursor);
  const next = nextCursor ? `${path}?${params}` : "";
  const statusText = error ?? (materials.length === 0 ? "No matching articles." :
    `Showing ${materials.length} ${materials.length === 1 ? "article" : "articles"} on this page${next ? " — more available" : ""}.`);
  return privateHtml(`<!doctype html>
<html lang="en"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow"><title>CG Signal — Private Catalog</title>
  <style>
    :root { color-scheme: light dark; font: 100%/1.55 system-ui, sans-serif; }
    body { margin: 0; }
    main { max-width: 48rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; overflow-wrap: anywhere; }
    h1 { line-height: 1.18; margin: .25rem 0 .6rem; }
    h2 { font-size: 1.2rem; line-height: 1.35; margin: .2rem 0; }
    .eyebrow { font-size: .8rem; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; }
    .search-form { display: grid; gap: .3rem; margin: 1.5rem 0 1rem; }
    .bookmark { margin-block-start: .6rem; }
    .views { display: flex; flex-wrap: wrap; gap: .8rem; }
    .controls { display: flex; flex-wrap: wrap; gap: .6rem; align-items: center; }
    input, button { font: inherit; box-sizing: border-box; min-height: 2.75rem; padding: .35rem .65rem; }
    input { flex: 1 1 13rem; min-width: 0; }
    a { text-underline-offset: .18em; }
    :focus-visible { outline: 3px solid Highlight; outline-offset: 3px; }
    .results, .tags { list-style: none; padding: 0; margin: 0; }
    article { padding: 1rem 0; border-block-start: 1px solid color-mix(in srgb, CanvasText 25%, transparent); }
    .byline { margin: 0; font-size: .9rem; }
    .tags { display: flex; flex-wrap: wrap; gap: .35rem; margin-top: .55rem; }
    .tags li { padding: .12rem .45rem; border-radius: .25rem; font-size: .85rem; background: color-mix(in srgb, CanvasText 9%, Canvas); }
    nav { margin-top: 1rem; }
  </style>
</head><body><main>
  <header><p class="eyebrow">CG Signal</p><h1>Private catalog</h1><p>Browse source articles and search by title, publisher, or tag.</p></header>
  <nav class="views" aria-label="Catalog views"><a href="${path}"${savedOnly ? "" : ' aria-current="page"'}>All articles</a><a href="${path}?saved=1"${savedOnly ? ' aria-current="page"' : ""}>Saved articles</a><a href="/api/v1/saved" download="cg-signal-saved.json">Export saved</a><a href="/catalog/saved/restore">Restore saved</a>${path === "/catalog" ? '<a href="/">Phone reader</a>' : ""}${desktopPreview ? '<a href="/desktop">Desktop dashboard</a>' : ""}</nav>
  <form class="search-form" action="${path}" method="get" role="search">
    ${savedOnly ? '<input type="hidden" name="saved" value="1">' : ""}
    <label for="q">Search articles</label>
    <div class="controls"><input type="search" id="q" name="q" value="${escape(query)}" maxlength="120" autocomplete="off"><button type="submit">Search</button>${query ? `<a href="${path}${savedOnly ? "?saved=1" : ""}">Clear</a>` : ""}</div>
  </form>
  <p>${escape(statusText)}</p>
  ${materials.length ? `<ul class="results" aria-label="Search results">${materials.map(item => article(item, query, savedOnly, path === "/catalog")).join("")}</ul>` : ""}
  ${next ? `<nav aria-label="Catalog pages"><a rel="next" href="${escape(next)}">Next page</a></nav>` : ""}
</main></body></html>`, error ? 400 : 200);
}

export function savedRestorePage(status = 200, message = "", live = false): Response {
  return privateHtml(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Restore saved articles — CG Signal</title>
<style>:root{color-scheme:light dark;font:100%/1.55 system-ui,sans-serif}main{max-width:42rem;margin:2rem auto;padding:0 1rem}textarea{width:100%;box-sizing:border-box;font:inherit;display:block}button{font:inherit;margin-top:1rem}</style>
</head><body><main><p>${live ? '<a href="/">Back to CG Signal</a>' : '<a href="/?saved=1">Back to saved articles</a>'}</p><h1>Restore saved articles</h1>
<p>Paste a saved-items JSON export. Restoring adds matching articles and does not remove your current saves.</p>
${message ? `<p role="status">${escape(message)}</p>` : ""}
<form method="post" action="/catalog/saved/restore"><p><label for="saved-json">Saved-items JSON</label></p>
<textarea id="saved-json" name="saved_json" rows="10" autocomplete="off" required></textarea>
<button type="submit">Add these saves to the catalog</button></form></main></body></html>`, status);
}

function privateHtml(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      // Same-origin form navigations must retain their Origin for the write check.
      // Publisher links still explicitly suppress the referrer.
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
