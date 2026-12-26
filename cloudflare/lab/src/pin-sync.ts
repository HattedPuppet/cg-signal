// This Worker has no access to the catalog, user sessions or publisher.
// It receives opaque, client-encrypted snapshots and single-use envelopes.
const ORIGINS = new Set(["https://cg-signal-public.hattedpuppet.workers.dev", "https://hattedpuppet.github.io"]);
const MAX_BYTES = 2 * 1024 * 1024;
const DAY = 86_400_000;
const INVITE_LIFE = 10 * 60_000;
const PIN_LIFE = 180 * DAY;
const VERSION = "X-Pin-Version";
const routes = new Set(["/v1/read", "/v1/write", "/v1/offer", "/v1/claim", "/v1/cancel", "/v1/status"]);
type Env = { PIN_STORE: DurableObjectNamespace; PIN_LIMIT: RateLimit };
type Entry = { revision: string; expiry: number };

function reply(status: number, revision = "", data: ArrayBuffer | null = null) {
  const headers = new Headers({ "Cache-Control": "no-store", "Content-Type": "application/octet-stream" });
  if (revision) headers.set(VERSION, revision);
  return new Response(data, { status, headers });
}

// One bounded store for this personal reader. A caller cannot create an
// unlimited number of objects. Small metadata reads avoid fetching the
// encrypted payload on an unchanged poll.
export class PinStore {
  private storage: DurableObjectStorage;

  constructor(state: DurableObjectState) {
    this.storage = state.storage;
  }

  private expire(now: number) {
    const kv = this.storage.kv;
    let next = Infinity;
    for (const [key, entry] of kv.list<Entry>({ prefix: "meta:" })) {
      if (entry.expiry > now) {
        next = Math.min(next, entry.expiry);
      } else {
        kv.delete(key);
        kv.delete(key.slice(5));
      }
    }
    return next;
  }

  async alarm() {
    const next = this.storage.transactionSync(() => this.expire(Date.now()));
    if (Number.isFinite(next)) await this.storage.setAlarm(next);
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const invite = path !== "/v1/read" && path !== "/v1/write";
    const prefix = invite ? "invite:" : "pins:";
    const key = prefix + request.headers.get("X-Store-Key");
    const expected = request.headers.get(VERSION);
    const body = request.body ? await request.arrayBuffer() : null;
    const now = Date.now();
    const kv = this.storage.kv;
    // No awaits between checking the revision and committing the update,
    // or between reading a one-time offer and consuming it.
    const result = this.storage.transactionSync(() => {
      const current = kv.get<Entry>("meta:" + key);
      const active = current && current.expiry > now ? current : undefined;
      if (path === "/v1/status") return reply(active ? 204 : 404);
      if (path === "/v1/claim" || path === "/v1/cancel") {
        if (!active) return reply(404);
        const data = path === "/v1/claim" ? kv.get<ArrayBuffer>(key) : null;
        kv.delete("meta:" + key);
        kv.delete(key);
        return data ? reply(200, "", data) : reply(204);
      }
      if (path === "/v1/read") {
        if (!active) return reply(404);
        if (active.expiry < now + PIN_LIFE - DAY) kv.put("meta:" + key, { ...active, expiry: now + PIN_LIFE });
        if (active.revision === expected) return reply(204, active.revision);
        return reply(200, active.revision, kv.get<ArrayBuffer>(key));
      }
      if (!body || (invite ? body.byteLength !== 60 : body.byteLength < 29 || body.byteLength > MAX_BYTES)) return reply(400);
      if (invite ? active : (active?.revision ?? "new") !== expected) return reply(409);
      if (!active) {
        this.expire(now);
        if ([...kv.list({ prefix: "meta:" + prefix })].length >= (invite ? 128 : 64)) return reply(507);
      }
      const revision = crypto.randomUUID();
      kv.put(key, body);
      kv.put("meta:" + key, { revision, expiry: now + (invite ? INVITE_LIFE : PIN_LIFE) });
      return reply(204, revision);
    });
    if (body && result.ok) {
      const next = now + (invite ? INVITE_LIFE : PIN_LIFE);
      const pending = await this.storage.getAlarm();
      if (!pending || pending > next) await this.storage.setAlarm(next);
    }
    return result;
  }
}

async function relay(request: Request, env: Env) {
  const url = new URL(request.url);
  if (url.search || !routes.has(url.pathname)) return reply(404);
  if (request.method === "OPTIONS") return reply(204);
  if (request.method !== "POST") return reply(405);
  const capability = request.headers.get("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!capability) return reply(401);
  const revision = request.headers.get(VERSION) || "";
  if (revision && !/^(?:new|[a-f0-9-]{36})$/.test(revision)) return reply(400);
  const length = Number(request.headers.get("Content-Length") ?? 0);
  const write = url.pathname === "/v1/write" || url.pathname === "/v1/offer";
  if (write && (!length || !request.body || request.headers.get("Content-Type") !== "application/octet-stream" ||
      request.headers.has("Content-Encoding"))) return reply(400);
  if (!write && length !== 0) return reply(400);
  if (length > MAX_BYTES) return reply(413);
  const allowed = await env.PIN_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" });
  if (!allowed.success) return reply(429);
  // Only the digest of the capability appears in storage. Neither secrets
  // nor item identifiers travel in URLs, analytics or application logs.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(capability));
  const headers = new Headers({ "X-Store-Key": btoa(String.fromCharCode(...new Uint8Array(digest))) });
  if (revision) headers.set(VERSION, revision);
  return env.PIN_STORE.getByName("public-reader-v1").fetch("https://internal" + url.pathname,
    { method: "POST", headers, body: write ? request.body : null });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin");
    if (!origin || !ORIGINS.has(origin)) return reply(403);
    const response = await relay(request, env).catch(() => reply(503));
    const headers = new Headers(response.headers);
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
    headers.set("Access-Control-Allow-Methods", "POST");
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Pin-Version");
    headers.set("Access-Control-Expose-Headers", VERSION);
    headers.set("Access-Control-Max-Age", "3600");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(response.body, { status: response.status, headers });
  },
};
