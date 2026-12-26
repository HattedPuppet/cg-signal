const CACHE_NAME = "cg-signal-mobile-v38";
const SHELL = ["./", "./index.html", "./styles.css?v=20261227-v38", "./app.js?v=20261227-v38", "./domain.mjs?v=20261227-v38", "./feed-list.mjs?v=20261227-v38", "./language.mjs?v=20261227-v38", "./pins.mjs?v=20261227-v38", "./pairing.mjs?v=20261227-v38", "./pin-sync.mjs?v=20261227-v38", "./mobile-view.mjs?v=20261227-v38", "./sw.js?v=20261227-v38", "./daily-brief.mjs?v=20261227-v38", "./daily-brief.css?v=20261227-v38", "./manifest.json", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)));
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

  event.respondWith(
    fetch(event.request)
      .then(async (response) => {
        if (response.ok) {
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
        const cached = await cache.match(event.request);
        if (!cached && event.request.mode === "navigate") {
          const scope = new URL("./", self.location.href).pathname;
          if (url.pathname === scope || url.pathname === scope + "index.html") {
            return (await cache.match("./")) || Response.error();
          }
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
