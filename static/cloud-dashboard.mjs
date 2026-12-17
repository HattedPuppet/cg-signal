// Back the original desktop UI with the same private snapshot and bookmark
// keys as the phone reader. The desktop Python APIs are never called here.
import { articleIsPublishable, articleSourceIds, feedPayloadIsStructurallyCompatible, compileSearch } from "./domain.mjs";

const key = ({ source_id, url }) => JSON.stringify([source_id, url]);
const order = (a, b) => Date.parse(b.published_at) - Date.parse(a.published_at) || a.id.localeCompare(b.id);
const json = value => Response.json(value);

export function cloudDashboard(stopOnDenial) {
  let feed, feedRead, ended = false;
  let muted = new Set();
  // Key by publisher URL, not by the view-specific article ID. Legacy IDs
  // remain intact in the snapshot; the archive uses the catalog projection.
  const confirmed = new Map();
  let bookmarkRevision = 0;
  const session = new AbortController();

  function close() {
    ended = true;
    session.abort();
    feed = undefined;
    confirmed.clear();
    muted.clear();
  }

  async function request(path, init = {}) {
    if (ended) throw new Error("Sign in required");
    const response = await fetch(path, { ...init, cache: "no-store", redirect: "manual",
      signal: AbortSignal.any([session.signal, AbortSignal.timeout(20000)]) });
    if (response.status === 401 || response.status === 403 || response.type === "opaqueredirect") {
      close();
      stopOnDenial();
      throw new Error("Sign in required");
    }
    if (!response.ok) {
      const error = new Error(`Catalog request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return response;
  }

  function readFeed(refresh = false) {
    if (ended) return Promise.reject(new Error("Sign in required"));
    // Library navigation must not join a potentially failing background refresh.
    if (feed && !refresh) return Promise.resolve(feed);
    if (feedRead) return feedRead;
    feedRead = (async () => {
      const response = await request("/feed.json");
      if (response.headers.get("X-CG-Signal-Snapshot") !== "1") throw new Error("Snapshot unavailable");
      const payload = await response.json();
      if (ended || !feedPayloadIsStructurallyCompatible(payload)) throw new Error("Snapshot unavailable");
      const sources = new Map(payload.sources.map(source => [source.id, source]));
      const articles = payload.articles.filter(article => articleIsPublishable(article)).map(article => ({
        ...article,
        sources: article.sources?.length ? article.sources : [sources.get(article.source_id) ?? {
          id: article.source_id, name: article.source, accent: article.accent || "#7fa9ff", site: article.source_site || "",
        }],
      }));
      feed = { ...payload, articles, warnings: payload.unavailable_sources || [], history_count: articles.length };
      return feed;
    })().catch(error => {
      // The release and bookmark store fail independently. Give the library
      // an empty Latest view on cold start, never a substitute for Access.
      if (ended || feed) throw error;
      feed = { feed_schema_version: 2, generated_at: "1970-01-01T00:00:00Z",
        articles: [], sources: [], history_count: 0, releaseUnavailable: true };
      return feed;
    }).finally(() => { feedRead = undefined; });
    return feedRead;
  }

  function combined(payload) {
    const articles = [...payload.articles];
    const current = new Set(articles.map(key));
    for (const [id, article] of confirmed) {
      if (current.has(id) || !articleIsPublishable(article)) continue;
      articles.push({ ...article, sources: [{ id: article.source_id, name: article.source, accent: article.accent }], related: [] });
    }
    return articles;
  }

  async function readState() {
    const revision = ++bookmarkRevision;
    const response = await request("/api/v1/saved/feed");
    const saved = await response.json();
    if (ended || !feedPayloadIsStructurallyCompatible(saved)) throw new Error("Saved articles unavailable");
    // A slower read must not undo a newer refresh or acknowledged write.
    // request() still processes Access denials regardless of ordering.
    if (revision === bookmarkRevision) {
      confirmed.clear();
      for (const article of saved.articles) confirmed.set(key(article), article);
    }
    // A valid saved response authorizes the Library independently of Latest.
    feed ??= { feed_schema_version: 2, generated_at: "1970-01-01T00:00:00Z",
      articles: [], sources: [], history_count: 0, releaseUnavailable: true };
    return json({ saved: summary().savedIds, muted_sources: [...muted],
      libraryOnly: feed.releaseUnavailable ? feed : undefined });
  }

  function summary(payload = feed) {
    if (ended || !payload) return { savedIds: [], savedCount: 0, sources: [], count: 0 };
    const articles = [...new Map(combined(payload).map(article => [key(article), article])).values()];
    const sources = new Map(payload.sources.map(source => [source.id, source]));
    for (const article of articles) {
      const source = sources.get(article.source_id);
      if (source?.archived) source.count++;
      else if (!source) sources.set(article.source_id, {
        id: article.source_id, name: article.source, accent: article.accent || "#7fa9ff", archived: true, count: 1,
      });
    }
    // History and the badge count bookmarks, but Latest renders every release ID.
    const savedRows = articles.filter(article => confirmed.has(key(article)));
    const savedIds = new Set(savedRows.map(article => article.id));
    for (const article of payload.articles) {
      if (confirmed.has(key(article))) savedIds.add(article.id);
    }
    return { savedIds: [...savedIds], savedCount: savedRows.length,
      count: articles.length, sources: [...sources.values()] };
  }

  async function writeBookmark(article, saved) {
    // Each click specifies one idempotent operation. Never skip a PUT based
    // on tab state: a previous response may have been lost after committing.
    const acknowledgement = await (await request("/api/v1/saved", { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source_id: article.source_id, url: article.url, saved }) })).json();
    if (ended) throw new Error("Sign in required");
    if (acknowledgement?.saved !== saved) throw new Error("Unexpected bookmark acknowledgement");
    bookmarkRevision++;
    if (saved) confirmed.set(key(article), article);
    else confirmed.delete(key(article));
  }

  async function history(params, { savedIds } = {}) {
    const payload = await readFeed();
    const articles = combined(payload);
    const q = params.get("q") || "";
    const lane = params.get("lane");
    const sources = new Set((params.get("sources") || "").split(",").filter(Boolean));
    const cutoff = Date.parse(params.get("new_after") || "");
    const offset = Math.max(0, Number(params.get("offset")) || 0);
    const limit = Math.min(60, Math.max(1, Number(params.get("limit")) || 60));
    const searchMatches = compileSearch(q, {
      isStatus: (item, value) => value === "new" ? Date.parse(item.published_at) > cutoff
        : ["saved", "library"].includes(value) && (savedIds ? savedIds.has(item.id) : confirmed.has(key(item))),
    });
    const matching = articles.filter(article => {
      if (lane && lane !== "All" && article.lane !== lane) return false;
      if (sources.size && ![...articleSourceIds(article)].some(id => sources.has(id))) return false;
      return searchMatches(article);
    }).sort(order);
    // A bookmark can have several titles or lanes. Pick its newest matching
    // card only after applying every filter, but before paginating.
    const seen = new Set();
    const filtered = matching.filter(article => {
      const id = key(article);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    return json({ articles: filtered.slice(offset, offset + limit), total: filtered.length, has_more: filtered.length > offset + limit,
      history_count: new Set(articles.map(key)).size });
  }

  return {
    close,
    summary,
    writeBookmark,
    async fetch(path, options = {}, view = {}) {
      if (ended) throw new Error("Sign in required");
      const url = new URL(path, location.origin);
      if (url.pathname === "/api/feed" || url.pathname === "/api/feed/refresh") return json(await readFeed(true));
      if (url.pathname === "/api/history") return history(url.searchParams, view);
      if (url.pathname === "/api/state") {
        if (options.method !== "POST") return readState();
        muted = new Set(JSON.parse(options.body).muted_sources);
        return json({ ok: true });
      }
      if (url.pathname === "/api/sources" && !options.method) return json({ sources: (await readFeed()).sources });
      return Response.json({ error: "Custom RSS sources are managed in the local desktop app." }, { status: 405 });
    },
  };
}
