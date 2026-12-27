import {
  FEED_SCHEMA_VERSION,
  SOFTWARE_GROUP_ORDER,
  LANE_VALUES,
  SOFTWARE_GROUP_COLORS,
  articleCategories,
  articleIsPublishable,
  articleIsRenderSafe,
  articleSourceIds,
  displayedCoverage,
  availablePublicationWindow,
  feedPayloadIsStructurallyCompatible,
  thumbnailReferenceIsValid,
} from "./domain.mjs?v=20261227-v42";
import { selectMobileView } from "./mobile-view.mjs?v=20261227-v42";
import { installLanguage, t, storyCount, relativeTime, expandedWindowNotice } from "./language.mjs?v=20261227-v42";
import { INTERVIEWS, PIN_LIMIT, PIN_FILE_LIMIT, LIMIT_MESSAGE, pinLink, pinBackup, mergePins } from "./pins.mjs?v=20261227-v42";
import { FeedList } from "./feed-list.mjs?v=20261227-v42";

const privateCatalogMeta = document.querySelector('meta[name="cg-signal-private"]');
const privateCatalogMode = privateCatalogMeta !== null;
const privateSnapshotMode = privateCatalogMeta?.content === "snapshot";
const privateD1Mode = privateCatalogMode && !privateSnapshotMode;
let pinSync;
const DEFAULT_WINDOW = privateD1Mode ? "all" : "month";
const TECH = "Tech & Development";
const SECTION_TITLES = new Map([
  ["tutorials", "Tutorials & breakdowns"],
  ["updates", "Tools & updates"],
  ["research", "Research & techniques"],
]);
const LANE_TITLES = new Map([
  ["All", "What is worth a look"], [TECH, "Technical articles"],
  ["Industry", "Industry news"], ["Business", "Business news"],
]);

const storageKeys = {
  pinned: "cg-signal-mobile:pinned",
  pinLinks: "cg-signal-mobile:pin-links",
  feed: "cg-signal-mobile:last-feed",
  disabledSources: "cg-signal-mobile:disabled-sources",
  density: "cg-signal-mobile:density",
  timeWindow: "cg-signal-mobile:time-window",
  lane: "cg-signal-mobile:lane",
  session: "cg-signal-mobile:reading-session",
};

const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const FEED_STALE_AFTER_MS = 90 * 60 * 1000;

const TIME_WINDOW_LABELS = {
  day: "Last 24 hours",
  month: "This month",
  quarter: "Last 3 months",
  all: "All available",
};

function preference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function savePreference(key, value) {
  try { localStorage.setItem(key, value); } catch { /* Keep the selection for this session. */ }
}

const readingSession = readReadingSession();
const readingPositions = readingSession.positions;
let initialPosition = readingPositions[readingSession.view] || null;

const state = {
  payload: null,
  articles: [],
  pinned: new Set(),
  pinLinks: new Map(),
  archivedPins: [],
  pinReadError: false,
  pinStorageError: false,
  pinLimitReached: false,
  disabledSources: privateCatalogMode ? new Set() : disabledSourceSet(),
  lane: readingSession.lane,
  techSection: readingSession.techSection,
  category: readingSession.category,
  source: readingSession.source,
  search: readingSession.search,
  view: readingSession.view,
  pendingPayload: null,
  timeWindow: Object.prototype.hasOwnProperty.call(TIME_WINDOW_LABELS, preference(storageKeys.timeWindow))
    ? preference(storageKeys.timeWindow)
    : DEFAULT_WINDOW,
  density: preference(storageKeys.density) === "comfortable" ? "comfortable" : "compact",
  installPrompt: null,
  lastFetchAt: 0,
  feedCached: false,
  savedUnavailable: false,
};

let snapshotWindowPreference = state.timeWindow;
let snapshotWindowChosen = false;

function recoverSnapshotWindow() {
  if (privateSnapshotMode && !snapshotWindowChosen) {
    state.timeWindow = availablePublicationWindow(state.payload?.articles || [], snapshotWindowPreference);
  }
}

const elements = {
  storyList: document.querySelector("#story-list"),
  empty: document.querySelector("#empty-state"),
  clearFilters: document.querySelector("#clear-filters"),
  updateStatus: document.querySelector("#update-status"),
  connectionDot: document.querySelector("#connection-dot"),
  categoryLists: [...document.querySelectorAll("[data-category-list]")],
  sourceButtonList: document.querySelector("#source-list"),
  sourceManagerPanel: document.querySelector("#source-manager-panel"),
  sourceManagerList: document.querySelector("#source-manager-list"),
  sourceEnabledTotal: document.querySelector("#source-enabled-total"),
  searchInputs: [...document.querySelectorAll("[data-search-input]")],
  clearSearchButtons: [...document.querySelectorAll("[data-clear-search]")],
  notice: document.querySelector("#notice"),
  feedKicker: document.querySelector("#feed-kicker"),
  feedTitle: document.querySelector("#feed-title"),
  install: document.querySelector("#install-button"),
  scrollTop: document.querySelector("#scroll-top-button"),
  filterDrawer: document.querySelector(".filter-drawer"),
  filterDrawerHandle: document.querySelector("#filter-drawer-handle"),
  filterContent: document.querySelector("#filter-drawer-content"),
  techSections: document.querySelector("#tech-sections"),
  filterDrawerSummary: document.querySelector("#filter-drawer-summary"),
  densityToggle: document.querySelector("#density-toggle"),
  refresh: document.querySelector("#refresh-feed"),
  pinnedTotal: document.querySelector("#pinned-total"),
  exportLinks: document.querySelector("#export-links"),
  pinTools: document.querySelector("#pin-tools"),
  pinCoverage: document.querySelector("#pin-coverage"),
  missingPins: document.querySelector("#missing-pins"),
  missingPin: document.querySelector("#missing-pin"),
  unpinMissing: document.querySelector("#unpin-missing"),
  pinResult: document.querySelector("#pin-result"),
  backupPins: document.querySelector("#backup-pins"),
  restorePins: document.querySelector("#restore-pins"),
  pinFile: document.querySelector("#pin-file"),
  moreStories: document.querySelector("#more-stories"),
  newStories: document.querySelector("#new-stories"),
};

let sourceManagerReturnFocus = null;
let filterPointerStartY = null;
let ignoreNextFilterClick = false;
let feedLoadPromise = null;
let privateSessionRevision = 0;
let pinMutationRevision = 0;
const pendingPins = new Set();
const snapshotSaved = new Map();
let snapshotSavesLoaded = false;
const snapshotKey = article => JSON.stringify([article.source_id, article.url]);
const privatePinDisabled = article => state.savedUnavailable || (privateSnapshotMode && !snapshotSavesLoaded)
  || pendingPins.has(snapshotKey(article)) || (!state.pinned.has(article.id) && article.cloud_bookmarkable === false);
// The feed's article anchor owns reload/back restoration, not a stale pixel
// offset restored by the browser while cached and live snapshots are applied.
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
const feedList = new FeedList({
  list: elements.storyList, moreButton: elements.moreStories,
  stickyHeader: document.querySelector(".app-header"),
  renderCard: storyMarkup, updateCard: updateStoryCard,
});

function readReadingSession() {
  let saved = {};
  if (privateCatalogMode) {
    const query = new URLSearchParams(location.search);
    saved = { view: query.get("saved") === "1" ? "pinned" : "latest", search: query.get("q") };
  } else {
    try { saved = JSON.parse(sessionStorage.getItem(storageKeys.session)) || {}; } catch { /* optional session state */ }
    if (!LANE_VALUES.has(saved.lane)) {
      try { saved = { ...saved, lane: localStorage.getItem(storageKeys.lane) }; } catch { /* use All */ }
    }
  }
  const positions = {};
  for (const view of ["latest", "pinned"]) {
    const position = saved.positions?.[view];
    if (typeof position?.id === "string" && position.id.length <= 200
      && Number.isFinite(position.top) && Math.abs(position.top) <= 10000) {
      positions[view] = { id: position.id, top: position.top };
    }
  }
  return {
    view: saved.view === "pinned" ? "pinned" : "latest",
    lane: LANE_VALUES.has(saved.lane) ? saved.lane : "All",
    techSection: saved.lane === TECH && SECTION_TITLES.has(saved.techSection) ? saved.techSection : "",
    category: SOFTWARE_GROUP_ORDER.includes(saved.category) ? saved.category : "All",
    source: typeof saved.source === "string" && saved.source.length <= 200 ? saved.source : "All",
    search: typeof saved.search === "string" ? saved.search.slice(0, 500) : "",
    positions,
  };
}

function saveReadingSession() {
  const position = feedList.capturePosition();
  if (position) readingPositions[state.view] = position;
  if (privateCatalogMode) return;
  try {
    sessionStorage.setItem(storageKeys.session, JSON.stringify({
      view: state.view, lane: state.lane, techSection: state.techSection, category: state.category,
      source: state.source, search: state.search, positions: readingPositions,
    }));
  } catch { /* Reading continuity is optional when browser storage is unavailable. */ }
}

function disabledSourceSet() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKeys.disabledSources) || "[]");
    return new Set(Array.isArray(value) ? value.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

// Never interpret an unreadable list as an empty one. Preserve the last
// readable copy, including any unsaved links, so it can still be exported.
function syncStoredPins({ backfill = false } = {}) {
  if (privateCatalogMode) return false;
  if (!state.pinStorageError) {
    try {
      const ids = JSON.parse(localStorage.getItem(storageKeys.pinned) ?? "[]");
      if (!Array.isArray(ids) || !ids.every(id => typeof id === "string")) throw new Error("Invalid pin list");
      state.pinned = new Set(ids);
      const saved = JSON.parse(localStorage.getItem(storageKeys.pinLinks) ?? "[]");
      if (!Array.isArray(saved)) throw new Error("Invalid pin links");
      const links = new Map();
      for (const row of saved) {
        if (articleIsRenderSafe(row) && articleIsPublishable(row)) links.set(row.id, pinLink(row));
      }
      state.pinLinks = links;
      state.pinReadError = false;
    } catch {
      state.pinReadError = true;
    }
  }
  refreshPinLinks({ backfill });
  return !state.pinReadError && !state.pinStorageError;
}

function refreshPinLinks({ changed = false, backfill = false } = {}) {
  const ids = [...state.pinned];
  const live = new Map(state.articles.filter(row => state.pinned.has(row.id)).map(row => [row.id, row]));
  const links = new Map();
  state.archivedPins = [];
  for (const id of ids) {
    // Backfill ID-only pins while the article is still in a cached or live feed.
    const link = live.has(id) ? pinLink(live.get(id)) : state.pinLinks.get(id);
    if (!link) continue;
    links.set(id, link);
    if (!live.has(id)) state.archivedPins.push(link);
  }
  const needsSave = changed || (backfill && [...links].some(([id, link]) =>
    !state.pinLinks.has(id) || (link.sources && !state.pinLinks.get(id).sources)));
  state.pinLinks = links;
  if (elements.exportLinks) elements.exportLinks.disabled = links.size === 0;
  if (!needsSave || state.pinReadError || state.pinStorageError) return;
  try {
    if (changed) localStorage.setItem(storageKeys.pinned, JSON.stringify(ids));
    localStorage.setItem(storageKeys.pinLinks, JSON.stringify([...links.values()]));
    state.pinStorageError = false;
    pinSync?.changed();
  } catch (error) {
    state.pinStorageError = true;
    console.warn("CG Signal could not persist pins on this device.", error);
  }
}

// Make the visible ID list durable only after its links. If a write fails
// (e.g. a quota error), restore the old values, including the sync baseline.
function storePinFile(file, sessionKey, sessionValue, deviceKey, deviceId) {
  const changes = [[storageKeys.pinLinks, JSON.stringify(file.links)],
    [storageKeys.pinned, JSON.stringify(file.article_ids)]];
  if (sessionKey) changes.push([sessionKey, sessionValue]);
  if (deviceKey && deviceId) changes.push([deviceKey, deviceId]);
  const saved = [];
  try {
    for (const [key, value] of changes) {
      const old = localStorage.getItem(key);
      if (old === value) continue;
      localStorage.setItem(key, value);
      saved.push([key, old]);
    }
  } catch {
    for (const [key, old] of saved.reverse()) {
      if (old === null) localStorage.removeItem(key);
      else localStorage.setItem(key, old);
    }
    return false;
  }
  return true;
}

function downloadPins(blob, filename) {
  const url = URL.createObjectURL(blob);
  const download = document.createElement("a");
  download.href = url;
  download.download = filename;
  document.body.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

document.querySelector("#export-pins")?.addEventListener("click", () => {
  syncStoredPins();
  const article_ids = [...state.pinned]
    .filter(id => typeof id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(id))
    .slice(-1500).sort();
  const blob = new Blob([JSON.stringify({ kind: "cg-signal-legacy-saved", version: 1, article_ids })], { type: "application/json" });
  downloadPins(blob, "cg-signal-mobile-pins.json");
});

elements.exportLinks?.addEventListener("click", () => {
  syncStoredPins();
  const lines = chronologicalArticles(state.pinLinks.values()).map(row =>
    `${row.title.replace(/\s+/g, " ")} — ${row.source.replace(/\s+/g, " ")}\n${safeUrl(row.url)}\n`);
  downloadPins(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }), "cg-signal-pinned-links.txt");
});

const PIN_READ_WARNING = "Could not read stored pins. Changes are paused to protect them. Check browser permissions and reload.";
const PIN_WRITE_WARNING = "This browser could not save your pins. Back up pins before reloading, then check available storage.";

function renderMissingPins() {
  const { missingPins, missingPin, unpinMissing } = elements;
  missingPins.hidden = state.pinned.size === state.pinLinks.size;
  if (missingPins.hidden) missingPins.open = false;
  if (!missingPins.open) return;
  const selected = missingPin.value;
  const options = [new Option(t("Choose an ID"), "")];
  for (const id of state.pinned) {
    if (!state.pinLinks.has(id)) options.push(new Option(id, id, false, id === selected));
  }
  missingPin.replaceChildren(...options);
  unpinMissing.disabled = !missingPin.value;
}

if (!privateCatalogMode) {
  elements.missingPins.addEventListener("toggle", renderMissingPins);
  elements.missingPin.addEventListener("change", () => {
    elements.unpinMissing.disabled = !elements.missingPin.value;
  });
  elements.unpinMissing.addEventListener("click", () => {
    const id = elements.missingPin.value;
    if (!id || !confirm(t(`Remove the pin for article ID ${id}?`, `記事ID「${id}」のピンを外しますか？`))) return;
    // A feed refresh or a second tab may have recovered the link since
    // the selection. Only remove a still-unresolved ID, never a linked pin.
    if (!syncStoredPins()) {
      elements.pinResult.textContent = t(state.pinReadError ? PIN_READ_WARNING : PIN_WRITE_WARNING);
      return;
    }
    if (!state.pinned.has(id) || state.pinLinks.has(id) || state.pendingPayload?.articles.some(row => row.id === id)) {
      elements.pinResult.textContent = t("This pin changed. Nothing was removed.", "ピンの状態が変わったため、解除しませんでした。");
      render();
      return;
    }
    const next = new Set(state.pinned);
    next.delete(id);
    try {
      localStorage.setItem(storageKeys.pinned, JSON.stringify([...next]));
    } catch {
      elements.pinResult.textContent = t("Could not save this change. Your pins are unchanged.", "保存できなかったため、ピンを変更しませんでした。");
      return;
    }
    state.pinned = next;
    state.pinLimitReached = false;
    pinSync?.changed();
    showBookmarkToast("");
    elements.pinResult.textContent = t("Removed one ID-only pin.", "IDのみのピンを1件解除しました。");
    render();
    renderFeedNotice({ offline: state.feedCached });
  });
  window.addEventListener("storage", event => {
    if (event.storageArea !== localStorage || (event.key !== null && event.key !== storageKeys.pinned && event.key !== storageKeys.pinLinks)) return;
    syncStoredPins();
    if (state.pinned.size < PIN_LIMIT) state.pinLimitReached = false;
    renderFeedNotice({ offline: state.feedCached });
    render();
  });

  elements.backupPins.addEventListener("click", () => {
    syncStoredPins();
    const file = pinBackup(state.pinned, state.pinLinks);
    downloadPins(new Blob([JSON.stringify(file)], { type: "application/json" }), "cg-signal-pin-backup.json");
  });

  elements.restorePins.addEventListener("click", () => elements.pinFile.click());
  elements.pinFile.addEventListener("change", async () => {
    const [file] = elements.pinFile.files;
    if (!file) return;
    elements.pinFile.value = "";
    elements.restorePins.disabled = true;
    try {
      if (file.size > PIN_FILE_LIMIT) throw new Error("This file is too large to be a pin backup.");
      const data = JSON.parse(await file.text());
      if (!syncStoredPins()) throw new Error(state.pinReadError ? PIN_READ_WARNING : PIN_WRITE_WARNING);
      const plan = mergePins(data, state.pinned, state.pinLinks, state.articles);
      if (!storePinFile(pinBackup(plan.pinned, plan.links))) {
        elements.pinResult.textContent = t("Could not store the backup. Check free space or browser permissions and try again.");
        return;
      }
      state.pinned = plan.pinned;
      state.pinLinks = plan.links;
      state.pinStorageError = false;
      state.pinLimitReached = false;
      refreshPinLinks();
      pinSync?.changed();
      elements.pinResult.textContent = t(`Added ${plan.added} ${plan.added === 1 ? "pin" : "pins"}. Existing pins kept.`,
        `ピンを${plan.added}件追加しました。既存のピンはそのままです。`);
      render();
      renderFeedNotice({ offline: state.feedCached });
    } catch (error) {
      elements.pinResult.textContent = t(error instanceof SyntaxError
          ? "Choose a valid CG Signal pin backup. Your pins are unchanged." : error.message);
    } finally {
      elements.restorePins.disabled = false;
    }
  });
}

function persistDisabledSources() {
  const disabled = [...state.disabledSources]
    .filter((id) => typeof id === "string")
    .slice(-500);
  state.disabledSources = new Set(disabled);
  if (privateCatalogMode) return;
  try {
    if (disabled.length) localStorage.setItem(storageKeys.disabledSources, JSON.stringify(disabled));
    else localStorage.removeItem(storageKeys.disabledSources);
  } catch (error) {
    console.warn("CG Signal could not persist source settings on this device.", error);
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "#";
  } catch {
    return "#";
  }
}


function safeImageUrl(value) {
  if (typeof value !== "string" || value === "" || !thumbnailReferenceIsValid(value)) return "#";
  try {
    const url = new URL(value, document.baseURI);
    if (url.origin !== window.location.origin) return "#";
    return url.href;
  } catch {
    return "#";
  }
}

function primaryCategory(article) {
  return article.software_group || articleCategories(article)[0];
}

function chronologicalArticles(articles) {
  return [...articles].sort((left, right) => (
    new Date(right.published_at).getTime() - new Date(left.published_at).getTime()
    || String(left.id || "").localeCompare(String(right.id || ""))
  ));
}

function syncControlValues() {
  elements.searchInputs.forEach((input) => {
    if (input.value !== state.search) input.value = state.search;
  });
}

// Only a single hex color can reach the style API. Keep markup free of inline styles.
function setAccent(node, property, color) {
  node.style.setProperty(property, /^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(color) ? color : "#7fa9ff");
}

function renderCategories(counts, allCount) {
  const categories = SOFTWARE_GROUP_ORDER.filter((category) => counts.has(category) || category === state.category);
  const markup = ["All", ...categories].map((category) => {
    const active = category === state.category;
    const label = t(category === "All" ? "All categories" : category);
    const count = category === "All" ? allCount : (counts.get(category) || 0);
    return `<button class="category-button" type="button" data-category="${escapeHtml(category)}" aria-pressed="${active}"><span>${escapeHtml(label)}</span><strong>${count}</strong></button>`;
  }).join("");
  for (const list of elements.categoryLists) {
    list.innerHTML = markup;
    for (const button of list.children) {
      const category = button.dataset.category;
      setAccent(button, "--category-accent", category === "All" ? "#d7ff57" : SOFTWARE_GROUP_COLORS[category]);
    }
  }
}

function displaySources() {
  const payload = privateD1Mode && state.view === "pinned" && state.pendingPayload
    ? state.pendingPayload : state.payload;
  const sources = payload?.sources || [];
  if (!privateCatalogMode && (state.view !== "pinned" || !state.archivedPins.length)) return sources;
  const byId = new Map(sources.map(source => [source.id, source]));
  const rows = !privateCatalogMode ? state.archivedPins : privateD1Mode ? payload?.articles || [] : state.articles;
  if (state.view === "pinned") {
    // Saved snapshots may include publishers no longer in the release.
    for (const row of rows) {
      if (state.pinned.has(row.id) && !byId.has(row.source_id)) {
        byId.set(row.source_id, { id: row.source_id, name: row.source, accent: row.accent, localOnly: !privateCatalogMode });
      }
      if (!privateCatalogMode && row.sources?.some(source => source.id === INTERVIEWS.id) && !byId.has(INTERVIEWS.id)) {
        byId.set(INTERVIEWS.id, { ...INTERVIEWS, localOnly: true });
      }
    }
  } else if (privateD1Mode) {
    const recent = new Set(rows.filter(row => !row.catalog_saved_only).map(row => row.source_id));
    for (const id of byId.keys()) if (!recent.has(id)) byId.delete(id);
  }
  return [...byId.values()];
}

function renderSourceButtons(counts, allCount) {
  const sources = [
    { id: "All", name: t("All sources"), accent: "#d7ff57", count: allCount },
    ...displaySources()
      .filter((source) => !state.disabledSources.has(source.id))
      .map((source) => ({ ...source, count: counts.get(source.id) || 0 })),
  ];
  elements.sourceButtonList.innerHTML = sources.map((source) => {
    const active = source.id === state.source;
    const countLabel = storyCount(source.count);
    return `<button class="source-button${source.id === "All" ? " is-all" : ""}${active ? " is-active" : ""}" type="button" data-source-option="${escapeHtml(source.id)}" aria-pressed="${active}" aria-label="${escapeHtml(`${source.name}, ${countLabel}`)}"><span>${escapeHtml(source.name)}</span><strong>${source.count}</strong></button>`;
  }).join("");
  sources.forEach((source, i) => setAccent(elements.sourceButtonList.children[i], "--source-accent", source.accent));
}

function renderSourceManager() {
  const sources = displaySources();
  const enabledCount = sources.filter((source) => !state.disabledSources.has(source.id)).length;
  elements.sourceEnabledTotal.textContent = `${enabledCount}/${sources.length}`;
  elements.sourceManagerList.innerHTML = sources.map((source) => {
    const enabled = !state.disabledSources.has(source.id);
    const count = Number(source.count || 0);
    const checked = source.last_success_at
      ? t(`Last successful check ${relativeTime(source.last_success_at)}`, `最終取得 ${relativeTime(source.last_success_at)}`)
      : t("Last successful check unknown", "最終取得日時不明");
    const unavailable = source.ok === false || source.used_stale_cache;
    const countLabel = source.localOnly ? t("Saved links only")
      : `${storyCount(count)} · ${checked}${unavailable ? t(" · source unavailable", "・取得不可") : ""}`;
    const action = t(enabled ? "Disable" : "Enable");
    return `<button class="source-manager-item${enabled ? " is-enabled" : ""}" type="button" data-toggle-source="${escapeHtml(source.id)}" aria-pressed="${enabled}" aria-label="${escapeHtml(`${action} ${source.name}, ${countLabel}`)}"><span class="source-manager-label"><i aria-hidden="true"></i><span><strong>${escapeHtml(source.name)}</strong><small>${escapeHtml(countLabel)}</small></span></span><span class="source-switch" aria-hidden="true"><i></i></span></button>`;
  }).join("");
  sources.forEach((source, i) => setAccent(elements.sourceManagerList.children[i], "--source-accent", source.accent));
}

function trimSummary(value) {
  const clean = String(value || "").replace(/\s+/g, " ").trim();
  return clean.length > 245 ? `${clean.slice(0, 242).trimEnd()}…` : clean;
}

function storyMarkup(article) {
  const pinned = state.pinned.has(article.id);
  const category = primaryCategory(article);
  const imageUrl = safeImageUrl(article.image);
  const image = imageUrl === "#" ? "" : `<img src="${escapeHtml(imageUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`;
  const reasons = [...new Set([...(article.software_tags || []), ...(article.topic_tags || [])])]
    .filter((reason) => reason !== category)
    .slice(0, 2);
  const coverage = state.pinLinks.get(article.id) === article ? t("Saved link")
    : article.source_count > 1 ? t(`${article.source_count} sources`, `配信元 ${article.source_count}件`) : t("Single source");
  const relatedLinks = (article.related || []).filter(item => safeUrl(item.url) !== "#");
  const related = relatedLinks.length ? `<details class="story-related"><summary>${t("Related coverage")} (${relatedLinks.length})</summary><ul>${relatedLinks.map(item =>
    `<li><a href="${escapeHtml(safeUrl(item.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a> <span>· ${escapeHtml(item.source)}</span></li>`).join("")}</ul></details>` : "";
  return `
    <article class="story-card">
      <div class="story-image${image ? "" : " no-image"}">
        ${image}
        <span>${escapeHtml(t(category))}</span>
      </div>
      <div class="story-body">
        <div class="story-meta">
          <span class="source-name">${escapeHtml(article.source)}</span>
          <span class="lane-label${article.lane === "Business" ? " is-business" : article.lane === "Industry" ? " is-industry" : ""}">${t(article.lane === TECH ? "Tech" : article.lane)}</span>
          <time datetime="${escapeHtml(article.published_at)}">${escapeHtml(relativeTime(article.published_at))}</time>
        </div>
        <h3><a href="${escapeHtml(safeUrl(article.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(article.title)}</a></h3>
        ${article.summary ? `<p>${escapeHtml(trimSummary(article.summary))}</p>` : ""}
        ${reasons.length ? `<div class="reason-list">${reasons.map((reason) => `<span>${escapeHtml(t(reason))}</span>`).join("")}</div>` : ""}
        ${related}
        <footer><span>${escapeHtml(coverage)}</span><div class="story-footer-actions"><button class="pin-button${pinned ? " is-pinned" : ""}" type="button" data-pin-id="${escapeHtml(article.id)}" aria-label="${t(pinned ? "Unpin" : "Pin")} ${escapeHtml(article.title)}" aria-pressed="${pinned}"${privateCatalogMode && privatePinDisabled(article) ? " disabled" : ""}>${pinned ? "★" : "☆"}</button><a href="${escapeHtml(safeUrl(article.url))}" target="_blank" rel="noopener noreferrer">${t("Read original")} <i aria-hidden="true">↗</i></a></div></footer>
      </div>
    </article>`;
}

function updateStoryCard(card, article) {
  setAccent(card, "--story-accent", article.accent || SOFTWARE_GROUP_COLORS[primaryCategory(article)]);
  const pinned = state.pinned.has(article.id);
  const button = card.querySelector("[data-pin-id]");
  button.classList.toggle("is-pinned", pinned);
  if (privateCatalogMode) button.disabled = privatePinDisabled(article);
  button.setAttribute("aria-pressed", String(pinned));
  button.setAttribute("aria-label", `${t(pinned ? "Unpin" : "Pin")} ${article.title}`);
  button.textContent = pinned ? "★" : "☆";
  card.querySelector("time").textContent = relativeTime(article.published_at);
}

function renderNewStoriesBanner() {
  let count = 0;
  if (state.pendingPayload && state.view === "latest") {
    const knownIds = new Set(state.articles.filter(article => !article.catalog_saved_only).map(article => article.id));
    const pending = state.pendingPayload.articles.filter(article => articleIsPublishable(article));
    count = selectMobileView(pending, state, { privateSnapshot: privateCatalogMode }).visible
      .filter(article => !knownIds.has(article.id)).length;
  }
  elements.newStories.hidden = state.view !== "latest" || count === 0;
  elements.newStories.textContent = t(`${count} new ${count === 1 ? "story" : "stories"} · Show latest`, `新着${count}件を表示`);
}

function updateLaneCounts(counts, total) {
  document.querySelectorAll("[data-lane]").forEach((button) => {
    const lane = button.dataset.lane;
    const count = lane === "All" ? total : counts.get(lane) || 0;
    const active = lane === state.lane;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
    button.querySelector("strong").textContent = count;
  });
}

function renderTechSections(view) {
  elements.techSections.hidden = state.lane !== TECH;
  for (const button of elements.techSections.querySelectorAll("[data-section]")) {
    const section = button.dataset.section;
    const count = section ? view.techSections.get(section) : view.lanes.get(TECH);
    button.setAttribute("aria-pressed", String(section === state.techSection));
    button.querySelector("strong").textContent = count || 0;
  }
}

function renderFilterDrawerSummary() {
  const source = state.source === "All"
    ? t("All sources")
    : displaySources().find((item) => item.id === state.source)?.name || state.source;
  const period = state.view === "pinned" ? "All pins" : TIME_WINDOW_LABELS[state.timeWindow];
  const lane = state.lane === "All" ? "All types" : state.lane;
  const category = state.category === "All" ? "All categories" : state.category;
  elements.filterDrawerSummary.textContent = [t(period), privateCatalogMode ? t(lane) : "", t(category), source]
    .filter(Boolean).join(" · ");
}

function setFilterDrawerExpanded(expanded) {
  elements.filterDrawer.classList.toggle("is-collapsed", !expanded);
  elements.filterContent.inert = !expanded;
  elements.filterDrawerHandle.setAttribute("aria-expanded", String(expanded));
}

function render(options = {}) {
  if (!state.payload) return;
  const position = Object.hasOwn(options, "position") ? options.position : initialPosition || feedList.capturePosition();
  initialPosition = null;
  const focused = document.activeElement;
  const focusAttribute = ["data-pin-id", "data-category", "data-source-option", "data-toggle-source"]
    .find((attribute) => focused?.hasAttribute(attribute));
  const focusValue = focusAttribute ? focused.getAttribute(focusAttribute) : null;
  // Validate against the destination view before filtering cards or counting arrivals.
  if (state.source !== "All" && (state.disabledSources.has(state.source)
    || !displaySources().some(source => source.id === state.source))) state.source = "All";
  // D1 includes older rows only while saved. Pins must use the latest response
  // even when Latest is holding its reading position until the banner is clicked.
  const view = selectMobileView(displayRows(), state, { privateSnapshot: privateCatalogMode });
  if (privateD1Mode && state.pendingPayload && state.view !== "pinned") {
    view.pinnedCount = selectMobileView(displayRows("pinned"), state, { privateSnapshot: true }).pinnedCount;
  }
  const articles = view.visible.map(article => displayedCoverage(article, state.disabledSources));
  syncControlValues();
  renderCategories(view.categories, view.categoryTotal);
  renderSourceButtons(view.sources, view.sourceTotal);
  renderSourceManager();
  renderFilterDrawerSummary();
  updateLaneCounts(view.lanes, view.laneTotal);
  renderTechSections(view);
  document.querySelector(".time-window-section").hidden = state.view === "pinned";
  if (state.view !== "pinned") {
    view.pinnedCount += state.archivedPins.filter(row =>
      [...articleSourceIds(row)].some(id => !state.disabledSources.has(id))).length;
  }
  elements.pinnedTotal.textContent = view.pinnedCount;
  if (!privateCatalogMode) {
    elements.pinTools.hidden = state.view !== "pinned";
    if (state.view === "pinned") renderMissingPins();
    elements.backupPins.disabled = !state.pinned.size;
    const missing = state.pinned.size - state.pinLinks.size;
    const hidden = state.pinLinks.size - articles.length;
    elements.pinCoverage.textContent = state.view === "pinned" ? [
      missing > 0 ? t(`${missing} saved by ID only. Backups include these IDs.`, `IDのみ保存された${missing}件もバックアップに含まれます。`) : "",
      hidden > 0 ? t(`${hidden} hidden by filters or source settings.`, `絞り込みや配信元の設定で${hidden}件が非表示です。`) : "",
    ].filter(Boolean).join(" ") : "";
  }
  elements.feedKicker.textContent = t(state.view === "pinned" ? "Pinned signal" : "Latest signal");
  elements.feedTitle.textContent = t(SECTION_TITLES.get(state.techSection) ||
    (state.view === "pinned" && state.lane === "All" ? "Keep these close" : LANE_TITLES.get(state.lane)));
  elements.storyList.classList.toggle("is-compact", state.density === "compact");
  elements.storyList.hidden = articles.length === 0;
  elements.empty.hidden = articles.length > 0;
  renderNewStoriesBanner();
  feedList.render(articles, {
    context: JSON.stringify([state.view, state.lane, state.techSection, state.category, state.source, state.search, state.timeWindow, [...state.disabledSources].sort()]),
    position,
  });
  if (focusAttribute && !focused.isConnected) {
    const replacement = document.querySelector(`[${focusAttribute}="${CSS.escape(focusValue)}"]`) || elements.storyList;
    replacement.focus({ preventScroll: true });
  }
  const allSourcesDisabled = Boolean(displaySources().length)
    && displaySources().every((source) => state.disabledSources.has(source.id));
  if (state.payload.pinsOnly && state.view === "latest" && !privateCatalogMode) {
    showEmptyState("Latest is unavailable", "Your saved links are available in Pinned.", "Open pins", "pinned");
  } else if (allSourcesDisabled) {
    showEmptyState("All mobile sources are disabled", "Enable at least one source to rebuild this phone’s feed.", "Enable all sources", "enable-sources");
  } else if (state.view === "pinned" && !view.pinnedCount) {
    const hint = state.pinned.size
      ? "Some pins may be unavailable or from hidden sources."
      : "Tap the star on a story to keep it here.";
    showEmptyState("No pins to show", hint, "Browse latest", "latest");
  } else {
    showEmptyState("No matching signal", "Try a broader search or clear your filters.", "Clear filters", "reset-filters");
  }
  elements.storyList.setAttribute("aria-busy", "false");
  elements.clearSearchButtons.forEach((button) => { button.hidden = !state.search.trim(); });
  document.querySelectorAll("[data-view]").forEach((button) => {
    const active = button.dataset.view === state.view;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  });
  const compact = state.density === "compact";
  elements.densityToggle.classList.toggle("is-active", compact);
  elements.densityToggle.setAttribute("aria-pressed", String(compact));
  elements.densityToggle.setAttribute("aria-label", t(compact ? "Use comfortable cards" : "Use compact cards"));
  elements.densityToggle.title = t(compact ? "Use comfortable cards" : "Use compact cards");
  elements.densityToggle.querySelector("span:last-child").textContent = t(compact ? "Comfort" : "Compact");
  document.querySelectorAll(".time-window-button[data-time-window]").forEach((button) => {
    const active = button.dataset.timeWindow === state.timeWindow;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  saveReadingSession();
}

function showEmptyState(title, hint, label, action) {
  elements.empty.querySelector("h2").textContent = t(title);
  elements.empty.querySelector("p").textContent = t(hint);
  elements.clearFilters.textContent = t(label);
  elements.clearFilters.dataset.action = action;
}

function updateConnection(online, cached = false, checking = false) {
  state.feedCached = cached;
  elements.connectionDot.classList.toggle("is-offline", !online || cached);
  const payload = state.pendingPayload || state.payload;
  if (!payload) return;
  if (!privateCatalogMode && payload.pinsOnly) {
    elements.updateStatus.textContent = t("Offline · local pins only");
    return;
  }
  if (privateCatalogMode && !payload.articles.length) {
    elements.updateStatus.textContent = t("Catalog ready · no articles yet");
    return;
  }
  const generated = payload.generated_at ? relativeTime(payload.generated_at) : t("at an unknown time");
  const newest = payload.articles.filter((article) => articleIsPublishable(article)).reduce((latest, article) => Math.max(latest, new Date(article.published_at).getTime()), 0);
  const newestLabel = newest ? ` · ${t("newest story", "最新記事")} ${relativeTime(newest)}` : "";
  const prefix = privateCatalogMode ? (online ? "Catalog updated" : "Last catalog update")
    : checking ? "Stored copy · checking for updates" : cached ? "Offline copy" : "Feed published";
  elements.updateStatus.textContent = `${t(prefix)} ${generated}${newestLabel}`;
}

function feedPayloadIsCompatible(payload) {
  return payload?.feed_schema_version === FEED_SCHEMA_VERSION
    && Array.isArray(payload.articles)
    && (privateCatalogMode || payload.articles.length)
    && feedPayloadIsStructurallyCompatible(payload);
}

function readCachedFeed() {
  if (privateCatalogMode) return null;
  try {
    const raw = localStorage.getItem(storageKeys.feed);
    if (!raw) return null;
    const payload = JSON.parse(raw);
    if (feedPayloadIsCompatible(payload)) return payload;
    localStorage.removeItem(storageKeys.feed);
    return null;
  } catch {
    try { localStorage.removeItem(storageKeys.feed); } catch { /* storage may be unavailable */ }
    return null;
  }
}

function applyFeed(payload, { store = false, position } = {}) {
  if (!feedPayloadIsCompatible(payload)) throw new Error("The feed payload is not render-safe.");
  const previousPayload = state.payload;
  const previousArticles = state.articles;
  const previousSource = state.source;
  const previousPins = state.pinned;
  const previousWindow = state.timeWindow;
  try {
    state.payload = payload;
    recoverSnapshotWindow();
    state.articles = payload.articles.filter((article) => articleIsPublishable(article));
    if (privateSnapshotMode) {
      const current = new Set(state.articles.map(snapshotKey));
      for (const [key, article] of snapshotSaved) {
        if (!current.has(key) && articleIsPublishable(article)) state.articles.push({ ...article, catalog_saved_only: true });
      }
      state.pinned = new Set(state.articles.filter(article => snapshotSaved.has(snapshotKey(article))).map(article => article.id));
    }
    // Saved-only stories need not be older than the in-snapshot pins.
    state.articles = chronologicalArticles(state.articles);
    syncStoredPins({ backfill: true });
    persistDisabledSources();

    render(position === undefined ? {} : { position });
  } catch (error) {
    state.payload = previousPayload;
    state.articles = previousArticles;
    state.source = previousSource;
    state.pinned = previousPins;
    state.timeWindow = previousWindow;
    try { if (previousPayload) render(); } catch { /* preserve the original failure */ }
    if (store) {
      try { localStorage.removeItem(storageKeys.feed); } catch { /* ignore storage errors */ }
    }
    throw error;
  }
  if (store) storeFeed(payload);
}

function storeFeed(payload) {
  if (privateCatalogMode) return;
  try {
    localStorage.setItem(storageKeys.feed, JSON.stringify(payload));
  } catch (error) {
    console.warn("CG Signal could not update its offline feed copy.", error);
  }
}

function displayRows(view = state.view) {
  if (view === "pinned" && state.archivedPins.length) {
    return chronologicalArticles([...state.articles, ...state.archivedPins]);
  }
  if (privateD1Mode && view === "pinned" && state.pendingPayload) {
    return chronologicalArticles(state.pendingPayload.articles.filter(article => articleIsPublishable(article)));
  }
  return state.articles;
}

function receiveFeed(payload, bookmarkRevision) {
  const newestPayload = state.pendingPayload || state.payload;
  // D1 fetches are serialized. Its timestamp is the maximum over returned
  // rows, not a revision: removing a bookmark can make it move backwards.
  if (!privateD1Mode && newestPayload && new Date(payload.generated_at) < new Date(newestPayload.generated_at)) return;
  const syncPins = privateD1Mode
    && bookmarkRevision === pinMutationRevision && !pendingPins.size;
  if (syncPins) {
    state.pinned = new Set(payload.articles.filter(article => article.saved === true).map(article => article.id));
  }
  const knownIds = new Set(state.articles.filter(article => !article.catalog_saved_only).map(article => article.id));
  const hasNewStories = payload.articles.some(article => !article.catalog_saved_only && !article.ai_grouped_into && articleIsPublishable(article) && !knownIds.has(article.id))
    || (state.view === "latest" && selectMobileView(payload.articles.filter(article => articleIsPublishable(article)), state, { privateSnapshot: privateCatalogMode }).visible
      .some(article => !knownIds.has(article.id)));
  if (state.payload && !state.payload.pinsOnly && state.articles.length && hasNewStories) {
    state.pendingPayload = payload;
    storeFeed(payload);
    // Stage stories, not cross-device changes to the displayed pin controls.
    if (syncPins) render();
    else renderNewStoriesBanner();
  } else {
    state.pendingPayload = null;
    applyFeed(payload, { store: true });
  }
}

function renderFeedNotice({ offline = false } = {}) {
  const payload = state.pendingPayload || state.payload;
  if (!payload) return;
  const delayed = Date.now() - new Date(payload.generated_at).getTime() > FEED_STALE_AFTER_MS;
  const messages = [];
  if (privateSnapshotMode && !snapshotWindowChosen && state.timeWindow !== snapshotWindowPreference) {
    messages.push(expandedWindowNotice(TIME_WINDOW_LABELS[state.timeWindow]));
  }
  if (payload.pinsOnly && !privateCatalogMode) messages.push("Feed unavailable. You can still open and back up local pins.");
  else if (offline) messages.push(privateCatalogMode ? "Live refresh unavailable · showing articles already loaded in this tab" : "Live refresh unavailable · showing cached stories");
  if (delayed && !privateCatalogMode) messages.push("Feed refresh is delayed.");
  if (delayed && privateSnapshotMode && !payload.pinsOnly) messages.push("This snapshot is older than 90 minutes. A refresh will only show a newer snapshot if one has been published.");
  const names = payload.unavailable_sources || [];
  if (payload.thumbnails_incomplete) messages.push("Some previews are unavailable; current articles are still shown.");
  if (state.savedUnavailable) messages.push("Saved articles are temporarily unavailable. You can still read the snapshot.");
  if (state.pinLimitReached) messages.push(LIMIT_MESSAGE);
  if (state.pinReadError) messages.push(PIN_READ_WARNING);
  if (state.pinStorageError) messages.push(PIN_WRITE_WARNING);
  const detail = names.length
    ? `<details><summary>${t(`${names.length} ${names.length === 1 ? "source" : "sources"} unavailable`, `配信元${names.length}件を取得できません`)}</summary><span>${t("Showing cached stories from", "保存済みの記事を表示中")} ${names.map(escapeHtml).join(", ")}</span></details>`
    : "";
  elements.notice.innerHTML = messages.map((message) => `<strong>${escapeHtml(t(message))}</strong>`).join(" ") + detail;
  elements.notice.hidden = messages.length === 0 && !names.length;
}

function loadFeed() {
  if (feedLoadPromise) return feedLoadPromise;
  elements.refresh.disabled = true;
  elements.refresh.setAttribute("aria-busy", "true");
  feedLoadPromise = fetchFeed().finally(() => {
    feedLoadPromise = null;
    elements.refresh.disabled = false;
    elements.refresh.setAttribute("aria-busy", "false");
  });
  return feedLoadPromise;
}

async function fetchFeed() {
  state.lastFetchAt = Date.now();
  let cached = readCachedFeed();
  if (!state.payload && cached) {
    try {
      const position = initialPosition;
      applyFeed(cached);
      updateConnection(navigator.onLine, true, navigator.onLine);
      renderFeedNotice({ offline: !navigator.onLine });
      feedList.restorePosition(position);
    } catch (error) {
      cached = null;
      try { localStorage.removeItem(storageKeys.feed); } catch { /* ignore storage errors */ }
      console.warn("CG Signal evicted an unreadable offline feed copy.", error);
    }
  }
  const sessionRevision = privateSessionRevision;
  const bookmarkRevision = pinMutationRevision;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 20 * 1000);
  let offline = true;
  const savedRequest = privateSnapshotMode ? fetch("./api/v1/saved/feed", {
    cache: "no-store", redirect: "manual", signal: controller.signal,
  }).then(response => {
    // Access can reject the saved request even if the feed itself fails or
    // stalls. Clear tab state immediately, independently of the feed result.
    if (sessionRevision === privateSessionRevision && privateAccessDenied(response)) {
      clearPrivateView({ signIn: true });
      controller.abort();
    }
    return response.ok ? response.json().catch(() => null) : null;
  }, () => null).then(savedFeed => {
    if (privateSnapshotMode && sessionRevision === privateSessionRevision) {
      snapshotSavesLoaded = true;
      state.savedUnavailable = !feedPayloadIsCompatible(savedFeed);
      if (!state.savedUnavailable && bookmarkRevision === pinMutationRevision && !pendingPins.size) {
        snapshotSaved.clear();
        for (const article of savedFeed.articles) snapshotSaved.set(snapshotKey(article), article);
      }
      if (state.payload || !state.savedUnavailable) {
        // On a cold start, keep the archive in Pins only. A real release
        // must always supersede this placeholder regardless of its date.
        const base = state.payload || { feed_schema_version: FEED_SCHEMA_VERSION,
          generated_at: "1970-01-01T00:00:00Z", articles: [], sources: [], pinsOnly: true };
        applyFeed(base, { position: feedList.capturePosition() });
        renderFeedNotice({ offline });
      }
    }
  }) : null;
  try {
    const response = privateCatalogMode
      ? await fetch("./feed.json", { cache: "no-store", redirect: "manual", signal: controller.signal })
      // Revalidate on every check. The browser can reuse an unchanged Pages
      // response after a 304, including when the public reader redirects there.
      : await fetch("./feed.json", { cache: "no-cache", credentials: "omit", signal: controller.signal });
    if (sessionRevision !== privateSessionRevision) return;
    if (privateAccessDenied(response)) { clearPrivateView({ signIn: true }); return; }
    if (!response.ok) throw new Error(`Feed request failed (${response.status})`);
    const payload = await response.json();
    if (sessionRevision !== privateSessionRevision) return;
    if (!feedPayloadIsCompatible(payload)) throw new Error("The hosted feed uses incompatible article labels.");
    if (privateSnapshotMode && response.headers.get("X-CG-Signal-Snapshot") !== "1") throw new Error("Snapshot unavailable.");
    const position = initialPosition || feedList.capturePosition();
    receiveFeed(payload, bookmarkRevision);
    offline = !navigator.onLine || response.headers.get("X-CG-Signal-Offline") === "1";
    updateConnection(!offline, offline);
    renderFeedNotice({ offline });
    feedList.restorePosition(position);
  } catch (error) {
    if (sessionRevision !== privateSessionRevision) return;
    const fallback = state.payload || cached;
    if (fallback?.articles?.length || (privateSnapshotMode && fallback)) {
      const position = feedList.capturePosition();
      if (!state.payload) applyFeed(fallback);
      updateConnection(false, true);
      renderFeedNotice({ offline: true });
      feedList.restorePosition(position);
    } else if (!privateCatalogMode) {
      // A shell upgrade can replace the HTTP cache before a new feed loads.
      // Keep locally saved links accessible independently of either cache.
      state.payload = { articles: [], sources: [], pinsOnly: true };
      syncStoredPins();
      render();
      updateConnection(false, true);
      renderFeedNotice({ offline: true });
    } else {
      elements.storyList.setAttribute("aria-busy", "false");
      elements.storyList.hidden = true;
      elements.empty.hidden = false;
      elements.empty.querySelector("h2").textContent = t("The mobile signal is unavailable");
      elements.empty.querySelector("p").textContent = t("Reconnect to the internet and try again.");
      elements.notice.textContent = error.message;
      elements.notice.hidden = false;
    }
  } finally {
    try {
      if (savedRequest && sessionRevision === privateSessionRevision) await savedRequest;
    } finally {
      window.clearTimeout(timeout);
      controller.abort();
    }
  }
}

function privateAccessDenied(response) {
  return privateCatalogMode && (response.status === 401 || response.status === 403 || response.type === "opaqueredirect");
}

const bookmarkToast = document.querySelector("#bookmark-toast");
let bookmarkToastTimer;
function showBookmarkToast(message) {
  if (!bookmarkToast) return;
  window.clearTimeout(bookmarkToastTimer);
  bookmarkToast.textContent = t(message);
  if (message) bookmarkToastTimer = window.setTimeout(() => { bookmarkToast.textContent = ""; }, 5000);
}

function clearPrivateView({ signIn = false } = {}) {
  privateSessionRevision++;
  showBookmarkToast("");
  state.payload = null;
  state.pendingPayload = null;
  state.articles = [];
  state.pinned.clear();
  snapshotSaved.clear();
  snapshotSavesLoaded = false;
  state.savedUnavailable = false;
  delete readingPositions.latest;
  delete readingPositions.pinned;
  initialPosition = null;
  state.disabledSources.clear();
  state.source = "All";
  state.search = "";
  state.category = "All";
  state.lane = "All";
  state.techSection = "";
  elements.techSections.hidden = true;
  elements.techSections.querySelectorAll("strong").forEach(count => { count.textContent = ""; });
  pendingPins.clear();
  feedList.render([], { context: "private-session-ended", position: null });
  elements.storyList.hidden = true;
  elements.storyList.setAttribute("aria-busy", "false");
  elements.moreStories.hidden = true;
  elements.newStories.hidden = true;
  elements.newStories.textContent = "";
  elements.pinnedTotal.textContent = "0";
  renderFilterDrawerSummary();
  updateLaneCounts(new Map(), 0);
  setFilterDrawerExpanded(false);
  elements.clearSearchButtons.forEach(button => { button.hidden = true; });
  if (signIn) {
    state.view = "latest";
    elements.feedKicker.textContent = t("Private catalog");
    elements.feedTitle.textContent = t("Sign-in required");
    document.querySelectorAll("[data-view]").forEach(button => {
      button.classList.remove("is-active");
      button.removeAttribute("aria-current");
    });
  }
  elements.updateStatus.textContent = t(signIn ? "Sign-in required" : "Checking sign-in…");
  elements.sourceButtonList.replaceChildren();
  elements.sourceManagerList.replaceChildren();
  elements.sourceEnabledTotal.textContent = "—";
  elements.categoryLists.forEach(list => list.replaceChildren());
  closeSourceManager();
  syncControlValues();
  elements.empty.hidden = true;
  elements.notice.replaceChildren();
  if (signIn) {
    const link = document.createElement("a");
    link.href = "./";
    link.textContent = t("Sign in again to open your private catalog");
    elements.notice.append(link);
  }
  elements.notice.hidden = !signIn;
}

async function updatePrivatePin(id, button) {
  const article = displayRows().find(candidate => candidate.id === id);
  if (!article || privatePinDisabled(article)) return;
  const revision = privateSessionRevision;
  const saved = !state.pinned.has(id);
  pinMutationRevision++;
  const key = snapshotKey(article);
  pendingPins.add(key);
  button.disabled = true;
  render();
  try {
    const response = await fetch("./api/v1/saved", {
      method: "PUT", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source_id: article.source_id, url: article.url, saved }),
    });
    if (revision !== privateSessionRevision) return;
    if (privateAccessDenied(response)) { clearPrivateView({ signIn: true }); return; }
    if (!response.ok) throw new Error("bookmark failed");
    if (privateSnapshotMode) {
      saved ? snapshotSaved.set(key, article) : snapshotSaved.delete(key);
    }
    // Several release IDs can refer to the same private bookmark.
    const rows = privateD1Mode && state.pendingPayload
      ? [...state.articles, ...state.pendingPayload.articles] : state.articles;
    for (const row of rows) {
      if (snapshotKey(row) !== key) continue;
      saved ? state.pinned.add(row.id) : state.pinned.delete(row.id);
    }
    showBookmarkToast(saved ? "Saved to Pins." : "Removed from Pins.");
  } catch {
    if (revision !== privateSessionRevision) return;
    showBookmarkToast("Could not update the saved article. Try again.");
  } finally {
    if (revision === privateSessionRevision) {
      pinMutationRevision++;
      pendingPins.delete(key);
      button.disabled = privatePinDisabled(article);
      render();
    }
  }
}

function selectLane(lane) {
  state.lane = lane;
  state.techSection = "";
  if (!privateCatalogMode && state.view === "latest") {
    savePreference(storageKeys.lane, lane);
  }
}

function resetFilters() {
  selectLane("All");
  state.category = "All";
  state.source = "All";
  state.search = "";
  if (state.view === "latest") {
    state.timeWindow = DEFAULT_WINDOW;
    savePreference(storageKeys.timeWindow, state.timeWindow);
  }
  if (privateSnapshotMode && state.view === "latest") {
    snapshotWindowChosen = false;
    snapshotWindowPreference = DEFAULT_WINDOW;
    recoverSnapshotWindow();
    renderFeedNotice({ offline: state.feedCached });
  }
  syncControlValues();
  render();
}

function openSourceManager() {
  sourceManagerReturnFocus = document.activeElement;
  renderSourceManager();
  elements.sourceManagerPanel.hidden = false;
  document.body.classList.add("source-manager-open");
  window.requestAnimationFrame(() => elements.sourceManagerPanel.querySelector(".source-manager-drawer > header button").focus());
}

function closeSourceManager() {
  elements.sourceManagerPanel.hidden = true;
  document.body.classList.remove("source-manager-open");
  if (sourceManagerReturnFocus instanceof HTMLElement) sourceManagerReturnFocus.focus();
  sourceManagerReturnFocus = null;
}


elements.storyList.addEventListener("error", (event) => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.matches(".story-image > img")) return;
  image.parentElement.classList.add("no-image");
  image.remove();
}, true);

document.addEventListener("click", (event) => {
  const timeWindowButton = event.target.closest(".time-window-button[data-time-window]");
  if (timeWindowButton) {
    state.timeWindow = Object.prototype.hasOwnProperty.call(TIME_WINDOW_LABELS, timeWindowButton.dataset.timeWindow)
      ? timeWindowButton.dataset.timeWindow
      : "month";
    savePreference(storageKeys.timeWindow, state.timeWindow);
    if (privateSnapshotMode) {
      snapshotWindowChosen = true;
      renderFeedNotice({ offline: state.feedCached });
    }
    render();
    return;
  }

  if (event.target.closest("[data-open-source-manager]")) {
    openSourceManager();
    return;
  }

  if (event.target.closest("[data-close-source-manager]")) {
    closeSourceManager();
    return;
  }

  const sourceToggle = event.target.closest("[data-toggle-source]");
  if (sourceToggle) {
    const sourceId = sourceToggle.dataset.toggleSource;
    if (state.disabledSources.has(sourceId)) state.disabledSources.delete(sourceId);
    else state.disabledSources.add(sourceId);
    if (state.disabledSources.has(state.source)) state.source = "All";
    persistDisabledSources();
    render();
    return;
  }

  const sourceButton = event.target.closest("[data-source-option]");
  if (sourceButton) {
    const source = sourceButton.dataset.sourceOption;
    state.source = source === state.source && source !== "All" ? "All" : source;
    syncControlValues();
    render();
    return;
  }

  const categoryButton = event.target.closest("[data-category]");
  if (categoryButton) {
    const category = categoryButton.dataset.category;
    state.category = category === state.category && category !== "All" ? "All" : category;
    render();
    return;
  }

  const laneButton = event.target.closest("[data-lane]");
  if (laneButton) {
    selectLane(laneButton.dataset.lane);
    setFilterDrawerExpanded(false);
    window.scrollTo({ top: 0, behavior: "instant" });
    render({ position: null });
    return;
  }

  const sectionButton = event.target.closest("[data-section]");
  if (sectionButton && state.lane === TECH) {
    state.techSection = sectionButton.dataset.section;
    render({ position: null });
    return;
  }

  const viewButton = event.target.closest("[data-view]");
  if (viewButton) {
    saveReadingSession();
    state.view = viewButton.dataset.view;
    const position = readingPositions[state.view] || null;
    render({ position });
    if (!position) document.querySelector(".feed-section").scrollIntoView({ behavior: "instant", block: "start" });
    return;
  }

  const pinButton = event.target.closest("[data-pin-id]");
  if (pinButton) {
    const id = pinButton.dataset.pinId;
    if (privateCatalogMode) {
      void updatePrivatePin(id, pinButton);
      return;
    }
    const wasPinned = state.pinned.has(id);
    if (!syncStoredPins()) {
      showBookmarkToast(state.pinReadError ? PIN_READ_WARNING : PIN_WRITE_WARNING);
      renderFeedNotice({ offline: state.feedCached });
      return;
    }
    if (!wasPinned && !state.pinned.has(id) && state.pinned.size >= PIN_LIMIT) {
      state.pinLimitReached = true;
      showBookmarkToast(LIMIT_MESSAGE);
      renderFeedNotice({ offline: state.feedCached });
      return;
    }
    const clearLimitNotice = state.pinLimitReached;
    state.pinLimitReached = false;
    elements.pinResult.textContent = "";
    wasPinned ? state.pinned.delete(id) : state.pinned.add(id);
    refreshPinLinks({ changed: true });
    showBookmarkToast(state.pinStorageError ? PIN_WRITE_WARNING : "");
    if (clearLimitNotice || state.pinStorageError) renderFeedNotice({ offline: state.feedCached });
    render();
    return;
  }

});

elements.searchInputs.forEach((input) => input.addEventListener("input", () => {
  state.search = input.value;
  syncControlValues();
  render();
}));

elements.clearSearchButtons.forEach((button) => button.addEventListener("click", () => {
  state.search = "";
  syncControlValues();
  button.closest(".search-box").querySelector("input").focus();
  render();
}));

document.querySelector("#enable-all-sources").addEventListener("click", () => {
  state.disabledSources.clear();
  persistDisabledSources();
  render();
});

elements.clearFilters.addEventListener("click", () => {
  if (elements.clearFilters.dataset.action === "pinned") {
    document.querySelector('[data-view="pinned"]').click();
    return;
  }
  if (elements.clearFilters.dataset.action === "latest") {
    document.querySelector('[data-view="latest"]').click();
    return;
  }
  if (elements.clearFilters.dataset.action === "enable-sources") {
    state.disabledSources.clear();
    persistDisabledSources();
  }
  resetFilters();
});

if (elements.install) {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    state.installPrompt = event;
    elements.install.hidden = false;
  });

  elements.install.addEventListener("click", async () => {
    if (!state.installPrompt) return;
    await state.installPrompt.prompt();
    state.installPrompt = null;
    elements.install.hidden = true;
  });

  window.addEventListener("appinstalled", () => {
    state.installPrompt = null;
    elements.install.hidden = true;
  });
}

elements.refresh.addEventListener("click", () => loadFeed());

elements.newStories.addEventListener("click", () => {
  if (!state.pendingPayload) return;
  const payload = state.pendingPayload;
  state.pendingPayload = null;
  // Accepting updates is an explicit request to start at the newest story.
  feedList.resetRange();
  applyFeed(payload, { store: true, position: null });
  elements.storyList.firstElementChild?.scrollIntoView({ behavior: "instant", block: "start" });
  elements.storyList.focus({ preventScroll: true });
  saveReadingSession();
});

let sessionSaveTimer = null;
window.addEventListener("scroll", () => {
  window.clearTimeout(sessionSaveTimer);
  sessionSaveTimer = window.setTimeout(saveReadingSession, 150);
}, { passive: true });
window.addEventListener("pagehide", () => {
  if (privateCatalogMode) clearPrivateView();
  else saveReadingSession();
});
if (privateCatalogMode) {
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void Promise.resolve(feedLoadPromise).then(loadFeed);
  });
}

const stickyHeader = document.querySelector(".app-header");
const updateHeaderHeight = () => document.documentElement.style.setProperty("--app-header-height", `${stickyHeader.getBoundingClientRect().height}px`);
updateHeaderHeight();
if ("ResizeObserver" in window) new ResizeObserver(updateHeaderHeight).observe(stickyHeader);

window.addEventListener("online", () => loadFeed());
window.addEventListener("offline", () => {
  const position = feedList.capturePosition();
  updateConnection(false, true);
  renderFeedNotice({ offline: true });
  feedList.restorePosition(position);
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveReadingSession();
  if (document.visibilityState === "visible" && Date.now() - state.lastFetchAt > REFRESH_INTERVAL_MS) loadFeed();
});

window.setInterval(() => {
  if (document.visibilityState !== "visible" || feedLoadPromise) return;
  const position = feedList.capturePosition();
  updateConnection(navigator.onLine, state.feedCached);
  renderFeedNotice({ offline: state.feedCached });
  // The 24-hour cutoff advances even offline or while new stories are staged.
  if (state.view === "latest" && state.timeWindow === "day") render({ position });
  else feedList.restorePosition(position);
  if (navigator.onLine && Date.now() - state.lastFetchAt >= REFRESH_INTERVAL_MS) loadFeed();
}, 60 * 1000);

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!elements.sourceManagerPanel.hidden) closeSourceManager();
  else if (!elements.filterContent.inert) {
    setFilterDrawerExpanded(false);
    elements.filterDrawerHandle.focus({ preventScroll: true });
  }
});

elements.scrollTop.addEventListener("click", () => {
  const firstArticle = elements.storyList.querySelector(".story-card:not(.skeleton)");
  if (!firstArticle) {
    window.scrollTo({ top: 0 });
    return;
  }
  elements.filterDrawer.classList.add("is-jumping");
  setFilterDrawerExpanded(false);
  firstArticle.scrollIntoView({ behavior: "auto", block: "center" });
  window.requestAnimationFrame(() => elements.filterDrawer.classList.remove("is-jumping"));
});

elements.densityToggle.addEventListener("click", () => {
  state.density = state.density === "compact" ? "comfortable" : "compact";
  savePreference(storageKeys.density, state.density);
  render();
});

document.addEventListener("pointerdown", (event) => {
  if (elements.filterDrawer.classList.contains("is-collapsed") || elements.filterDrawer.contains(event.target)) return;
  setFilterDrawerExpanded(false);
}, { passive: true });

elements.filterDrawerHandle.addEventListener("click", () => {
  if (ignoreNextFilterClick) {
    ignoreNextFilterClick = false;
    return;
  }
  const expanded = elements.filterDrawer.classList.contains("is-collapsed");
  setFilterDrawerExpanded(expanded);
});

elements.filterDrawerHandle.addEventListener("pointerdown", (event) => {
  filterPointerStartY = event.clientY;
  elements.filterDrawerHandle.setPointerCapture?.(event.pointerId);
});

elements.filterDrawerHandle.addEventListener("pointerup", (event) => {
  if (filterPointerStartY === null) return;
  const delta = event.clientY - filterPointerStartY;
  filterPointerStartY = null;
  if (Math.abs(delta) < 18) return;
  ignoreNextFilterClick = true;
  window.setTimeout(() => { ignoreNextFilterClick = false; }, 0);
  setFilterDrawerExpanded(delta > 0);
});

elements.filterDrawerHandle.addEventListener("pointercancel", () => {
  filterPointerStartY = null;
});

if (!privateCatalogMode && "serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js?v=20261227-v42").catch(() => {}));
}

installLanguage(() => {
  if (elements.pinResult) elements.pinResult.textContent = "";
  pinSync?.paint();
  showBookmarkToast("");
  render();
  updateConnection(navigator.onLine, state.feedCached);
  renderFeedNotice({ offline: state.feedCached });
});
loadFeed();

// Only the dedicated, top-level site can use a sync credential.
if (!privateCatalogMode && window.top === window &&
    location.origin === "https://cg-signal-public.hattedpuppet.workers.dev") {
  import("./pairing.mjs?v=20261227-v42").then(({ installPairing }) => {
    pinSync = installPairing({
      readPins(linked) {
        if (linked && localStorage.getItem(storageKeys.pinned) === null) return null;
        if (!syncStoredPins()) return null;
        return pinBackup(state.pinned, state.pinLinks);
      },
      savePins(file, sessionKey, sessionValue, deviceKey, deviceId) {
        if (!storePinFile(file, sessionKey, sessionValue, deviceKey, deviceId)) return false;
        syncStoredPins({ backfill: true });
        if (state.pinned.size < PIN_LIMIT) state.pinLimitReached = false;
        render();
        renderFeedNotice({ offline: state.feedCached });
        return true;
      },
    });
  }).catch(() => {
    elements.pinResult.textContent = t("Sync is unavailable. You can still use local pins.",
      "同期機能を読み込めません。端末内のピンは引き続き使えます。");
  });
} else if (!privateCatalogMode) {
  const notice = document.querySelector("#sync-move");
  notice.hidden = false;
  if (location.origin === "https://hattedpuppet.github.io" && window.top === window) {
    const forget = notice.querySelector("#sync-forget");
    const key = "cg-signal-mobile:pin-sync-v1";
    try { forget.hidden = localStorage.getItem(key) === null; } catch { /* read-only storage */ }
    forget.addEventListener("click", () => {
      if (!confirm(t("Forget the old sync key on this site? Pins stay in this browser.",
        "このサイトの旧同期キーを削除しますか？ ピンはブラウザに残ります。"))) return;
      try { localStorage.removeItem(key); forget.hidden = true; }
      catch { elements.pinResult.textContent = t("Check browser storage.", "ブラウザの保存設定を確認してください。"); }
    });
  }
}
