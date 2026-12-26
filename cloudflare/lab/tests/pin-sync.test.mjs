import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { claim, offer, offerPending, exchange } from "../../../static/pin-sync.mjs";
import { pinBackup } from "../../../static/pins.mjs";

const origin = "https://cg-signal-public.hattedpuppet.workers.dev";
const other = "https://hattedpuppet.github.io";
const service = "https://pin-sync.example.test";
const token = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
let directory, runtime;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "cg-pin-sync-"));
  await build({ configFile: false, logLevel: "error", build: {
    outDir: directory, target: "es2022",
    lib: { entry: fileURLToPath(new URL("../src/pin-sync.ts", import.meta.url)), formats: ["es"], fileName: () => "sync.mjs" },
  } });
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, scriptPath: join(directory, "sync.mjs"), compatibilityDate: "2026-11-28",
    durableObjects: { PIN_STORE: { className: "PinStore", useSQLite: true } },
    ratelimits: { PIN_LIMIT: { namespace_id: "81227", simple: { limit: 60, period: 60 } } },
    outboundService() { throw new Error("Unexpected external request"); },
  }));
  await runtime.ready;
});

after(async () => {
  await runtime?.dispose();
  if (directory) await rm(directory, { recursive: true, force: true });
});

function request(route, key, { site = origin, version, body, method = "POST" } = {}) {
  const headers = { Origin: site };
  if (key) headers.Authorization = "Bearer " + key;
  if (version) headers["X-Pin-Version"] = version;
  if (body) headers["Content-Type"] = "application/octet-stream";
  return runtime.dispatchFetch(service + "/v1/" + route, { method, headers, body });
}

test("only the public readers receive CORS, and all operations require a capability", async () => {
  assert.equal((await request("read", token(), { site: "https://elsewhere.test" })).status, 403);
  assert.equal((await request("read?token=x", token())).status, 404);
  assert.equal((await request("read", token(), { method: "GET" })).status, 405);
  for (const site of [origin, other]) {
    const response = await request("write", null, { site, method: "OPTIONS" });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), site);
    assert.equal(response.headers.get("Access-Control-Allow-Credentials"), null);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  for (const path of ["read", "write", "offer", "claim", "cancel"]) {
    assert.equal((await request(path, "")).status, 401);
    assert.equal((await request(path, "short")).status, 401);
  }
});

test("opaque snapshots have isolated keys, conditional reads and atomic conflicting writes", async () => {
  const key = token();
  const body = crypto.getRandomValues(new Uint8Array(150));
  const created = await request("write", key, { body, version: "new" });
  assert.equal(created.status, 204);
  const version = created.headers.get("X-Pin-Version");
  assert.ok(version);
  assert.equal((await request("write", key, { body, version: "new" })).status, 409);
  assert.equal((await request("read", key, { version })).status, 204);
  assert.equal((await request("read", token())).status, 404);
  assert.equal((await request("claim", key)).status, 404);
  const got = await request("read", key, { site: other });
  assert.equal(got.status, 200);
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), body);
  const writes = await Promise.all([1, 2].map(i => request("write", key, { version, body: new Uint8Array(40).fill(i) })));
  assert.deepEqual(writes.map(response => response.status).sort(), [204, 409]);
  const latest = await request("read", key, { version });
  assert.notEqual(latest.headers.get("X-Pin-Version"), version);
  assert.equal(new Uint8Array(await latest.arrayBuffer())[0], writes.findIndex(r => r.ok) + 1);
  assert.equal((await request("write", token(), { version, body })).status, 409);
  assert.equal((await request("write", token(), { version: "new", body: new Uint8Array(2 ** 21 + 1) })).status, 413);
});

test("a snapshot larger than a full typical 1,500-link collection retains every byte", async () => {
  const body = new Uint8Array(2 ** 21);
  for (let at = 0; at < body.length; at += 65536) crypto.getRandomValues(body.subarray(at, at + 65536));
  const key = token();
  const stored = await request("write", key, { version: "new", body });
  assert.equal(stored.status, 204);
  const read = await request("read", key);
  assert.equal(read.status, 200);
  assert.ok(Buffer.from(await read.arrayBuffer()).equals(body));
});

test("invitations are single-use, isolated from snapshots, bounded and cancellable", async () => {
  const key = token();
  const body = crypto.getRandomValues(new Uint8Array(60));
  assert.equal((await request("offer", key, { body: body.slice(1) })).status, 400);
  assert.equal((await request("offer", key, { body })).status, 204);
  assert.equal((await request("offer", key, { body })).status, 409);
  assert.equal((await request("read", key)).status, 404);
  const claims = await Promise.all([origin, other].map(site => request("claim", key, { site })));
  assert.deepEqual(claims.map(response => response.status).sort(), [200, 404]);
  assert.deepEqual(new Uint8Array(await claims.find(response => response.ok).arrayBuffer()), body);
  const cancelled = token();
  await request("offer", cancelled, { body });
  assert.equal((await request("status", cancelled)).status, 204);
  assert.equal((await request("cancel", cancelled)).status, 204);
  assert.equal((await request("claim", cancelled)).status, 404);
  assert.equal((await request("status", cancelled)).status, 404);
});

test("two clients exchange only ciphertext, converge after a conflict and reject corrupted data", async () => {
  const sent = [];
  const fetcher = (url, init) => {
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(new URL(url).search, "");
    sent.push([url, init.headers, Buffer.from(init.body || []).toString("utf8")]);
    return runtime.dispatchFetch(service + new URL(url).pathname, {
      method: "POST", headers: { ...init.headers, Origin: origin }, body: init.body,
    });
  };
  function device(ids) {
    const view = { data: pinBackup(new Set(ids), new Map()), session: null };
    view.update = (joinKey, transport = fetcher) => exchange({
      session: view.session, joinKey, fetcher: transport, read: () => structuredClone(view.data),
      checkpoint(session) { view.session = session; },
      commit(session, data) { Object.assign(view, { session, data }); },
    });
    return view;
  }
  const a = device(["private-first-article"]), b = device(["private-second-article"]);
  await a.update();
  const code = await offer(a.session.key, fetcher);
  assert.ok(await offerPending(code, fetcher));
  const key = await claim(code.toLowerCase(), fetcher);
  assert.equal(key, a.session.key);
  assert.equal(await offerPending(code, fetcher), false);
  await assert.rejects(claim(code, fetcher), /code/);
  await b.update(key);
  await a.update();
  assert.deepEqual(a.data, b.data);
  assert.equal(a.data.article_ids.length, 2);
  assert.ok(!JSON.stringify(sent).includes(code));
  assert.ok(!JSON.stringify(sent).includes(key));
  assert.ok(!JSON.stringify(sent).includes("private-first-article"));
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
