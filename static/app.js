import {
  FEED_SCHEMA_VERSION,
  ARTICLE_LANE_VALUES,
  LANE_VALUES,
  SOFTWARE_GROUP_ORDER,
  SOFTWARE_GROUP_COLORS,
  TOPIC_ORDER,
  TOPIC_COLORS,
  normalizeSoftwareCategory,
  softwareGroup,
  articleCategories as articleSoftwareCategories,
  articleTopics,
  facetCounts,
  articleSourceIds,
  displayedCoverage,
  compileSearch,
  articleWithinPublicationWindow,
  availablePublicationWindow,
  feedPayloadIsStructurallyCompatible,
  thumbnailReferenceIsValid,
} from "./domain.mjs";

import { installLanguage, language, t, storyCount, relativeTime, expandedWindowNotice } from "./language.mjs?v=20261230-v43";
import { preference, savePreference, installSourceManager } from "./reader-controls.mjs?v=20261230-v43";

const apiToken = document.querySelector('meta[name="cg-signal-api-token"]')?.content || "";
const cloudMode = Boolean(document.querySelector('meta[name="cg-signal-cloud-desktop"]'));
let cloudAdapter;
const cloudApi = cloudMode ? import("./cloud-dashboard.mjs").then(({ cloudDashboard }) => {
  cloudAdapter = cloudDashboard(showCloudSignIn);
  return cloudAdapter;
}) : null;
let cloudSessionEnded = false;

async function apiFetch(url, options = {}) {
  if (cloudApi) return (await cloudApi).fetch(url, options, { savedIds: state.saved });
  const headers = new Headers(options.headers || {});
  headers.set("X-CG-Signal-Token", apiToken);
  return fetch(url, {
    cache: "no-store",
    ...options,
    headers,
  });
}

const storageKeys = {
  theme: "cg-signal:theme",
  layout: "cg-signal:layout",
  lane: "cg-signal:lane",
  software: "cg-signal:software",
  topics: "cg-signal:topics",
  lastVisit: "cg-signal:last-visit",
  timeWindow: "cg-signal:time-window",
  sidebar: "cg-signal:sidebar",
};

const presentationStorageKeys = new Set(Object.values(storageKeys));
try {
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (key?.startsWith("cg-signal:") && !presentationStorageKeys.has(key)) {
      localStorage.removeItem(key);
    }
  }
} catch { /* Cleanup is optional; saved stories are loaded independently. */ }

const storedWindow = preference(storageKeys.timeWindow);

const TIME_WINDOW_LABELS = {
  month: "This month",
  quarter: "Last 3 months",
  all: "All current",
};

const storedLane = preference(storageKeys.lane);

const state = {
  payload: null,
  articles: [],
  historyArticles: [],
  historyTotal: 0,
  historyHasMore: false,
  historyUsesSaves: false,
  historyLoading: false,
  historyRequestId: 0,
  managedSources: [],
  activeSources: new Set(),
  lane: LANE_VALUES.has(storedLane) ? storedLane : "All",
  software: readFilterSet(storageKeys.software),
  topics: readFilterSet(storageKeys.topics),
  view: "all",
  search: "",
  userStateStatus: "loading",
  userStateError: null,
  userStateSaveStatus: "idle",
  userStateSaveError: null,
  saved: new Set(),
  mutedSources: new Set(),
  layout: preference(storageKeys.layout) || "grid",
  timeWindow: Object.hasOwn(TIME_WINDOW_LABELS, storedWindow) ? storedWindow : "month",
  sidebarOpen: preference(storageKeys.sidebar) !== "0",
  visibleArticleIds: [],
  keyboardArticleId: null,
  knownArticleIds: new Set(),
  knownSourceIds: new Set(),
  firstFeedLoaded: false,
  sessionCutoff: cloudMode ? new Date(Date.now() - 86400000) : parseStoredDate(preference(storageKeys.lastVisit)),
  sessionStartedAt: new Date().toISOString(),
};

let snapshotWindowPreference = state.timeWindow;
let snapshotWindowChosen = false;

function recoverSnapshotWindow() {
  if (cloudMode && !snapshotWindowChosen) {
    state.timeWindow = availablePublicationWindow(state.articles, snapshotWindowPreference);
  }
}

let stateSaveTimer = null;
let stateSaveInFlight = false;
let stateSaveGeneration = 0;
let stateSaveDirty = false;
let stateTag = "";
let stateLimits = {};
let limitNotice = "";
let refreshHistoryAfterSave = false;
// Track intent until acknowledged, including edits made while a POST is in
// flight. A stale tab may replace only the IDs explicitly changed here.
const pendingEdits = { saved: new Map(), muted_sources: new Map() };
const cloudBookmarksPending = new Map();
let cloudNavigationPending = false;
let cloudBookmarkFailureRevision = 0;
let cloudSourceView;
const cloudBookmarkKey = article => JSON.stringify([article.source_id, article.url]);
let backgroundRefreshTimer = null;
let feedRefreshWaitPending = false;
let thumbnailRefreshWaitPending = false;
let thumbnailRefreshRetryTimer = null;
let thumbnailRefreshRetryDelay = 750;
let historySearchTimer = null;
const THUMBNAIL_REFRESH_RETRY_MAX_MS = 10_000;

const elements = {
  appShell: document.querySelector(".app-shell"),
  sidebarToggle: document.querySelector("#sidebar-toggle"),
  grid: document.querySelector("#story-grid"),
  moreLatest: document.querySelector("#more-latest"),
  stories: document.querySelector("#stories"),
  empty: document.querySelector("#empty-state"),
  sourceFilters: document.querySelector("#source-filters"),
  softwareFilterGroup: document.querySelector("#software-filter-group"),
  softwareFilters: document.querySelector("#software-filters"),
  topicFilterGroup: document.querySelector("#topic-filter-group"),
  topicFilters: document.querySelector("#topic-filters"),
  visibleCount: document.querySelector("#visible-count"),
  newSince: document.querySelector("#new-since"),
  allCount: document.querySelector("#all-count"),
  savedCount: document.querySelector("#saved-count"),
  historyCount: document.querySelector("#history-count"),
  lastUpdated: document.querySelector("#last-updated"),
  home: document.querySelector("#home-button"),
  search: document.querySelector("#search-input"),
  searchHelp: document.querySelector("#search-help"),
  scrollTop: document.querySelector("#scroll-top-button"),
  refresh: document.querySelector("#refresh-button"),
  layout: document.querySelector("#layout-toggle"),
  notice: document.querySelector("#notice"),
  userStateStatus: document.querySelector("#user-state-status"),
  cloudBookmarkStatus: document.querySelector("#bookmark-toast"),
  cloudHistoryScope: document.querySelector("#cloud-history-scope"),
  sortLabel: document.querySelector("#sort-label"),
  manageSources: document.querySelector("#manage-sources"),
  sourceManagerPanel: document.querySelector("#source-manager-panel"),
  sourceForm: document.querySelector("#source-form"),
  sourceFeedUrl: document.querySelector("#source-feed-url"),
  sourceName: document.querySelector("#source-name"),
  sourceSiteUrl: document.querySelector("#source-site-url"),
  testFeedUrl: document.querySelector("#test-feed-url"),
  sourceFormStatus: document.querySelector("#source-form-status"),
  managedSourceList: document.querySelector("#managed-source-list"),
  configuredSourceCount: document.querySelector("#configured-source-count"),
};

const sourceShortNames = {
  "80-level": "80",
  cgworld: "CG",
  gamemakers: "GM",
  "3dnchu": "3D",
  cginterest: "CI",
  "befores-afters": "B&A",
  "game-developer": "GD",
  "cartoon-brew": "CB",
  siggraph: "SG",
  gamebusiness: "GB",
  "automaton-interviews": "AU",
  "unreal-engine": "UE",
  "blender-developers": "BL",
};

function parseStoredDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function readFilterSet(key) {
  const stored = preference(key);
  if (!stored || stored === "All") return new Set();
  try {
    const values = JSON.parse(stored);
    const first = Array.isArray(values) ? values.find((value) => value && value !== "All") : null;
    const normalized = normalizeSoftwareCategory(first);
    return new Set(normalized ? [normalized] : []);
  } catch {
    const normalized = normalizeSoftwareCategory(stored);
    return new Set(normalized ? [normalized] : []);
  }
}

function persistFilterSet(key, values) {
  savePreference(key, JSON.stringify([...values]));
}

function chooseSingleFilter(selected, value) {
  if (value === "All" || selected.has(value)) {
    selected.clear();
    return;
  }
  selected.clear();
  selected.add(value);
}

function userStateSnapshot() {
  return {
    saved: [...state.saved],
    muted_sources: [...state.mutedSources],
  };
}

function userStateMutationAllowed() {
  return userStateReady() && state.userStateSaveStatus !== "error";
}

function scheduleUserStateWrite(delay = 140) {
  window.clearTimeout(stateSaveTimer);
  stateSaveTimer = window.setTimeout(() => {
    stateSaveTimer = null;
    persistUserState();
  }, delay);
}

function setMembership(collection, id, enabled, field) {
  if (enabled && !collection.has(id) && collection.size >= stateLimits[field]) {
    limitNotice = field === "saved" ? "saved" : "sources";
    return false;
  }
  if (enabled) collection.add(id);
  else collection.delete(id);
  return true;
}

function acceptStateVersion(response, stored) {
  const tag = response.headers.get("ETag");
  if (!tag || !Array.isArray(stored.saved) || !Array.isArray(stored.muted_sources)
    || !Number.isInteger(stored.limits?.saved) || !Number.isInteger(stored.limits?.muted_sources)) {
    throw new Error("Restart CG Signal to load the current saved-state API.");
  }
  stateTag = tag;
  stateLimits = stored.limits;
}

function reconcileState(stored) {
  for (const [field, local] of [["saved", state.saved], ["muted_sources", state.mutedSources]]) {
    const merged = new Set(stored[field]);
    const edits = pendingEdits[field];
    // Apply removals first so replacing a story at the limit still works.
    for (const id of edits.keys()) if (!local.has(id)) merged.delete(id);
    for (const id of edits.keys()) {
      if (local.has(id) && !setMembership(merged, id, true, field)) edits.delete(id);
    }
    local.clear();
    for (const id of merged) local.add(id);
  }
  if (usesHistoryView()) refreshHistoryAfterSave = true;
  renderSources(state.payload?.sources || []);
  render();
}

async function persistUserState() {
  if (!userStateReady() || stateSaveInFlight || !stateSaveDirty) return;
  stateSaveInFlight = true;
  state.userStateSaveStatus = "saving";
  state.userStateSaveError = null;
  renderUserStateControls();
  try {
    for (let attempt = 0; ; attempt++) {
      const generation = stateSaveGeneration;
      const headers = { "Content-Type": "application/json" };
      if (!cloudMode) headers["If-Match"] = stateTag;
      const response = await apiFetch("/api/state", {
        method: "POST", headers, body: JSON.stringify(userStateSnapshot()),
      });
      if (!cloudMode && response.status === 412 && attempt < 3) {
        const stored = await response.json();
        acceptStateVersion(response, stored);
        reconcileState(stored);
        continue;
      }
      if (!response.ok) throw new Error(`State save failed (${response.status})`);
      if (!cloudMode) stateTag = response.headers.get("ETag");
      for (const changes of Object.values(pendingEdits)) {
        for (const [id, edited] of changes) if (edited <= generation) changes.delete(id);
      }
      stateSaveDirty = stateSaveGeneration !== generation;
      state.userStateSaveStatus = stateSaveDirty ? "pending" : "idle";
      break;
    }
  } catch (error) {
    state.userStateSaveError = error;
    state.userStateSaveStatus = "error";
    // Retain unacknowledged intent, even if the server committed before a disconnect.
    console.warn("CG Signal could not save local state.", error);
  } finally {
    stateSaveInFlight = false;
    renderUserStateControls();
    if (stateSaveDirty && state.userStateSaveStatus !== "error") {
      scheduleUserStateWrite(0);
    } else if (!stateSaveDirty && refreshHistoryAfterSave) {
      refreshHistoryAfterSave = false;
      if (usesHistoryView()) void loadHistory();
    }
  }
}

function queueUserStateSave(field, ids) {
  window.clearTimeout(stateSaveTimer);
  stateSaveTimer = null;
  if (!userStateMutationAllowed()) return;
  stateSaveGeneration += 1;
  stateSaveDirty = true;
  limitNotice = "";
  if (!cloudMode) for (const id of ids) pendingEdits[field].set(id, stateSaveGeneration);
  state.userStateSaveStatus = "pending";
  state.userStateSaveError = null;
  renderUserStateControls();
  scheduleUserStateWrite();
}

function retryUserStateSave() {
  if (!userStateReady() || stateSaveInFlight || !stateSaveDirty) return;
  state.userStateSaveStatus = "pending";
  state.userStateSaveError = null;
  renderUserStateControls();
  persistUserState();
}

let userStateRead = 0;
async function loadUserState() {
  const read = ++userStateRead;
  state.userStateStatus = "loading";
  state.userStateError = null;
  window.clearTimeout(stateSaveTimer);
  stateSaveTimer = null;
  renderUserStateControls();
  try {
    const response = await apiFetch("/api/state");
    if (!response.ok) throw new Error(`State request failed (${response.status})`);
    const stored = await response.json();
    if (cloudSessionEnded || read !== userStateRead) return;
    if (!cloudMode) acceptStateVersion(response, stored);
    if (cloudMode && !state.payload && stored.libraryOnly) updateDashboard(stored.libraryOnly);
    if (cloudMode) syncCloudBookmarks();
    else state.saved = new Set(Array.isArray(stored.saved) ? stored.saved : []);
    state.mutedSources = new Set(Array.isArray(stored.muted_sources) ? stored.muted_sources : []);
    state.userStateStatus = "ready";
    state.userStateError = null;
    if (state.payload) {
      renderSources(state.payload.sources || []);
      render();
      // A different tab may have moved the boundary between saved pages.
      if (usesHistoryView()) await loadHistory();
    }
    else renderUserStateControls();
  } catch (error) {
    if (cloudSessionEnded || read !== userStateRead) return;
    state.userStateStatus = "error";
    state.userStateError = error;
    console.warn("CG Signal could not load local state.", error);
    renderUserStateControls();
  }
}

function userStateReady() {
  return state.userStateStatus === "ready";
}

function renderUserStateControls() {
  const unavailable = !userStateMutationAllowed();
  document.querySelectorAll("[data-save-id], [data-source-action]").forEach((control) => {
    const disabled = unavailable || control.hasAttribute("data-save-unavailable") || cloudBookmarksPending.has(control.dataset.cloudBookmark);
    control.disabled = disabled;
    control.setAttribute("aria-disabled", String(disabled));
  });
  document.querySelectorAll("#reset-sources, [data-view='saved']").forEach((control) => {
    const feedUnavailable = !state.payload;
    const disabled = unavailable || feedUnavailable;
    control.disabled = disabled;
    control.setAttribute("aria-disabled", String(disabled));
  });
  const more = elements.grid.querySelector("[data-load-more-history]");
  if (more) more.disabled = state.historyLoading || (stateSaveDirty && historyDependsOnSaves());
  if (!elements.userStateStatus) return;
  const saving = state.userStateSaveStatus === "pending" || state.userStateSaveStatus === "saving";
  elements.userStateStatus.setAttribute("aria-busy", String(state.userStateStatus === "loading" || saving));
  if (state.userStateStatus === "loading") {
    elements.userStateStatus.hidden = false;
    elements.userStateStatus.innerHTML = t("<strong>Loading saved stories and source preferences…</strong>", "<strong>保存記事と設定を読み込み中…</strong>");
  } else if (state.userStateStatus === "error") {
    elements.userStateStatus.hidden = false;
    elements.userStateStatus.innerHTML = t("<strong>Saved stories and source preferences are unavailable.</strong> <span>Retry to enable saving and source controls.</span> <button type=\"button\" data-retry-user-state>Retry</button>",
      '<strong>保存記事と配信元の設定を取得できません。</strong> <span>もう一度読み込むと保存や設定ができるようになります。</span> <button type="button" data-retry-user-state>再読み込み</button>');
  } else if (state.userStateSaveStatus === "error") {
    elements.userStateStatus.hidden = false;
    elements.userStateStatus.innerHTML = t("<strong>Changes not saved.</strong> <span>Your latest saved/source changes are still local.</span> <button type=\"button\" data-retry-user-state-save>Retry save</button>",
      '<strong>変更が保存されていません。</strong> <span>最新の変更はこのタブに残っています。</span> <button type="button" data-retry-user-state-save>もう一度保存</button>');
  } else if (saving) {
    elements.userStateStatus.hidden = false;
    elements.userStateStatus.innerHTML = t("<strong>Saving changes…</strong>", "<strong>変更を保存中…</strong>");
  } else if (limitNotice) {
    elements.userStateStatus.hidden = false;
    elements.userStateStatus.textContent = limitNotice === "saved"
      ? t("Saved story limit reached. Remove a saved story before adding another.", "保存件数が上限に達しました。保存した記事を削除してから追加してください。")
      : t("Muted source limit reached. Restore a source before muting another.", "ミュート件数が上限に達しました。配信元を復元してからミュートしてください。");
  } else {
    elements.userStateStatus.hidden = true;
    elements.userStateStatus.textContent = "";
  }
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safeUrl(value = "") {
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol) ? parsed.href : "#";
  } catch {
    return "#";
  }
}


function trimSummary(value = "") {
  const clean = value.replace(/\s+/g, " ").trim();
  if (!clean) return "Open the original article for the full story and production details.";
  return clean.length > 230 ? `${clean.slice(0, 227).trim()}…` : clean;
}

function chronologicalSort(left, right) {
  return new Date(right.published_at).getTime() - new Date(left.published_at).getTime()
    || String(left.id || "").localeCompare(String(right.id || ""));
}

function safeImageUrl(value = "") {
  if (typeof value !== "string" || value === "" || !thumbnailReferenceIsValid(value)) return "#";
  try {
    const url = new URL(cloudMode ? `/${value}` : value, document.baseURI);
    if (url.origin !== window.location.origin) return "#";
    return url.href;
  } catch {
    return "#";
  }
}

function articleWithinTimeWindow(article) {
  return articleWithinPublicationWindow(article, state.timeWindow);
}

function articleMonthKey(article) {
  const published = new Date(article.published_at);
  if (Number.isNaN(published.getTime())) return "";
  return `${published.getFullYear()}-${published.getMonth()}`;
}

function articleMonthLabel(article) {
  const published = new Date(article.published_at);
  if (Number.isNaN(published.getTime())) return t("Publication date unavailable");
  return new Intl.DateTimeFormat(language, { month: "long", year: "numeric" }).format(published);
}

function matchesSource(article) {
  if (cloudMode && article.ai_group_lead) return state.activeSources.has(article.source_id) && !state.mutedSources.has(article.source_id);
  return article.sources.some(
    (source) => state.activeSources.has(source.id) && !state.mutedSources.has(source.id),
  );
}

function articleIsNew(article) {
  return Boolean(state.sessionCutoff)
    && new Date(article.published_at).getTime() > state.sessionCutoff.getTime();
}

function desktopStatusMatches(article, value) {
  if (value === "new") return articleIsNew(article);
  return (value === "saved" || value === "library") && state.saved.has(article.id);
}

function latestPool(inWindow) {
  const searchMatches = compileSearch(state.search, { isStatus: desktopStatusMatches });
  const matching = inWindow.filter((article) => {
    if (!matchesSource(article)) return false;
    if (state.lane !== "All" && (article.lane || "Tech & Development") !== state.lane) return false;
    return searchMatches(article);
  });
  return matching;
}

function productionTopicsActive() {
  return state.software.size === 1 && state.software.has("Production techniques");
}

function matchesSelection(article, selected, valuesForArticle) {
  return selected.size === 0 || valuesForArticle(article).some(value => selected.has(value));
}

function matchesSoftware(article) {
  return matchesSelection(article, state.software, articleSoftwareCategories);
}

function matchesTopics(article) {
  return matchesSelection(article, state.topics, articleTopics);
}

function applyFacetFilters(articles) {
  return articles.filter((article) => matchesSoftware(article) && matchesTopics(article));
}

function usesHistoryView() {
  return state.view === "history" || state.view === "saved";
}

function historyViewQuery() {
  const status = state.view === "saved" ? "#is:saved" : "";
  return [state.search.trim(), status].filter(Boolean).join(" ");
}

function historySourceFilter() {
  const enabledIds = (state.payload?.sources || []).map((source) => source.id);
  const selectedIds = enabledIds.filter(
    (sourceId) => state.activeSources.has(sourceId) && !state.mutedSources.has(sourceId),
  );
  if (selectedIds.length === enabledIds.length) return [];
  return selectedIds.length ? selectedIds : ["__none__"];
}

function historyDependsOnSaves() {
  return !cloudMode && (state.view === "saved" || state.historyUsesSaves);
}

async function loadHistory({ append = false } = {}) {
  if (!state.payload || !usesHistoryView()) return;
  const requestId = ++state.historyRequestId;
  const offset = append ? state.historyArticles.length : 0;
  if (!append) {
    state.historyArticles = [];
    state.historyTotal = 0;
    state.historyHasMore = false;
    state.historyUsesSaves = false;
  }
  state.historyLoading = true;
  if (!append && stateSaveDirty && historyDependsOnSaves()) {
    refreshHistoryAfterSave = true;
    render();
    return;
  }
  if (append) {
    const button = elements.grid.querySelector("[data-load-more-history]");
    button.disabled = true;
    button.textContent = t("Loading…");
  } else render();
  const parameters = new URLSearchParams({
    q: historyViewQuery(),
    lane: state.lane,
    limit: "60",
    offset: String(offset),
  });
  const sourceIds = historySourceFilter();
  if (sourceIds.length) parameters.set("sources", sourceIds.join(","));
  if (state.sessionCutoff) parameters.set("new_after", state.sessionCutoff.toISOString());
  try {
    const response = await apiFetch(`/api/history?${parameters}`);
    const payload = await response.json();
    if (!response.ok || payload.error) throw new Error(payload.detail || payload.error || `History request failed (${response.status})`);
    if (requestId !== state.historyRequestId || !usesHistoryView()) return;
    state.historyUsesSaves = Boolean(payload.state_etag);
    if (state.historyUsesSaves && stateSaveDirty) {
      refreshHistoryAfterSave = true;
      return;
    }
    if (state.historyUsesSaves && userStateReady() && payload.state_etag !== stateTag) {
      // Never append an offset from a different saved set. Reloading state
      // also reapplies source preferences before querying the first page.
      await loadUserState();
      return;
    }
    state.historyArticles = append
      ? [...state.historyArticles, ...(payload.articles || [])]
      : (payload.articles || []);
    state.historyTotal = payload.total || 0;
    state.historyHasMore = Boolean(payload.has_more);
    state.payload.history_count = payload.history_count ?? state.historyTotal;
    if (elements.notice.dataset.historyError) {
      delete elements.notice.dataset.historyError;
      showWarnings(state.payload);
    }
  } catch (error) {
    if (requestId !== state.historyRequestId) return;
    elements.notice.dataset.historyError = "true";
    elements.notice.textContent = t(`Article history could not be searched. ${error.message}`, `履歴の検索に失敗しました。${error.message}`);
    elements.notice.hidden = false;
  } finally {
    if (requestId === state.historyRequestId) {
      state.historyLoading = false;
      render({ appendFrom: append ? offset : 0 });
    }
  }
}

function groupedCards(rows) {
  if (!cloudMode) return rows;
  const ids = new Set(rows.map(row => row.id));
  return rows.filter(row => !row.ai_grouped_into || !ids.has(row.ai_grouped_into));
}

function groupedFacets(rows, values) {
  if (!cloudMode) return facetCounts(rows, values);
  const groups = new Map();
  for (const row of rows) {
    const id = row.ai_grouped_into || row.id;
    if (!groups.has(id)) groups.set(id, new Set());
    for (const value of values(row)) groups.get(id).add(value);
  }
  return facetCounts([...groups.values()], names => names);
}

function filteredArticles(pool) {
  if (state.view === "all") {
    const matching = applyFacetFilters(pool);
    return groupedCards(matching).map(article => cloudMode ? displayedCoverage(article, state.mutedSources) : article);
  }
  if (state.view === "saved") return state.historyArticles.filter(article => state.saved.has(article.id));
  return state.historyArticles;
}

function sourceStack(article) {
  return article.sources
    .filter(source => !source.publisher_id)
    .slice(0, 5)
    .map(
      (source) =>
        `<i title="${escapeHtml(source.name)}" style="--source-accent:${escapeHtml(source.accent)}">${escapeHtml(sourceShortNames[source.id] || source.name.slice(0, 2))}</i>`,
    )
    .join("");
}

function relatedCoverage(article) {
  if (!article.related.length) return "";
  const rows = article.related
    .map(
      (item) => `
        <a class="related-row" href="${escapeHtml(safeUrl(item.url))}" target="_blank" rel="noopener noreferrer">
          <strong>${escapeHtml(item.source)}</strong>
          <span>${escapeHtml(item.title)}</span>
          <time datetime="${escapeHtml(item.published_at)}">${escapeHtml(relativeTime(item.published_at))}</time>
        </a>`,
    )
    .join("");
  const coverageLabel = t(article.related.length === 1 ? "1 related report" : `${article.related.length} related reports`, `関連記事 ${article.related.length}件`);
  return `
    <details class="coverage">
      <summary>${coverageLabel}</summary>
      <div class="related-list">${rows}</div>
    </details>`;
}

function sourcePreferenceMenu(article) {
  const sourceId = article.source_id || article.sources?.[0]?.id || "";
  if (!sourceId) return "";
  const muted = state.mutedSources.has(sourceId);
  const stateUnavailable = !userStateMutationAllowed();
  return `
    <details class="source-menu">
      <summary aria-label="${t("Source actions for", "配信元の設定")} ${escapeHtml(article.source)}" title="${t("Source actions")}">•••</summary>
      <div class="source-menu-panel">
        <strong>${escapeHtml(article.source)}</strong>
        <button type="button" data-source-action="${muted ? "restore" : "mute"}" data-preference-source="${escapeHtml(sourceId)}" ${stateUnavailable ? "disabled" : ""} aria-disabled="${stateUnavailable}">${t(muted ? "Restore this source" : "Mute this source")}</button>
      </div>
    </details>`;
}

function storyCard(article) {
  const saved = state.saved.has(article.id);
  const cloudBookmark = cloudMode ? cloudBookmarkKey(article) : "";
  const cannotBookmark = cloudMode && article.cloud_bookmarkable === false && !saved;
  const stateUnavailable = !userStateMutationAllowed() || cloudBookmarksPending.has(cloudBookmark) || cannotBookmark;
  const imageUrl = safeImageUrl(article.image);
  const image = imageUrl === "#" ? "" : `<img src="${escapeHtml(imageUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`;
  const coverage = article.source_count > 1 ? t(`${article.source_count} sources`, `配信元 ${article.source_count}件`) : t("Single source");
  const lane = article.lane || "Tech & Development";
  const laneLabel = lane === "Business" ? "Business" : lane === "Industry" ? "Industry" : "Tech";
  const laneClass = lane === "Business" ? "is-business" : lane === "Industry" ? "is-industry" : "";
  const category = softwareGroup(article);
  const reasons = [...new Set([
    ...articleSoftwareCategories(article),
    ...(category === "Production techniques" ? articleTopics(article) : []),
    ...(article.priority_reasons || []),
  ])]
    .filter((reason) => reason !== category && !reason.startsWith("Other "))
    .slice(0, 3);
  const reasonMarkup = reasons.length
    ? `<div class="story-reasons">${reasons.map((reason) => `<span>${escapeHtml(t(reason))}</span>`).join("")}</div>`
    : "";
  return `
    <article class="story-card${state.keyboardArticleId === article.id ? " is-keyboard-active" : ""}" data-id="${escapeHtml(article.id)}" tabindex="-1" style="--story-accent:${escapeHtml(article.accent)}">
      <div class="story-visual${image ? "" : " image-failed"}" data-category="${escapeHtml(category)}">
        ${image}
        <div class="visual-overlay"></div>
        <span class="visual-category">${escapeHtml(t(category))}</span>
      </div>
      <div class="story-body">
        <div class="story-meta">
          <div class="story-classification">
            <span class="source-label">${escapeHtml(article.source)}</span>
            <span class="lane-badge${laneClass ? ` ${laneClass}` : ""}">${t(laneLabel)}</span>
          </div>
          <time class="story-time" datetime="${escapeHtml(article.published_at)}" title="${escapeHtml(new Date(article.published_at).toLocaleString())}">${escapeHtml(relativeTime(article.published_at))}</time>
        </div>
        <h2 class="story-title">
          <a href="${escapeHtml(safeUrl(article.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(article.title)}</a>
        </h2>
        <p class="story-summary">${escapeHtml(trimSummary(article.summary))}</p>
        ${reasonMarkup}
        <div class="story-footer">
          <div class="source-stack">${sourceStack(article)}<span class="coverage-label">${coverage}</span></div>
          <div class="card-actions">
            <button class="save-button${saved ? " is-saved" : ""}" type="button" data-save-id="${escapeHtml(article.id)}"${cannotBookmark ? " data-save-unavailable" : ""}${cloudMode ? ` data-cloud-bookmark="${escapeHtml(cloudBookmark)}"` : ""} aria-label="${t(cannotBookmark ? "Bookmark not available for this story" : saved ? "Remove from saved" : "Save story")}" aria-pressed="${saved}" ${stateUnavailable ? "disabled" : ""} aria-disabled="${stateUnavailable}">${saved ? "★" : "☆"}</button>
            ${sourcePreferenceMenu(article)}
          </div>
        </div>
        ${relatedCoverage(article)}
      </div>
    </article>`;
}

function newSinceDivider(count) {
  const label = cloudMode ? "published in the last 24 hours" : "new since your last visit";
  return `<div class="new-since-divider" role="separator"><span>${t(`${count} ${label}`, cloudMode ? `過去24時間の新着 ${count}件` : `前回の閲覧以降の新着 ${count}件`)}</span></div>`;
}

function latestStoryMarkup(visible, newCount, start = 0, end = visible.length) {
  const groupByMonth = state.timeWindow === "quarter" && state.view === "all";
  let previousMonth = groupByMonth && start ? articleMonthKey(visible[start - 1]) : "";
  return visible.slice(start, end).map((article, offset) => {
    const index = start + offset;
    const monthKey = groupByMonth ? articleMonthKey(article) : "";
    const monthDivider = monthKey && monthKey !== previousMonth
      ? `<div class="month-divider" role="separator"><span>${escapeHtml(articleMonthLabel(article))}</span></div>`
      : "";
    if (monthKey) previousMonth = monthKey;
    const newDivider = state.sessionCutoff && state.view === "all" && newCount
      && (newCount === visible.length ? index === 0 : index === newCount)
      ? newSinceDivider(newCount)
      : "";
    return `${monthDivider}${newDivider}${storyCard(article)}`;
  }).join("");
}

function libraryStoryMarkup(visible) {
  const groups = new Map();
  visible.forEach((article) => {
    const group = articleSoftwareCategories(article)[0] || softwareGroup(article);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(article);
  });
  const orderedGroups = [...groups.entries()].sort(([left], [right]) => {
    const leftIndex = SOFTWARE_GROUP_ORDER.indexOf(left);
    const rightIndex = SOFTWARE_GROUP_ORDER.indexOf(right);
    if (leftIndex === -1 && rightIndex === -1) return left.localeCompare(right);
    if (leftIndex === -1) return 1;
    if (rightIndex === -1) return -1;
    return leftIndex - rightIndex;
  });
  return orderedGroups.map(([group, articles]) => `
    <section class="library-group" aria-labelledby="library-${escapeHtml(group).replaceAll(" ", "-")}">
      <header><h2 id="library-${escapeHtml(group).replaceAll(" ", "-")}">${escapeHtml(t(group))}</h2><span>${articles.length}</span></header>
      <div class="library-grid">${articles.map(storyCard).join("")}</div>
    </section>`).join("");
}

function historyControlsMarkup() {
  if (!usesHistoryView()) return "";
  if (state.historyLoading && !state.historyArticles.length) {
    return `<div class="history-loading" role="status"><span></span> ${t(cloudMode ? "Searching the snapshot…" : "Searching your local history…")}</div>`;
  }
  if (!state.historyHasMore && !state.historyLoading) return "";
  return `
    <div class="history-load-more">
      <button type="button" data-load-more-history ${state.historyLoading ? "disabled" : ""}>
        ${state.historyLoading ? t("Loading…") : t(`Load more · ${state.historyArticles.length} of ${state.historyTotal}`,
            `さらに表示（全${state.historyTotal}件中${state.historyArticles.length}件）`)}
      </button>
    </div>`;
}

function orderedFacetCategories(counts, selected, order) {
  return [...new Set([...counts.keys(), ...selected])].sort((left, right) => {
    const leftIndex = order.indexOf(left);
    const rightIndex = order.indexOf(right);
    if (leftIndex === -1 && rightIndex === -1) return left.localeCompare(right);
    if (leftIndex === -1) return 1;
    if (rightIndex === -1) return -1;
    return leftIndex - rightIndex;
  });
}

function renderFacetButtons(element, kind, allLabel, allCount, categories, counts, selected, colors) {
  const buttons = [
    { label: allLabel, value: "All", count: allCount, color: "#d7ff57" },
    ...categories.map((category) => ({
      label: category,
      value: category,
      count: counts.get(category) || 0,
      color: colors[category] || "#d7ff57",
    })),
  ];
  const focused = element.contains(document.activeElement) ? document.activeElement.dataset[kind] : undefined;
  element.innerHTML = buttons
    .map((button) => {
      const active = button.value === "All" ? selected.size === 0 : selected.has(button.value);
      return `
        <button class="facet-button ${kind}-button" type="button" data-${kind}="${escapeHtml(button.value)}" aria-pressed="${active}" style="--category-accent:${escapeHtml(button.color)}">
          <span>${escapeHtml(t(button.label))}</span>
          <strong>${button.count}</strong>
        </button>`;
    })
    .join("");
  if (focused !== undefined) element.querySelector(`[data-${kind}="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function renderFacetFilters(pool) {
  const showTopics = state.view === "all" && productionTopicsActive();
  elements.softwareFilterGroup.hidden = state.view !== "all";
  elements.topicFilterGroup.hidden = !showTopics;
  if (state.view !== "all") return;

  if (!showTopics && state.topics.size) {
    state.topics.clear();
    persistFilterSet(storageKeys.topics, state.topics);
  }

  const softwareCounts = groupedFacets(pool, articleSoftwareCategories);
  SOFTWARE_GROUP_ORDER.forEach((category) => {
    if (!softwareCounts.has(category)) softwareCounts.set(category, 0);
  });
  renderFacetButtons(
    elements.softwareFilters,
    "software",
    "All categories",
    groupedCards(pool).length,
    orderedFacetCategories(softwareCounts, state.software, SOFTWARE_GROUP_ORDER),
    softwareCounts,
    state.software,
    SOFTWARE_GROUP_COLORS,
  );
  if (!showTopics) return;

  const topicPool = pool.filter(matchesSoftware);
  const topicCounts = groupedFacets(topicPool, articleTopics);
  renderFacetButtons(
    elements.topicFilters,
    "topic",
    "All techniques",
    groupedCards(topicPool).length,
    orderedFacetCategories(topicCounts, state.topics, TOPIC_ORDER),
    topicCounts,
    state.topics,
    TOPIC_COLORS,
  );
}

// Keep filtering and counts over the whole feed, but only build cards the
// reader approaches. Append, don't replace, so open details/focus survive.
const LATEST_BATCH = 48;
let latestRows = [], latestMounted = 0, latestNewCount = 0, latestContext = "";
function appendLatest(end = latestMounted + LATEST_BATCH) {
  if (state.view !== "all" || !state.payload || latestMounted >= latestRows.length) return;
  end = Math.min(end, latestRows.length);
  elements.grid.insertAdjacentHTML("beforeend", latestStoryMarkup(latestRows, latestNewCount, latestMounted, end));
  latestMounted = end;
  elements.moreLatest.hidden = end >= latestRows.length;
}
elements.moreLatest.addEventListener("click", () => {
  const start = latestMounted;
  appendLatest();
  const firstNew = latestRows[start];
  if (!firstNew) return;
  setKeyboardSelection(firstNew.id)?.focus({ preventScroll: true });
});
if ("IntersectionObserver" in window) {
  const nearEnd = new IntersectionObserver(entries => {
    if (entries.at(-1)?.isIntersecting && !elements.moreLatest.hidden && document.activeElement !== elements.moreLatest) appendLatest();
  }, { rootMargin: "600px" });
  nearEnd.observe(elements.moreLatest);
}

function render({ appendFrom = 0 } = {}) {
  if (!state.payload) {
    renderUserStateControls();
    return;
  }
  if (cloudMode && cloudSourceView !== state.view) {
    cloudSourceView = state.view;
    const sources = state.payload.sources || [];
    if (state.view === "all" && !sources.some(source => !source.archived && state.activeSources.has(source.id))) {
      sources.filter(source => !source.archived).forEach(source => state.activeSources.add(source.id));
    }
    renderSources(sources);
  }
  const inWindow = state.articles.filter(article => articleWithinTimeWindow(article));
  const pool = state.view === "all" ? latestPool(inWindow) : [];
  if (elements.cloudHistoryScope) elements.cloudHistoryScope.hidden = state.view !== "history";
  renderFacetFilters(pool);
  const visible = filteredArticles(pool);
  elements.grid.classList.toggle("is-list", state.layout === "list");
  elements.grid.classList.toggle("is-library", state.view === "saved");
  elements.grid.classList.remove("loading-grid");
  state.visibleArticleIds = visible.map((article) => article.id);
  if (state.keyboardArticleId && !state.visibleArticleIds.includes(state.keyboardArticleId)) {
    state.keyboardArticleId = null;
  }
  const newCount = usesHistoryView() ? 0 : visible.filter(articleIsNew).length;
  if (state.view === "all") {
    const context = JSON.stringify([state.timeWindow, state.lane, state.search, [...state.activeSources], [...state.mutedSources], [...state.software], [...state.topics]]);
    const end = context === latestContext ? Math.max(LATEST_BATCH, latestMounted) : LATEST_BATCH;
    latestContext = context;
    latestRows = visible;
    latestMounted = 0;
    latestNewCount = newCount;
    elements.grid.replaceChildren();
    elements.moreLatest.hidden = true;
    appendLatest(end);
  } else {
    latestContext = "";
    latestRows = [];
    elements.moreLatest.hidden = true;
    if (appendFrom && state.view === "history") {
      elements.grid.querySelector(".history-load-more")?.remove();
      elements.grid.insertAdjacentHTML("beforeend", latestStoryMarkup(visible, 0, appendFrom) + historyControlsMarkup());
    } else {
      const storyMarkup = state.view === "saved" ? libraryStoryMarkup(visible) : latestStoryMarkup(visible, 0);
      elements.grid.innerHTML = storyMarkup + historyControlsMarkup();
    }
  }
  const initialHistoryLoad = usesHistoryView() && state.historyLoading && !visible.length;
  elements.empty.hidden = visible.length > 0 || initialHistoryLoad;
  elements.grid.hidden = visible.length === 0 && !initialHistoryLoad;
  const emptyCopy = {
    saved: ["Your learning library is empty", "Save a story to keep it available here."],
    history: ["No articles match", "Try a broader search or restore your source filters."],
  }[state.view] || ["No signal here yet", "Try another category, clear your source filters, or refresh the feeds."];
  elements.empty.querySelector("h2").textContent = t(emptyCopy[0]);
  elements.empty.querySelector("p").textContent = t(emptyCopy[1]);
  const resultCount = usesHistoryView() ? state.historyTotal : visible.length;
  elements.visibleCount.textContent = storyCount(resultCount);
  elements.newSince.textContent = state.sessionCutoff && newCount ? t(`${newCount} new`, `新着 ${newCount}件`) : "";
  elements.newSince.hidden = !(state.sessionCutoff && newCount);
  const latestCount = groupedCards(inWindow).length;
  elements.allCount.textContent = latestCount;
  elements.savedCount.textContent = cloudMode ? state.payload.savedCount ?? 0 : state.saved.size;
  elements.historyCount.textContent = state.payload.history_count ?? state.historyTotal ?? "—";
  elements.sortLabel.textContent = t({
    saved: "Learning library",
    history: cloudMode ? "Snapshot history" : "Full history",
    all: `${t(TIME_WINDOW_LABELS[state.timeWindow])} · ${t("newest first", "新着順")}`,
  }[state.view] || "Newest first");

  document.querySelectorAll("[data-view]").forEach((button) => {
    const active = button.dataset.view === state.view;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  });
  document.querySelectorAll(".lane-button[data-lane]").forEach((button) => {
    const lane = button.dataset.lane;
    const active = lane === state.lane;
    const count = lane === "All"
      ? latestCount
      : groupedCards(inWindow.filter(article => (article.lane || "Tech & Development") === lane)).length;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
    button.querySelector("strong").textContent = count;
  });
  elements.layout.querySelector("span:first-child").textContent = state.layout === "grid" ? "▦" : "☷";
  document.querySelectorAll(".time-window-button[data-time-window]").forEach((button) => {
    const active = button.dataset.timeWindow === state.timeWindow;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  renderUserStateControls();
}

function renderSources(sources) {
  const counts = groupedFacets(state.articles.filter(article => articleWithinTimeWindow(article)), articleSourceIds);
  elements.sourceFilters.innerHTML = sources
    .filter(source => !cloudMode || !source.archived || usesHistoryView())
    .map((source) => {
      const muted = state.mutedSources.has(source.id);
      const stateUnavailable = muted && !userStateMutationAllowed();
      const active = state.activeSources.has(source.id) && !muted;
      const status = t(muted ? "Muted — click to restore" : active ? "Included" : "Filtered out");
      return `
        <button class="source-button${active ? "" : " is-muted"}${muted ? " is-source-muted" : ""}" type="button" data-source-id="${escapeHtml(source.id)}" style="--source-accent:${escapeHtml(source.accent)}" aria-pressed="${active}" aria-disabled="${stateUnavailable}" ${stateUnavailable ? "disabled" : ""} title="${escapeHtml(status)}">
          <span class="source-dot"></span>
          <span>${escapeHtml(source.name)}</span>
          ${muted ? `<em aria-hidden="true">${t("muted", "非表示")}</em>` : ""}
          <strong>${cloudMode && source.archived ? source.count : counts.get(source.id) || 0}</strong>
        </button>`;
    })
    .join("");
}

function renderFeedTime(payload) {
  elements.lastUpdated.textContent = payload.generated_at && !payload.releaseUnavailable
    ? [t(`Updated ${relativeTime(payload.generated_at)}`, `更新 ${relativeTime(payload.generated_at)}`),
      payload.cached && t("local cache", "キャッシュ"),
      payload.refreshing && t("refreshing", "更新中"),
      payload.thumbnails_refreshing && t("loading images", "画像を読み込み中")].filter(Boolean).join(" · ")
    : t("Update time unavailable", "更新日時不明");
}

function updateDashboard(payload, { background = false } = {}) {
  const previousIds = new Set(state.knownArticleIds);
  state.payload = payload;
  state.articles = [...(payload.articles || [])].sort(chronologicalSort);
  recoverSnapshotWindow();
  if (cloudMode) syncCloudBookmarks();
  if (!state.firstFeedLoaded) {
    (state.payload.sources || []).forEach((source) => state.activeSources.add(source.id));
  } else {
    (state.payload.sources || []).forEach((source) => {
      if (!state.knownSourceIds.has(source.id)) state.activeSources.add(source.id);
    });
  }
  state.knownSourceIds = new Set((state.payload.sources || []).map((source) => source.id));
  state.knownArticleIds = new Set(state.articles.map((article) => article.id));
  renderFeedTime(payload);
  renderSources(state.payload.sources || []);
  showWarnings(payload);
  render();
  // Every accepted release changes History independently of saved-state refresh.
  if (cloudMode && usesHistoryView()) void loadHistory();
  if (background && previousIds.size) {
    const arrived = state.articles.filter((article) => !article.ai_grouped_into && !previousIds.has(article.id)).length;
    if (arrived) {
      elements.notice.textContent = t(`${arrived} new ${arrived === 1 ? "story has" : "stories have"} arrived. The board is up to date.`, `新着記事${arrived}件を追加しました。`);
      elements.notice.hidden = false;
    }
  }
  state.firstFeedLoaded = true;
}

function syncAfterBackgroundRefresh(payload) {
  if (!payload.refreshing) {
    feedRefreshWaitPending = false;
    return;
  }
  if (feedRefreshWaitPending) return;
  feedRefreshWaitPending = true;
  loadFeed(false, { background: true, waitForRefresh: true })
    .finally(() => { feedRefreshWaitPending = false; });
}

function syncAfterThumbnailRefresh(payload) {
  if (!payload.thumbnails_refreshing) {
    thumbnailRefreshWaitPending = false;
    window.clearTimeout(thumbnailRefreshRetryTimer);
    thumbnailRefreshRetryTimer = null;
    thumbnailRefreshRetryDelay = 750;
    return;
  }
  if (thumbnailRefreshWaitPending) return;
  window.clearTimeout(thumbnailRefreshRetryTimer);
  thumbnailRefreshRetryTimer = null;
  thumbnailRefreshWaitPending = true;
  loadFeed(false, { background: true, waitForThumbnails: true })
    .finally(() => {
      thumbnailRefreshWaitPending = false;
      if (!state.payload?.thumbnails_refreshing || thumbnailRefreshRetryTimer) return;
      const retryDelay = thumbnailRefreshRetryDelay;
      thumbnailRefreshRetryDelay = Math.min(
        thumbnailRefreshRetryDelay * 2,
        THUMBNAIL_REFRESH_RETRY_MAX_MS,
      );
      thumbnailRefreshRetryTimer = window.setTimeout(() => {
        thumbnailRefreshRetryTimer = null;
        if (state.payload?.thumbnails_refreshing) {
          syncAfterThumbnailRefresh(state.payload);
        }
      }, retryDelay);
    });
}

function showWarnings(payload) {
  if (cloudMode && payload.releaseUnavailable) {
    elements.notice.textContent = t("Latest is unavailable. The Learning Library uses a separate bookmark service.");
    elements.notice.hidden = false;
    return;
  }
  const warnings = payload.warnings || [];
  const olderSnapshot = cloudMode && Date.now() - Date.parse(payload.generated_at) > 90 * 60 * 1000;
  const widerWindow = cloudMode && !snapshotWindowChosen && state.timeWindow !== snapshotWindowPreference;
  if (!warnings.length && !payload.stale && !olderSnapshot && !widerWindow) {
    elements.notice.hidden = true;
    return;
  }
  const names = [...new Set(warnings
    .map((item) => String(item).split(":", 1)[0].trim())
    .filter(Boolean))];
  const messages = [];
  if (widerWindow) messages.push(expandedWindowNotice(TIME_WINDOW_LABELS[state.timeWindow]));
  if (olderSnapshot) messages.push("This snapshot is older than 90 minutes. Checking does not run the RSS collector.");
  if (payload.stale) messages.push("Live refresh unavailable · showing cached stories");
  else if (warnings.length) messages.push(t(`${names.length || "Some"} sources unavailable · showing cached stories`, `配信元${names.length || "一部"}件を取得できないため、保存済みの記事を表示しています。`));
  const detail = names.length
    ? `<details><summary>${t("Show unavailable sources")}</summary><span>${names.map(escapeHtml).join(", ")}</span></details>`
    : "";
  elements.notice.innerHTML = messages.map(message => `<strong>${escapeHtml(t(message))}</strong>`).join(" ") + detail;
  elements.notice.hidden = false;
}

function validateFeedPayload(payload) {
  if (payload?.feed_schema_version !== FEED_SCHEMA_VERSION) {
    throw new Error("The dashboard server returned an incompatible feed schema. Restart CG Signal, then refresh the dashboard.");
  }
  if (!Array.isArray(payload.articles)) {
    throw new Error("The dashboard server returned an invalid article feed.");
  }
  if (!feedPayloadIsStructurallyCompatible(payload)) {
    throw new Error("The dashboard server returned incompatible article labels. Restart CG Signal, then refresh the dashboard.");
  }
  return payload;
}

async function loadFeed(
  force = false,
  { background = false, waitForRefresh = false, waitForThumbnails = false } = {},
) {
  if (!background) {
    elements.refresh.classList.add("is-loading");
    elements.refresh.disabled = true;
    elements.stories.setAttribute("aria-busy", "true");
  }
  try {
    const query = waitForRefresh
      ? "?wait=1"
      : waitForThumbnails
        ? "?wait_thumbnails=1"
        : "";
    const response = await apiFetch(
      force ? "/api/feed/refresh" : `/api/feed${query}`,
      force
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
        : {},
    );
    if (!response.ok) throw new Error(`Feed request failed (${response.status})`);
    const payload = await response.json();
    if (payload.error) throw new Error(payload.detail || payload.error);
    if (cloudSessionEnded) return;
    updateDashboard(validateFeedPayload(payload), { background });
    syncAfterBackgroundRefresh(payload);
    syncAfterThumbnailRefresh(payload);
  } catch (error) {
    if (cloudSessionEnded) return;
    if (cloudMode && state.payload) {
      elements.notice.textContent = t("Could not load a newer snapshot. Showing what was already loaded in this tab.");
      elements.notice.hidden = false;
      return;
    }
    if (background && state.payload) {
      console.warn("Background feed check failed; keeping the current board.", error);
      return;
    }
    elements.notice.textContent = t(`The feeds could not be gathered. ${error.message}`, `記事を取得できませんでした。${error.message}`);
    elements.notice.hidden = false;
    elements.grid.hidden = true;
    elements.empty.hidden = false;
    elements.empty.querySelector("h2").textContent = t("The signal is temporarily quiet");
    elements.empty.querySelector("p").textContent = t("Check your connection, then refresh the dashboard.");
  } finally {
    if (!background) {
      elements.refresh.classList.remove("is-loading");
      elements.refresh.disabled = false;
      elements.stories.setAttribute("aria-busy", "false");
    }
  }
}

async function requestJson(url, options = {}) {
  const response = await apiFetch(url, {
    cache: "no-store",
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`The local server returned an unreadable response (${response.status}).`);
  }
  if (!response.ok || payload.error) {
    throw new Error(payload.detail || payload.error || `Request failed (${response.status})`);
  }
  return payload;
}

function renderManagedSources() {
  if (cloudMode) {
    elements.configuredSourceCount.textContent = t(`${state.managedSources.length} in the snapshot`, `配信元 ${state.managedSources.length}件`);
    elements.managedSourceList.innerHTML = state.managedSources.map(source => `
      <article class="managed-source"><div class="managed-source-copy">
        <strong>${escapeHtml(source.name)}</strong> <a href="${escapeHtml(safeUrl(source.site))}" target="_blank" rel="noopener noreferrer">${t("Publisher")}</a>
        <p>${t(source.ok && !source.used_stale_cache ? "Available in snapshot" : "Unavailable at collection")} · ${escapeHtml(storyCount(source.count || 0))}
        ${source.last_success_at ? ` · ${t("Last success", "最終取得")} ${escapeHtml(relativeTime(source.last_success_at))}` : ""}</p>
      </div></article>`).join("");
    return;
  }
  elements.configuredSourceCount.textContent = t(`${state.managedSources.length} configured`, `登録済み ${state.managedSources.length}件`);
  elements.managedSourceList.innerHTML = state.managedSources.map((source) => `
    <article class="managed-source${source.enabled ? "" : " is-disabled"}" style="--source-accent:${escapeHtml(source.accent)}">
      <span class="managed-source-accent" aria-hidden="true"></span>
      <div class="managed-source-copy">
        <div class="managed-source-title">
          <strong>${escapeHtml(source.name)}</strong>
          <span>${t(source.is_builtin ? "Built in" : "Custom")}</span>
          ${source.enabled ? "" : `<em>${t("Disabled", "無効")}</em>`}
        </div>
        <a href="${escapeHtml(safeUrl(source.feed))}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.feed)}</a>
        <p data-source-test-status="${escapeHtml(source.id)}"></p>
      </div>
      <div class="managed-source-actions">
        <button class="secondary-action" type="button" data-test-source="${escapeHtml(source.id)}">${t("Test")}</button>
        <button class="source-toggle${source.enabled ? "" : " is-enable"}" type="button" data-toggle-source="${escapeHtml(source.id)}" data-source-enabled="${source.enabled}">${t(source.enabled ? "Disable" : "Enable")}</button>
      </div>
    </article>`).join("");
}

async function loadManagedSources() {
  elements.managedSourceList.innerHTML = `<div class="managed-source-loading"><span></span> ${t("Loading configured sources…")}</div>`;
  try {
    const payload = await requestJson("/api/sources");
    state.managedSources = payload.sources || [];
    renderManagedSources();
  } catch (error) {
    elements.managedSourceList.innerHTML = `<p class="source-manager-error">${escapeHtml(error.message)}</p>`;
  }
}

function setSourceFormStatus(message, type = "") {
  elements.sourceFormStatus.textContent = t(message);
  elements.sourceFormStatus.dataset.status = type;
}

function setSidebarOpen(open, { focus = false } = {}) {
  state.sidebarOpen = Boolean(open);
  elements.appShell.classList.toggle("sidebar-closed", !state.sidebarOpen);
  document.querySelector("#desktop-sidebar").inert = !state.sidebarOpen;
  savePreference(storageKeys.sidebar, state.sidebarOpen ? "1" : "0");
  renderSidebarToggle();
  if (focus) elements.sidebarToggle.focus();
}

function renderSidebarToggle() {
  elements.sidebarToggle.setAttribute("aria-expanded", String(state.sidebarOpen));
  const label = t(state.sidebarOpen ? "Hide navigation panel" : "Show navigation panel");
  elements.sidebarToggle.setAttribute("aria-label", label);
  elements.sidebarToggle.title = label;
  const icon = elements.sidebarToggle.querySelector("[data-sidebar-toggle-icon]");
  if (icon) icon.textContent = state.sidebarOpen ? "‹" : "›";
}

function sidebarInteractionIsInternal(target) {
  return target instanceof Element
    && (Boolean(target.closest(".sidebar")) || Boolean(target.closest("#sidebar-toggle")));
}

function autoDismissSidebar(event) {
  if (!state.sidebarOpen || elements.sourceManagerPanel.open) return;
  if (!sidebarInteractionIsInternal(event.target)) setSidebarOpen(false);
}

document.addEventListener("pointerdown", autoDismissSidebar);
document.addEventListener("focusin", autoDismissSidebar);

async function testConfiguredSource(sourceId, button) {
  const status = elements.managedSourceList.querySelector(`[data-source-test-status="${CSS.escape(sourceId)}"]`);
  button.disabled = true;
  button.textContent = t("Testing…");
  if (status) status.textContent = t("Contacting the feed…");
  try {
    const result = await requestJson("/api/sources/test", {
      method: "POST",
      body: JSON.stringify({ id: sourceId }),
    });
    if (status) {
      status.textContent = result.ok
        ? t(`Working · ${result.count} recent ${result.count === 1 ? "item" : "items"} · ${result.duration_ms} ms`, `接続成功・新着${result.count}件・${result.duration_ms} ms`)
        : `${t("Could not read feed", "フィードを読み込めません")} · ${result.message || t("No valid articles were returned.", "有効な記事がありません。")}`;
      status.dataset.status = result.ok ? "success" : "error";
    }
  } catch (error) {
    if (status) {
      status.textContent = error.message;
      status.dataset.status = "error";
    }
  } finally {
    button.disabled = false;
    button.textContent = t("Test");
  }
}

async function toggleConfiguredSource(sourceId, enabled, button) {
  button.disabled = true;
  button.textContent = t(enabled ? "Enabling…" : "Disabling…");
  try {
    await requestJson("/api/sources/toggle", {
      method: "POST",
      body: JSON.stringify({ id: sourceId, enabled }),
    });
    await loadManagedSources();
    await loadFeed(true);
  } catch (error) {
    setSourceFormStatus(error.message, "error");
    button.disabled = false;
    button.textContent = t(enabled ? "Enable" : "Disable");
  }
}

function setSourcePreference(sourceId, action) {
  if (!userStateMutationAllowed()) return;
  if (!setMembership(state.mutedSources, sourceId, action === "mute", "muted_sources")) {
    renderUserStateControls();
    return;
  }
  if (action !== "mute") state.activeSources.add(sourceId);
  queueUserStateSave("muted_sources", [sourceId]);
  renderSources(state.payload.sources || []);
  if (usesHistoryView()) loadHistory();
  else render();
}

function toggleSaved(id) {
  if (!userStateMutationAllowed()) return;
  if (cloudMode) { void toggleCloudBookmark(id); return; }
  if (!setMembership(state.saved, id, !state.saved.has(id), "saved")) {
    renderUserStateControls();
    return;
  }
  queueUserStateSave("saved", [id]);
  if (usesHistoryView() && historyDependsOnSaves()) {
    // The next SQL offset counts surviving matches, not cards removed here.
    state.historyArticles = state.historyArticles.filter(article => article.id !== id);
    state.historyTotal = Math.max(0, state.historyTotal - 1);
    if (state.historyLoading || (!state.historyArticles.length && state.historyHasMore)) {
      state.historyRequestId++;
      refreshHistoryAfterSave = true;
    }
  }
  render();
}

function moveKeyboardSelection(direction) {
  if (!state.visibleArticleIds.length) return;
  const current = state.visibleArticleIds.indexOf(state.keyboardArticleId);
  const next = current < 0
    ? (direction > 0 ? 0 : state.visibleArticleIds.length - 1)
    : Math.max(0, Math.min(state.visibleArticleIds.length - 1, current + direction));
  if (state.view === "all" && next >= latestMounted) appendLatest(Math.max(next + 1, latestMounted + LATEST_BATCH));
  setKeyboardSelection(state.visibleArticleIds[next])?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function setKeyboardSelection(id) {
  state.keyboardArticleId = id;
  elements.grid.querySelector(".story-card.is-keyboard-active")?.classList.remove("is-keyboard-active");
  const card = elements.grid.querySelector(`[data-id="${CSS.escape(id)}"]`);
  card?.classList.add("is-keyboard-active");
  return card;
}

function keyboardTargetIsInteractive(target) {
  return target instanceof Element
    && (target.closest("input, textarea, select, button, a[href], summary") || target.isContentEditable);
}

function scheduleBackgroundChecks() {
  window.clearInterval(backgroundRefreshTimer);
  backgroundRefreshTimer = window.setInterval(() => {
    if (document.visibilityState !== "prerender") loadFeed(false, { background: true });
  }, 15 * 60 * 1000);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.firstFeedLoaded) {
    loadFeed(false, { background: true });
  }
});

document.addEventListener("click", (event) => {
  const retryUserStateSaveButton = event.target.closest("[data-retry-user-state-save]");
  if (retryUserStateSaveButton) {
    retryUserStateSave();
    return;
  }

  const retryUserState = event.target.closest("[data-retry-user-state]");
  if (retryUserState) {
    loadUserState();
    return;
  }

  const timeWindowButton = event.target.closest(".time-window-button[data-time-window]");
  if (timeWindowButton) {
    state.timeWindow = Object.prototype.hasOwnProperty.call(TIME_WINDOW_LABELS, timeWindowButton.dataset.timeWindow)
      ? timeWindowButton.dataset.timeWindow
      : "month";
    savePreference(storageKeys.timeWindow, state.timeWindow);
    if (cloudMode) {
      snapshotWindowChosen = true;
      if (state.payload) showWarnings(state.payload);
    }
    renderSources(state.payload?.sources || []);
    if (usesHistoryView()) loadHistory();
    else render();
    return;
  }

  const searchToken = event.target.closest("[data-search-token]");
  if (searchToken) {
    const token = searchToken.dataset.searchToken;
    const existing = elements.search.value.trim();
    elements.search.value = existing ? `${existing} ${token}` : token;
    state.search = elements.search.value;
    elements.search.focus();
    if (usesHistoryView()) loadHistory();
    else render();
    return;
  }

  const loadMoreHistory = event.target.closest("[data-load-more-history]");
  if (loadMoreHistory) {
    loadHistory({ append: true });
    return;
  }

  const testSourceButton = event.target.closest("[data-test-source]");
  if (testSourceButton) {
    testConfiguredSource(testSourceButton.dataset.testSource, testSourceButton);
    return;
  }

  const toggleSourceButton = event.target.closest("[data-toggle-source]");
  if (toggleSourceButton) {
    const enable = toggleSourceButton.dataset.sourceEnabled !== "true";
    toggleConfiguredSource(toggleSourceButton.dataset.toggleSource, enable, toggleSourceButton);
    return;
  }

  const preferenceButton = event.target.closest("[data-source-action]");
  if (preferenceButton) {
    setSourcePreference(preferenceButton.dataset.preferenceSource, preferenceButton.dataset.sourceAction);
    return;
  }

  const saveButton = event.target.closest("[data-save-id]");
  if (saveButton) {
    toggleSaved(saveButton.dataset.saveId);
    return;
  }

  const sourceButton = event.target.closest("[data-source-id]");
  if (sourceButton) {
    const id = sourceButton.dataset.sourceId;
    if (state.mutedSources.has(id) && userStateMutationAllowed()) {
      state.mutedSources.delete(id);
      queueUserStateSave("muted_sources", [id]);
    }
    if (event.ctrlKey || event.metaKey) {
      state.activeSources.has(id) ? state.activeSources.delete(id) : state.activeSources.add(id);
    } else {
      const effectiveActive = [...state.activeSources].filter((sourceId) => !state.mutedSources.has(sourceId));
      const alreadyIsolated = effectiveActive.length === 1 && effectiveActive[0] === id;
      state.activeSources = alreadyIsolated
        ? new Set((state.payload.sources || []).map((source) => source.id))
        : new Set([id]);
    }
    renderSources(state.payload.sources || []);
    if (usesHistoryView()) loadHistory();
    else render();
    return;
  }

  const facet = event.target.closest(".facet-button");
  if (facet) {
    const kind = facet.hasAttribute("data-software") ? "software" : "topic";
    const key = kind === "software" ? "software" : "topics";
    chooseSingleFilter(state[key], facet.dataset[kind]);
    persistFilterSet(storageKeys[key], state[key]);
    render();
    return;
  }

  const laneButton = event.target.closest(".lane-button");
  if (laneButton) {
    state.lane = laneButton.dataset.lane;
    savePreference(storageKeys.lane, state.lane);
    if (usesHistoryView()) loadHistory();
    else render();
    return;
  }

  const viewButton = event.target.closest("[data-view]");
  if (viewButton) {
    state.view = viewButton.dataset.view;
    if (usesHistoryView()) loadHistory();
    else render();
  }
});

elements.search.addEventListener("input", () => {
  state.search = elements.search.value;
  window.clearTimeout(historySearchTimer);
  if (usesHistoryView()) {
    historySearchTimer = window.setTimeout(() => loadHistory(), 250);
  } else {
    render();
  }
});

elements.refresh.addEventListener("click", async () => {
  await loadFeed(true);
  if (cloudMode && !cloudSessionEnded && !stateSaveDirty && !stateSaveInFlight && !cloudBookmarksPending.size) {
    await loadUserState();
  }
});

elements.sidebarToggle.addEventListener("click", () => {
  setSidebarOpen(!state.sidebarOpen, { focus: true });
});

installSourceManager(elements.sourceManagerPanel, elements.manageSources, () => {
  setSourceFormStatus("");
  void loadManagedSources();
});

elements.testFeedUrl.addEventListener("click", async () => {
  if (!elements.sourceFeedUrl.reportValidity()) return;
  const payload = {
    feed: elements.sourceFeedUrl.value.trim(),
    name: elements.sourceName.value.trim(),
    site: elements.sourceSiteUrl.value.trim(),
  };
  elements.testFeedUrl.disabled = true;
  elements.testFeedUrl.textContent = t("Testing…");
  setSourceFormStatus("Contacting the feed…");
  try {
    const result = await requestJson("/api/sources/test", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const sample = result.sample_titles?.[0] ? t(` First item: ${result.sample_titles[0]}`, ` 最新記事　${result.sample_titles[0]}`) : "";
    setSourceFormStatus(
      result.ok
        ? t(`Feed works · ${result.count} recent ${result.count === 1 ? "item" : "items"} · ${result.duration_ms} ms.${sample}`, `接続成功・新着${result.count}件・${result.duration_ms} ms。${sample}`)
        : `${t("Could not read this feed.", "フィードを読み込めません。")} ${result.message || t("No valid RSS or Atom items were found.", "有効なRSSまたはAtomの項目がありません。")}`,
      result.ok ? "success" : "error",
    );
  } catch (error) {
    setSourceFormStatus(error.message, "error");
  } finally {
    elements.testFeedUrl.disabled = false;
    elements.testFeedUrl.textContent = t("Test URL");
  }
});

elements.sourceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!elements.sourceForm.reportValidity()) return;
  const submit = elements.sourceForm.querySelector('[type="submit"]');
  const payload = {
    feed: elements.sourceFeedUrl.value.trim(),
    name: elements.sourceName.value.trim(),
    site: elements.sourceSiteUrl.value.trim(),
  };
  submit.disabled = true;
  submit.textContent = t("Adding…");
  setSourceFormStatus("Saving this source locally…");
  try {
    const result = await requestJson("/api/sources", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    elements.sourceForm.reset();
    setSourceFormStatus(t(`${result.source.name} was added and enabled.`, `${result.source.name}を追加して有効にしました。`), "success");
    await loadManagedSources();
    await loadFeed(true);
  } catch (error) {
    setSourceFormStatus(error.message, "error");
  } finally {
    submit.disabled = false;
    submit.textContent = t("Add source");
  }
});

elements.layout.addEventListener("click", () => {
  state.layout = state.layout === "grid" ? "list" : "grid";
  savePreference(storageKeys.layout, state.layout);
  render();
});

elements.scrollTop.addEventListener("click", () => {
  const firstArticle = elements.grid.querySelector(".story-card:not(.skeleton-card)");
  if (!firstArticle) {
    window.scrollTo({ top: 0 });
    return;
  }
  firstArticle.scrollIntoView({ behavior: "auto", block: "center" });
});

elements.home.addEventListener("click", () => {
  state.view = "all";
  render();
  window.scrollTo({ top: 0, behavior: "auto" });
});

document.querySelector("#reset-sources").addEventListener("click", () => {
  if (!userStateMutationAllowed() || !state.payload) return;
  state.activeSources = new Set((state.payload.sources || []).map((source) => source.id));
  const restored = [...state.mutedSources];
  state.mutedSources.clear();
  queueUserStateSave("muted_sources", restored);
  renderSources(state.payload.sources || []);
  if (usesHistoryView()) loadHistory();
  else render();
});

document.querySelector("#clear-filters").addEventListener("click", () => {
  state.activeSources = new Set((state.payload.sources || []).map((source) => source.id));
  state.lane = "All";
  state.software.clear();
  state.topics.clear();
  savePreference(storageKeys.lane, state.lane);
  persistFilterSet(storageKeys.software, state.software);
  persistFilterSet(storageKeys.topics, state.topics);
  state.view = "all";
  state.timeWindow = "month";
  savePreference(storageKeys.timeWindow, state.timeWindow);
  if (cloudMode) {
    snapshotWindowChosen = false;
    snapshotWindowPreference = "month";
    recoverSnapshotWindow();
    if (state.payload) showWarnings(state.payload);
  }
  state.search = "";
  elements.search.value = "";
  renderSources(state.payload.sources || []);
  render();
});

document.querySelector("#theme-toggle").addEventListener("click", () => {
  document.body.classList.toggle("night");
  savePreference(storageKeys.theme, document.body.classList.contains("night") ? "night" : "paper");
});

document.addEventListener("keydown", (event) => {
  if (elements.sourceManagerPanel.open || event.defaultPrevented || event.isComposing) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    elements.search.focus();
  }
  if (event.key === "Escape" && document.activeElement === elements.search) {
    elements.search.value = "";
    state.search = "";
    window.clearTimeout(historySearchTimer);
    elements.search.blur();
    if (usesHistoryView()) loadHistory();
    else render();
  } else if (event.key === "Escape" && state.sidebarOpen) {
    setSidebarOpen(false, { focus: true });
  }

  if (event.ctrlKey || event.metaKey || event.altKey || keyboardTargetIsInteractive(event.target)) return;
  const key = event.key.toLocaleLowerCase();
  if (key === "j" || key === "k") {
    event.preventDefault();
    moveKeyboardSelection(key === "j" ? 1 : -1);
    return;
  }
  if (!state.keyboardArticleId) return;
  if (key === "enter") {
    event.preventDefault();
    elements.grid.querySelector(`[data-id="${CSS.escape(state.keyboardArticleId)}"] .story-title a`)?.click();
  } else if (key === "s") {
    event.preventDefault();
    toggleSaved(state.keyboardArticleId);
  }
});

elements.grid.addEventListener(
  "error",
  (event) => {
    if (event.target.tagName === "IMG") {
      event.target.closest(".story-visual")?.classList.add("image-failed");
    }
  },
  true,
);

if (preference(storageKeys.theme) === "night") {
  document.body.classList.add("night");
}

setSidebarOpen(state.sidebarOpen);
document.querySelector("#desktop-sidebar").hidden = false;
elements.sidebarToggle.hidden = false;

function syncCloudBookmarks() {
  if (!cloudAdapter || cloudSessionEnded) return;
  const { savedIds, savedCount, count, sources } = cloudAdapter.summary();
  state.saved = new Set(savedIds);
  if (!state.payload) return;
  for (const source of sources) {
    if (!state.knownSourceIds.has(source.id)) state.activeSources.add(source.id);
  }
  state.knownSourceIds = new Set(sources.map(source => source.id));
  state.payload = { ...state.payload, history_count: count, savedCount, sources };
}

let cloudBookmarkNoticeTimer;
function cloudBookmarkNotice(message) {
  if (!elements.cloudBookmarkStatus || cloudSessionEnded) return;
  window.clearTimeout(cloudBookmarkNoticeTimer);
  elements.cloudBookmarkStatus.textContent = t(message);
  cloudBookmarkNoticeTimer = window.setTimeout(() => {
    elements.cloudBookmarkStatus.textContent = "";
  }, 5000);
}

function toggleCloudBookmark(id) {
  const article = state.articles.find(item => item.id === id) || state.historyArticles.find(item => item.id === id);
  if (!article || !userStateMutationAllowed() || cloudSessionEnded) return;
  const key = cloudBookmarkKey(article);
  if (cloudBookmarksPending.has(key)) return;
  const saved = !state.saved.has(id);
  if (saved && article.cloud_bookmarkable === false) return;
  const write = (async () => {
    try {
      await (await cloudApi).writeBookmark(article, saved);
      if (cloudSessionEnded) return false;
      syncCloudBookmarks();
      cloudBookmarkNotice(saved ? "Saved to your Learning Library." : "Removed from your Learning Library.");
      return true;
    } catch (error) {
      cloudBookmarkFailureRevision++;
      cloudBookmarkNotice(error.status === 409 ? "Saved-item limit reached. Remove a saved story and try again."
        : "Could not confirm the change. Try the same action again or check the current snapshot.");
      return false;
    } finally {
      cloudBookmarksPending.delete(key);
      if (!cloudSessionEnded) {
        renderSources(state.payload?.sources || []);
        if (usesHistoryView()) void loadHistory();
        else render();
      }
    }
  })();
  cloudBookmarksPending.set(key, write);
  cloudBookmarkNotice(saved ? "Saving story…" : "Removing saved story…");
  renderUserStateControls();
}

function showCloudSignIn() {
  if (cloudSessionEnded) return;
  cloudSessionEnded = true;
  window.clearTimeout(cloudBookmarkNoticeTimer);
  window.clearTimeout(stateSaveTimer);
  window.clearTimeout(backgroundRefreshTimer);
  window.clearTimeout(historySearchTimer);
  state.historyRequestId++;
  state.payload = null;
  latestRows = [];
  latestContext = "";
  state.visibleArticleIds = [];
  state.articles = [];
  state.historyArticles = [];
  state.managedSources = [];
  state.knownArticleIds.clear();
  state.saved.clear();
  state.mutedSources.clear();
  state.search = "";
  state.userStateStatus = "error";
  stateSaveDirty = false;
  cloudBookmarksPending.clear();
  elements.grid.replaceChildren();
  elements.search.value = "";
  const main = document.createElement("main");
  main.className = "cloud-desktop-signed-out";
  const heading = document.createElement("h1");
  heading.textContent = t("Sign in to CG Signal");
  const link = document.createElement("a");
  link.href = "/desktop";
  link.textContent = t("Sign in again");
  main.append(heading, link);
  document.body.replaceChildren(main);
}

if (cloudApi) {
  document.addEventListener("click", async event => {
    if ((!cloudBookmarksPending.size && !cloudNavigationPending) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.("a[href]");
    if (!link || link.target || link.hasAttribute("download") || link.origin !== location.origin ||
        link.getAttribute("href").startsWith("#") || link.pathname.startsWith("/cdn-cgi/")) return;
    event.preventDefault();
    if (cloudNavigationPending) return;
    cloudNavigationPending = true;
    const destination = link.href;
    const failureRevision = cloudBookmarkFailureRevision;
    try {
      let allConfirmed = true;
      // Other story controls stay usable while waiting. Drain any later
      // writes too before leaving this document or aborting its session.
      while (cloudBookmarksPending.size) {
        const results = await Promise.all(cloudBookmarksPending.values());
        if (results.some(result => !result)) allConfirmed = false;
      }
      if (!cloudSessionEnded) {
        if (allConfirmed && failureRevision === cloudBookmarkFailureRevision) location.assign(destination);
        else cloudBookmarkNotice("Stayed here because a bookmark change was not confirmed. Check your saved stories before leaving.");
      }
    } finally {
      cloudNavigationPending = false;
    }
  });
  window.addEventListener("pagehide", () => {
    void cloudApi.then(adapter => adapter.close());
    showCloudSignIn();
  });
  window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
}

async function initialize() {
  await Promise.all([loadUserState(), loadFeed()]);
  if (cloudSessionEnded) return;
  render();
  if (!cloudMode) savePreference(storageKeys.lastVisit, state.sessionStartedAt);
  scheduleBackgroundChecks();
}

installLanguage(() => {
  renderSidebarToggle();
  if (state.payload) {
    renderFeedTime(state.payload);
    renderSources(state.payload.sources || []);
    showWarnings(state.payload);
  }
  render();
});
initialize();
