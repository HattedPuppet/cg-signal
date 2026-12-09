import { isReaderSnapshotPath } from "./mobile-snapshot.ts";

export type FetchRelease = (request: Request) => Promise<Response>;
const RELEASE_ORIGIN = "https://hattedpuppet.github.io/cg-signal";

export function githubRelease(request: Request): Promise<Response> {
  return fetch(request);
}

function publicAsset(fetchRelease: FetchRelease, path: string): Promise<Response> {
  // Construct a new request: never send Access headers or cookies to GitHub,
  // and never follow publisher- or upstream-controlled redirects.
  return fetchRelease(new Request(RELEASE_ORIGIN + path, { redirect: "manual" }));
}

export async function releaseAsset(fetchRelease: FetchRelease, path: string): Promise<Response> {
  if (!isReaderSnapshotPath(path)) throw new Error("Unknown release asset");
  const type = path.endsWith(".json") ? "application/json" :
    path.endsWith(".jpg") ? "image/jpeg" : path.endsWith(".png") ? "image/png" : "image/webp";
  const headers = new Headers({ "Content-Type": type, "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow" });
  try {
    const response = await publicAsset(fetchRelease, path);
    if (response.status === 200 && response.headers.get("Content-Type")?.split(";")[0].trim() === type) {
      if (path === "/feed.json") headers.set("X-CG-Signal-Snapshot", "1");
      return new Response(response.body, { headers });
    }
    await response.body?.cancel();
    if (response.status === 404) return Response.json({ error: "Release asset not found" }, { headers, status: 404 });
  } catch { /* Do not relay upstream exceptions, content, or headers. */ }
  return Response.json({ error: "GitHub release unavailable" }, { headers, status: 502 });
}

export async function fetchBookmarkRecord(fetchRelease: FetchRelease, source: string, url: string): Promise<Response> {
  const bytes = new TextEncoder().encode(JSON.stringify([source, url]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const name = Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
  return publicAsset(fetchRelease, `/catalog-records/${name}.json`);
}
