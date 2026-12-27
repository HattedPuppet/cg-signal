// The public reader is a separate origin. No account cookies, catalog or AI bindings.
const ORIGIN = "https://cg-signal-public.hattedpuppet.workers.dev";
const MAX_BYTES = 2 * 1024 * 1024;
const DAY = 86_400_000;
const INVITE_LIFE = 10 * 60_000;
const PIN_LIFE = 180 * DAY;
const MAX_DEVICES = 8;
const VERSION = "X-Pin-Version";
const WRAP = "X-Pin-Wrap";
const GROUP = "X-Pin-Group";
const INVITE = "X-Pin-Invite";
const REMOVAL = "X-Pin-Removal";
const ID = /^[\w-]{43}$/;
const BOX = /^[\w-]{80}$/; // 32 encrypted bytes with an IV and tag, base64url
const routes = new Set(["/v1/read", "/v1/write", "/v2/create", "/v2/read", "/v2/write",
  "/v2/offer", "/v2/request", "/v2/devices", "/v2/cancel", "/v2/approve", "/v2/revoke"]);
const snapshots = new Set(["/v1/write", "/v2/write", "/v2/create", "/v2/revoke"]);
const controls = new Set(["/v2/request", "/v2/approve"]);

type Env = { PIN_STORE: DurableObjectNamespace; PIN_LIMIT: RateLimit };
type Entry = { revision: string; expiry: number };
type Device = { id: string; box: string; joined: number; recovery?: string };
type Group = Entry & { devices: Device[]; invite?: string };
type Pairing = { group: string; expiry: number; applicant?: { id: string; box: string } };

function reply(status: number, revision = "", data: BodyInit | null = null, box = "") {
  const headers = new Headers({ "Cache-Control": "no-store", "Content-Type": "application/octet-stream" });
  if (revision) headers.set(VERSION, revision);
  if (box) headers.set(WRAP, box);
  return new Response(data, { status, headers });
}

function parse(raw: string) {
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* reject incomplete messages */ }
  return {};
}

function validBox(value: unknown): value is string {
  return typeof value === "string" && BOX.test(value);
}

export class PinStore {
  private storage: DurableObjectStorage;

  constructor(state: DurableObjectState) {
    this.storage = state.storage;
  }

  private expire(now: number) {
    const kv = this.storage.kv;
    let next = Infinity;
    for (const [key, entry] of kv.list<{ expiry: number }>({ prefix: "meta:" })) {
      if (entry.expiry > now) next = Math.min(next, entry.expiry);
      else {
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

  // Keep existing shared-key groups readable on the dedicated reader. No new
  // shared-key groups or invitations. Their storage never addresses v2 groups.
  private legacy(path: string, id: string, expected: string, body: ArrayBuffer | null, now: number) {
    const key = "pins:" + id;
    const kv = this.storage.kv;
    const entry = kv.get<Entry>("meta:" + key);
    if (!entry || entry.expiry <= now) return reply(404);
    if (path === "/v1/read") {
      if (entry.expiry < now + PIN_LIFE - DAY) kv.put("meta:" + key, { ...entry, expiry: now + PIN_LIFE });
      if (entry.revision === expected) return reply(204, entry.revision);
      return reply(200, entry.revision, kv.get<ArrayBuffer>(key));
    }
    if (expected !== entry.revision) return reply(409);
    const revision = crypto.randomUUID();
    kv.put(key, body);
    kv.put("meta:" + key, { revision, expiry: now + PIN_LIFE });
    return reply(204, revision);
  }

  // All access checks, membership changes and snapshot writes run within one
  // transaction. Group and device IDs are digests, never authorization secrets.
  private dispatch(path: string, headers: Headers, body: ArrayBuffer | null, now: number) {
    const kv = this.storage.kv;
    const id = headers.get("X-Store-Key")!;
    const expected = headers.get(VERSION) || "";
    if (path.startsWith("/v1/")) return this.legacy(path, id, expected, body, now);

    const invite = headers.get("X-Invitation-Key");
    const ticket = invite ? kv.get<Pairing>("meta:pair:" + invite) : undefined;
    const active = ticket && ticket.expiry > now ? ticket : undefined;
    const group = path === "/v2/request" ? active?.group : headers.get(GROUP);
    if (!group) return reply(404);
    const key = "group:" + group;
    const meta = "meta:" + key;
    const row = kv.get<Group>(meta);
    const messages = controls.has(path) && body ? parse(new TextDecoder().decode(body)) : {};
    if (path === "/v2/create") {
      const box = headers.get(WRAP);
      if (id !== group || !validBox(box)) return reply(400);
      if (row && row.expiry > now) return reply(409);
      this.expire(now);
      if ([...kv.list({ prefix: "meta:group:" })].length >= 64) return reply(507);
      const revision = crypto.randomUUID();
      kv.put(key, body);
      kv.put(meta, { revision, expiry: now + PIN_LIFE, devices: [{ id, box, joined: now }] });
      return reply(204, revision);
    }
    if (!row || row.expiry <= now) return reply(404);
    const device = row.devices.find(d => d.id === id);
    const owner = id === group && !!device;
    if (path === "/v2/request") {
      if (!active || row.invite !== invite) return reply(404);
      if (active.applicant || device) return reply(409);
      if (!validBox(messages.box)) return reply(400);
      kv.put("meta:pair:" + invite, { ...active, applicant: { id, box: messages.box } });
      return reply(200, "", JSON.stringify({ group, remaining: active.expiry - now }));
    }
    const current = row.invite ? kv.get<Pairing>("meta:pair:" + row.invite) : undefined;
    const pending = current && current.group === group && current.expiry > now ? current : null;
    if (!device) {
      if (pending?.applicant?.id === id) {
        if (path === "/v2/read") return reply(202);
        if (path === "/v2/cancel") {
          kv.delete("meta:pair:" + row.invite);
          delete row.invite;
          kv.put(meta, row);
          return reply(204);
        }
      }
      return reply(403);
    }
    if (path === "/v2/read") {
      if (row.expiry < now + PIN_LIFE - DAY) kv.put(meta, { ...row, expiry: now + PIN_LIFE });
      if (row.revision === expected) return reply(204, row.revision);
      return reply(200, row.revision, kv.get<ArrayBuffer>(key), device.box);
    }
    if (path === "/v2/write") {
      if (expected !== row.revision) return reply(409);
      const revision = crypto.randomUUID();
      kv.put(key, body);
      kv.put(meta, { ...row, revision, expiry: now + PIN_LIFE });
      return reply(204, revision);
    }
    if (!owner) return reply(403);
    const cancel = () => {
      if (row.invite) kv.delete("meta:pair:" + row.invite);
      delete row.invite;
    };
    if (path === "/v2/devices") {
      const devices = row.devices.map(({ id, joined, recovery }) => ({ id, joined, recovery }));
      const waiting = pending && invite === row.invite ? { applicant: pending.applicant || null, remaining: pending.expiry - now } : null;
      return reply(200, row.revision, JSON.stringify({ devices, waiting }));
    }
    if (path === "/v2/offer") {
      if (row.devices.length >= MAX_DEVICES) return reply(507);
      if (!invite || active) return reply(409);
      cancel();
      row.invite = invite;
      kv.put("meta:pair:" + invite, { group, expiry: now + INVITE_LIFE });
      kv.put(meta, row);
      return reply(204);
    }
    if (path === "/v2/cancel") {
      if (!invite || row.invite !== invite) return reply(404);
      cancel();
      kv.put(meta, row);
      return reply(204);
    }
    if (expected !== row.revision) return reply(409);
    if (path === "/v2/approve") {
      const applicant = pending?.applicant;
      if (!applicant || row.invite !== invite || messages.id !== applicant.id) return reply(404);
      if (!validBox(messages.box) || !validBox(messages.recovery)) return reply(400);
      if (row.devices.length >= MAX_DEVICES) return reply(507);
      row.devices.push({ id: applicant.id, box: messages.box, recovery: messages.recovery, joined: now });
    } else if (path === "/v2/revoke") {
      // Remaining devices receive a new snapshot key, individually wrapped.
      // Never accept a partial rotation, a stale revision, or removal of the owner.
      const removal = parse(headers.get(REMOVAL) || "");
      if (typeof removal.id !== "string" || removal.id === group ||
          !row.devices.some(d => d.id === removal.id)) return reply(400);
      const kept = row.devices.filter(d => d.id !== removal.id);
      const boxes = removal.boxes;
      if (!Array.isArray(boxes) || boxes.length !== kept.length || !boxes.every(validBox)) return reply(400);
      row.devices = kept.map((d, index) => ({ ...d, box: boxes[index] }));
      kv.put(key, body);
    } else return reply(404);
    cancel();
    row.revision = crypto.randomUUID();
    row.expiry = now + PIN_LIFE;
    kv.put(meta, row);
    return reply(204, row.revision);
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const body = request.body ? await request.arrayBuffer() : null;
    const now = Date.now();
    if (snapshots.has(path) && (!body || body.byteLength < 29 || body.byteLength > MAX_BYTES)) return reply(400);
    if (controls.has(path) && (!body || body.byteLength > 512)) return reply(400);
    const result = this.storage.transactionSync(() => this.dispatch(path, request.headers, body, now));
    if (result.ok && (path === "/v2/create" || path === "/v2/offer")) {
      const next = now + (path === "/v2/offer" ? INVITE_LIFE : PIN_LIFE);
      const pending = await this.storage.getAlarm();
      if (!pending || pending > next) await this.storage.setAlarm(next);
    }
    return result;
  }
}

async function digest(value: string, legacy = false) {
  const data = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const hash = btoa(String.fromCharCode(...new Uint8Array(data)));
  return legacy ? hash : hash.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function relay(request: Request, env: Env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (url.search || !routes.has(path)) return reply(404);
  if (request.method === "OPTIONS") return reply(204);
  if (request.method !== "POST") return reply(405);
  const capability = request.headers.get("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!capability) return reply(401);
  const revision = request.headers.get(VERSION) || "";
  if (revision && !/^(?:new|[a-f0-9-]{36})$/.test(revision)) return reply(400);
  const length = Number(request.headers.get("Content-Length") ?? 0);
  if (!Number.isSafeInteger(length) || length < 0) return reply(400);
  const write = snapshots.has(path) || controls.has(path);
  if (write && (!length || !request.body || request.headers.get("Content-Type") !== "application/octet-stream" ||
      request.headers.has("Content-Encoding"))) return reply(400);
  // Workers can expose an empty stream for POSTs with Content-Length: 0.
  // Never forward a stream on a route that takes no payload.
  if (!write && length !== 0) return reply(400);
  if (length > (controls.has(path) ? 512 : MAX_BYTES)) return reply(413);
  const allowed = await env.PIN_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" });
  if (!allowed.success) return reply(429);
  const legacy = path.startsWith("/v1/");
  const headers = new Headers({ "X-Store-Key": await digest(capability, legacy) });
  if (revision) headers.set(VERSION, revision);
  if (!legacy) {
    const group = request.headers.get(GROUP) || "";
    if (path !== "/v2/request" && !ID.test(group)) return reply(400);
    if (group) headers.set(GROUP, group);
    const invitation = request.headers.get(INVITE);
    if (invitation) {
      if (!ID.test(invitation)) return reply(400);
      headers.set("X-Invitation-Key", await digest(invitation));
    }
    if (path === "/v2/create") headers.set(WRAP, request.headers.get(WRAP) || "");
    if (path === "/v2/revoke") {
      const removal = request.headers.get(REMOVAL) || "";
      if (removal.length > 1024) return reply(400);
      headers.set(REMOVAL, removal);
    }
  }
  return env.PIN_STORE.getByName("public-reader-v1").fetch("https://internal" + path,
    { method: "POST", headers, body: write ? request.body : null });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.headers.get("Origin") !== ORIGIN) return reply(403);
    const response = await relay(request, env).catch(() => reply(503));
    const headers = new Headers(response.headers);
    headers.set("Access-Control-Allow-Origin", ORIGIN);
    headers.set("Vary", "Origin");
    headers.set("Access-Control-Allow-Methods", "POST");
    headers.set("Access-Control-Allow-Headers", ["Authorization", "Content-Type", VERSION, GROUP, INVITE, WRAP, REMOVAL].join(", "));
    headers.set("Access-Control-Expose-Headers", [VERSION, WRAP].join(", "));
    headers.set("Access-Control-Max-Age", "3600");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(response.body, { status: response.status, headers });
  },
};
