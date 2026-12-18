import type { AuthorizeCatalog } from "./catalog-access.ts";
import { catalogPage, savedRestorePage } from "./catalog-page.ts";
import { hasMobileAsset, mobileAsset } from "./mobile-assets.ts";
import { mobileFeed } from "./mobile-feed.ts";
import { isReaderSnapshotPath, snapshotAsset } from "./mobile-snapshot.ts";
import { desktopAsset, desktopAssetResponse } from "./desktop-assets.ts";
import { fetchBookmarkRecord, releaseAsset, type FetchRelease } from "./github-release.ts";

const MAX_BATCH = 25;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const PAGE_SIZE = 40;
const SAVED_LIMIT = 250;
const CLOCK_SKEW_MS = 10 * 60 * 1000;
const columns = ["source_id", "url", "collector_id", "source_name", "title", "published_at", "lane", "topic"] as const;
const bounds = [200, 2048, 200, 300, 5000, 32, 120, 120];
type RecordFields = Record<(typeof columns)[number], string>;
type CatalogRow = RecordFields & { topic_tags: string; software_tags: string };
type CatalogRecord = RecordFields & { topic_tags: string[]; software_tags: string[] };
type Cursor = [publishedAt: string, sourceId: string, url: string];
type Bookmark = Pick<CatalogRecord, "source_id" | "url">;
const bookmarkMatch = `EXISTS (SELECT 1 FROM catalog_bookmarks AS b
    WHERE b.source_id = collector_materials.source_id AND b.url = collector_materials.url)`;

const writeColumns = [...columns, "topic_tags", "software_tags", "snapshot_at", "search_text"];
const upsert = `INSERT INTO collector_materials (${writeColumns.join(", ")})
  VALUES (${writeColumns.map(() => "?").join(", ")})
  ON CONFLICT (source_id, url) DO UPDATE SET
  ${writeColumns.slice(2).map(field => `${field} = excluded.${field}`).join(", ")}
  WHERE excluded.snapshot_at > collector_materials.snapshot_at`;

class InputError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function catalogResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return Response.json(body, { status, headers: { ...headers, "Cache-Control": "private, no-store" } });
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new InputError("Expected an object");
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number, required = true): value is string {
  return typeof value === "string" && (value.length <= max || [...value].length <= max) &&
    !value.includes("\0") && (!required || !!value.trim());
}

function timestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}\+00:00$/.test(value)) return false;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 23) === value.slice(0, 23);
}

function httpUrl(value: unknown): value is string {
  if (!text(value, 2048) || /[\s\x00-\x1f\x7f\\]/.test(value) || !/^https?:\/\//.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

function tags(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 32 && value.every(item => text(item, 120));
}

function normalized(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

function contentType(request: Request | Response): string | undefined {
  return request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
}

async function readTextBody(request: Request | Response, maxBytes: number): Promise<string> {
  const reader = request.body?.getReader();
  if (!reader) throw new InputError("Expected a request body");
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let size = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new InputError("Batch body too large", 413);
      }
      body += decoder.decode(value, { stream: true });
    }
    return body + decoder.decode();
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("Invalid request body");
  } finally {
    reader.releaseLock();
  }
}

async function jsonBody(request: Request): Promise<unknown> {
  if (contentType(request) !== "application/json") throw new InputError("Expected application/json", 415);
  return parseJson(await readTextBody(request, MAX_BODY_BYTES));
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new InputError("Invalid JSON body");
  }
}

function validateRecord(value: unknown, snapshot: number): CatalogRecord {
  const row = object(value);
  if (
    Object.keys(row).length !== columns.length + 2 ||
    !columns.every((key, index) => Object.hasOwn(row, key) && text(row[key], bounds[index], key !== "topic")) ||
    !httpUrl(row.url) || !timestamp(row.published_at) || Date.parse(row.published_at) > snapshot + CLOCK_SKEW_MS ||
    !Object.hasOwn(row, "topic_tags") || !tags(row.topic_tags) ||
    !Object.hasOwn(row, "software_tags") || !tags(row.software_tags)
  ) throw new InputError("Invalid catalog record");
  return row as CatalogRecord;
}

async function ingest(request: Request, db: D1Database): Promise<Response> {
  const body = object(await jsonBody(request));
  if (
    Object.keys(body).length !== 3 || body.version !== 1 || !timestamp(body.snapshot_at) ||
    Date.parse(body.snapshot_at) > Date.now() + CLOCK_SKEW_MS ||
    !Array.isArray(body.records) || !body.records.length || body.records.length > MAX_BATCH
  ) throw new InputError("Invalid version 1 catalog batch");

  const records = body.records.map((record: unknown) => validateRecord(record, Date.parse(body.snapshot_at as string)));
  const keys = records.map(({ source_id, url }) => JSON.stringify([source_id, url]));
  if (new Set(keys).size !== keys.length) throw new InputError("Duplicate source URL in batch");

  const statement = db.prepare(upsert);
  const results = await db.batch(records.map(record => bindRecord(statement, record, body.snapshot_at as string)));
  if (results.some(result => !result.success)) throw new Error("D1 batch failed");
  const changed = results.reduce((sum, result) => sum + result.meta.changes, 0);
  return catalogResponse({ received: records.length, changed });
}

function bindRecord(statement: D1PreparedStatement, record: CatalogRecord, snapshotAt: string) {
  return statement.bind(
    ...columns.map(column => record[column]), JSON.stringify(record.topic_tags), JSON.stringify(record.software_tags),
    snapshotAt, normalized([record.title, record.source_name, record.lane, record.topic, ...record.topic_tags, ...record.software_tags].join(" ")),
  );
}

async function saveReleaseBookmark(db: D1Database, key: Bookmark, saved: boolean, release?: FetchRelease) {
  try {
    return await setSaved(db, key, saved);
  } catch (error) {
    if (!release || !saved || !(error instanceof InputError) || error.status !== 404) throw error;
  }
  const response = await fetchBookmarkRecord(release, key.source_id, key.url);
  if (response.status !== 200 || contentType(response) !== "application/json") {
    await response.body?.cancel();
    throw new InputError(response.status === 404 ? "Article is no longer in the published feed" : "Published article unavailable", response.status === 404 ? 404 : 502);
  }
  let record: CatalogRecord;
  try {
    record = validateRecord(parseJson(await readTextBody(response, 32 * 1024)), Date.now());
    if (record.source_id !== key.source_id || record.url !== key.url) throw new Error("Mismatched release record");
  } catch {
    throw new InputError("Published article unavailable", 502);
  }
  const insert = db.prepare(upsert.split("ON CONFLICT")[0] + "ON CONFLICT (source_id, url) DO NOTHING");
  const snapshotAt = new Date().toISOString().slice(0, -1) + "000+00:00";
  await bindRecord(insert, record, snapshotAt).run();
  return setSaved(db, key, true);
}

function encodeCursor({ published_at, source_id, url }: CatalogRow): string {
  const bytes = new TextEncoder().encode(JSON.stringify([published_at, source_id, url]));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeCursor(value: string): Cursor {
  try {
    if (value.length > 15000 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
    const bytes = Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt(0));
    const cursor: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
    if (Array.isArray(cursor) && cursor.length === 3) {
      const [date, source, url] = cursor;
      if (timestamp(date) && text(source, 200) && httpUrl(url)) return [date, source, url];
    }
  } catch { /* malformed cursor */ }
  throw new InputError("Invalid catalog cursor");
}

function bookmark(sourceId: unknown, url: unknown): Bookmark {
  if (!text(sourceId, 200) || !httpUrl(url)) throw new InputError("Invalid article key");
  return { source_id: sourceId, url };
}

function sameOrigin(request: Request, url: URL): void {
  if (request.headers.get("Origin") !== url.origin) throw new InputError("Same-origin request required", 403);
}

async function setSaved(db: D1Database, key: Bookmark, saved: boolean): Promise<void> {
  const params = [key.source_id, key.url];
  if (!saved) {
    await db.prepare("DELETE FROM catalog_bookmarks WHERE source_id = ?1 AND url = ?2").bind(...params).run();
    return;
  }
  const [change, check] = await db.batch<{ present: number; saved: number }>([
    db.prepare(`INSERT INTO catalog_bookmarks (source_id, url)
      SELECT source_id, url FROM collector_materials
      WHERE source_id = ?1 AND url = ?2 AND (SELECT count(*) FROM catalog_bookmarks) < ${SAVED_LIMIT}
      ON CONFLICT (source_id, url) DO NOTHING`).bind(...params),
    db.prepare(`SELECT EXISTS (SELECT 1 FROM collector_materials WHERE source_id = ?1 AND url = ?2) AS present,
      EXISTS (SELECT 1 FROM catalog_bookmarks WHERE source_id = ?1 AND url = ?2) AS saved`).bind(...params),
  ]);
  if (!change.success || !check.success) throw new Error("Bookmark write failed");
  if (!check.results[0]?.present) throw new InputError("Article not found", 404);
  if (!check.results[0].saved) throw new InputError("Saved-item limit reached", 409);
}

async function restoreSaved(db: D1Database, input: unknown): Promise<{ received: number; added: number }> {
  const data = object(input);
  if (Object.keys(data).length !== 2 || data.version !== 1 || !Array.isArray(data.saved) || data.saved.length > SAVED_LIMIT) {
    throw new InputError("Invalid saved-items export");
  }
  const entries = data.saved.map(entry => {
    const value = object(entry);
    if (Object.keys(value).length !== 2) throw new InputError("Invalid saved article key");
    return bookmark(value.source_id, value.url);
  });
  if (new Set(entries.map(entry => JSON.stringify(entry))).size !== entries.length) {
    throw new InputError("Duplicate keys in saved-items export");
  }
  const wanted = JSON.stringify(entries);
  const incoming = `WITH incoming AS (SELECT value->>'source_id' AS source_id, value->>'url' AS url FROM json_each(?1)),
    matched AS (SELECT c.source_id, c.url FROM collector_materials c JOIN incoming i USING (source_id, url)),
    novel AS (SELECT m.source_id, m.url FROM matched m LEFT JOIN catalog_bookmarks b USING (source_id, url) WHERE b.source_id IS NULL)`;
  const [check, write] = await db.batch<{ known: number; novel: number; existing: number }>([
    db.prepare(`${incoming} SELECT (SELECT count(*) FROM matched) AS known,
      (SELECT count(*) FROM novel) AS novel, (SELECT count(*) FROM catalog_bookmarks) AS existing`).bind(wanted),
    db.prepare(`${incoming} INSERT INTO catalog_bookmarks (source_id, url) SELECT source_id, url FROM novel
      WHERE (SELECT count(*) FROM matched) = ?2
      AND (SELECT count(*) FROM novel) + (SELECT count(*) FROM catalog_bookmarks) <= ${SAVED_LIMIT}`).bind(wanted, entries.length),
  ]);
  const counts = check.results[0];
  if (!check.success || !write.success || !counts) throw new Error("Bookmark restore failed");
  if (counts.known !== entries.length) throw new InputError("Export contains articles not in this catalog", 409);
  if (counts.novel + counts.existing > SAVED_LIMIT) throw new InputError("Saved-item limit reached", 409);
  return { received: entries.length, added: write.meta.changes };
}

async function search(url: URL, db: D1Database, page: boolean) {
  const raw = url.searchParams.get("q") ?? "";
  if (!text(raw, 120, false)) throw new InputError("Invalid catalog query");
  const cursorParam = url.searchParams.get("cursor");
  const cursor = cursorParam === null ? null : decodeCursor(cursorParam);
  const savedOnly = page && url.searchParams.get("saved") === "1";
  const { results } = await db.prepare(`SELECT ${columns.join(", ")}, topic_tags, software_tags${page ? `, ${bookmarkMatch} AS bookmarked` : ""}
    FROM collector_materials WHERE instr(search_text, ?1) > 0
    ${savedOnly ? `AND ${bookmarkMatch}` : ""}
    ${cursor ? "AND (published_at < ?2 OR (published_at = ?2 AND (source_id, url) > (?3, ?4)))" : ""}
    ORDER BY published_at DESC, source_id, url LIMIT ${PAGE_SIZE + 1}`)
    .bind(normalized(raw), ...(cursor ?? [])).all<CatalogRow & { bookmarked?: number }>();
  const items = results.slice(0, PAGE_SIZE);
  return {
    materials: items.map(({ bookmarked, ...row }): CatalogRecord & { saved?: boolean } => ({
      ...row, topic_tags: JSON.parse(row.topic_tags), software_tags: JSON.parse(row.software_tags),
      ...(page ? { saved: bookmarked === 1 } : {}),
    })),
    next_cursor: results.length > PAGE_SIZE ? encodeCursor(items[PAGE_SIZE - 1]) : null,
  };
}

export function privateCatalog(authorize: AuthorizeCatalog, phoneView = false) {
  return async (request: Request, db: D1Database, snapshot?: Fetcher, release?: FetchRelease): Promise<Response> => {
    const url = new URL(request.url);
    const page = url.pathname === "/catalog" || (!phoneView && url.pathname === "/");
    const asset = phoneView && hasMobileAsset(url.pathname);
    const publishedFeed = !!(release || snapshot);
    const desktop = phoneView && publishedFeed ? desktopAsset(url.pathname, !!release) : undefined;
    const feed = phoneView && url.pathname === "/feed.json";
    const snapshotPath = phoneView && publishedFeed && isReaderSnapshotPath(url.pathname);
    const savedFeed = phoneView && url.pathname === "/api/v1/saved/feed";
    const write = url.pathname === "/internal/catalog/snapshots";
    const savedApi = url.pathname === "/api/v1/saved";
    const saveForm = url.pathname === "/catalog/saved";
    const restore = url.pathname === "/api/v1/saved/restore";
    const restoreForm = url.pathname === "/catalog/saved/restore";
    if (!asset && !desktop && !feed && !snapshotPath && !savedFeed && !write && !page && !savedApi && !saveForm && !restore && !restoreForm && url.pathname !== "/api/v1/materials") {
      return catalogResponse({ error: "Not found" }, 404);
    }
    const methods = savedApi ? ["GET", "PUT"] : restoreForm ? ["GET", "POST"] : write || restore || saveForm ? ["POST"] : ["GET"];
    try {
      if (!await authorize(request, write ? "collector" : "reader")) {
        return catalogResponse({ error: "Unauthorized" }, 401);
      }
      if (!methods.includes(request.method)) {
        return catalogResponse({ error: "Method not allowed" }, 405, { Allow: methods.join(", ") });
      }
      if (release && url.pathname === "/catalog") {
        return new Response(null, { status: 303, headers: { Location: "/", "Cache-Control": "private, no-store" } });
      }
      if (asset) return mobileAsset(url.pathname, publishedFeed, !!release);
      if (desktop) return desktopAssetResponse(desktop);
      if (release && snapshotPath) return await releaseAsset(release, url.pathname);
      if (snapshot && snapshotPath) return await snapshotAsset(snapshot, url.pathname);
      if (feed || savedFeed) return catalogResponse(await mobileFeed(db, { savedOnly: savedFeed }));
      if (write) return await ingest(request, db);
      if (savedApi && request.method === "GET") {
        const { results } = await db.prepare("SELECT source_id, url FROM catalog_bookmarks ORDER BY source_id, url").all<Bookmark>();
        return catalogResponse({ version: 1, saved: results });
      }
      if (restoreForm && request.method === "GET") return savedRestorePage(200, "", !!release);
      if (savedApi || restore || saveForm || restoreForm) {
        sameOrigin(request, url);
        if (restore) return catalogResponse(await restoreSaved(db, await jsonBody(request)));
        if (restoreForm) {
          if (contentType(request) !== "application/x-www-form-urlencoded") throw new InputError("Expected form data", 415);
          const form = new URLSearchParams(await readTextBody(request, MAX_BODY_BYTES));
          const { received, added } = await restoreSaved(db, parseJson(form.get("saved_json") ?? ""));
          return savedRestorePage(200, `Added ${added} of ${received} saved items. Existing saves were kept.`, !!release);
        }
        if (saveForm) {
          if (contentType(request) !== "application/x-www-form-urlencoded") throw new InputError("Expected form data", 415);
          const form = new URLSearchParams(await readTextBody(request, 32 * 1024));
          const saved = form.get("action");
          const query = form.get("q") ?? "";
          if ((saved !== "save" && saved !== "unsave") || !text(query, 120, false)) throw new InputError("Invalid save request");
          await setSaved(db, bookmark(form.get("source_id"), form.get("url")), saved === "save");
          const next = new URLSearchParams();
          if (query) next.set("q", query);
          if (form.get("saved") === "1") next.set("saved", "1");
          const path = phoneView && form.get("text_view") === "1" ? "/catalog" : "/";
          return new Response(null, { status: 303, headers: { Location: next.size ? `${path}?${next}` : path, "Cache-Control": "private, no-store" } });
        }
        const value = object(await jsonBody(request));
        if (Object.keys(value).length !== 3 || typeof value.saved !== "boolean") throw new InputError("Invalid save request");
        await saveReleaseBookmark(db, bookmark(value.source_id, value.url), value.saved, release);
        return catalogResponse({ saved: value.saved });
      }
      const result = await search(url, db, page);
      if (!page) return catalogResponse(result);
      return catalogPage({
        query: url.searchParams.get("q") ?? "",
        materials: result.materials.map(row => ({ ...row, publisherLink: httpUrl(row.url) ? row.url : undefined })),
        nextCursor: result.next_cursor,
        savedOnly: url.searchParams.get("saved") === "1",
        path: phoneView ? "/catalog" : "/",
        desktopPreview: phoneView && publishedFeed,
      });
    } catch (error) {
      if (error instanceof InputError) {
        if (page) return catalogPage({ materials: [], nextCursor: null, query: "", error: error.message, path: phoneView ? "/catalog" : "/", desktopPreview: phoneView && publishedFeed });
        if (restoreForm) return savedRestorePage(error.status, error.message, !!release);
        return catalogResponse({ error: error.message }, error.status);
      }
      return catalogResponse({ error: "Catalog unavailable" }, 503);
    }
  };
}
