import { decodeHTML } from "entities/decode";
import { SaxesParser } from "saxes";

export const BLENDER_SOURCE = "blender-developers";
export const BLENDER_FEED = "https://code.blender.org/feed/";
export const BLENDER_LIMIT = 20;
export const MAX_FEED_BYTES = 512 * 1024;
const DATE_FIELDS = ["pubdate", "published", "updated", "date", "created"];
const WANTED_FIELDS = new Set(["title", "link", "guid", "id", ...DATE_FIELDS]);
const SUMMARY_FIELDS = ["encoded", "content", "description", "summary"];
const MAX_SUMMARY_FIELD_CHARS = 512 * 1024; // Offline quality replay only.
const MAX_ENTRIES = 128;
const MAX_FIELD_CHARS = 8192;
const FUTURE_SKEW_MS = 10 * 60 * 1000;

export interface NativeArticle {
  id: string;
  url: string;
  title: string;
  published_at: string;
  summary?: string;
}

interface RawEntry {
  fields: Map<string, string[]>;
  alternate: string;
  identifier: string;
  calendar: boolean;
}

interface NativeReadPolicy {
  id: string;
  rdf: boolean;
  articleUrl: (candidate: string) => string;
  legacyLinks?: boolean;
  excludeCalendar?: boolean;
  captureSummary?: boolean;
}

export class FeedError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

function normalizeTitle(value: string): string {
  return decodeHTML(value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\s+/gu, " ").trim();
}

function parseDate(value: string): number {
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(value);
  if (iso) {
    const day = Date.parse(iso[1]);
    if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== iso[1]) return NaN;
    if (value.length === 10) return day;
    return Date.parse(iso[2] ? value : value + "Z");
  }
  const rfc = /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+)?(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})\s+\d{2}:\d{2}(?::[0-5]\d)?\s+(?:[+-]\d{4}|UT|UTC|GMT)$/i.exec(value);
  if (!rfc) return NaN;
  const day = Date.parse(`${rfc[2]} 1, ${rfc[3]} UTC`);
  const limit = new Date(day);
  limit.setUTCMonth(limit.getUTCMonth() + 1, 0);
  return Number(rfc[1]) > 0 && Number(rfc[1]) <= limit.getUTCDate() ? Date.parse(value) : NaN;
}

function parseInstant(value: string): { time: number; micros: number } | undefined {
  const time = parseDate(value);
  if (!Number.isFinite(time)) return undefined;
  // Date.parse truncates to milliseconds; the legacy Python parser retains
  // up to six fractional digits, including in cutoff comparisons and ties.
  const fraction = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}\.(\d+)/.exec(value)?.[1] ?? "";
  return { time, micros: Number(fraction.slice(0, 6).padEnd(6, "0").slice(3)) };
}

function instantIso(time: number, micros: number): string {
  const iso = new Date(time).toISOString();
  return micros ? `${iso.slice(0, -1)}${String(micros).padStart(3, "0")}Z` : iso;
}

const readerSources = {
  [BLENDER_SOURCE]: { url: BLENDER_FEED, limit: BLENDER_LIMIT, rdf: false,
    permalink: /^https:\/\/code\.blender\.org\/\d{4}\/\d{2}\/[A-Za-z0-9_-]+\/?$/ },
  cgworld: { url: "https://cgworld.jp/atom.xml", limit: 40, rdf: false,
    permalink: /^https:\/\/cgworld\.jp\/(?:article|flashnews|regular|special-feature)\/[A-Za-z0-9._-]+\.html$/ },
  gamebusiness: { url: "https://www.gamebusiness.jp/rss/index.rdf", limit: 20, rdf: true,
    permalink: /^https:\/\/www\.gamebusiness\.jp\/article\/\d{4}\/\d{2}\/\d{2}\/\d+\.html$/ },
} as const;
export type NativeProbeSource = keyof typeof readerSources;

export function nativeProbeSource(id: string): { id: NativeProbeSource; url: string; limit: number } | undefined {
  if (!Object.hasOwn(readerSources, id)) return;
  const entry = readerSources[id as NativeProbeSource];
  return { id: id as NativeProbeSource, url: entry.url, limit: entry.limit };
}

function entries(xml: string, allowRdf: boolean, captureSummary: boolean): RawEntry[] {
  const parser = new SaxesParser({ xmlns: true });
  const out: RawEntry[] = [];
  const stack: string[] = [];
  let rssChannel = false;
  let root = "";
  let item: RawEntry | undefined;
  let itemDepth = 0;
  let field: { name: string; value: string; maximum: number } | undefined;
  parser.on("error", () => { throw new FeedError("invalid_xml"); });
  parser.on("doctype", () => { throw new FeedError("doctype_not_allowed"); });
  parser.on("opentag", tag => {
    const name = tag.local.toLowerCase();
    if (!stack.length) {
      root = name;
      if (root === "rdf" && (!allowRdf || tag.uri !== "http://www.w3.org/1999/02/22-rdf-syntax-ns#")) {
        throw new FeedError("unsupported_feed");
      }
    }
    if (stack.length === 1 && root === "rss" && name === "channel") rssChannel = true;
    const entry = (root === "rss" && stack.length === 2 && stack[1] === "channel" && name === "item") ||
      (root === "feed" && stack.length === 1 && name === "entry") ||
      (root === "rdf" && stack.length === 1 && name === "item" && tag.uri === "http://purl.org/rss/1.0/");
    stack.push(name);
    if (stack.length > 48) throw new FeedError("xml_depth_limit");
    if (entry) {
      if (out.length >= MAX_ENTRIES) throw new FeedError("entry_limit");
      item = { fields: new Map(), alternate: "", identifier: "", calendar: false };
      itemDepth = stack.length;
    } else if (item && stack.length === itemDepth + 1 && name === "valid") {
      item.calendar = true;
    } else if (item && stack.length === itemDepth + 1 && (WANTED_FIELDS.has(name) || (captureSummary && SUMMARY_FIELDS.includes(name)))) {
      field = { name, value: "", maximum: WANTED_FIELDS.has(name) ? MAX_FIELD_CHARS : MAX_SUMMARY_FIELD_CHARS };
      if (name === "link" && !item.alternate) {
        const attrs = tag.attributes;
        const rel = attrs.rel?.value ?? "";
        if (rel === "alternate" || !rel) item.alternate = attrs.href?.value ?? "";
      }
    }
  });
  const append = (value: string) => {
    if (!field) return;
    if (field.value.length + value.length > field.maximum) throw new FeedError("field_limit");
    field.value += value;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    if (item && field && stack.length === itemDepth + 1) {
      if (field.value.trim()) {
        const values = item.fields.get(field.name) ?? [];
        if (values.length >= 16) throw new FeedError("field_limit");
        const value = field.value.trim();
        values.push(value);
        item.fields.set(field.name, values);
        if (!item.identifier && (field.name === "guid" || field.name === "id")) item.identifier = value;
      }
      field = undefined;
    }
    if (item && stack.length === itemDepth) {
      out.push(item);
      item = undefined;
    }
    stack.pop();
  });
  parser.write(xml).close();
  if (!rssChannel && root !== "feed" && root !== "rdf") throw new FeedError("unsupported_feed");
  return out;
}

export function parseBlenderFeed(xml: string, now: number) {
  return parseNativeProbeFeed(BLENDER_SOURCE, xml, now);
}

export function isCachedBlenderArticle(article: NativeArticle | null, now: number): boolean {
  if (!article || typeof article.id !== "string" || article.id.length !== 18 || !/^[a-f0-9]{18}$/.test(article.id) ||
      typeof article.url !== "string" || article.url !== article.url.trim() || article.url.endsWith("/") ||
      !readerSources[BLENDER_SOURCE].permalink.test(article.url) ||
      typeof article.title !== "string" || !article.title.trim() || article.title.length > 5000 ||
      typeof article.published_at !== "string") return false;
  const instant = parseInstant(article.published_at);
  return !!instant && instant.time <= now + FUTURE_SKEW_MS && instantIso(instant.time, instant.micros) === article.published_at;
}

// Used by the offline comparison harness. Adding an entry does not schedule
// collection or give a Worker access to arbitrary publisher URLs.
export async function parseNativeProbeFeed(source: NativeProbeSource, xml: string, now: number, nowMicros = 0, captureSummary = false): Promise<{ entriesSeen: number; articles: NativeArticle[] }> {
  const settings = readerSources[source];
  return parseNativeSourceSample({ id: source, rdf: settings.rdf, captureSummary,
    // The scheduled Blender worker keeps its exact publisher/path restrictions.
    articleUrl: link => settings.permalink.test(link) ? link.replace(/\/$/, "") : "",
  }, xml, now, nowMicros);
}

// Parse captured bytes only. This does not fetch the candidate URL or schedule
// sources. Callers provide an explicit article URL policy for each source.
export async function parseNativeSourceSample(policy: NativeReadPolicy, xml: string, now: number, nowMicros = 0): Promise<{ entriesSeen: number; articles: NativeArticle[] }> {
  const raw = entries(xml, policy.rdf, policy.captureSummary === true);
  const eligible = raw.flatMap(item => {
    if (policy.excludeCalendar && item.calendar) return [];
    const f = (name: string) => item.fields.get(name)?.[0] ?? "";
    const title = normalizeTitle(f("title"));
    const textLink = f("link");
    const permalink = policy.legacyLinks
      ? (/^https?:\/\//.test(textLink) ? textLink : item.alternate || item.identifier)
      : textLink || item.alternate || f("guid") || f("id");
    const url = policy.articleUrl(permalink.trim());
    const instant = DATE_FIELDS.flatMap(name => item.fields.get(name) ?? []).map(parseInstant).find(value => value !== undefined);
    if (!title || title.length > 5000 || !url || !instant || instant.time > now + FUTURE_SKEW_MS ||
        (instant.time === now + FUTURE_SKEW_MS && instant.micros > nowMicros)) return [];
    // The legacy display budget is 900 Unicode code points, not 900 UTF-16 units.
    const excerpt = policy.captureSummary ? Array.from(normalizeTitle(SUMMARY_FIELDS.map(f).find(Boolean) ?? "")).slice(0, 900).join("") : undefined;
    return [{ title, url, ...instant, excerpt }];
  });
  if (raw.length && !eligible.length) throw new FeedError("no_usable_entries");
  eligible.sort((a, b) => b.time - a.time || b.micros - a.micros);
  const encoder = new TextEncoder();
  const articles = await Promise.all(eligible.map(async ({ title, url, time, micros, excerpt }) => {
    // Legacy ID compatibility only; this digest is not used for security.
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", encoder.encode(`${policy.id}|${url}`)));
    const id = Array.from(digest.subarray(0, 9), byte => byte.toString(16).padStart(2, "0")).join("");
    return { id, title, url, published_at: instantIso(time, micros), ...(excerpt === undefined ? {} : { summary: excerpt }) };
  }));
  return { entriesSeen: raw.length, articles };
}

export async function readFeedBody(response: Response): Promise<string> {
  if (Number(response.headers.get("Content-Length")) > MAX_FEED_BYTES) {
    await response.body?.cancel();
    throw new FeedError("response_size_limit");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new FeedError("missing_body");
  let count = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  const contents: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > MAX_FEED_BYTES) throw new FeedError("response_size_limit");
      contents.push(decoder.decode(value, { stream: true }));
    }
    contents.push(decoder.decode());
    return contents.join("");
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof FeedError) throw error;
    throw new FeedError("response_read_failed");
  } finally {
    reader.releaseLock();
  }
}
