import test from "node:test";
import assert from "node:assert/strict";
import { pinBackup, PIN_LIMIT } from "../../static/pins.mjs";
import { reconcile, readSession, claim, exchange, SyncError } from "../../static/pin-sync.mjs";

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
  await assert.rejects(claim("wrong-code", fetcher), /code/);
  await assert.rejects(exchange({ joinKey: "bad", read: () => pins(["a"]), fetcher }), /invalid/);
  assert.equal(calls, 0);
});

function snapshotServer() {
  let revision = "new", bytes;
  return async (url, { headers, body }) => {
    const expected = headers["X-Pin-Version"];
    if (url.endsWith("/write")) {
      if (expected !== revision) return new Response(null, { status: 409 });
      bytes = body.slice();
      revision = crypto.randomUUID();
      return new Response(null, { status: 204, headers: { "X-Pin-Version": revision } });
    }
    assert.ok(url.endsWith("/read"));
    return new Response(expected === revision ? null : bytes, {
      status: expected === revision ? 204 : 200, headers: { "X-Pin-Version": revision },
    });
  };
}

function device(ids, server) {
  const view = { file: pins(ids), json: null };
  view.sync = (fetcher = server, joinKey) => exchange({
    session: readSession(view.json), joinKey, fetcher,
    read: () => structuredClone(view.file),
    checkpoint(session) { view.json = JSON.stringify(session); },
    commit(session, file) { view.json = JSON.stringify(session); view.file = file; },
  });
  return view;
}

test("an offline undo survives a lost acknowledgement, reload and retry in either direction", async () => {
  for (const original of [[], ["a"]]) {
    const server = snapshotServer();
    const a = device(original, server);
    const key = (await a.sync()).key;
    a.file = pins(original.length ? [] : ["a"]);
    await assert.rejects(a.sync(async (url, request) => {
      const response = await server(url, request);
      if (url.endsWith("/write")) throw new Error("response lost");
      return response;
    }), /response lost/);
    assert.deepEqual(readSession(a.json).pending, ["a"]);
    const reloaded = device(original, server);
    reloaded.json = a.json;
    await reloaded.sync();
    assert.deepEqual(reloaded.file.article_ids, original);
    assert.equal(readSession(reloaded.json).pending, undefined);
    const b = device([], server);
    await b.sync(server, key);
    assert.deepEqual(b.file.article_ids, original);
  }
});

test("undo after two interrupted writes preserves both intents across reload", async () => {
  for (const original of [[], ["a"]]) for (const delivered of [false, true]) {
    const server = snapshotServer();
    const a = device(original, server);
    const key = (await a.sync()).key;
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
    const reloaded = device(expected, server);
    reloaded.json = a.json;
    await reloaded.sync();
    assert.deepEqual(reloaded.file.article_ids.sort(), expected);
    assert.equal(readSession(reloaded.json).pending, undefined);
    const b = device([], server);
    await b.sync(server, key);
    assert.deepEqual(b.file.article_ids.sort(), expected);
  }
});

test("a change between claiming an invite and the first combined write retries with the same group key", async () => {
  const server = snapshotServer();
  const a = device(["a"], server), b = device(["b"], server);
  const key = (await a.sync()).key;
  let conflict = true;
  await b.sync(async (url, init) => {
    if (url.endsWith("/write") && conflict) {
      conflict = false;
      a.file = pins(["a", "c"]);
      await a.sync();
    }
    return server(url, init);
  }, key);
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
  const task = claim("ABCD-EFGH-JKLM-NPQR-STUV", async (_, { signal }) => {
    reportSignal(signal);
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(4)); } }));
  });
  const signal = await pendingSignal;
  await new Promise(resolve => setImmediate(resolve));
  expire();
  await assert.rejects(task, /network/);
  assert.equal(signal.aborted, true);
});
