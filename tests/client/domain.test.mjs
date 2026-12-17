import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  ARTICLE_LANE_VALUES,
  SOFTWARE_GROUP_COLORS,
  SOFTWARE_GROUP_ORDER,
  FEED_SCHEMA_VERSION,
  articleCategories,
  articleIsPublishable,
  articleSourceIds,
  articleTopics,
  displayedCoverage,
  articleWithinPublicationWindow,
  availablePublicationWindow,
  feedPayloadIsStructurallyCompatible,
  matchesSearch,
  normalizeSearchQuery,
  publicationWindowStart,
  searchTokens,
  softwareGroup,
  thumbnailReferenceIsValid,
} from "../../static/domain.mjs";

test("dated snapshots widen only to the first non-empty publication window", () => {
  const reference = new Date(2026, 11, 1, 12);
  const november = { published_at: new Date(2026, 10, 30, 12).toISOString() };
  const september = { published_at: new Date(2026, 8, 30, 12).toISOString() };
  const december = { published_at: new Date(2026, 11, 1, 10).toISOString() };
  const future = { published_at: new Date(2026, 11, 3, 10).toISOString() };
  assert.equal(availablePublicationWindow([november], "month", reference), "quarter");
  assert.equal(availablePublicationWindow([september], "month", reference), "all");
  assert.equal(availablePublicationWindow([november, december], "month", reference), "month");
  assert.equal(availablePublicationWindow([future], "month", reference), "month");
  assert.equal(availablePublicationWindow([], "quarter", reference), "quarter");
});

const article = {
  id: "story-1",
  title: "A Blender workflow 日本語 guide",
  summary: "Production techniques for procedural materials",
  url: "https://example.com/story-1",
  image: "",
  source: "Example Studio",
  source_id: "example",
  source_site: "https://example.com",
  accent: "#fff",
  lane: "Tech & Development",
  software_group: "Blender",
  software_tags: ["Blender"],
  topic_tags: ["Materials & texturing"],
  priority_reasons: [],
  published_at: "2026-08-05T12:00:00Z",
  sources: [{ id: "example", name: "Example Studio" }],
  related: [],
};

test("search grammar handles aliases, quoted values, negation, and Unicode", () => {
  const tokens = searchTokens('#unreal -#industry #topic:"Materials & texturing" "日本語"');
  assert.deepEqual(tokens, [
    { negative: false, field: "software", value: "unreal engine" },
    { negative: true, field: "software", value: "industry context" },
    { negative: false, field: "topic", value: "materials & texturing" },
    { negative: false, field: "text", value: "日本語" },
  ]);
  assert.equal(normalizeSearchQuery("#unreal engine"), '#software:"Unreal Engine"');
});

test("shared search delegates #is status semantics to the caller", () => {
  const calls = [];
  assert.equal(matchesSearch(article, "#blender #is:saved", {
    isStatus: (item, status) => {
      calls.push([item.id, status]);
      return status === "saved";
    },
  }), true);
  assert.deepEqual(calls, [["story-1", "saved"]]);
  assert.equal(matchesSearch(article, "#is:saved", { isStatus: () => false }), false);
});

test("categories and source IDs are normalized consistently", () => {
  assert.deepEqual(articleCategories(article), ["Blender"]);
  assert.deepEqual(articleTopics(article), []);
  assert.equal(softwareGroup({ lane: "Industry" }), "Industry context");
  assert.deepEqual([...articleSourceIds(article)], ["example"]);
  assert.equal(SOFTWARE_GROUP_ORDER[0], "Unreal Engine");
  assert.equal(SOFTWARE_GROUP_COLORS.Blender, "#f18a21");
});

test("production articles expose their topic fallback", () => {
  assert.deepEqual(articleCategories({ lane: "Tech & Development" }), ["Production techniques"]);
  assert.deepEqual(articleTopics({ lane: "Tech & Development" }), ["Other production"]);
});

test("publication windows share month and quarter boundaries", () => {
  const now = new Date("2026-08-07T12:00:00Z");
  const monthStart = publicationWindowStart("month", now);
  const quarterStart = publicationWindowStart("quarter", now);
  assert.deepEqual([monthStart.getFullYear(), monthStart.getMonth(), monthStart.getDate()], [2026, 7, 1]);
  assert.deepEqual([quarterStart.getFullYear(), quarterStart.getMonth(), quarterStart.getDate()], [2026, 5, 1]);
  assert.equal(articleWithinPublicationWindow({ published_at: "2026-08-01T00:00:00Z" }, "month", now), true);
  assert.equal(articleWithinPublicationWindow({ published_at: "2026-07-31T10:00:00Z" }, "month", now), false);
  assert.equal(articleWithinPublicationWindow({ published_at: "not-a-date" }, "month", now), false);
  assert.equal(articleWithinPublicationWindow({ published_at: "2020-01-01T00:00:00Z" }, "all", now), true);
});

test("publication policy matches the backend fixtures in every time window", () => {
  const fixture = JSON.parse(readFileSync(new URL("../fixtures/publication_policy.json", import.meta.url), "utf8"));
  const now = new Date(fixture.now);
  for (const item of fixture.cases) {
    assert.equal(articleIsPublishable(item.article, now), item.expected, item.name);
    if (!item.expected) {
      for (const window of ["month", "quarter", "all"]) {
        assert.equal(articleWithinPublicationWindow(item.article, window, now), false, `${item.name}: ${window}`);
      }
    }
  }
});

test("feed schema contract accepts only the canonical structural revision", () => {
  assert.equal(FEED_SCHEMA_VERSION, 2);
  assert.deepEqual([...ARTICLE_LANE_VALUES], ["Tech & Development", "Industry", "Business"]);
  const valid = {
    feed_schema_version: 2,
    generated_at: "2026-08-05T12:00:00Z",
    sources: [{ id: "example", name: "Example Studio" }],
    articles: [article],
  };
  assert.equal(feedPayloadIsStructurallyCompatible(valid), true);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, articles: [] }), true);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, articles: [{ ...article, summary: "" }] }), true);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, articles: [{ ...article, summary: null }] }), false);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, feed_schema_version: 1 }), false);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, classification_version: 999 }), true);
  assert.equal(feedPayloadIsStructurallyCompatible({ feed_schema_version: 2, articles: [{ ...article, lane: "Unknown" }] }), false);
});

test("disabled publishers are hidden in deterministic and AI coverage", () => {
  const sources = [{ id: "one", name: "First" }, { id: "two", name: "Second" }];
  const related = [{ source: "Second" }, { source_id: "two" }, { source: "Unknown" }, { source_id: "one" }];
  for (const ai_group_lead of [false, true]) {
    const lead = { ...article, source_id: "one", ai_group_lead, sources, related };
    assert.deepEqual(displayedCoverage(lead, new Set(["two"])).related, [related[3]]);
    assert.equal(displayedCoverage(lead, new Set()), lead);
  }
});

test("group pointers require an unambiguous lead with matching coverage", () => {
  const check = (...articles) => feedPayloadIsStructurallyCompatible({
    feed_schema_version: 2, generated_at: "2026-08-05T12:00:00Z", sources: [], articles,
  });
  const secondary = { ...article, id: "b", ai_grouped_into: "a" };
  const lead = { ...article, id: "a", url: "https://example.com/lead", ai_group_lead: true, related: [article] };
  assert.equal(check(secondary, lead), true);
  assert.equal(check(secondary), false);
  assert.equal(check(secondary, { ...lead, ai_group_lead: false }), false);
  assert.equal(check(secondary, { ...article, id: "a", ai_grouped_into: "b" }), false);
  assert.equal(check(secondary, { ...lead, related: [] }), false);
  assert.equal(check(secondary, { ...lead, related: [{ ...article, source_id: "other" }] }), false);
  assert.equal(check(secondary, lead, lead), false);
});

test("feed schema rejects malformed render fields and URLs", () => {
  const valid = {
    feed_schema_version: 2,
    generated_at: "2026-08-05T12:00:00Z",
    sources: [{ id: "example", name: "Example Studio" }],
    articles: [article],
  };
  for (const marker of [{ ai_grouped_into: article.id }, { ai_grouped_into: 1 }, { ai_group_lead: "true" }]) {
    assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, articles: [{ ...article, ...marker }] }), false);
  }
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, articles: [{ ...article, software_tags: null }] }), false);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, articles: [{ ...article, sources: [null] }] }), false);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, articles: [{ ...article, related: [{ title: "x" }] }] }), false);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, articles: [{ ...article, url: "javascript:alert(1)" }] }), false);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, articles: [{ ...article, image: "https://cdn.example.test/card.jpg" }] }), false);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, unavailable_sources: [null] }), false);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, articles: [{ ...article, priority_score: Number.NaN }] }), false);
  assert.equal(feedPayloadIsStructurallyCompatible({ ...valid, schema_version: 1 }), false);
});

test("thumbnail references are exact content-addressed project-relative assets", () => {
  const reference = `thumbnails/${"a".repeat(64)}.jpg`;
  assert.equal(thumbnailReferenceIsValid(reference), true);
  assert.equal(feedPayloadIsStructurallyCompatible({
    feed_schema_version: 2,
    generated_at: "2026-08-05T12:00:00Z",
    sources: [{ id: "example", name: "Example Studio" }],
    articles: [{ ...article, image: reference }],
  }), true);
  assert.equal(thumbnailReferenceIsValid(`thumbnails/${"A".repeat(64)}.jpg`), false);
  assert.equal(thumbnailReferenceIsValid("/assets/card.jpg"), false);
  assert.equal(thumbnailReferenceIsValid("https://cdn.example/card.jpg"), false);
  assert.equal(thumbnailReferenceIsValid(""), true);
});
