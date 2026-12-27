import assert from "node:assert/strict";
import test from "node:test";
import { preferredLanguage } from "../../static/language.mjs";
import { mergePins, pinBackup, pinLink, PIN_LIMIT } from "../../static/pins.mjs";

function story(id, changes = {}) {
  return {
    id, source_id: "studio", source: "Studio", title: `Story ${id}`, summary: `First sentence. More text for ${id}.`,
    software_group: "Blender", software_tags: ["Blender"], url: `https://example.test/${id}`,
    published_at: "2024-12-31T16:00:00Z", lane: "Tech & Development", ...changes,
  };
}

test("explicit and remembered reader language take priority over the browser", () => {
  assert.equal(preferredLanguage("ja", "en", "en-US"), "ja");
  assert.equal(preferredLanguage(null, "en", "ja-JP"), "en");
  assert.equal(preferredLanguage("invalid", "", "ja-JP"), "ja");
  assert.equal(preferredLanguage(null, null, "fr-FR"), "en");
});

test("backups only include link metadata, restore missing pins and keep existing links", () => {
  const a = story("a", { image:"thumb", notes:"mine", related: [] });
  const b = story("b");
  const data = pinBackup(new Set(["a", "b", "missing"]), new Map([["a", a], ["b", b]]));
  assert.equal(data.links[0].summary, "");
  for (const field of ["image", "related", "notes"]) assert.equal(field in data.links[0], false);
  const original = pinLink(story("a", { title: "Original" }));
  const saved = mergePins(data, new Set(["a","c"]), new Map([["a", original]]), [story("c")]);
  assert.deepEqual([...saved.pinned], ["a","c","b","missing"]);
  assert.deepEqual(saved.links.get("a"), original);
  assert.equal(saved.links.get("b").url, b.url);
  assert.equal(saved.links.size, 3);
  assert.equal(mergePins(JSON.parse(JSON.stringify(data)), saved.pinned, saved.links, []).added, 0);
});

test("legacy ID exports resolve live links, preserve missing IDs and never evict an older pin", () => {
  const old = { kind: "cg-signal-legacy-saved", version: 1, article_ids: ["a","missing"] };
  const plan = mergePins(old, new Set(), new Map(), [story("a")]);
  assert.equal(plan.pinned.size, 2);
  assert.equal(plan.links.get("a").url, "https://example.test/a");
  const full = new Set(Array.from({length: PIN_LIMIT}, (_, i) => "k" + i));
  assert.throws(() => mergePins(old, full, new Map(), []), /1,500/);
  assert.ok(full.has("k0") && !full.has("a"));
});

test("foreign, corrupted and unsafe backups fail before changing any pins", () => {
  const data = pinBackup(new Set(["a"]), new Map([["a", story("a")]]));
  const pinned = new Set(["kept"]);
  for (const bad of [null, {}, { ...data, version: 2 }, { ...data, article_ids: ["a", "a"] },
    { ...data, links: [story("b")] }, { ...data, links: [story("a", { url: "javascript:alert(1)" })] },
    { ...data, links: [story("a", { url: "https://user:secret@example.test" })] }]) {
    assert.throws(() => mergePins(bad, pinned, new Map(), []), /valid CG Signal/);
    assert.deepEqual([...pinned], ["kept"]);
  }
});
