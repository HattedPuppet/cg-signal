import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import {
  generateSeed, deviceFromSeed, deviceChannel, devices, approve, revoke, requestPair, makeOffer, cancelOffer, withdrawRequest,
} from "../../../static/devices.mjs";
import { exchange, keys, seal } from "../../../static/pin-sync.mjs";
import { pinStoreFixture } from "../../../tests/support/pin-store.mjs";
import { pinBackup } from "../../../static/pins.mjs";

const origin = "https://cg-signal-public.hattedpuppet.workers.dev";
const other = "https://hattedpuppet.github.io";
const service = "https://pin-sync.example.test";
const token = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
let directory, runtime, bundle;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "cg-pin-sync-"));
  await build({ configFile: false, logLevel: "error", build: {
    outDir: directory, target: "es2022",
    lib: { entry: fileURLToPath(new URL("../src/pin-sync.ts", import.meta.url)), formats: ["es"], fileName: () => "sync.mjs" },
  } });
  bundle = await import(pathToFileURL(join(directory, "sync.mjs")).href);
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, modulesRoot: directory, scriptPath: join(directory, "sync.mjs"), compatibilityDate: "2026-11-28",
    durableObjects: { PIN_STORE: { className: "PinStore", useSQLite: true } },
    ratelimits: { PIN_LIMIT: { namespace_id: "81227", simple: { limit: 500, period: 60 } } },
    outboundService() { throw new Error("Unexpected external request"); },
  }));
  await runtime.ready;
});

after(async () => {
  await runtime?.dispose();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const box = () => Buffer.from(crypto.getRandomValues(new Uint8Array(60))).toString("base64url");
const client = async () => deviceFromSeed(await generateSeed());
const groupHeaders = id => ({ "X-Pin-Group": id });

function request(route, key, { site = origin, version, body, method = "POST", extra, prefix = "v2" } = {}) {
  const headers = { Origin: site, ...extra };
  if (key) headers.Authorization = "Bearer " + key;
  if (version) headers["X-Pin-Version"] = version;
  if (body) headers["Content-Type"] = "application/octet-stream";
  return runtime.dispatchFetch(service + "/" + prefix + "/" + route, { method, headers, body });
}

test("only the dedicated reader receives CORS, with mandatory credentials on every operation", async () => {
  for (const site of [other, "https://elsewhere.test", "null", ""]) {
    for (const prefix of ["v1", "v2"]) for (const method of ["POST", "OPTIONS"]) {
      const denied = await request("read", token(), { site, prefix, method });
      assert.equal(denied.status, 403);
      assert.equal(denied.headers.get("Access-Control-Allow-Origin"), null);
    }
  }
  assert.equal((await request("read?query=1", token())).status, 404);
  assert.equal((await request("read", token(), { method: "GET" })).status, 405);
  for (const prefix of ["v1", "v2"]) {
    const response = await request("write", null, { method: "OPTIONS", prefix });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
    assert.equal(response.headers.get("Access-Control-Allow-Credentials"), null);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.match(response.headers.get("Access-Control-Expose-Headers"), /X-Pin-Wrap/i);
    assert.match(response.headers.get("Access-Control-Allow-Headers"), /X-Pin-Removal/i);
  }
  for (const path of ["create", "read", "write", "offer", "request", "devices", "cancel", "approve", "revoke"]) {
    assert.equal((await request(path, "")).status, 401);
    assert.equal((await request(path, "short")).status, 401);
  }
  for (const route of ["offer", "claim", "cancel", "status"]) {
    assert.equal((await request(route, token(), { prefix: "v1" })).status, 404);
  }
  const body = new Uint8Array(40);
  assert.equal((await request("write", token(), { prefix: "v1", version: "new", body })).status, 404);
  assert.equal((await request("read", token(), { body })).status, 400);
  assert.equal((await request("create", token(), { body, extra: groupHeaders(token()) })).status, 400);
  assert.equal((await request("request", token(), { body: new Uint8Array(513) })).status, 413);
  assert.equal((await request("read", token())).status, 400);
});

test("opaque snapshots have isolated keys, conditional reads and atomic conflicting writes", async () => {
  const { id, token: key } = await client();
  const extra = groupHeaders(id);
  const body = crypto.getRandomValues(new Uint8Array(150));
  const create = () => request("create", key, { body, extra: { ...extra, "X-Pin-Wrap": box() } });
  const created = await create();
  assert.equal(created.status, 204);
  const version = created.headers.get("X-Pin-Version");
  assert.ok(version);
  assert.equal((await create()).status, 409);
  assert.equal((await request("read", key, { version, extra })).status, 204);
  assert.equal((await request("read", token(), { extra })).status, 403);
  assert.equal((await request("read", id, { extra })).status, 403);
  assert.equal((await request("read", key, { extra: groupHeaders(token()) })).status, 404);
  assert.equal((await request("read", key, { prefix: "v1" })).status, 404);
  const got = await request("read", key, { extra });
  assert.equal(got.status, 200);
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), body);
  const writes = await Promise.all([1, 2].map(i => request("write", key, { version, extra, body: new Uint8Array(40).fill(i) })));
  assert.deepEqual(writes.map(response => response.status).sort(), [204, 409]);
  const latest = await request("read", key, { version, extra });
  assert.notEqual(latest.headers.get("X-Pin-Version"), version);
  assert.equal(new Uint8Array(await latest.arrayBuffer())[0], writes.findIndex(r => r.ok) + 1);
  assert.equal((await request("write", token(), { extra, version, body })).status, 403);
  assert.equal((await request("write", key, { extra, version, body: new Uint8Array(28) })).status, 400);
  assert.equal((await request("write", key, { extra, version, body: new Uint8Array(2 ** 21 + 1) })).status, 413);
});

test("a snapshot larger than a full typical 1,500-link collection retains every byte", async () => {
  const body = new Uint8Array(2 ** 21);
  for (let at = 0; at < body.length; at += 65536) crypto.getRandomValues(body.subarray(at, at + 65536));
  const { id, token: key } = await client();
  const extra = { ...groupHeaders(id), "X-Pin-Wrap": box() };
  const stored = await request("create", key, { body, extra });
  assert.equal(stored.status, 204);
  const read = await request("read", key, { extra });
  assert.equal(read.status, 200);
  assert.ok(Buffer.from(await read.arrayBuffer()).equals(body));
});

function transport(sent = []) {
  return (url, init) => {
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(new URL(url).search, "");
    sent.push([url, init.headers, Buffer.from(init.body || []).toString("utf8")]);
    return runtime.dispatchFetch(service + new URL(url).pathname, {
      method: "POST", headers: { ...init.headers, Origin: origin }, body: init.body,
    });
  };
}

async function device(ids, fetcher) {
  const view = { device: await client(), data: pinBackup(new Set(ids), new Map()), session: null };
  view.update = (group, wire = fetcher) => exchange({
    session: view.session, read: () => structuredClone(view.data),
    channel: deviceChannel(view.device, group || view.session?.group || view.device.id, wire, !view.session && !group),
    checkpoint(session) { view.session = session; },
    commit(session, data) { Object.assign(view, { session, data }); },
  });
  return view;
}

async function pair(a, b, fetcher) {
  const offer = await makeOffer(a.device, fetcher);
  assert.match(offer.code, /^([A-Z2-9]{4}-){4}[A-Z2-9]{4}$/);
  const req = await requestPair(b.device, offer.code.toLowerCase(), fetcher);
  const { waiting } = await devices(a.device, offer, fetcher);
  assert.match(req.match, /^\d{6}$/);
  assert.equal(waiting.match, req.match);
  assert.equal(req.group, a.device.id);
  assert.equal(waiting.applicant.id, b.device.id);
  assert.ok(waiting.remaining <= 600_000);
  await assert.rejects(b.update(req.group), /waiting/);
  assert.equal(b.session, null);
  await approve(a.device, offer, waiting.applicant, fetcher);
  await b.update(req.group);
  return offer;
}

test("invitations bind one applicant, require owner approval and can be cancelled on either side", async () => {
  const fetcher = transport();
  const a = await device(["private"], fetcher);
  await a.update();
  const one = await client(), two = await client();
  const first = await makeOffer(a.device, fetcher);
  const offer = await makeOffer(a.device, fetcher);
  await assert.rejects(requestPair(one, first.code, fetcher), /code/);
  const results = await Promise.allSettled([one, two].map(d => requestPair(d, offer.code, fetcher)));
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  const { waiting } = await devices(a.device, offer, fetcher);
  const joined = waiting.applicant.id === one.id ? one : two;
  const extra = groupHeaders(a.device.id);
  const read = await request("read", joined.token, { extra });
  assert.equal(read.status, 202);
  assert.equal(read.headers.get("X-Pin-Wrap"), null);
  assert.equal((await read.arrayBuffer()).byteLength, 0);
  assert.equal((await request("write", joined.token, { extra, body: new Uint8Array(40) })).status, 403);
  await assert.rejects(approve(a.device, offer, { ...waiting.applicant, id: token() }, fetcher), /code/);
  await withdrawRequest(joined, a.device.id, fetcher);
  await assert.rejects(approve(a.device, offer, waiting.applicant, fetcher), /code/);
  assert.equal((await request("read", joined.token, { extra })).status, 403);
  const next = await makeOffer(a.device, fetcher);
  await requestPair(one, next.code, fetcher);
  await cancelOffer(a.device, next, fetcher);
  assert.equal((await devices(a.device, next, fetcher)).waiting, null);
  await assert.rejects(requestPair(two, next.code, fetcher), /code/);
  assert.equal((await request("read", one.token, { extra })).status, 403);
});

test("two clients exchange only encrypted pins, converge after a conflict and reject corrupted data", async () => {
  const sent = [], fetcher = transport(sent);
  const a = await device(["private-first-article"], fetcher), b = await device(["private-second-article"], fetcher);
  await a.update();
  const offer = await pair(a, b, fetcher);
  await assert.rejects(requestPair(await client(), offer.code, fetcher), /code/);
  await a.update();
  assert.deepEqual(a.data, b.data);
  assert.equal(a.data.article_ids.length, 2);
  for (const value of [offer.code, offer.code.replaceAll("-", ""), "private-first-article", "private-second-article",
    Buffer.from(a.device.secret).toString("base64url"), Buffer.from(b.device.secret).toString("base64url")]) {
    assert.equal(JSON.stringify(sent).includes(value), false);
  }
  a.data.article_ids = ["private-second-article", "one"];
  b.data.article_ids = ["private-first-article", "two"];
  await Promise.all([a.update(), b.update()]);
  await Promise.all([a.update(), b.update()]);
  assert.deepEqual(a.data, b.data);
  assert.deepEqual([...a.data.article_ids].sort(), ["one", "two"]);
  const stable = structuredClone(a.data);
  b.data.article_ids.push("three");
  await b.update();
  await assert.rejects(a.update(null, async (url, init) => {
    const response = await fetcher(url, init);
    const wire = new Uint8Array(await response.arrayBuffer());
    wire[wire.length - 1] ^= 1;
    return new Response(wire, { headers: response.headers });
  }), /invalid/);
  assert.deepEqual(a.data, stable);
  await a.update(null, (url, options) => {
    a.data.article_ids.push("added-while-loading");
    return fetcher(url, options);
  });
  await a.update();
  await b.update();
  assert.deepEqual(a.data, b.data);
  assert.deepEqual([...a.data.article_ids].sort(), ["added-while-loading", "one", "three", "two"]);
});

test("only the owner can remove a member, rotating keys atomically for all retained devices", async () => {
  const fetcher = transport();
  const a = await device(["a"], fetcher), b = await device(["b"], fetcher), c = await device(["c"], fetcher);
  await a.update();
  await pair(a, b, fetcher);
  await pair(a, c, fetcher);
  await b.update();
  const extra = groupHeaders(a.device.id);
  const offer = await makeOffer(a.device, fetcher);
  const waiting = await client();
  await requestPair(waiting, offer.code, fetcher);
  for (const route of ["devices", "cancel", "approve", "offer", "revoke"]) {
    const body = ["approve", "revoke"].includes(route) ? new Uint8Array(40) : undefined;
    assert.equal((await request(route, b.device.token, { body, extra: { ...extra, "X-Pin-Invite": offer.token } })).status, 403);
  }
  const { version, list } = await devices(a.device, offer, fetcher);
  assert.deepEqual(list.map(d => d.id), [a.device.id, b.device.id, c.device.id]);
  const before = await request("read", b.device.token, { extra });
  const oldBox = before.headers.get("X-Pin-Wrap");
  const oldWire = new Uint8Array(await before.arrayBuffer());
  const remove = (id, boxes, expected) => request("revoke", a.device.token, { body: oldWire, version: expected,
    extra: { ...extra, "X-Pin-Removal": JSON.stringify({ id, boxes }) } });
  assert.equal((await remove(a.device.id, [box(), box()], version)).status, 400);
  assert.equal((await remove(b.device.id, [box()], version)).status, 400);
  assert.equal((await remove(b.device.id, [box(), box()], crypto.randomUUID())).status, 409);
  assert.equal((await devices(a.device, null, fetcher)).version, version);

  await revoke(a.device, b.device.id, fetcher);
  const after = await devices(a.device, offer, fetcher);
  assert.equal(after.waiting, null);
  assert.deepEqual(after.list.map(d => d.id), [a.device.id, c.device.id]);
  assert.notEqual(after.version, version);
  assert.equal((await request("write", c.device.token, { extra, version, body: oldWire })).status, 409);
  assert.equal((await request("read", b.device.token, { extra, version: after.version })).status, 403);
  assert.equal((await request("write", b.device.token, { extra, version: after.version, body: oldWire })).status, 403);
  const next = await request("read", c.device.token, { extra });
  const newWire = new Uint8Array(await next.arrayBuffer());
  assert.notDeepEqual(newWire, oldWire);
  const headers = new Headers({ "X-Pin-Wrap": oldBox });
  await assert.rejects(deviceChannel(b.device, a.device.id, fetcher).open({ headers, wire: newWire }), /invalid/);
  await assert.rejects(b.update(), /revoked/);
  assert.deepEqual(b.data.article_ids, ["a", "b", "c"]);
  c.data.article_ids.push("kept");
  await c.update();
  await a.update();
  assert.deepEqual(a.data.article_ids, ["a", "b", "c", "kept"]);
  await assert.rejects(b.update(), /revoked/);
  await assert.rejects(requestPair(waiting, offer.code, fetcher), /code/);
});

test("group capacity bounds new devices and preserves existing groups", async () => {
  const { fetcher } = pinStoreFixture(bundle, origin);
  const main = await device(["private"], fetcher);
  await main.update();
  for (let i = 0; i < 7; i++) {
    const other = await device([], fetcher);
    await pair(main, other, fetcher);
  }
  assert.equal((await devices(main.device, null, fetcher)).list.length, 8);
  await assert.rejects(makeOffer(main.device, fetcher), /capacity/);
  for (let i = 1; i < 64; i++) await (await device([], fetcher)).update();
  const extra = await device([], fetcher);
  await assert.rejects(extra.update(), /capacity/);
  await main.update();
  assert.deepEqual(main.data.article_ids, ["private"]);
});

test("existing v1 storage remains isolated, conditional and writable until expiry", async t => {
  const { data, store, fetcher, env } = pinStoreFixture(bundle, origin);
  const material = crypto.getRandomValues(new Uint8Array(32));
  const vault = await keys(material, "snapshot");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(vault.token));
  const key = "pins:" + Buffer.from(hash).toString("base64");
  const revision = crypto.randomUUID();
  const original = pinBackup(new Set(["old", "remote"]), new Map());
  const bytes = await seal(vault.key, Buffer.from(JSON.stringify(original)));
  data.set(key, bytes.buffer);
  data.set("meta:" + key, { revision, expiry: Date.now() + 30_000 });
  let session = { key: Buffer.from(material).toString("base64url"), revision, ids: ["old"], links: 0 };
  let file = pinBackup(new Set(["old", "new"]), new Map());
  await exchange({ session, fetcher, read: () => file, checkpoint() {},
    commit(next, result) { file = result; session = next; } });
  assert.deepEqual(file.article_ids, ["old", "remote", "new"]);
  assert.ok(data.has(key));
  assert.notEqual(data.get("meta:" + key).revision, revision);
  const headers = { Authorization: "Bearer " + vault.token, "X-Pin-Version": session.revision };
  const read = () => fetcher(service + "/v1/read", { method: "POST", headers });
  assert.equal((await read()).status, 204);
  env.PIN_LIMIT.limit = () => ({ success: false });
  assert.equal((await read()).status, 429);
  env.PIN_LIMIT.limit = () => ({ success: true });
  t.mock.method(Date, "now", () => data.get("meta:" + key)?.expiry ?? 0);
  assert.equal((await read()).status, 404);
  await store.alarm();
  assert.equal(data.size, 0);
});

test("an outstanding request expires in ten minutes and cannot be approved later", async t => {
  const { fetcher, store, data } = pinStoreFixture(bundle, origin);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const a = await device(["one"], fetcher), b = await client();
  await a.update();
  const offer = await makeOffer(a.device, fetcher);
  await requestPair(b, offer.code, fetcher);
  const { waiting } = await devices(a.device, offer, fetcher);
  now += 600_000;
  await assert.rejects(approve(a.device, offer, waiting.applicant, fetcher), /code/);
  await assert.rejects(deviceChannel(b, a.device.id, fetcher).read(), /revoked/);
  await store.alarm();
  assert.equal(data.size, 2);
  now += 180 * 86_400_000;
  await assert.rejects(a.update(), /expired/);
  await store.alarm();
  assert.equal(data.size, 0);
});
