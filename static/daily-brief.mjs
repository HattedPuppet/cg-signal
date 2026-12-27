import { articleIsPublishable, displayedCoverage } from "./domain.mjs?v=20261227-v40";
import { language, t, storyCount } from "./language.mjs?v=20261227-v40";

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
const japanese = /[ぁ-んァ-ヶ一-龯]/u;
const detail = /GPU|CPU|Windows|Linux|macOS|必須|に対応|ライティング|光の減衰|大気散乱|復元|カメラ|(?:requires?|supports?|rendering|camera)\b/iu;
const workflow = /書き出[しせす]|別々に|組み込|ベイク|するだけで|を変えず|変更されません|を置いたまま|不要|なしで|に限られ|のみ対応|商用利用|ライセンス|使い分け|メモリの削減|コンパイル可能|export|without|instead of|no longer|bake[ds]?\b|compatible with/iu;
const measurement = /\d[\d.,]*\s*(?:GB|fps|万粒|台|倍|%|％|秒|万[人本]|話|億|million|hours?|frames?)|(?:RTX|RX)\s*\d{4}/iu;
const impact = /収益|売上|資金|出資|デジタル化|事業譲渡|買収|解雇|人員削減|閉鎖|開発中止|開発終了|採用|制作工程|制作体制|制作現場|体制を|配分|再編|acqui(?:re|sition)|funding|layoffs?|shut(?:ting)? down|revenue|pipeline/iu;
const promotion = /(?:%|％)\s*(?:オフ|OFF)|セール(?:中|開催|情報|対象)|福袋|初売り|無料配布|キャンペーン|特典付き|black friday|\bon sale\b/iu;
const filler = /^(?:https?:|続きを読む|Read more\b|[」』]|本[記事稿]+では|今回は|ここでは|この記事では|詳しくは|詳しく見て|左が|右が|画像は|上図|下図)|SNSでは.*声が|なんと|盛り上がり|見逃せない|お見逃しなく|ご覧ください|乞うご期待|公式映像を.*編集|詳細は.*記事|話題となって|ぜひ|learn more\b|find out more|check (?:it|them) out|shared some details/iu;
const comparable = s => clean(s).normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
const negated = /でき(?:な|ません)|しません|していな|ではな|未対応|非対応|不可能|取りやめ|見送り|否定|\b(?:not|cannot|never|unable|unsupported|doesn['’]t|can['’]t)\b/iu;
const uncertain = /見送|撤回|誤報|デマ|噂|禁止|不可|ない|ません|(?:予定|計画)[はがも]?[な無]し|(?<!開発を?)中止|\b(?:no (?:plans?|longer|more|commercial|open[ -]source)|rumou?rs?|denies|cancelled|canceled|forbidden|prohibited|won['’]t|isn['’]t)\b/iu;

// feeds.py stores 900 Unicode code points. At that boundary a condition
// can be missing even if the tail looks like a complete RSS description.
function summaryOf(article, keepItems = false) {
  const raw = String(article.summary || "");
  // Only the collector's list boundaries and sentence endings can
  // establish a complete point before a clipped final item.
  let text = raw.split("\n").map(clean).join("\n");
  if ([...raw].length >= 900 && !/[。！？!?]$|(?<!\.)\.$/u.test(text)) {
    const last = [...text.matchAll(/\n+|(?<=[。！？])(?![』」])|(?<=[.!?])(?=\s)/gu)].at(-1);
    text = last ? text.slice(0, last.index).trim() : "";
  }
  return keepItems ? text : clean(text);
}

// A concrete constraint, measured result or production change is valuable
// regardless of whether a model or the original publisher wrote the sentence.
function detailScore(text) {
  return (impact.test(text) ? 4 : 0) + (workflow.test(text) ? 3 : 0)
    + (measurement.test(text) ? 3 : 0) + (detail.test(text) ? 1 : 0);
}

// Only show intact passages. A cutoff can leave out a condition or even
// reverse the meaning of a sentence. Keep article text in its source language.
export function briefExcerpt(article) {
  if (article.cluster_size > 1 || article.related?.length) return "";
  const headline = clean(article.title);
  const summary = summaryOf(article, true);
  // Do not isolate a permissions claim from other points in a list, or
  // from an exception in a subsequent sentence of a flattened summary.
  if (/商用|利用許諾|ライセンス|commercial|licen[cs]e/iu.test(summary) &&
      /\n|[。.!?]\s*[(（※]?(?:ただし|但し|[^。！？\n]{0,24}(?:に限る|のみ)|(?:if|when|unless|only|except)\b|[^.!\n]{0,40}\bonly\b)/iu.test(summary)) return "";
  if (!summary || headline.includes(clean(summary)) || summary === article.source ||
      (summary.length < 30 && summary.startsWith(article.source + "-"))) return "";
  const rest = clean(summary.startsWith(headline) ? summary.slice(headline.length) : summary)
    .replace(/^[\s—–:。-]+/u, "").replace(/^\d{4}年\d{1,2}月\d{1,2}日(?:（[^）]+）)?\s*[-–—]\s*/u, "");
  const title = comparable(headline);
  const passages = rest.split(/(?<=[。！？])(?![』」])\s*|(?<=[.!?])\s+/u);
  // A bullet is not necessarily an independent assertion. Keep ordinary
  // lists together. A book or talk can additionally supply an intact
  // description of what it teaches, never a standalone availability claim.
  if (summary.includes("\n") && /書籍|教科書|教材|新刊|講座|勉強会|講演|セミナー|チュートリアル/u.test(headline)) {
    for (const point of summary.split("\n")) {
      if (/^.{2,}を.{0,52}(?:体系化|解説|実演|比較|検証)[。]?$/u.test(point) &&
          !/[。！？].|無料|有料|有償|料金|プラン|加入|利用条件|限定|必要|契約/u.test(point)) passages.push(point);
    }
  }
  let best = "", high = -1;
  for (const part of passages) {
    const s = clean(part).replace(/^(?:公式)?(?:の)?紹介動画\s+/u, "");
    const ja = japanese.test(s);
    if (!s || s.length > (ja ? 84 : 139) || s.length < (ja ? 6 : 12) || title.includes(comparable(s)) ||
        filler.test(s) || promotion.test(s) || /(?:…|\.{2,}|[、,:：])$| とは |https?:|<[^>]+>|^The post |appeared first on|^You can then |[▲▼◆]/iu.test(s)) continue;
    // RSS descriptions sometimes join section headings and captions with spaces.
    if (ja && /【全|(?:のか|ため|まで|など)[。？]$|^[^。、]{1,12}[:：]\s|[ぁ-ん一-龯）] [ぁ-ん一-龯]{2,} [ぁ-ん一-龯]|^(?:主な機能|公式の紹介動画|なお|また、|さらに、|こうした|これにより|それは|その|同社|本作は|本作で)/u.test(s)) continue;
    const points = detailScore(s);
    const ends = /[。！？.!?]$/u.test(s);
    if (!ends && (!points || (ja && !/(?:予定|発表|提供|公開|追加|実施|可能|対象|見込み|詳細|紹介|解説|体系化|[るたすいうん])$/u.test(s)))) continue;
    const score = points + (ends ? 1 : 0) + (ja && s.length >= 16 ? 1 : 0)
      - (/ほぼ毎日|アップデートが続|更新が続|バージョン.*公開され/u.test(s) ? 3 : 0);
    if (score > high) {
      high = score;
      best = s;
    }
  }
  return best;
}

function hasEvidence(article, ref) {
  if (!article || article.cluster_size > 1 || article.related?.length || article.ai_grouped_into || article.ai_group_lead) return false;
  const quote = ref?.quote;
  return typeof quote === "string" && quote.trim().length >= 8 && quote.length <= 100 &&
    summaryOf(article).includes(quote) && !comparable(article.title).includes(comparable(quote));
}

function supportedText(note, articles) {
  const text = note?.[language];
  if (typeof text !== "string" || !text.trim() || text.length > (language === "ja" ? 80 : 150) ||
      /[<>{}\x00-\x1f\u202a-\u202e]|https?:|www\.|:\/\//iu.test(text) || filler.test(text) ||
      articles.some(article => comparable(article.title).includes(comparable(text)))) return "";
  return text;
}

// Give an excerpt a subject when the publisher used it only in the headline.
function nameOf(article) {
  const title = clean(article.title);
  const names = [...title.matchAll(/[「『]([^「『」』]{2,32})[」』]/gu)];
  const works = names.filter(match => match[0].startsWith("『"));
  const tool = title.match(/^([a-zA-Z][a-zA-Z0-9.+_!-]*(?: [a-zA-Z0-9.+_!-]+){0,4})\s*(?=[|｜]|が?(?:公開|リリース))/u);
  if (tool) return tool[1].replace(/\s+v?\d+(?:\.\d+)+$/iu, "");
  return works.length === 1 ? works[0][1] : names.length === 1 ? names[0][1] : "";
}

function subjectOf(article, excerpt) {
  const title = clean(article.title);
  // A business excerpt can describe an earlier project without mentioning
  // the decision that prompted the report. Retain the publisher's wording.
  if (article.lane === "Business" && !negated.test(title) && !uncertain.test(title)) {
    const decision = title.split("。", 1)[0];
    const action = /子会社化|買収|事業譲渡|開発中止|サービス終了|資金調達/u;
    if (decision.length <= 34 && decision.length + excerpt.length <= 88 &&
        action.test(decision) && !action.test(excerpt) && !/[？?…]|\.\.\./u.test(decision)) return decision;
  }
  const program = title.match(/(?:特番|番組)[「『]([^「『」』]{2,30})[」』]/u);
  const name = program?.[1] || nameOf(article) || (title.length <= (japanese.test(title) ? 26 : 42) ? title : "");
  if (!name || comparable(excerpt).includes(comparable(name))) return "";
  if (/配信サービス/u.test(title)) return t(`${name} streaming`, `『${name}』の配信`);
  return name;
}

function highlights(stories, tips) {
  const byId = new Map();
  if (Array.isArray(tips)) for (const tip of tips.slice(0, 9)) {
    if (typeof tip?.id === "string") byId.set(tip.id, tip);
  }
  const ranked = [];
  for (const article of stories) {
    if (promotion.test(article.title) || /セール|新着まとめ|お得情報/u.test(article.title)) continue;
    const tip = byId.get(article.id);
    const generated = hasEvidence(article, tip) ? supportedText(tip, [article]) : "";
    const excerpt = briefExcerpt(article);
    const inReaderLanguage = japanese.test(excerpt) === (language === "ja");
    const ai = Boolean(generated && (!excerpt || !inReaderLanguage || detailScore(generated) + 1 >= detailScore(excerpt)));
    const text = ai ? generated : excerpt;
    if (!text || text.length < 12) continue;
    const subject = ai ? "" : subjectOf(article, text);
    if (!ai && /^(?:ブラウザ（|対象の|ただし、|同タイトル|このほか|なお、|一方で)/u.test(text)) continue;
    if (!ai && /^(?:これ|それ|その)|を伺った。$|に注目です。$/u.test(text) && !detailScore(text)) continue;
    if (!ai && !subject && /^(?:コード|学習済み|モデルは|インストール|これまで|毎週|紹介動画では|Steamでは)/u.test(text)) continue;
    if (article.lane !== TECH) {
      // An exact viewing deadline can be useful when it is missing from
      // the headline. Keep the publisher's wording and the work's name.
      const until = subject && text.match(/\d{1,2}月\d{1,2}日まで無料(?:で)?(?:公開|配信|放送)/u);
      const viewing = until && /YouTube|劇場版|アニメ|映画|番組/iu.test(article.title) &&
        !article.title.includes(until[0].split("まで")[0]) && !uncertain.test(article.title);
      if (!viewing && /無料(?:で)?(?:配信|放送)|全話|一挙放送|あらすじ|先行カット/u.test(article.title) && !impact.test(text)) continue;
      if (!viewing && !ai && !detailScore(text) && !impact.test(article.title) &&
          !/制作|開発|インタビュー|運営|放送局|販売|事業|連携|スタジオ|production|develop|studio|interview/iu.test(text)) continue;
    }
    const score = (article.priority_score || 0) / 2 + detailScore(text) * 10 +
      (japanese.test(text) === (language === "ja") ? 12 : 0) + (ai ? 12 : 0) +
      (impact.test(article.title) ? 14 : 0) + (subject ? 5 : 0) +
      (article.story_type === "Research & Techniques" ? 12 : 0);
    ranked.push({ article, text, score, ai, subject });
  }
  ranked.sort((a, b) => b.score - a.score || Date.parse(b.article.published_at) - Date.parse(a.article.published_at));
  const picks = [];
  function add(test) {
    const match = ranked.find(entry => test(entry.article) && !picks.some(pick =>
      pick.article.id === entry.article.id || pick.text === entry.text ||
      (entry.subject && comparable(pick.subject) === comparable(entry.subject))));
    if (match) picks.push(match);
  }
  add(row => row.lane === TECH);
  add(row => row.lane !== TECH);
  add(row => row.lane === TECH);
  if (picks.length < 3) add(row => !picks.some(pick => row.source_id === pick.article.source_id));
  for (let i = picks.length; i < 3; i++) add(() => true);
  return picks;
}

// The optional comparison is valid only for the two originals shown to
// this reader. Never use evidence from yesterday, a muted source or a cluster.
function comparison(stories, leads) {
  const byId = new Map(stories.map(row => [row.id, row]));
  if (Array.isArray(leads)) for (const lead of leads.slice(0, 6)) {
    const refs = lead?.sources;
    if (!Array.isArray(refs) || refs.length !== 2 || refs[0]?.id === refs[1]?.id || refs[0]?.quote === refs[1]?.quote) continue;
    const articles = refs.map(ref => byId.get(ref?.id));
    if (!refs.every((ref, index) => hasEvidence(articles[index], ref))) continue;
    const text = supportedText(lead, articles);
    if (text) return { text, articles, ai: true };
  }
  return sharedTask(stories);
}

// Repeated editorial angles across the full window, independent of the
// three reading notes. Require different angles and expose the matching
// articles so a reader can inspect the pattern, including headline-only RSS.
const industryTopics = [
  ["Film and TV distribution", "映像の配信・放送", [
    [/月額.{0,30}配信|配信サービス.{0,24}月額|subscription streaming/iu, "subscriptions", "月額配信"],
    [/無料(?:で)?配信.{0,32}(?:期間|まで|限定)|期間限定.{0,10}無料配信|stream free until/iu, "limited free streaming", "期間限定の無料配信"],
    [/地上波初放送|broadcast TV premiere/iu, "broadcast TV premieres", "地上波初放送"],
    [/全国ネット.{0,12}放送|全国放送|nationwide broadcast/iu, "national broadcasts", "全国放送"],
    [/特番.{0,50}(?:放送|配信)|記念番組.{0,30}(?:放送|配信)/u, "special programs", "特別番組"],
    [/YouTube(?:で|にて|上で)?(?:期間限定で?)?無料公開/iu, "free viewing on YouTube", "YouTubeでの無料公開"],
    [/YouTube(?:で|にて|上で)?プレミア公開/iu, "YouTube premieres", "YouTubeプレミア公開"],
  ]],
  ["Studio decisions", "スタジオの動き", [
    [/事業譲渡|買収|株式取得|\bacquisitions?\b|\bacquires?\b/iu, "acquisitions", "買収・事業譲渡"],
    [/子会社化/u, "subsidiaries", "子会社化"],
    [/開発終了|開発中止|開発を中止|cancels? development/iu, "projects ending", "開発の終了・中止"],
    [/解雇|レイオフ|人員削減|layoffs?/iu, "staff cuts", "人員削減"],
    [/スタジオ.{0,6}(?:新設|開設|設立)|new studio/iu, "new studios", "スタジオ設立"],
    [/資金調達|出資を|raises? .{1,20} funding/iu, "funding", "資金調達"],
    [/採用イベント|中途採用|新卒採用|社員募集|hiring event/iu, "hiring", "人材募集"],
  ]],
  ["Reaching new audiences", "作品の展開", [
    [/アニメ化|アニメ制作決定|anime adaptation/iu, "anime adaptations", "アニメ化"],
    [/実写化|実写映画化|live-action adaptation/iu, "live action", "実写化"],
    [/ゲーム化|game adaptation/iu, "game adaptations", "ゲーム化"],
    [/他機種|移植版|に移植|ported to/iu, "ports", "他機種への移植"],
    [/映画化|劇場版.{0,8}制作決定|film adaptation/iu, "films", "映画化"],
  ]],
  ["Game previews", "試遊の動向", [
    [/体験版|playable demo/iu, "demos", "体験版"],
    [/(?:α|β|アルファ|ベータ|プレイ|ネットワーク|テクニカル)テスト|playtest|(?:closed|open) beta/iu, "playtests", "テストプレイ"],
    [/早期アクセス|アーリーアクセス|early access/iu, "early access", "早期アクセス"],
    [/試遊会|試遊出展|試遊ブース/u, "hands-on events", "試遊イベント"],
  ], /終了|終え|終わ|停止|打ち切|締[め切]|中断|完了|取り下げ|延期|\b(?:no|without|closed(?! beta)|closes|closing|end(?:ed|s|ing)?|finish(?:ed|es)?|over|left|leav(?:es|ing)|exits?|out of|unavailable|expired|delayed)\b/iu],
  ["Live game operations", "ゲーム運営の動き", [
    [/サービス(?:を)?(?:終了|停止)|shutting down (?:the )?servers/iu, "shutdowns", "サービス終了・停止"],
    [/サービス(?:を)?再開|メンテナンス(?:が)?終了/u, "resumptions", "運営再開"],
    [/大型(?:無料)?アプデ|大型アップデート|major update/iu, "major updates", "大型更新"],
    [/(?:ゲーム|アプデ|アップデート|イベント|開幕|プレイ).{0,24}新シーズン|(?:新シーズン|シーズン[0-9０-９]+).{0,24}開幕/u, "new seasons", "新シーズン"],
  ]],
  ["Audience size", "作品への反響", [
    [/(?:売上|販売|出荷|累計).{0,12}万本|万本(?:突破|を突破|を販売)|million copies/iu, "unit sales and shipments", "販売・出荷本数"],
    [/同時接続|同接.{0,10}人|concurrent players/iu, "concurrent players", "同時接続者数"],
    [/万(?:ダウンロード|DL)|million downloads/iu, "downloads", "ダウンロード数"],
    [/興行収入|興収.{0,8}億|box office/iu, "box office", "興行収入"],
  ]],
  ["Launch timing", "発売・配信の時期", [
    [/発売(?:日)?(?:を|が)?延期|リリース(?:を|が)?延期|release (?:date )?delayed/iu, "delays", "延期"],
    [/発売日(?:が|を)?(?:発表|決定|判明|公開)|発売日(?:は|が|を)?.{0,20}に決定|release date (?:set|announced)/iu, "release dates", "発売日決定"],
    [/発売(?:を)?開始|本日発売|本日.{0,10}発売|正式リリース|launches today/iu, "launches", "発売・正式配信"],
  ]],
];

const productionTopics = [
  ["Environment art", "背景の作り方", [
    [/地形(?:生成|制作|作成|を作)|terrain (?:generation|generator|creation|tools?)/iu, "terrain", "地形生成"],
    [/岩(?:生成|や崖|を生成)|rock generator|procedural rocks?\b/iu, "rock formations", "岩・崖の造形"],
    [/ボリューム雲|雲(?:素材|を生成|を作|や煙|の(?:表現|描画))|volumetric clouds?/iu, "clouds", "雲の表現"],
    [/樹木|草木|植生|foliage|vegetation|tree generator/iu, "vegetation", "植生"],
    [/大気散乱|空の(?:色|表現)|空が変わる|atmospheric scattering/iu, "sky and atmosphere", "空・大気の表現"],
  ]],
  ["Animating characters", "キャラクターを動かす工程", [
    [/リギング|コントロールリグ|リグ(?:を|の|作成)|\brigging\b/iu, "rigging", "リギング"],
    [/全身ポーズ|ポーズ(?:作成|を作)|ポージング|\bposing\b/iu, "posing", "ポーズ作成"],
    [/モーションキャプチャ|motion capture|\bmocap\b/iu, "motion capture", "モーション収録"],
    [/フェイシャル|表情(?:を|制御)|リップシンク|facial animation|lip.sync/iu, "facial animation", "表情・口の動き"],
  ]],
  ["From images to 3D", "画像から3Dへ", [
    [/(?:画像|写真)から.{0,24}3D(?:モデル|メッシュ)|(?:image|photo).{0,12}to 3D model/iu, "models", "3Dモデル"],
    [/(?:画像|写真)から.{0,24}3D(?:の世界|空間|シーン)|(?:image|photo).{0,12}to 3D scene/iu, "scenes", "3D空間"],
    [/(?:画像|写真)から.{0,32}(?:3Dモーション|3Dポーズ)/u, "poses and motion", "姿勢・動きの復元"],
  ]],
  ["Tool licensing", "制作ツールの利用条件", [
    [/オープンソース|open[ -]source/iu, "open source", "オープンソース"],
    [/商用(?:利用|ライセンス)|\bcommercial use/iu, "commercial use", "商用利用の条件"],
    [/月額|年額|買い切り|サブスク|perpetual licen[cs]e|subscription plan/iu, "pricing models", "料金体系"],
  ], /非商用|個人利用限定|商用.{0,6}(?:制限|対象外)|\bnon[\s\p{Pd}]?commercial\b|personal use only/iu],
  ["Rendering", "画づくりの手法", [
    [/レイ(?:トレ|・トレーシング)|パストレーシング|\b(?:ray|path)[ -]?tracing/iu, "ray and path tracing", "光線追跡"],
    [/シェーダー|シェーディング|shader|shading/iu, "shading", "シェーディング"],
    [/(?<!コピー|シナリオ|ストーリー)ライティング|照明設定|\blighting\b/iu, "lighting", "ライティング"],
    [/テクスチャ|texturing|textures?\b/iu, "textures", "テクスチャ"],
    [/超解像|アップスケーリング|super resolution|upscaling/iu, "upscaling", "超解像"],
    [/間接光|グローバルイルミネーション|global illumination|indirect lighting/iu, "indirect light", "間接光"],
  ]],
];

function coverage(stories, topics, { minimum = 3, nameExamples = false } = {}) {
  let best = null;
  for (const [en, ja, patterns, exclude] of topics) {
    const labels = new Map(), articles = [];
    for (const article of stories) {
      if (exclude?.test(article.title)) continue;
      const hit = patterns.find(([match]) => match.test(article.title));
      if (!hit) continue;
      const name = nameExamples ? nameOf(article) : "";
      if (!labels.has(hit)) labels.set(hit, "");
      if (name && name.length <= 20 && !labels.get(hit)) labels.set(hit, name);
      articles.push(article);
    }
    if (labels.size < 2 || articles.length < minimum || articles.length <= (best?.articles.length || 0)) continue;
    const angles = patterns.filter(hit => labels.has(hit)).slice(0, 3);
    const names = angles.map(angle => labels.get(angle));
    const named = names.every(Boolean) && new Set(names).size === names.length && names.join("").length <= 34;
    const examples = angles.map(([, en, ja], i) => named ? t(`${en} (${names[i]})`, `${ja}（${names[i]}）`) : t(en, ja));
    best = { label: t(en, ja), examples: examples.join(t(", ", "、")) +
      (labels.size > examples.length ? t(" and more", "など") : ""), articles };
  }
  return best;
}

// Offline comparisons require a shared input and a distinct output or
// two different jobs in the same application.
const jobs = [
  [/水面|水中|water rendering/iu, "water rendering", "水面表現"],
  [/NURBS/iu, "NURBS modeling", "NURBSでの曲面作成"],
  [/パストレーシング|path tracing/iu, "path tracing", "パストレーシング"],
  [/モーションキャプチャ|mocap|motion capture/iu, "motion capture", "モーションキャプチャ"],
  [/シミュレーション|シミュレーター|simulation/iu, "simulation", "シミュレーション"],
  [/モデリング|modelling|modeling/iu, "modeling", "モデリング"],
  [/アニメーション|animation/iu, "animation", "アニメーション制作"],
  [/テクスチャ|texture/iu, "texturing", "テクスチャ制作"],
  [/マテリアル|material/iu, "materials", "マテリアル制作"],
  [/ライティング|lighting/iu, "lighting", "ライティング"],
  [/レンダリング|rendering/iu, "rendering", "レンダリング"],
  [/リギング|rigging/iu, "rigging", "リギング"],
  [/\bUV\b|UV展開/iu, "UV mapping", "UV展開"],
];

function sharedTask(stories) {
  const groups = new Map();
  function include(group, name, article, en, ja) {
    if (!groups.has(group)) groups.set(group, new Map());
    const rows = groups.get(group);
    if (!rows.has(en) && ![...rows.values()].some(row => row.name === name)) {
      rows.set(en, { article, name, job: t(en, ja) });
    }
  }
  const footage = Symbol("footage");
  for (const article of stories) {
    if (article.lane !== TECH || promotion.test(article.title) || negated.test(article.title)) continue;
    const name = nameOf(article);
    if (!name || name.length > 24) continue;
    const summary = article.cluster_size > 1 || article.related?.length ? "" : summaryOf(article);
    const capture = summary.split(/(?<=[。！？])(?![』」])\s*|(?<=[.!?])\s+/u)
      .filter(s => !negated.test(s) && /(?:動画|映像)から.{0,40}3D|(?:from|using) (?:a |single[- ])?video/iu.test(s));
    if (capture.length) {
      if (capture.some(s => /動物|四足|quadruped/iu.test(s) && /3Dモーションを復元|骨格として取り出|3D motion/iu.test(s))) {
        include(footage, name, article, "animal motion recovery", "動物の動きの復元");
      } else if (capture.some(s => /3Dメッシュを生成|generates? (?:a )?3D mesh/iu.test(s))) {
        include(footage, name, article, "mesh generation", "メッシュの生成");
      } else if (capture.some(s => /3DGSのシーン|scene reconstruction/iu.test(s)) &&
          /(?:動きのある|動的な|dynamic).{0,30}4DGS/iu.test(summary) && !negated.test(summary)) {
        include(footage, name, article, "dynamic scene reconstruction", "動くシーンの3D化");
      } else if (capture.some(s => /3DGSのシーンを作|3D再構成|scene reconstruction/iu.test(s))) {
        include(footage, name, article, "scene reconstruction", "シーンの3D化");
      }
    }
    const topic = jobs.find(([matcher]) => matcher.test(article.title));
    if (!topic || !/[|｜]/u.test(article.title) || negated.test(summary)) continue;
    for (const tool of article.software_tags || []) {
      if (tool === "AI" || tool === name || !article.title.toLowerCase().includes(tool.toLowerCase())) continue;
      include(tool, name, article, topic[1], topic[2]);
    }
  }
  const match = [...groups].filter(([, examples]) => examples.size >= 2)
    .sort(([left, a], [right, b]) => Number(typeof left === "string") - Number(typeof right === "string") || b.size - a.size)[0];
  if (!match) return null;
  const [key, examples] = match;
  const [a, b] = [...examples.values()];
  const intro = key === footage ? t("From video to 3D", "動画から3Dへ") : t(`Working in ${key}`, `${key}での制作`);
  const text = t(`${intro} — ${a.job} (${a.name}) and ${b.job} (${b.name}).`,
    `${intro}。${a.job}（${a.name}）と${b.job}（${b.name}）。`);
  return { text, articles: [a.article, b.article], ai: false };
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

export function dailyBrief(articles, { period = "day", now = Date.now(), muted = new Set(), tips = [], leads = [] } = {}) {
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
  const theme = comparison(stories, leads);
  const eligibleTitles = stories.filter(row => !promotion.test(row.title) && !negated.test(row.title) && !uncertain.test(row.title));
  const production = theme ? null : coverage(eligibleTitles.filter(row => row.lane === TECH), productionTopics,
    { minimum: 2, nameExamples: true });
  const industry = coverage(eligibleTitles.filter(row => row.lane !== TECH), industryTopics);
  const breakdown = [];
  for (const [lane, label] of LANES) {
    const count = stories.filter(story => story.lane === lane).length;
    if (count) breakdown.push(`${t(label)} ${count}`);
  }
  return { range, total: stories.length, picks, sources, breakdown, theme, production, industry };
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

function themeLine(theme) {
  const line = node("p", "brief-focus");
  if (theme.ai) line.append(node("small", "", t("AI comparison", "AIによる比較")));
  const names = theme.articles.map(nameOf);
  let rest = theme.text;
  const links = theme.articles.map((article, index) => {
    const link = sourceLink(article, names[index]);
    link.title = article.title;
    return link;
  });
  if (names.every(Boolean) && rest.includes(names[0]) && rest.slice(rest.indexOf(names[0]) + names[0].length).includes(names[1])) {
    for (const [i, name] of names.entries()) {
      const at = rest.indexOf(name);
      line.append(rest.slice(0, at), links[i]);
      rest = rest.slice(at + name.length);
    }
    line.append(rest);
  } else {
    line.append(rest);
    for (const [i, link] of links.entries()) {
      link.textContent = `[${i + 1}]`;
      link.setAttribute("aria-label", theme.articles[i].title);
      line.append(" ", link);
    }
  }
  return line;
}

function overviewLines(container, brief) {
  if (brief.breakdown.length > 1) container.append(node("p", "brief-mix", brief.breakdown.join("  ·  ")));
  if (brief.theme) container.append(themeLine(brief.theme));
  for (const { label, examples, articles } of [brief.production, brief.industry].filter(Boolean)) {
    const group = node("details", "brief-coverage");
    const summary = node("summary", "");
    summary.append(node("strong", "", label + t(` (${storyCount(articles.length)})`, `（記事${articles.length}件）`)), " ", examples);
    group.append(summary);
    for (const article of articles) group.append(sourceLink(article, article.title));
    container.append(group);
  }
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
    const brief = dailyBrief(payload.articles, { period, now, muted, tips: payload.reading_tips, leads: payload.brief_leads });
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.period === period));
    const published = Date.parse(payload.generated_at);
    const delayed = now - published > 90 * 60_000;
    const age = !Number.isFinite(published) ? t("Last update unknown", "更新日時不明") :
      `${delayed ? t("Delayed feed", "更新遅延") : t("Feed", "更新")} · ${stamp(published)} JST`;
    overview.replaceChildren(node("span", "", brief.range), node("strong", "", storyCount(brief.total)));
    overviewLines(overview, brief);
    sections.replaceChildren();
    if (!brief.picks.length) {
      sections.append(node("p", "brief-empty", brief.total
        ? t("The feed has no extra detail for these stories yet.", "この期間は要点をまとめられる本文がまだありません。")
        : t("No stories in this period. Try another day or check your enabled sources.", "この期間の記事はありません。別の日や配信元もお試しください。")));
    }
    for (const pick of brief.picks) sections.append(note(pick));
    if (brief.sources.length) {
      const originals = node("details", "brief-originals");
      originals.open = !brief.picks.length;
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
    const brief = dailyBrief(payload.articles, { muted, tips: payload.reading_tips, leads: payload.brief_leads });
    overviewLines(preview, brief);
    for (const pick of brief.picks.slice(0, 2)) preview.append(note(pick, true));
    if (!brief.picks.length && !brief.theme && !brief.production && !brief.industry) preview.append(node("p", "brief-empty", storyCount(brief.total)));
  }
  wide?.addEventListener("change", refresh);
  refresh();
  return { dialog, refresh };
}
