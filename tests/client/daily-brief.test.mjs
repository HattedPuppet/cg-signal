import assert from "node:assert/strict";
import test from "node:test";
import { dailyBrief, briefExcerpt } from "../../static/daily-brief.mjs";
import { preferredLanguage } from "../../static/language.mjs";
import { mergePins, pinBackup, pinLink, PIN_LIMIT } from "../../static/pins.mjs";

const now = Date.parse("2024-12-31T17:00:00Z"); // Jan 1, 02:00 in Japan
function story(id, changes = {}) {
  return {
    id, source_id: "studio", source: "Studio", title: `Story ${id}`, summary: `First sentence. More text for ${id}.`,
    software_group: "Blender", software_tags: ["Blender"], url: `https://example.test/${id}`,
    published_at: "2024-12-31T16:00:00Z", lane: "Tech & Development", ...changes,
  };
}

test("daily windows use JST across years and never show a future release", () => {
  const rows = [
    story("now", { published_at: new Date(now).toISOString() }),
    story("midnight", { published_at: "2024-12-31T15:00:00Z" }),
    story("yesterday", { published_at: "2024-12-31T14:59:59.999Z" }),
    story("boundary", { published_at: "2024-12-30T17:00:00Z" }),
    story("tooearly", { published_at: "2024-12-30T14:59:59.999Z" }),
    story("future", { published_at: new Date(now + 1).toISOString() }),
    story("invalid", { published_at: "2026-no" }),
  ];
  assert.equal(dailyBrief(rows, { now, period: "day" }).total, 4);
  const picks = period => dailyBrief(rows.map(row => ({ ...row, summary: `New production features in ${row.id}.` })),
    { now, period }).picks.map(row => row.article.id);
  assert.deepEqual(picks("today"), ["now", "midnight"]);
  assert.deepEqual(picks("yesterday"), ["yesterday", "boundary"]);
  assert.equal(dailyBrief([], { now }).total, 0);
});

test("show at most three distinct takeaways across the two main lanes and count topics once per story", () => {
  const rows = [story("a", { priority_score: 99, software_tags: ["Blender", "Blender"] }),
    story("b", { priority_score: 98 }), story("c", { source_id: "second", priority_score: 55 }),
    story("d", { source_id: "third", priority_score: 9 })];
  for (const lane of ["Industry", "Business"]) {
    for (let i = 0; i < 4; i++) rows.push(story(lane + i, { lane, priority_score: i }));
  }
  const brief = dailyBrief(rows.map(row => ({ ...row, summary: `New production features in ${row.id}.` })), { now });
  assert.equal(brief.total, 12);
  assert.deepEqual(brief.picks.map(row => row.article.id), ["a", "Industry3", "b"]);
  assert.equal(brief.focus, "Blender appears in 4 tech stories.");
});

test("exclude archived saves and disabled sources, deduplicate leads and recover an eligible alternate", () => {
  const rows = [story("secondary", { source_id: "other", ai_grouped_into: "lead" }),
    story("lead", { ai_group_lead: true }), story("archived", { catalog_saved_only: true }),
    story("duplicate", { url: "https://example.test/lead" }),
    story("event", { source_id: "game-developer", url: "https://gamedeveloper.com/events/expo" })];
  assert.equal(dailyBrief(rows, { now }).total, 1);
  assert.equal(dailyBrief(rows, { now }).picks[0].article.id, "lead");
  const filtered = dailyBrief(rows, { now, muted: new Set(["studio"]) });
  assert.deepEqual(filtered.picks.map(row => row.article.id), ["secondary"]);
});

test("a muted lead can only contribute a dated, enabled original with its own title and URL", () => {
  const sources = [{ id: "studio", name: "Studio" }, { id: "other", name: "Other" }];
  const alternate = { source: "Other", title: "Separate report", url: "https://other.test/one",
    published_at: "2024-12-31T16:14:00Z" };
  const muted = new Set(["studio"]);
  const read = (link, publishers = sources) => dailyBrief([story("one", { cluster_size: 2, sources: publishers,
    related: [link] })], { now, muted });
  for (const link of [alternate, { ...alternate, source_id: "other" }]) {
    const result = read(link);
    assert.equal(result.total, 1);
    assert.deepEqual(result.picks, []);
    assert.equal(result.sources[0].title, alternate.title);
    assert.equal(result.sources[0].url, alternate.url);
    assert.equal(result.sources[0].source_id, "other");
    assert.equal(result.sources[0].summary, "");
    assert.equal(result.sources[0].published_at, alternate.published_at);
  }
  assert.equal(read({ ...alternate, published_at: "2024-12-30T15:00:00Z" }).total, 0);
  assert.equal(read({ ...alternate, source: "Unknown" }).total, 0);
  assert.equal(read(alternate, [...sources, { id: "ambiguous", name: "Other" }]).total, 0);
  muted.add("other");
  assert.equal(read(alternate).total, 0);
});

test("a separately enabled interview section only restores its own originals", () => {
  const section = { id: "automaton-interviews", name: "AUTOMATON Interviews", publisher_id: "automaton" };
  const lead = story("lead", { source: "AUTOMATON", source_id: "automaton", summary: "",
    sources: [{ id: "automaton", name: "AUTOMATON" }, section] });
  const muted = new Set(["automaton"]);
  const read = row => dailyBrief([row], { now, muted }).sources.map(item => item.url);
  assert.deepEqual(read(lead), [lead.url]);
  const link = { source: section.name, url: "https://automaton-media.com/articles/interviewsjp/story",
    title: "Interview", published_at: lead.published_at };
  assert.deepEqual(read({ ...lead, related: [link] }), [link.url]);
  muted.add(section.id);
  assert.deepEqual(read(lead), []);
  assert.deepEqual(read({ ...lead, related: [link] }), []);
});

test("excerpts preserve the original language, skip boilerplate and avoid other publishers' text", () => {
  assert.equal(briefExcerpt(story("a")), "First sentence.");
  assert.equal(briefExcerpt(story("a", { summary: "光の調整が可能。続きはこちら。" })), "光の調整が可能。");
  assert.equal(briefExcerpt(story("a", { summary: "Story a" })), "");
  assert.equal(briefExcerpt(story("a", { source: "3D人", summary: "3D人-3dnchu-" })), "");
  assert.equal(briefExcerpt(story("a", { cluster_size: 2 })), "");
  assert.equal(briefExcerpt(story("a", { summary: "🎬".repeat(200) })), "🎬".repeat(138) + "…");
  assert.equal(briefExcerpt(story("a", { summary: "本日ソフトが公開されました。WindowsとLinuxに対応しています。" })),
    "WindowsとLinuxに対応しています。");
});

test("notes need evidence beyond the headline, and disappear with hidden, stale or revised articles", () => {
  const article = story("tool", { title: "Particle tool released", summary: "It runs entirely on one NVIDIA GPU." });
  const tip = { id: article.id, en: "Simulate on a single NVIDIA GPU.", ja: "GPUのみで動作します。", quote: "one NVIDIA GPU" };
  const read = (row, options = {}) => dailyBrief([row], { now, tips: [tip], ...options });
  assert.equal(read(article).picks[0].text, tip.en);
  assert.ok(read(article).picks[0].ai);
  assert.equal(read(article, { muted: new Set(["studio"]) }).picks.length, 0);
  assert.equal(read(article, { period: "yesterday" }).picks.length, 0);
  for (const changed of [{ quote: "unsupported" }, { en: "<script>bad</script>" }, { en: article.title }]) {
    assert.equal(read(article, { tips: [{ ...tip, ...changed }] }).picks[0].text, article.summary);
  }
  const headlines = read({ ...article, summary: article.title });
  assert.equal(headlines.picks.length, 0);
  assert.deepEqual(headlines.sources.map(row => row.id), ["tool"]);
  assert.equal(read({ ...article, cluster_size: 2 }).picks.length, 0);
});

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
