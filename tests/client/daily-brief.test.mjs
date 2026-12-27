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

test("show the whole lane mix and at most three details, without a count-only lead", () => {
  const rows = [story("a", { priority_score: 99, software_tags: ["Blender", "Blender"] }),
    story("b", { priority_score: 98 }), story("c", { source_id: "second", priority_score: 55 }),
    story("d", { source_id: "third", priority_score: 9 })];
  for (const lane of ["Industry", "Business"]) {
    for (let i = 0; i < 4; i++) rows.push(story(lane + i, { lane, priority_score: i }));
  }
  const brief = dailyBrief(rows.map(row => ({ ...row, summary: `New production features in ${row.id}.` })), { now });
  assert.equal(brief.total, 12);
  assert.deepEqual(brief.picks.map(row => row.article.id), ["a", "Industry3", "b"]);
  assert.equal(brief.theme, null);
  assert.deepEqual(brief.breakdown, ["Tech 4", "Industry 4", "Business 4"]);
});

test("an industry pattern has multiple distinct angles and links only the eligible stories", () => {
  const rows = ["地上波初放送", "期間限定の無料配信", "月額440円の配信サービス", "最新ゲームのアプデを配信", "放送20周年"].map(
    (title, i) => story(String(i), { source_id: String(i), title, lane: "Industry" }));
  const read = (options = {}) => dailyBrief(rows, { now, ...options }).industry;
  assert.equal(read().examples, "subscriptions, limited free streaming, broadcast TV premieres");
  assert.deepEqual(read().articles, rows.slice(0, 3));
  assert.equal(read({ muted: new Set(["1"]) }), null);
  assert.equal(dailyBrief(rows.map(row => ({ ...row, title: rows[0].title })), { now }).industry, null);
});

test("viewers can find the different ways to watch without counting cancellations or game releases", () => {
  const rows = ["アニメ『北の海』がYouTubeで無料公開中", "劇場版『夜の森』YouTubeでプレミア公開スタート",
    "「青空」の制作を追う特番「青空の舞台裏」が来月配信", "『新作ゲーム』を無料公開",
    "特別映像のYouTubeプレミア公開を中止", "YouTubeで予告を公開"].map(
    (title, i) => story(String(i), { title, source_id: String(i), lane: "Industry", summary: "" }));
  rows[2].summary = "撮影の舞台裏や当時の制作現場で使われていた技術を紹介";
  const report = dailyBrief(rows, { now });
  assert.deepEqual(report.industry.articles, rows.slice(0, 3));
  assert.match(report.industry.examples, /YouTube/);
  assert.equal(report.picks[0].subject, "青空の舞台裏");
  assert.equal(dailyBrief(rows, { now, muted: new Set(["1"]) }).industry, null);
});

test("a dated screening and a tool release retain their subjects without repeating a headline", () => {
  const film = story("movie", { lane: "Industry", title: "劇場版『青空の旅』がYouTubeでプレミア公開",
    summary: "テレビ版と異なる結末を1月9日まで無料公開。" });
  const app = story("tool", { title: "MeshMaker 2.0 が公開！最新のモデリングツール",
    summary: "生成時間は約10秒から数分までで、用途に応じて使い分けることができます。" });
  assert.deepEqual(dailyBrief([film, app], { now }).picks.map(p => p.subject), ["MeshMaker", "青空の旅"]);
  for (const changes of [{ title: film.title + "、1月9日まで" }, { title: film.title + "を中止" },
    { summary: "テレビ版と異なる結末を無料公開。" }, { title: "『青空の旅』のゲーム体験版が登場" }]) {
    assert.equal(dailyBrief([{ ...film, ...changes }], { now }).picks.length, 0);
  }
});

test("an intact technical bullet can explain what a reader will learn, without splitting spaces or clipped conditions", () => {
  const detail = "光の減衰や影、大気散乱などを数式に頼らない「見え方」として体系化";
  const lines = ["ハリウッドの監修者が解説した書籍『光と質感の教科書』を国内で今月下旬に発売", detail,
    "執筆者は、受賞歴のあるハリウッドの現役スーパーバイザー"];
  const book = story("book", { title: "新刊『光と質感の教科書』発売", summary: lines.join("\n") });
  const report = dailyBrief([book], { now, period: "today" });
  assert.equal(report.picks.length, 1);
  assert.equal(report.picks[0].subject, "光と質感の教科書");
  assert.equal(report.picks[0].text, detail);
  assert.equal(briefExcerpt({ ...book, summary: lines.join(" ") }), "");
  assert.equal(briefExcerpt({ ...book, summary: "x".repeat(899 - detail.length) + "\n" + detail }), "");
  assert.equal(briefExcerpt({ ...book, related: [{ source_id: "publisher" }] }), "");
});

test("a commercial permission is never quoted without the following condition", () => {
  for (const [claim, condition] of [
    ["生成した素材は商用利用が可能", "有料版に限る"], ["自由に商用利用が可能", "（契約者のみ）"],
    ["The plug-in supports commercial use", "if you buy a Pro license."],
    ["The plug-in supports commercial use", "for paid subscribers only."],
  ]) {
    for (const join of [" ", "\n", claim.startsWith("The") ? ". " : "。"]) {
      const row = story("terms", { title: "New tool", summary: claim + join + condition });
      const result = briefExcerpt(row);
      assert.ok(!result || (result.includes(claim) && result.includes(condition)), result);
    }
  }
});

test("bullets cannot turn qualified features into standalone claims even if the conditions are unfamiliar", () => {
  for (const [claim, terms] of [
    ["The plug-in supports free redistribution", "for Pro subscribers."],
    ["The tool supports 4K export", "A paid subscription is required."],
    ["動画素材の書き出しが可能", "別途有償プランへの加入が必要"],
    ["The tool supports a new export format", "as part of the Studio Plus bundle."],
  ]) {
    for (const title of ["Software update", "映像制作の講座"]) {
      const result = briefExcerpt(story("tool", { title, summary: claim + "\n" + terms }));
      assert.ok(!result || result === claim + " " + terms, result);
    }
  }
});

test("a complete first point and its tip survive when only the next list item was clipped", () => {
  const first = "水面のレンダリングには単体のGPUだけで対応可能";
  const row = story("water", { summary: first + "\n" + "🎬".repeat(899 - first.length) });
  assert.equal([...row.summary].length, 900);
  assert.equal(briefExcerpt(row), first);
  const tip = { id: row.id, quote: "単体のGPUだけで対応可能", en: "The water can be rendered on a single GPU." };
  assert.equal(dailyBrief([row], { now, tips: [tip] }).picks[0].text, tip.en);
});

test("two different production angles can surface a reading path without AI or usable excerpts", () => {
  const cloud = story("cloud", { title: "Cloud Box | ボリューム雲を作る", summary: "" });
  const trees = story("trees", { title: "樹木生成ツール「Grove」公開", source_id: "extra", summary: "" });
  const row = story("more", { title: "More volumetric clouds in real time", summary: "" });
  const read = (rows, options = {}) => dailyBrief(rows, { now, ...options });
  const result = read([cloud, trees, row]);
  assert.equal(result.theme, null);
  assert.equal(result.picks.length, 0);
  assert.equal(result.production.label, "Environment art");
  assert.equal(result.production.examples, "clouds (Cloud Box), vegetation (Grove)");
  assert.deepEqual(result.production.articles, [cloud, trees, row]);
  assert.equal(read([cloud, trees, row], { muted: new Set(["extra"]) }).production, null);
  for (const edits of [{ published_at: "2024-12-20T10:00:00Z" }, { lane: "Industry" },
    { url: cloud.url }, { ai_grouped_into: cloud.id }, { catalog_saved_only: true },
    { title: "樹木生成は未対応" }, { title: "セール開催、樹木を作るツールが50%オフ" }]) {
    assert.equal(read([cloud, row, { ...trees, ...edits }]).production, null);
  }
});

test("adoption conditions and game previews separate industries, skip denials, and keep at most two groups", () => {
  const rows = [
    story("a", { title: "Engine Lite | 無料オープンソースのゲームエンジン" }),
    story("b", { title: "ペイントツール「Paint Kit」が商用利用可能に" }),
    story("c", { title: "商用利用を禁止したツールが話題" }),
    ...["体験版を配信", "春にベータテストを実施", "Early access next month", "体験版の公開は撤回",
      "早期アクセスを中止", "体験版を発表したという噂を否定"].map((title, i) => story("i" + i, { title, lane: "Industry" })),
  ];
  const result = dailyBrief(rows, { now });
  assert.equal(result.production.examples, "open source (Engine Lite), commercial use (Paint Kit)");
  assert.deepEqual(result.production.articles, rows.slice(0, 2));
  assert.equal(result.industry.examples, "demos, playtests, early access");
  assert.deepEqual(result.industry.articles, rows.slice(3, 6));
  const supplied = { en: "Compare a game engine and a paint tool for the next production.",
    sources: [{ id: "a", quote: "More text for a." }, { id: "b", quote: "More text for b." }] };
  const ai = dailyBrief(rows, { now, leads: [supplied] });
  assert.equal(ai.theme?.ai, true);
  assert.equal(ai.production, null);
  assert.deepEqual(ai.industry, result.industry);
});

test("closed or denied previews and non-commercial licenses cannot imply availability", () => {
  const industry = titles => dailyBrief(titles.map((title, i) => story(String(i), { title, lane: "Industry" })), { now }).industry;
  for (const excluded of ["体験版は公開しないと開発者が回答", "ベータテストの開催予定なし", "No early access planned",
    "体験版のダウンロードは終了", "テストプレイ終了", "ベータテスト終了", "早期アクセスを終え正式版に移行",
    "Demo leaves early access", "Playtest registration closed", "No plans for a playable demo", "試遊会の開催はありません"]) {
    assert.equal(industry(["体験版の配信を発表", "秋にベータテスト", excluded]), null, excluded);
  }
  const a = story("a", { title: "Pine | open source tool" });
  for (const title of ["Grove | for non-commercial use only", "Grove | noncommercial use only",
    "「Grove」は非商用利用限定", "「Grove」は商用利用不可", "「Grove」商用利用は認めない"]) {
    assert.equal(dailyBrief([a, story("b", { title })], { now }).production, null, title);
  }
  assert.equal(industry(["サービス終了へ", "メンテナンス終了", "大型アプデ配信"]).articles.length, 3);
  for (const stop of ["開発中止", "新作の開発を中止"]) {
    assert.equal(industry([stop, "新スタジオ設立", "制作会社を買収"]).articles.length, 3);
  }
  assert.equal(industry(["New playable demo", "Closed beta starts tomorrow", "Early access announced"]).articles.length, 3);
});

test("when a business excerpt gives background, keep the decision and its qualifier in view", () => {
  const title = "開発会社、画像技術を持つ「Karst」を子会社化へ。制作体制を強化";
  const row = story("business", { lane: "Business", title, summary: "携帯ゲーム機にも同社のソフトウェアが採用されていた" });
  const pick = dailyBrief([row], { now }).picks[0];
  assert.equal(pick.subject, title.split("。")[0]);
  assert.equal(pick.text, row.summary);
});

test("an offline comparison names two different jobs, without treating a publisher or a tag as a tool", () => {
  const a = story("a", { title: "Ocean Kit 1.2 | Water rendering in Blender" });
  const b = story("b", { title: "Shape Kit | NURBS for Blender", source_id: "second" });
  const read = (rows, options = {}) => dailyBrief(rows, { now, ...options }).theme;
  assert.deepEqual(read([a, b]).articles, [a, b]);
  assert.equal(read([a, b]).text, "Working in Blender — water rendering (Ocean Kit) and NURBS modeling (Shape Kit).");
  assert.equal(read([a, b], { muted: new Set([b.source_id]) }), null);
  assert.equal(read([a, { ...b, title: "Blender rendering" }]), null);
  assert.equal(read([a, { ...b, title: "PublisherがUE向けプラグイン「UV」を公開。Blenderでアニメーション制作" }]), null);
  assert.equal(read([a, { ...b, title: "Shape Kit | Water rendering in Blender" }]), null);
  assert.equal(read([a, { ...b, published_at: "2024-12-20T19:00:00Z" }]), null);
});

test("offline topics must not present an explicitly denied capability as a feature", () => {
  const a = story("a", { title: "「Mocap Pro」をアップデート", summary: "動物の動画から3Dモーションを復元します。" });
  const b = story("b", { title: "「Mesh Kit」新版", summary: "カメラ映像から3Dメッシュを生成できます。" });
  assert.deepEqual(dailyBrief([a, b], { now }).theme.articles, [a, b]);
  for (const summary of ["このツールは動物の動画から3Dモーションを復元できません。",
    "It cannot reconstruct animal 3D motion from video.", "3D motion from video is not supported for quadrupeds."]) {
    assert.equal(dailyBrief([{ ...a, summary }, b], { now }).theme, null);
  }
});

test("a comparison needs both original passages in the current view and is never borrowed from a group", () => {
  const a = story("a", { summary: "Capture a single performance from one camera." });
  const b = story("b", { source_id: "second", summary: "Reconstruct a scene by shooting a sequence." });
  const sources = [{ id: "a", quote: "one camera" }, { id: "b", quote: "shooting a sequence" }];
  const lead = { sources, en: "One camera can capture a performance or reconstruct a scene from a sequence." };
  const read = (row = b, options = {}) => dailyBrief([a, row], { now, leads: [lead], ...options }).theme;
  assert.deepEqual(read(), { text: lead.en, articles: [a, b], ai: true });
  for (const changes of [{ summary: "Removed" }, { cluster_size: 2 }, { related: [a] }, { ai_grouped_into: a.id },
    { published_at: "2024-12-20T19:00:00Z" }, { url: a.url }, { catalog_saved_only: true }]) {
    assert.equal(read({ ...b, ...changes }), null);
  }
  assert.equal(read(b, { muted: new Set(["second"]) }), null);
  for (const broken of [{ sources: [null, null] }, { en: "<a>click me</a>" }, { sources: [sources[0], sources[0]] }]) {
    assert.equal(read(b, { leads: [{ ...lead, ...broken }] }), null);
  }
});

test("choose intact measured results over generic AI copy, reject hype and detached clauses", () => {
  const result = "紹介動画では、約500万粒の砂をGeForce RTX 4090で計算しています。";
  const a = story("a", { title: "無料の粒子シミュレーター「Demo」公開",
    summary: "実験用のアプリを公開しました。公式紹介動画 " + result });
  const tip = { id: "a", en: "An application was released for experimentation.", quote: "実験用のアプリを公開しました" };
  const b = story("b", { title: "Particle simulator Demo",
    summary: "An application was released for experimentation. The demo uses an RTX 4090 with 8 GB of memory." });
  assert.equal(briefExcerpt(a), result);
  assert.equal(dailyBrief([b], { now, tips: [{ ...tip, id: "b", quote: "for experimentation" }] }).picks[0].ai, false);
  const industry = story("archive", { lane: "Industry", title: "『昔の作品』の配信サービス",
    summary: "古い作品を後に残すため。売上はすべて過去の作品のデジタル化に充てられる予定" });
  const pick = dailyBrief([industry], { now }).picks[0];
  assert.equal(pick.text, "売上はすべて過去の作品のデジタル化に充てられる予定");
  assert.equal(pick.subject, "昔の作品 streaming");
  for (const summary of ["なんと映画本編の制作陣が再集結。", "ますます盛り上がりを見せる。", "告知の詳細はこちらから…", "映像を保存するため。", "尺は23秒。"]) {
    assert.equal(dailyBrief([story("a", { summary })], { now }).picks.length, 0);
  }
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
  assert.equal(briefExcerpt(story("a", { summary: "🎬".repeat(200) })), "");
  assert.equal(briefExcerpt(story("a", { summary: "This sequence ".repeat(16) + "cannot be distributed." })), "");
  assert.equal(briefExcerpt(story("a", { summary: "本日ソフトが公開されました。WindowsとLinuxに対応しています。" })),
    "WindowsとLinuxに対応しています。");
});

test("the collector's 900-code-point boundary never drops the end of a condition", () => {
  for (const [first, tail] of [
    ["動作環境はWindowsとLinuxです。", "試作ツールはすべての環境で商用利用が可能"],
    ["Windows and Linux are supported.", "Commercial use is allowed without a license"],
  ]) {
    const summary = first + " " + "🎬".repeat(897 - [...first + tail].length) + "。 " + tail;
    assert.equal([...summary].length, 900);
    const article = story("cap", { summary });
    const tip = { id: article.id, en: "This app allows commercial use.", quote: tail };
    assert.equal(briefExcerpt(article), first);
    assert.equal(dailyBrief([article], { now, tips: [tip] }).picks[0].ai, false);
    assert.equal(briefExcerpt({ ...article, summary: tail }), tail);
  }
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
