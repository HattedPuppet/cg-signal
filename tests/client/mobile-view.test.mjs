import test from "node:test";
import assert from "node:assert/strict";
import { selectMobileView } from "../../static/mobile-view.mjs";
import { displayedCoverage } from "../../static/domain.mjs";

const now = new Date("2026-11-30T12:00:00Z");
const articles = [
  ["a", "one", "Blender"], ["b", "two", "Unity"], ["c", "one", "Unity"],
].map(([id, source_id, software_group]) => ({ id, source_id, software_group, lane: "Tech & Development", published_at: "2026-11-30T10:00:00Z" }));
articles[2].sources = [{ id: "one" }, { id: "two" }];
const filters = { view: "latest", lane: "All", source: "All", category: "All", search: "", pinned: new Set(["a", "c"]), disabledSources: new Set(), timeWindow: "month" };
const ids = view => view.visible.map(a => a.id);

test("phone facets exclude only their own selection and preserve card order", () => {
  const view = selectMobileView(articles, { ...filters, source: "one", category: "Unity", search: "#is:new" }, { now });
  assert.deepEqual(ids(view), ["c"]);
  assert.deepEqual([...view.categories], [["Blender", 1], ["Unity", 1]]);
  assert.deepEqual([...view.sources], [["two", 2], ["one", 1]]);
  assert.equal(view.categoryTotal, 2);
  assert.equal(view.sourceTotal, 2);
  assert.equal(view.laneTotal, 1);
  const partial = selectMobileView(articles, { ...filters, disabledSources: new Set(["one"]) }, { now });
  assert.deepEqual(ids(partial), ["b", "c"]);
  assert.equal(partial.pinnedCount, 1);
});

test("interview filters preserve the right link and count publishers in either lead order", () => {
  const main = { id: "automaton", name: "AUTOMATON" };
  const section = { id: "automaton-interviews", name: "AUTOMATON Interviews", publisher_id: main.id };
  const other = { id: "blender-developers", name: "Blender Developers" };
  const article = { ...articles[0], sources: [other, main, section], source_count: 2 };
  const project = (lead, disabled) => {
    const disabledSources = new Set(disabled);
    const selection = disabledSources.has(section.id) ? "All" : section.id;
    const view = selectMobileView([lead], { ...filters, disabledSources, source: selection }, { now });
    assert.deepEqual(ids(view), [lead.id]);
    return displayedCoverage(view.visible[0], disabledSources);
  };
  const interviewLead = { ...article, source_id: main.id, related: [{ source: other.name }] };
  for (const disabled of [[other.id], [other.id, main.id], [other.id, section.id]]) {
    const visible = project(interviewLead, disabled);
    assert.equal(visible.source_count, 1);
    assert.deepEqual(visible.related, []);
  }
  // Public history can contain links with only the source name.
  for (const info of [{ source: section.name }, { source: section.name, source_id: section.id }]) {
    const link = { ...info, url: "https://automaton-media.com/articles/interviewsjp/test" };
    const otherLead = { ...article, source_id: other.id, related: [link, { source: main.name }] };
    const sectionOnly = project(otherLead, [main.id]);
    assert.deepEqual(sectionOnly.related, [link]);
    assert.equal(sectionOnly.source_count, 2);
    assert.deepEqual(project(otherLead, [section.id]).related, otherLead.related);
    const neither = project(otherLead, [main.id, section.id]);
    assert.equal(neither.source_count, 1);
    assert.deepEqual(neither.related, []);
  }
});

test("the private pin badge counts bookmark keys while public pins count IDs", () => {
  const aliases = [articles[0], articles[2]].map(row => ({ ...row, url: "https://example.test/alias" }));
  assert.equal(selectMobileView(aliases, filters, { now, privateSnapshot: true }).pinnedCount, 1);
  assert.equal(selectMobileView(aliases, filters, { now }).pinnedCount, 2);
});

test("private Latest hides the grouped secondary but Pins keeps it addressable", () => {
  const feed = [{ ...articles[0], summary: "A shared keyword" },
    { ...articles[1], ai_grouped_into: "a", summary: "A shared keyword and distinctive nebula" }];
  assert.deepEqual(ids(selectMobileView(feed, filters, { now, privateSnapshot: true })), ["a"]);
  assert.deepEqual(ids(selectMobileView(feed, { ...filters, search: "nebula" }, { now, privateSnapshot: true })), ["b"]);
  feed[0].sources = [{ id: "one" }, { id: "two" }];
  feed[1].lane = "Industry";
  for (const privateSnapshot of [true, false]) {
    const select = changes => selectMobileView(feed, { ...filters, ...changes }, { now, privateSnapshot });
    assert.equal(select({}).lanes.get("Industry"), 1);
    assert.equal(select({}).laneTotal, 1);
    assert.equal(select({}).categories.get("Unity"), 1);
    assert.deepEqual(ids(select({ category: "Unity" })), ["b"]);
    assert.deepEqual(ids(select({ lane: "Industry" })), ["b"]);
    assert.deepEqual(ids(select({ disabledSources: new Set(["one"]) })), ["b"]);
  }
  const shared = { ...filters, search: "shared" };
  const result = selectMobileView(feed, shared, { now, privateSnapshot: true });
  assert.deepEqual(ids(result), ["a"]);
  assert.equal(result.categories.get("Unity"), 1);
  assert.deepEqual(ids(selectMobileView(feed, { ...shared, category: "Unity" }, { now, privateSnapshot: true })), ["b"]);
  assert.deepEqual(ids(selectMobileView(feed, { ...filters, view: "pinned", pinned: new Set(["b"]) }, { now, privateSnapshot: true })), ["b"]);
});

test("Pins bypass recency without leaking saved-only cards into private Latest or inflating private source counts", () => {
  const savedOnly = { ...articles[0], id: "old", catalog_saved_only: true, published_at: "2026-05-10T10:00:00Z" };
  const feed = [savedOnly, ...articles];
  const pins = { ...filters, view: "pinned", pinned: new Set(["old"]) };
  for (const privateSnapshot of [false, true]) {
    const view = selectMobileView(feed, pins, { now, privateSnapshot });
    assert.deepEqual(ids(view), ["old"]);
    assert.equal(view.categoryTotal, 1);
    assert.equal(view.laneTotal, 1);
    assert.equal(view.sourceTotal, privateSnapshot ? 1 : 4);
  }
  const latest = selectMobileView(feed, { ...filters, timeWindow: "all" }, { now, privateSnapshot: true });
  assert.deepEqual(ids(latest), ["a", "b", "c"]);
  const searched = selectMobileView(feed, { ...pins, search: "#is:new" }, { now, privateSnapshot: true });
  assert.equal(searched.sourceTotal, 0);
  assert.equal(searched.laneTotal, 0);
});

test("Tech sections respect existing release labels and fall back to topic tags without hiding unlabeled stories", () => {
  const rows = [
    { ...articles[0], story_type: "Tutorials & Breakdowns", topic_tags: ["Research & emerging tech"] },
    { ...articles[1], topic_tags: ["Releases & product updates", "Research & emerging tech"] },
    articles[2],
    { ...articles[0], id: "news", lane: "Industry", topic_tags: ["Releases & product updates"] },
  ];
  const select = changes => selectMobileView(rows, { ...filters, lane: "Tech & Development", ...changes }, { now });
  const tech = select({});
  assert.deepEqual(ids(tech), ["a", "b", "c"]);
  assert.deepEqual([...tech.techSections], [["tutorials", 1], ["updates", 1], ["research", 1]]);
  assert.deepEqual(ids(select({ techSection: "research" })), ["b"]);
  assert.deepEqual(ids(select({ techSection: "tutorials" })), ["a"]);
  assert.equal(select({ category: "Unity" }).techSections.has("tutorials"), false);
  assert.equal(select({ search: "#blender" }).lanes.get("Industry"), 1);
  assert.deepEqual(ids(select({ lane: "Industry", techSection: "updates" })), ["news"]);
});

test("the last 24 hours cross calendar months and never trim pins", () => {
  const midnight = new Date(2026, 11, 1, 0, 15);
  const rows = articles.map((row, i) => ({ ...row, published_at: new Date(midnight - 86_400_000 + 1 - i).toISOString() }));
  const select = view => selectMobileView(rows, { ...filters, timeWindow: "day", view }, { now: midnight });
  assert.deepEqual(ids(select("latest")), ["a", "b"]);
  assert.deepEqual(ids(select("pinned")), ["a", "c"]);
});
