import { articleCategories, articleSourceIds, articleWithinPublicationWindow, compileSearch } from "./domain.mjs?v=20261201-v29";

const DAY = 86_400_000;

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
    lanes: new Map(), sources: new Map(), categories: new Map(),
  };

  const searchActive = Boolean(search?.trim());
  const byId = searchActive ? new Map(articles.map(article => [article.id, article])) : null;
  const leadMatches = (id, categoryChoice = category) => {
    const lead = byId?.get(id);
    if (!lead || (privateSnapshot && lead.catalog_saved_only)) return false;
    const ids = articleSourceIds(lead);
    return !(ids.size && disabledSources.size && [...ids].every(sourceId => disabledSources.has(sourceId)))
      && (source === "All" || ids.has(source))
      && (lane === "All" || lane === lead.lane)
      && (categoryChoice === "All" || articleCategories(lead).includes(categoryChoice))
      && searchMatches(lead) && articleWithinPublicationWindow(lead, timeWindow, now);
  };
  for (const article of articles) {
    const ids = articleSourceIds(article);
    if (ids.size && disabledSources.size && [...ids].every(id => disabledSources.has(id))) continue;
    const isPinned = pinned.has(article.id);
    if (isPinned) result.pinnedCount++;
    const inWindow = !(privateSnapshot && article.catalog_saved_only) && articleWithinPublicationWindow(article, timeWindow, now);
    const inView = view === "pinned" ? isPinned
      : (!article.ai_grouped_into || (searchActive && !leadMatches(article.ai_grouped_into))) && inWindow;
    if (!inView && view !== "pinned" && searchActive && article.ai_grouped_into && inWindow
        && (lane === "All" || lane === article.lane) && (source === "All" || ids.has(source)) && searchMatches(article)) {
      // Count each facet as if it were selected. Its result may reveal a
      // secondary even when the All-category view shows only the lead.
      for (const name of articleCategories(article)) {
        if (!leadMatches(article.ai_grouped_into, name)) increment(result.categories, name);
      }
    }
    if (inView) {
      result.laneTotal++;
      increment(result.lanes, article.lane);
    }
    // The public phone source picker shows the whole enabled catalog in Pins;
    // private snapshot Pins only count pinned articles. Never widen the list.
    if (!inView && !(view === "pinned" && !privateSnapshot)) continue;
    if (lane !== "All" && article.lane !== lane) continue;
    if (!searchMatches(article)) continue;
    const categories = articleCategories(article);
    const categoryMatches = category === "All" || categories.includes(category);
    if (categoryMatches) {
      result.sourceTotal++;
      for (const id of ids) increment(result.sources, id);
    }
    if (!inView || (source !== "All" && !ids.has(source))) continue;
    result.categoryTotal++;
    for (const name of categories) increment(result.categories, name);
    if (categoryMatches) result.visible.push(article);
  }
  return result;
}
