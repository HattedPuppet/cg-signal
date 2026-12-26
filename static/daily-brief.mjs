import { articleIsPublishable, displayedCoverage } from "./domain.mjs?v=20261227-v35";
import { language, t, storyCount } from "./language.mjs?v=20261227-v35";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const JST = 9 * HOUR;
const TECH = "Tech & Development";
const LANES = new Map([[TECH, "Tech"], ["Industry", "Industry"], ["Business", "Business"]]);
const dates = Object.fromEntries(["en", "ja"].map(code => [code, new Intl.DateTimeFormat(code,
  { timeZone: "Asia/Tokyo", month: "short", day: "numeric" })]));
const time = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });
const stamp = ms => `${dates[language].format(ms)} ${time.format(ms)}`;
const clean = value => String(value || "").trim().replace(/\s+/gu, " ");
const concrete = /(?:GPU|CPU|GeForce|Windows|Linux|macOS|ライセンス|動作環境|必須|カメラ|に対応|ライティング|復元|(?:license|requires?|supports?|track|rendering|camera)\b|\d+(?:\.\d+)?\s*(?:GB|fps|万粒|台|倍|[%％]))/iu;

// Prefer a complete sentence containing information beyond the headline.
// A deterministic cluster's excerpt may belong to another publisher.
export function briefExcerpt(article) {
  if (article.cluster_size > 1 || article.related?.length) return "";
  const headline = clean(article.title);
  const summary = clean(article.summary);
  if (!summary || headline.includes(summary) || summary === article.source ||
      (summary.length < 30 && summary.startsWith(article.source + "-"))) return "";
  const rest = (summary.startsWith(headline) ? summary.slice(headline.length) : summary)
    .replace(/^[\s—–:。-]+/u, "").replace(/^\d{4}年\d{1,2}月\d{1,2}日(?:（[^）]+）)?\s*[-–—]\s*/u, "");
  const sentences = rest.split(/(?<=[。！？])\s*|(?<=[.!?])\s+/u)
    .map(s => clean(s).replace(/^(?:公式)?(?:の)?紹介動画\s+/u, "")).filter(s => s && !headline.includes(s) &&
      !/^https?:|^本記事では.*まとめて|^続きを読む|^Read more\b|^[」』]|SNSでは.*声が/iu.test(s));
  const useful = sentences.filter(s => s.length >= 12 && !s.includes(" とは "));
  const short = useful.filter(s => s.length <= (/[ぁ-んァ-ヶ一-龯]/u.test(s) ? 80 : 139) && /[.!?。！？]$/u.test(s));
  const first = short.find(s => concrete.test(s)) || useful.find(s => concrete.test(s)) ||
    short[0] || useful[0] || sentences[0] || "";
  const points = Array.from(first);
  const limit = /[ぁ-んァ-ヶ一-龯]/u.test(first) ? 84 : 139;
  if (points.length <= limit) return first;
  return points.slice(0, limit - 1).join("").replace(/\s+\S{1,18}$/u, "").trimEnd() + "…";
}

function tipText(article, tip) {
  if (!tip || article.cluster_size > 1 || article.related?.length) return "";
  const text = tip[language], quote = tip.quote;
  if (typeof text !== "string" || !text.trim() || text.length > (language === "ja" ? 80 : 150) ||
      /[<>{}\x00-\x1f\u202a-\u202e]|https?:|www\.|:\/\//iu.test(text) ||
      typeof quote !== "string" || quote.trim().length < 8 || quote.length > 100 ||
      !clean(article.summary).includes(quote) || clean(article.title).includes(quote) ||
      clean(article.title).includes(clean(text))) return "";
  return text;
}

function subjectOf(article, excerpt) {
  const name = article.title.match(/[「『]([^」』]{2,30})[」』]/u)?.[1]
    || article.title.match(/^([a-zA-Z][^|｜]{2,29})\s*[|｜]/u)?.[1]?.trim();
  return name && !excerpt.toLowerCase().includes(name.toLowerCase()) ? name : "";
}

function highlights(stories, tips) {
  const byId = new Map();
  if (Array.isArray(tips)) for (const tip of tips.slice(0, 9)) {
    if (typeof tip?.id === "string") byId.set(tip.id, tip);
  }
  const ranked = stories.map(article => {
    const generated = tipText(article, byId.get(article.id));
    const text = generated || briefExcerpt(article);
    const specific = article.lane === TECH ? concrete.test(text)
      : /制作陣|開発チーム|デジタル化|スタジオ|製作委員会|ライセンス|採用|買収|studio|acquisition|production|developers/iu.test(text);
    const score = (article.priority_score || 0) + (generated ? 200 : 0) + (specific ? 40 : 0);
    return { article, text, score, ai: Boolean(generated), subject: generated ? "" : subjectOf(article, text) };
  }).filter(entry => entry.text && (entry.text.length >= 12 || /[。！？]$/u.test(entry.text)));
  ranked.sort((a, b) => b.score - a.score || Date.parse(b.article.published_at) - Date.parse(a.article.published_at));
  const picks = [];
  // Balance production and industry without padding a thin day with headlines.
  function add(test) {
    const match = ranked.find(entry => test(entry.article) && !picks.some(pick =>
      pick.article.id === entry.article.id || pick.text === entry.text));
    if (match) picks.push(match);
  }
  add(row => row.lane === TECH);
  add(row => row.lane !== TECH);
  add(row => row.lane === TECH);
  if (picks.length < 3) add(row => !picks.some(pick => row.source_id === pick.article.source_id));
  for (let i = picks.length; i < 3; i++) add(() => true);
  return picks;
}

function pattern(stories) {
  const tech = stories.filter(row => row.lane === TECH);
  const tools = tech.filter(row => row.story_type === "Tools & Updates");
  if (tools.length >= 2 && tools.length >= tech.length / 2) {
    return t(`${tools.length} of ${tech.length} tech stories cover tools and updates.`,
      `技術記事${tech.length}件のうち${tools.length}件がツールや更新情報です。`);
  }
  const mentions = new Map();
  for (const row of tech) {
    for (const tool of new Set(row.software_tags || [])) mentions.set(tool, (mentions.get(tool) || 0) + 1);
  }
  const top = [...mentions].sort((a, b) => b[1] - a[1])[0];
  if (!top || top[1] < 2) return "";
  return t(`${top[0]} appears in ${top[1]} tech stories.`, `技術記事のうち${top[1]}件が${top[0]}に関連しています。`);
}

function enabledStory(row, muted, inPeriod) {
  if (!muted.has(row.source_id)) return inPeriod(row) ? row : null;
  // AI groups already have one row per publisher. Only older merged
  // coverage needs a replacement link when its lead publisher is muted.
  if (row.ai_group_lead) return null;
  const sources = row.sources || [];
  const enabledSection = sources.some(section => section.publisher_id === row.source_id &&
    !muted.has(section.id) && !row.related?.some(link => link.source === section.name || link.source_id === section.id));
  if (enabledSection && inPeriod(row)) return row;
  for (const link of displayedCoverage(row, muted).related || []) {
    const source_id = link.source_id || sources.find(source => source.name === link.source)?.id;
    if (!source_id) continue;
    // Related links have no excerpt of their own. Never reuse the lead's
    // text or timestamp for another publisher's original.
    const alternate = { id: row.id, lane: row.lane, source_id, source: link.source, title: link.title,
      url: link.url, published_at: link.published_at, summary: "" };
    if (inPeriod(alternate)) return alternate;
  }
  return null;
}

export function dailyBrief(articles, { period = "day", now = Date.now(), muted = new Set(), tips = [] } = {}) {
  const midnight = Math.floor((now + JST) / DAY) * DAY - JST;
  const start = period === "today" ? midnight : period === "yesterday" ? midnight - DAY : now - DAY;
  const end = period === "yesterday" ? midnight : now + 1;
  const inPeriod = row => {
    const published = Date.parse(row.published_at);
    return published >= start && published < end && articleIsPublishable(row, now);
  };
  const eligible = articles.filter(row => !row.catalog_saved_only)
    .map(row => enabledStory(row, muted, inPeriod)).filter(Boolean);
  const ids = new Set(eligible.map(row => row.id));
  const seen = new Set();
  const stories = eligible.filter(row => {
    if ((row.ai_grouped_into && ids.has(row.ai_grouped_into)) || seen.has(row.url)) return false;
    seen.add(row.url);
    return true;
  });
  const range = period === "day" ? `${stamp(start)} – ${stamp(now)} JST` : `${dates[language].format(start)} JST`;
  const picks = highlights(stories, tips);
  // When publishers supplied only headlines, keep a small, explicitly labeled
  // list of originals available without presenting headlines as reading tips.
  const sources = picks.length ? picks.map(entry => entry.article) : stories.slice(0, 3);
  return { range, total: stories.length, picks, sources, focus: pattern(stories) };
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function sourceLink(article, text) {
  const link = node("a", "brief-link", text);
  link.href = article.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function note({ article, text, subject, ai }, compact = false) {
  const entry = node("article", compact ? "brief-peek" : "brief-story");
  const meta = node("div", "brief-meta");
  const lane = LANES.get(article.lane);
  meta.append(node("strong", `brief-${lane.toLowerCase()}`, t(lane)), node("span", "", article.source));
  meta.append(node("small", "", ai ? t("AI note", "AI要約") : t("Excerpt", "抜粋")));
  const link = sourceLink(article, text);
  if (subject) link.prepend(node("b", "", subject + " · "));
  link.title = article.title;
  const arrow = node("span", "brief-arrow", " ↗");
  arrow.setAttribute("aria-hidden", "true");
  link.append(arrow);
  entry.append(meta, link);
  return entry;
}

export function installDailyBrief(read, { preview = null } = {}) {
  const dialog = node("dialog", "daily-brief");
  dialog.id = "daily-brief";
  dialog.setAttribute("aria-labelledby", "daily-brief-title");
  dialog.innerHTML = `
    <header class="brief-head">
      <div class="brief-title-row">
        <h2 id="daily-brief-title">Daily brief</h2>
        <button type="button" class="brief-close" aria-label="Close daily brief" autofocus>×</button>
      </div>
      <div class="brief-period" role="group" aria-label="Brief period">
        <button type="button" data-period="day">Last 24 hours</button>
        <button type="button" data-period="today">Today</button>
        <button type="button" data-period="yesterday">Yesterday</button>
      </div>
    </header>
    <div class="brief-body">
      <div class="brief-overview" role="status"></div>
      <div class="brief-sections"></div>
    </div>`;
  document.body.append(dialog);
  const buttons = dialog.querySelectorAll("[data-period]");
  const overview = dialog.querySelector(".brief-overview");
  const sections = dialog.querySelector(".brief-sections");
  const launchers = document.querySelectorAll("[data-open-brief]");
  function show(period) {
    const { payload, muted } = read();
    if (!payload || payload.pinsOnly || payload.releaseUnavailable) return;
    const now = Date.now();
    const brief = dailyBrief(payload.articles, { period, now, muted, tips: payload.reading_tips });
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.period === period));
    const published = Date.parse(payload.generated_at);
    const delayed = now - published > 90 * 60_000;
    const age = !Number.isFinite(published) ? t("Last update unknown", "更新日時不明") :
      `${delayed ? t("Delayed feed", "更新遅延") : t("Feed", "更新")} · ${stamp(published)} JST`;
    overview.replaceChildren(node("span", "", brief.range), node("strong", "", storyCount(brief.total)));
    if (brief.focus) overview.append(node("p", "brief-focus", brief.focus));
    sections.replaceChildren();
    if (!brief.picks.length) {
      sections.append(node("p", "brief-empty", brief.total
        ? t("The feed has no extra detail for these stories yet.", "この期間は要点をまとめられる本文がまだありません。")
        : t("No stories in this period. Try another day or check your enabled sources.", "この期間の記事はありません。別の日や配信元もお試しください。")));
    }
    for (const pick of brief.picks) sections.append(note(pick));
    if (brief.sources.length) {
      const originals = node("details", "brief-originals");
      originals.append(node("summary", "", t("Original articles", "元記事の見出し") + ` (${brief.sources.length})`));
      for (const story of brief.sources) originals.append(sourceLink(story, story.title));
      sections.append(originals);
    }
    const missing = payload.unavailable_sources?.length;
    sections.append(node("small", "brief-updated", age + (missing
      ? t(` · ${missing} unavailable`, `・配信元${missing}件未取得`) : "")));
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  for (const button of buttons) button.addEventListener("click", () => show(button.dataset.period));
  for (const button of launchers) button.addEventListener("click", () => show("day"));
  dialog.querySelector(".brief-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    sections.replaceChildren();
    overview.replaceChildren();
  });

  const wide = preview && matchMedia("(min-width: 1000px)");
  let previousPayload;
  let previousContext;
  function refresh() {
    const { payload, muted } = read();
    const ready = Boolean(payload && !payload.pinsOnly && !payload.releaseUnavailable);
    for (const button of launchers) button.disabled = !ready;
    if (!ready) {
      dialog.close();
      sections.replaceChildren();
      overview.replaceChildren();
    }
    if (!preview) return;
    const context = JSON.stringify([language, wide.matches, Math.floor(Date.now() / 60_000), ...muted]);
    if (payload === previousPayload && context === previousContext) return;
    previousContext = context;
    previousPayload = payload;
    preview.replaceChildren();
    if (!ready || !wide.matches) return;
    const brief = dailyBrief(payload.articles, { muted, tips: payload.reading_tips });
    for (const pick of brief.picks.slice(0, 2)) preview.append(note(pick, true));
    if (!brief.picks.length) preview.append(node("p", "brief-empty", brief.focus || storyCount(brief.total)));
  }
  wide?.addEventListener("change", refresh);
  refresh();
  return { dialog, refresh };
}
