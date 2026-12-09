import { thumbnailReferenceIsValid } from "../../../static/domain.mjs";

export function isReaderSnapshotPath(path: string): boolean {
  return path === "/feed.json" || path === "/briefing.json" ||
    (path.startsWith("/thumbnails/") && thumbnailReferenceIsValid(path.slice(1)));
}

export async function snapshotAsset(assets: Fetcher, path: string): Promise<Response> {
  // Never forward cookies, Access assertions, range or conditional headers.
  const asset = await assets.fetch(new Request(`https://snapshot.invalid${path}`));
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow" };
  if (!asset.ok) {
    await asset.body?.cancel();
    return Response.json({ error: "Not found" }, { status: 404, headers });
  }
  const type = path.endsWith(".json") ? "application/json; charset=utf-8" :
    path.endsWith(".jpg") ? "image/jpeg" : path.endsWith(".png") ? "image/png" : "image/webp";
  return new Response(asset.body, { headers: { ...headers, "Content-Type": type,
    ...(path === "/feed.json" ? { "X-CG-Signal-Snapshot": "1" } : {}) } });
}
