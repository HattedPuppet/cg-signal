import { articleCategories, articleSourceIds, articleWithinPublicationWindow, compileSearch } from "./domain.mjs?v=20261227-v40";

const DAY = 86_400_000;

// Prefer the publisher's release labels. Baseline feeds still have topic tags.
const TECH_LABELS = new Map([
  ["Tutorials & Breakdowns", "tutorials"],
  ["Tools & Updates", "updates"],
  ["Research & Techniques", "research"],
]);
const TECH_TOPICS = new Map([
  ["Breakdowns & production stories", "tutorials"],
  ["Releases & product updates", "updates"],
  ["Research & emerging tech", "research"],
]);

function techSections(article) {
  const label = TECH_LABELS.get(article.story_type);
  if (label) return [label];
  return [...new Set((article.topic_tags || []).map(tag => TECH_TOPICS.get(tag)).filter(Boolean))];
}

function increment(counts, key) {
  counts.set(key, (counts.get(key) || 0) + 1);
}

// Derive a render model without DOM, storage, or sorting. Articles arrive in
// display order. Each facet counts matches *without its own selection*.
export function selectMobileView(articles, filters, { privateSnapshot = false, now = new Date() } = {}) {
  const { view, lane, source, category, search, pinned, disabledSources, timeWindow } = filters;
  const searchMatches = compileSearch(search, {
    isStatus: (article, value) => value === "new" && now - Date.parse(article.published_at) < DAY,
  });
  const result = {
    visible: [], pinnedCount: 0, laneTotal: 0, sourceTotal: 0, categoryTotal: 0,
    lanes: new Map(), sources: new Map(), categories: new Map(), techSections: new Map(),
  };

  // Count each group once per facet, independently of which member
  // represents the group under the current filters. Pins keep their own IDs.
  const pins = view === "pinned";
  const seen = new Map();
  function count(facet, key, group) {
    if (group) {
      let groups = seen.get(facet);
      if (!groups) seen.set(facet, groups = new Map());
      let keys = groups.get(group);
      if (!keys) groups.set(group, keys = new Set());
      if (keys.has(key)) return;
      keys.add(key);
    }
    if (typeof facet === "string") result[facet]++;
    else increment(facet, key);
  }
  const visibleLeads = new Set();
  const pinnedKeys = new Set();
  const leadIds = new Set(articles.map(a => a.ai_grouped_into).filter(Boolean));
  for (const article of articles) {
    const ids = articleSourceIds(article);
    const lead = leadIds.has(article.id) || article.ai_group_lead;
    if (lead && disabledSources.has(article.source_id)) continue;
    if (ids.size && disabledSources.size && [...ids].every(id => disabledSources.has(id))) continue;
    const isPinned = pinned.has(article.id);
    if (isPinned) {
      const key = privateSnapshot && article.url ? JSON.stringify([article.source_id, article.url]) : article.id;
      pinnedKeys.add(key);
    }
    const inView = pins ? isPinned : !(privateSnapshot && article.catalog_saved_only)
      && articleWithinPublicationWindow(article, timeWindow, now);
    const group = pins ? null : article.ai_grouped_into || (lead ? article.id : null);
    // Public Pins keeps the whole enabled catalog in the source picker.
    if (!inView && !(pins && !privateSnapshot)) continue;
    if (!searchMatches(article)) continue;
    const categories = articleCategories(article);
    const categoryMatches = category === "All" || categories.includes(category);
    const sourceMatches = source === "All" || ids.has(source);
    const matchesBoth = inView && categoryMatches && sourceMatches;
    if (matchesBoth) {
      count("laneTotal", null, group);
      count(result.lanes, article.lane, group);
    }
    if (lane !== "All" && article.lane !== lane) continue;
    if (lane === "Tech & Development") {
      const sections = techSections(article);
      if (matchesBoth) {
        for (const section of sections) count(result.techSections, section, group);
      }
      if (filters.techSection && !sections.includes(filters.techSection)) continue;
    }
    if (categoryMatches) {
      count("sourceTotal", null, group);
      for (const id of ids) count(result.sources, id, group);
    }
    if (!inView || !sourceMatches) continue;
    count("categoryTotal", null, group);
    for (const name of categories) count(result.categories, name, group);
    if (categoryMatches) {
      result.visible.push(article);
      if (lead) visibleLeads.add(article.id);
    }
  }
  if (!pins && visibleLeads.size) {
    result.visible = result.visible.filter(article => !visibleLeads.has(article.ai_grouped_into));
  }
  result.pinnedCount = pinnedKeys.size;
  return result;
}
