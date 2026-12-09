import { BLENDER_FEED, BLENDER_LIMIT, FeedError, isCachedBlenderArticle, parseBlenderFeed, readFeedBody, type NativeArticle } from "./native-rss.ts";

import { MAX_PROBE_WINDOW_MS, MAX_VALIDATOR_AGE_MS, PRIMARY_CRON, PROBE_CRON, RETRY_CRON } from "./native-schedule.ts";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SUCCESS = "('fresh', 'not_modified')";

interface Snapshot {
  entries_seen: number;
  eligible: NativeArticle[];
  retained_ids: string[];
}
interface EarlierRun {
  etag: string;
  last_modified: string;
  snapshot_json: string;
  last_fetched_ms: number;
}
type Collection = { snapshot: Snapshot; etag: string; lastModified: string } &
  ({ status: "fresh" } | { status: "not_modified"; lastFetched: number });

type Http = (input: string, init: RequestInit) => Promise<Response>;

// Only replay a single entity tag. In particular, If-None-Match: * would
// validate the existence of a feed, not the version we actually collected.
function entityTag(value: string | null): string {
  return typeof value === "string" && value.length <= 256 && /^(?:W\/)?"[!#-~]*"$/.test(value) ? value : "";
}

function modifiedDate(value: string | null, now: number): string {
  if (typeof value !== "string" || value.length !== 29) return "";
  const time = Date.parse(value);
  return Number.isFinite(time) && time <= now && new Date(time).toUTCString() === value ? value : "";
}

function recentFullFetch(lastFetched: number, now: number): boolean {
  return Number.isSafeInteger(lastFetched) && lastFetched > 0 && lastFetched <= now && now - lastFetched < MAX_VALIDATOR_AGE_MS;
}

function validatorContext(previous: EarlierRun, now: number) {
  if (!recentFullFetch(previous.last_fetched_ms, now)) return null;
  const etag = entityTag(previous.etag);
  const lastModified = modifiedDate(previous.last_modified, previous.last_fetched_ms);
  if (!etag && !lastModified) return null;
  // A damaged or older row must not block a full fetch, or supply validators
  // whose 304 would carry forward a broken snapshot.
  let snapshot: Snapshot;
  try { snapshot = JSON.parse(previous.snapshot_json) as Snapshot; }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
  if (!snapshot || !Array.isArray(snapshot.eligible) || !snapshot.eligible.length ||
      // A skipped future-dated item can become eligible without the XML changing.
      // We didn't store its contents: re-read partial snapshots unconditionally.
      !Number.isSafeInteger(snapshot.entries_seen) || snapshot.entries_seen !== snapshot.eligible.length ||
      !snapshot.eligible.every(article => isCachedBlenderArticle(article, now)) ||
      !Array.isArray(snapshot.retained_ids) || snapshot.retained_ids.length !== Math.min(snapshot.eligible.length, BLENDER_LIMIT) ||
      !snapshot.retained_ids.every((id, index) => id === snapshot.eligible[index].id)) return null;
  return { snapshot, etag, lastModified, lastFetched: previous.last_fetched_ms };
}

async function collect(previous: EarlierRun | null, now: () => number, http: Http, notAfter: number): Promise<Collection> {
  const headers = new Headers({ Accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8" });
  const signal = AbortSignal.timeout(10000);
  const request: RequestInit = { headers, redirect: "manual", signal };
  let cached = previous && validatorContext(previous, now());
  if (cached?.etag) headers.set("If-None-Match", cached.etag);
  if (cached?.lastModified) headers.set("If-Modified-Since", cached.lastModified);
  let fetchedAtStart = now();
  if (cached && !recentFullFetch(cached.lastFetched, fetchedAtStart)) {
    cached = null;
    headers.delete("If-None-Match");
    headers.delete("If-Modified-Since");
    fetchedAtStart = now();
  }
  // Check after D1 and request setup: neither may start a fetch at or after the cutoff.
  if (fetchedAtStart >= notAfter) throw new FeedError("shadow_window_closed");
  let response: Response;
  try { response = await http(BLENDER_FEED, request); }
  catch { throw new FeedError(signal.aborted ? "publisher_timeout" : "publisher_fetch_failed"); }
  const etag = entityTag(response.headers.get("ETag"));
  const lastModified = modifiedDate(response.headers.get("Last-Modified"), fetchedAtStart);
  if (response.status === 304) {
    if (!cached) throw new FeedError("unexpected_304");
    // A 304 confirms the condition sent. It does not supply a new body
    // to associate with a different validator. GET uses weak tag equality.
    if (cached.etag && response.headers.has("ETag") &&
        etag.replace(/^W\//, "") !== cached.etag.replace(/^W\//, "")) {
      throw new FeedError("validator_mismatch");
    }
    if (!cached.etag && response.headers.has("Last-Modified") &&
        (!lastModified || Date.parse(lastModified) > Date.parse(cached.lastModified))) {
      throw new FeedError("validator_mismatch");
    }
    return { status: "not_modified", snapshot: cached.snapshot, lastFetched: cached.lastFetched,
      etag: cached.etag, lastModified: cached.lastModified };
  }
  const mime = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (response.status !== 200 || !mime || !["application/rss+xml", "application/atom+xml", "application/xml", "text/xml"].includes(mime)) {
    await response.body?.cancel();
    throw new FeedError(response.status >= 300 && response.status < 400 ? "redirect_not_allowed" : "unexpected_response");
  }
  let xml: string;
  try { xml = await readFeedBody(response); }
  catch (error) { if (signal.aborted) throw new FeedError("publisher_timeout"); throw error; }
  const { entriesSeen, articles } = await parseBlenderFeed(xml, fetchedAtStart);
  if (!articles.length) throw new FeedError("no_usable_entries");
  return { status: "fresh", etag, lastModified, snapshot: {
    entries_seen: entriesSeen, eligible: articles, retained_ids: articles.slice(0, BLENDER_LIMIT).map(article => article.id),
  } };
}

export async function runNativeCollector(
  db: D1Database, event: { cron: string; scheduledTime: number }, http: Http, now: () => number = Date.now,
  notAfter = Infinity,
): Promise<string> {
  const { cron, scheduledTime } = event;
  // A live diagnostic event carried nonzero seconds; key runs to the expected UTC minute.
  const slot = Math.floor(scheduledTime / MINUTE) * MINUTE;
  if ((cron !== PRIMARY_CRON && cron !== RETRY_CRON) || !Number.isSafeInteger(scheduledTime) || slot <= 0 || scheduledTime > now() ||
    slot % DAY !== (cron === PRIMARY_CRON ? 21 : 22) * HOUR) throw new FeedError("unexpected_cron_slot");
  return capture(db, slot, cron, http, now, notAfter);
}

// Negative keys are diagnostic runs, never observations or validator history.
// Every minute in a single diagnostic window shares one key, so it can fetch
// at most once even with duplicate or delayed Cron delivery.
export function runNativeProbe(db: D1Database, scheduledTime: number, probeUntil: number, http: Http, now = Date.now) {
  const current = now();
  if (!Number.isSafeInteger(probeUntil) || !Number.isSafeInteger(scheduledTime) ||
      current >= probeUntil || scheduledTime > current || scheduledTime < probeUntil - MAX_PROBE_WINDOW_MS) {
    return Promise.resolve("outside_probe_window");
  }
  return capture(db, -probeUntil, PROBE_CRON, http, now, probeUntil);
}

async function capture(db: D1Database, slot: number, cron: string, http: Http, now: () => number, notAfter: number): Promise<string> {
  const result = await db.prepare(`INSERT INTO native_collector_runs (slot_ms, cron, status, started_ms)
    VALUES (?1, ?2, 'running', ?3) ON CONFLICT (slot_ms) DO NOTHING`).bind(slot, cron, now()).run();
  if (result.meta.changes === 0) return "duplicate";
  try {
    if (cron === RETRY_CRON) {
      const primary = await db.prepare(`SELECT 1 AS ok FROM native_collector_runs WHERE slot_ms = ?1 AND status IN ${SUCCESS}`)
        .bind(slot - HOUR).first<{ ok: number }>();
      if (primary?.ok) {
        await db.prepare("UPDATE native_collector_runs SET status = 'skipped', finished_ms = ?1 WHERE slot_ms = ?2")
          .bind(now(), slot).run();
        return "skipped";
      }
    }
    // A contradictory validator invalidates reuse, not the historical data.
    // Recover on the next slot with one unconditional request, not a second
    // request in the same invocation. Other failures keep the old baseline.
    const previous = slot > 0 ? await db.prepare(`SELECT status, etag, last_modified, snapshot_json, last_fetched_ms FROM native_collector_runs
      WHERE slot_ms > 0 AND slot_ms < ?1 AND (status IN ${SUCCESS} OR (status = 'failed' AND error_code = 'validator_mismatch'))
      ORDER BY slot_ms DESC LIMIT 1`).bind(slot).first<EarlierRun & { status: string }>() : null;
    const outcome = await collect(previous?.status === "failed" ? null : previous, now, http, notAfter);
    // Keep the last full GET time across 304s so that stale validator reuse expires.
    const fetchedAt = outcome.status === "not_modified" ? outcome.lastFetched : now();
    await db.prepare(`UPDATE native_collector_runs SET status = ?1, finished_ms = ?2, etag = ?3, last_modified = ?4,
      snapshot_json = ?5, last_fetched_ms = ?6 WHERE slot_ms = ?7`)
      .bind(outcome.status, now(), outcome.etag, outcome.lastModified, JSON.stringify(outcome.snapshot), fetchedAt, slot).run();
    return outcome.status;
  } catch (error) {
    const code = error instanceof FeedError ? error.code : "collection_failed";
    await db.prepare("UPDATE native_collector_runs SET status = 'failed', finished_ms = ?1, error_code = ?2 WHERE slot_ms = ?3")
      .bind(now(), code, slot).run();
    throw new FeedError(code);
  }
}

interface CollectorEnv { COLLECTOR_DB: D1Database; SHADOW_EXPIRES_AT: string; SHADOW_PROBE_UNTIL?: string }
export default {
  async scheduled(event, env) {
    // No HTTP handler, and no publisher requests after the shadow deadline.
    const expiry = Date.parse(env.SHADOW_EXPIRES_AT);
    if (env.SHADOW_EXPIRES_AT !== "local-only" && !(Date.now() < expiry)) return;
    // Tests already model retries and expiry. This structured outcome also
    // diagnoses events rejected before D1 can record the run.
    try {
      const probe = event.cron === PROBE_CRON;
      if (probe && !env.SHADOW_PROBE_UNTIL) return;
      const status = probe
        ? await runNativeProbe(env.COLLECTOR_DB, event.scheduledTime, Date.parse(env.SHADOW_PROBE_UNTIL!), fetch)
        : await runNativeCollector(env.COLLECTOR_DB, event, fetch, Date.now, env.SHADOW_EXPIRES_AT === "local-only" ? Infinity : expiry);
      if (status !== "outside_probe_window" && (!probe || status !== "duplicate")) {
        console.info({ event: "native_shadow_slot", scheduled_ms: event.scheduledTime, probe, status });
      }
    } catch (error) {
      console.warn({ event: "native_shadow_slot", scheduled_ms: event.scheduledTime,
        status: "failed", reason: error instanceof FeedError ? error.code : "shadow_storage_or_runtime_error" });
      throw error;
    }
  },
} satisfies ExportedHandler<CollectorEnv>;
