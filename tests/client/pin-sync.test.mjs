import test from "node:test";
import assert from "node:assert/strict";
import { pinBackup, PIN_LIMIT } from "../../static/pins.mjs";
import { reconcile, readSession, exchange, SyncError, keys, open, seal } from "../../static/pin-sync.mjs";
import { generateSeed, deviceFromSeed, deviceChannel, requestPair } from "../../static/devices.mjs";

function pins(ids, without = []) {
  return pinBackup(new Set(ids), new Map(ids.filter(id => !without.includes(id)).map(id => [id, {
    id, title: "Article " + id, url: "https://example.test/" + id,
    published_at: "2024-05-01T12:00:00Z", source: "Example", source_id: "ex", lane: "Industry",
    software_group: "Other", summary: "Excluded", image: "Excluded", notes: "Excluded",
  }])));
}

test("initial sync preserves both collections including missing links and excludes private fields", () => {
  const local = pins(["a", "b", "d"], ["a", "d"]);
  const merged = reconcile([], local, pins(["c", "a", "b"], ["b"]));
  assert.deepEqual(merged.article_ids, ["c", "a", "b", "d"]);
  assert.deepEqual(merged.links.map(item => item.id).sort(), ["a", "b", "c"]);
  assert.ok(!JSON.stringify(merged).includes("Excluded"));
  assert.deepEqual(reconcile(merged.article_ids, merged, merged), merged);
});

test("independent offline changes preserve concurrent additions and both intentional removals", () => {
  const base = ["old", "other", "keep"];
  const left = pins(["old", "keep", "local"]);
  const right = pins(["other", "keep", "remote"]);
  const expected = ["keep", "local", "remote"];
  assert.deepEqual(reconcile(base, left, right).article_ids.sort(), expected);
  assert.deepEqual(reconcile(base, right, left).article_ids.sort(), expected);
  assert.deepEqual(reconcile(["old"], pins(["old"]), pins([])).article_ids, []);
});

test("invalid snapshots and overflow fail without evicting earlier pins", () => {
  const old = pins(["old"]);
  for (const bad of [null, {}, { ...old, article_ids: [] }, { ...old, version: 2 },
    { ...old, links: [{ ...old.links[0], url: "javascript:bad()" }] }]) {
    assert.throws(() => reconcile([], bad, old), SyncError);
    assert.throws(() => reconcile([], old, bad), SyncError);
  }
  const ids = Array.from({ length: PIN_LIMIT }, (_, i) => "a" + i);
  const full = pins(ids, ids);
  assert.throws(() => reconcile([], old, full), /full/);
  assert.deepEqual(full.article_ids, ids);
  assert.deepEqual(old.article_ids, ["old"]);
});

test("malformed local pairing data or code does not issue requests", async () => {
  assert.equal(readSession(null), null);
  for (const data of ["", "{}", "null", "[]", "missing", '{"key":"invalid"}']) {
    assert.throws(() => readSession(data), SyncError);
  }
  let calls = 0;
  const fetcher = async () => { calls++; throw new Error(); };
  const client = await deviceFromSeed(await generateSeed());
  await assert.rejects(requestPair(client, "wrong-code", fetcher), /code/);
  await assert.rejects(exchange({ read: () => pins(["a"]), fetcher }), /invalid/);
  const session = { version: 2, group: client.id, device: client.id, revision: crypto.randomUUID(), links: 0, ids: [] };
  for (const patch of [{ key: client.id }, { group: "wrong" }, { device: 1 }, { version: 3 }]) {
    assert.throws(() => readSession(JSON.stringify({ ...session, ...patch })), SyncError);
  }
  const other = await deviceFromSeed(await generateSeed());
  await assert.rejects(exchange({ session, channel: deviceChannel(other, client.id, fetcher) }), /invalid/);
  assert.equal(calls, 0);
});

function snapshotServer() {
  let revision = "new", bytes, box;
  return async (url, { headers, body }) => {
    const expected = headers["X-Pin-Version"];
    if (url.endsWith("/create") || url.endsWith("/write")) {
      if (url.endsWith("/create")) box = headers["X-Pin-Wrap"];
      if (expected !== revision) return new Response(null, { status: 409 });
      bytes = body.slice();
      revision = crypto.randomUUID();
      return new Response(null, { status: 204, headers: { "X-Pin-Version": revision } });
    }
    assert.ok(url.endsWith("/read"));
    return new Response(expected === revision ? null : bytes, {
      status: expected === revision ? 204 : 200, headers: { "X-Pin-Version": revision, "X-Pin-Wrap": box },
    });
  };
}

// A reloaded browser has the same IndexedDB seed and a separately stored
// checkpoint. Full exchanges between distinct devices run against Miniflare.
function device(ids, server, seed = generateSeed()) {
  const view = { file: pins(ids), json: null, seed };
  view.sync = async (fetcher = server, firstRead = false) => {
    const client = await deviceFromSeed(await seed);
    const session = readSession(view.json);
    return exchange({
      session, channel: deviceChannel(client, client.id, fetcher, !session && !firstRead),
      read: () => structuredClone(view.file),
      checkpoint(session) { view.json = JSON.stringify(session); },
      commit(session, file) { view.json = JSON.stringify(session); view.file = file; },
    });
  };
  return view;
}

test("an approved browser can reload and undo its first write without losing remote-only pins", async () => {
  for (const delivered of [true, false]) {
    const server = snapshotServer();
    const main = device(["owner"], server);
    await main.sync();
    const phone = device(["phone", "keep"], server, main.seed);
    await assert.rejects(phone.sync(async (url, init) => {
      if (!url.endsWith("/write")) return server(url, init);
      const saved = readSession(phone.json);
      assert.deepEqual(saved.ids, ["phone", "keep"]);
      assert.deepEqual(saved.pending.sort(), ["keep", "phone"]);
      assert.equal(saved.group, readSession(main.json).group);
      if (delivered) await server(url, init);
      throw new Error("lost first reply");
    }, true), /lost first reply/);
    const reloaded = device(["keep"], server, phone.seed);
    reloaded.json = phone.json;
    await reloaded.sync();
    assert.equal(readSession(reloaded.json).pending, undefined);
    await main.sync();
    for (const view of [reloaded, main]) assert.deepEqual(view.file.article_ids.sort(), ["keep", "owner"]);
  }
});

test("an offline undo survives a lost acknowledgement, reload and retry in either direction", async () => {
  for (const original of [[], ["a"]]) {
    const server = snapshotServer();
    const a = device(original, server);
    await a.sync();
    a.file = pins(original.length ? [] : ["a"]);
    await assert.rejects(a.sync(async (url, request) => {
      const response = await server(url, request);
      if (url.endsWith("/write")) throw new Error("response lost");
      return response;
    }), /response lost/);
    assert.deepEqual(readSession(a.json).pending, ["a"]);
    const reloaded = device(original, server, a.seed);
    reloaded.json = a.json;
    await reloaded.sync();
    assert.deepEqual(reloaded.file.article_ids, original);
    assert.equal(readSession(reloaded.json).pending, undefined);
    const b = device([], server, a.seed);
    await b.sync(server, true);
    assert.deepEqual(b.file.article_ids, original);
  }
});

test("undo after two interrupted writes preserves both intents across reload", async () => {
  for (const original of [[], ["a"]]) for (const delivered of [false, true]) {
    const server = snapshotServer();
    const a = device(original, server);
    await a.sync();
    const interrupt = send => async (url, request) => {
      if (!url.endsWith("/write")) return server(url, request);
      if (send) await server(url, request);
      throw new Error("interrupted");
    };
    a.file = pins(original.length ? [] : ["a"]);
    await assert.rejects(a.sync(interrupt(true)), /interrupted/);
    a.file = pins([...a.file.article_ids, "b"]);
    await assert.rejects(a.sync(interrupt(delivered)), /interrupted/);
    const expected = [...original, "b"];
    const reloaded = device(expected, server, a.seed);
    reloaded.json = a.json;
    await reloaded.sync();
    assert.deepEqual(reloaded.file.article_ids.sort(), expected);
    assert.equal(readSession(reloaded.json).pending, undefined);
    const b = device([], server, a.seed);
    await b.sync(server, true);
    assert.deepEqual(b.file.article_ids.sort(), expected);
  }
});

test("a change between claiming an invite and the first combined write retries with the same group key", async () => {
  const server = snapshotServer();
  const a = device(["a"], server), b = device(["b"], server, a.seed);
  await a.sync();
  let conflict = true;
  await b.sync(async (url, init) => {
    if (url.endsWith("/write") && conflict) {
      conflict = false;
      a.file = pins(["a", "c"]);
      await a.sync();
    }
    return server(url, init);
  }, true);
  assert.deepEqual(b.file.article_ids.sort(), ["a", "b", "c"]);
});

test("a stalled response body cannot hold the sync lock beyond the request deadline", async t => {
  let expire, reportSignal;
  const nativeTimer = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    if (delay !== 12_000) return nativeTimer(callback, delay, ...args);
    expire = callback;
  });
  const pendingSignal = new Promise(resolve => { reportSignal = resolve; });
  const task = requestPair(await deviceFromSeed(await generateSeed()), "ABCD-EFGH-JKLM-NPQR-STUV", async (_, { signal }) => {
    reportSignal(signal);
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(4)); } }));
  });
  const signal = await pendingSignal;
  await new Promise(resolve => setImmediate(resolve));
  expire();
  await assert.rejects(task, /network/);
  assert.equal(signal.aborted, true);
});

test("device credentials remain separate from session metadata and exports", async () => {
  const server = snapshotServer();
  const a = device(["one"], server);
  const seed = await a.seed;
  assert.equal(seed.extractable, false);
  const first = await deviceFromSeed(seed);
  const session = await a.sync();
  assert.deepEqual(Object.keys(session).sort(), ["device", "group", "ids", "links", "revision", "version"]);
  assert.equal(session.device, first.id);
  assert.equal(session.group, first.id);
  const serialized = a.json + JSON.stringify(a.file);
  for (const value of [first.token, Buffer.from(first.secret).toString("base64url")]) {
    assert.equal(serialized.includes(value), false);
  }
  assert.equal(await deviceFromSeed(structuredClone(seed)).then(d => d.id), first.id);
  assert.equal(first.wrap.extractable, false);
});

test("existing v1 can read and update its old snapshot without creating any new group", async () => {
  const material = crypto.getRandomValues(new Uint8Array(32));
  const key = Buffer.from(material).toString("base64url");
  const vault = await keys(material, "snapshot");
  let revision = crypto.randomUUID();
  // The previous reader encrypted with no additional authenticated data.
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, vault.key,
    Buffer.from(JSON.stringify(pins(["base", "remote"]))));
  let wire = Buffer.concat([iv, Buffer.from(cipher)]);
  const fetcher = (url, { headers, body }) => {
    assert.equal(headers.Authorization, "Bearer " + vault.token);
    const route = new URL(url).pathname;
    assert.ok(["/v1/read", "/v1/write"].includes(route));
    if (body) {
      assert.equal(headers["X-Pin-Version"], revision);
      revision = crypto.randomUUID();
      wire = body;
    }
    return new Response(body ? null : wire, { status: body ? 204 : 200, headers: { "X-Pin-Version": revision } });
  };
  let local = pins(["base", "local"]);
  const session = readSession(JSON.stringify({ key, revision, ids: ["base"], links: 1 }));
  const next = await exchange({ session, fetcher, read: () => local, checkpoint() {}, commit(_, file) { local = file; } });
  assert.equal(next.key, key);
  assert.deepEqual(local.article_ids, ["base", "remote", "local"]);
  assert.deepEqual(JSON.parse(Buffer.from(await open(vault.key, { wire }))).article_ids, local.article_ids);
  const otherContext = await seal(vault.key, iv, "other");
  await assert.rejects(open(vault.key, { wire: otherContext }), /invalid/);
});
