const CACHE_NAME = "cg-signal-mobile-v40";
const SHELL = ["./", "./index.html", "./styles.css?v=20261227-v40", "./app.js?v=20261227-v40", "./domain.mjs?v=20261227-v40", "./feed-list.mjs?v=20261227-v40", "./language.mjs?v=20261227-v40", "./pins.mjs?v=20261227-v40", "./pairing.mjs?v=20261227-v40", "./pin-sync.mjs?v=20261227-v40", "./mobile-view.mjs?v=20261227-v40", "./sw.js?v=20261227-v40", "./daily-brief.mjs?v=20261227-v40", "./daily-brief.css?v=20261227-v40", "./manifest.json", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", (event) => {
  // The browser's HTTP cache may still contain the previous index even
  // though the application cache has a new name. Install one fresh shell.
  const requests = SHELL.map(path => new Request(path, { cache: "reload" }));
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(requests)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => /^cg-signal-mobile-v\d+$/.test(key) && key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const scope = new URL("./", self.location.href).pathname;
  const reader = event.request.mode === "navigate" && (url.pathname === scope || url.pathname === scope + "index.html");
  const network = reader ? fetch(event.request, { cache: "no-cache" }) : fetch(event.request);

  event.respondWith(
    network
      .then(async (response) => {
        // Language and filters are read by the app from the address. Keep
        // a single installed document for every offline reader URL.
        if (response.ok && !reader) {
          try {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(event.request, response.clone());
          } catch {
            // Keep the successful online response even when storage is unavailable.
          }
        }
        return response;
      })
      .catch(async () => {
        // An older worker can finish a request after activation. Read only
        // this release, even when other apps share the site's Cache Storage.
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(reader ? "./" : event.request);
        if (!cached && (url.pathname === scope + "feed.json" || url.pathname.startsWith(scope + "thumbnails/"))) {
          // A new release may go offline before it sees the feed or every
          // thumbnail. Let the app use saved data and its image placeholder.
          return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
        }
        if (!cached) return Response.error();
        if (!url.pathname.endsWith("/feed.json")) return cached;
        // A cached 200 is not evidence that the online publisher was reached.
        const headers = new Headers(cached.headers);
        headers.set("X-CG-Signal-Offline", "1");
        return new Response(cached.body, { status: cached.status, headers });
      }),
  );
});
