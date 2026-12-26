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
