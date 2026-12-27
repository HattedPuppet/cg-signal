// UI strings only. Source names, publisher text, URLs, IDs and filter values
// keep their original spelling in both languages.
const labels = new Map(Object.entries({
  "CG Signal Mobile": "CG Signal｜CG・ゲーム制作ニュース",
  "CG Signal — Your creative-tech feed": "CG Signal｜CG・ゲーム制作ニュース",
  "CG Signal Mobile home": "CG Signal ホーム", "Skip to stories": "記事へ移動",
  "Mobile": "モバイル", "Search articles": "記事を検索", "Search or #unreal…": "検索・#unreal…",
  "Clear search": "検索をクリア", "Install": "インストール", "Information type": "記事の種類",
  "All": "すべて", "Tech": "技術", "& development": "・開発", "Tech & Development": "技術・開発",
  "Industry": "業界", "Business": "ビジネス", "Article filters": "記事の絞り込み",
  "Filters": "絞り込み", "All types": "すべての種類", "Publication window": "掲載期間",
  "All types · All categories · All sources": "全種類・全カテゴリ・全配信元",
  "Older stories stay available on desktop": "以前の記事はデスクトップ版の履歴から",
  "Filter by publication window": "掲載期間で絞り込む", "Last 24 hours": "過去24時間",
  "This month": "今月", "Last 3 months": "過去3か月", "All available": "全期間",
  "Categories": "カテゴリ", "Tap the selected category to reset": "もう一度押すと解除",
  "Software and context categories": "ソフトウェアと分野", "Sources": "配信元",
  "Manage sources": "配信元を管理", "Article sources": "記事の配信元", "All sources": "全配信元",
  "Latest signal": "新着記事", "What is worth a look": "最新のトピック", "Gathering the latest signal…": "新着記事を取得中…",
  "Download the latest published feed; this does not force publishers to update": "公開済みの最新フィードを取得します。配信元への更新依頼は行いません。",
  "Check for updates": "更新を確認", "Use compact cards": "コンパクト表示に切り替え",
  "Use comfortable cards": "ゆったり表示に切り替え", "Compact": "コンパクト", "Comfort": "ゆったり",
  "Pin backups": "ピン留めのバックアップ", "Back up pins": "バックアップ", "Restore pins": "復元",
  "Manage pins without links": "リンクのないピンを管理", "Article ID": "記事ID",
  "Older backups can contain IDs without titles or URLs. Back up your pins before removing an ID.": "以前のバックアップにはタイトルやURLのないIDが含まれることがあります。解除する前にバックアップを保存してください。",
  "Unpin this ID": "このIDのピンを外す", "Choose an ID": "IDを選択",
  "Restore adds missing pins without replacing yours. Unpaired pins stay in this browser.": "復元時は未登録のピンだけを追加します。ペアリング前の保存先はこのブラウザのみです。",
  "Sync devices": "端末間で同期", "This browser only": "このブラウザのみ",
  "Create code": "コードを発行", "Enter code": "コードを入力", "Sync now": "今すぐ同期",
  "Disconnect this browser": "この端末の同期を解除", "Code from your other device": "もう一方の端末のコード",
  "Retry key removal": "鍵の削除を再試行",
  "Request approval": "承認をリクエスト", "Copy code": "コードをコピー", "Cancel code": "コードを無効にする",
  "Numbers match, approve": "番号の一致を確認して承認", "Cancel request": "リクエストを取り消す", "Paired devices": "同期中の端末",
  "Create a code on your main device. Enter it on your other device and compare the numbers. Approval combines your pins and keeps changes in sync.": "メイン端末でコードを発行し、もう一方で入力します。両方の番号を見比べて承認すると、ピンをまとめて自動で同期します。",
  "Creating a code stores an encrypted copy of your pins on Cloudflare. Only pair devices you control.": "コードを発行すると、暗号化したピンをCloudflareに保存します。自分の端末だけをペアリングしてください。",
  "Earlier sync is active. For device controls, sync once, disconnect each trusted browser and pair again. Local pins stay here.": "旧方式で同期中です。端末を管理するには、最後に同期してから手元の各端末で同期を解除し、再度ペアリングしてください。ピンは端末に残ります。",
  "Pins stay in this browser. To sync, back up your pins here and restore them on the dedicated site.": "ピンはこのブラウザに残ります。端末間で同期するには、ここでバックアップを取り、専用サイトで復元してください。",
  "Open CG Signal for sync": "同期用のCG Signalを開く", "Forget old sync key": "旧同期キーを削除",
  "On your other device, choose Pinned → Sync devices → Enter code. The code works once for 10 minutes.": "もう片方で「ピン留め」→「端末間で同期」→「コードを入力」を選びます。10分以内に1回だけ使えます。",
  "Technical articles": "技術記事", "All tech": "すべて", "Tutorials": "解説", "Updates": "更新情報", "Research": "研究",
  "Show latest stories": "新着記事を見る", "Show more stories": "さらに表示",
  "No matching signal": "該当する記事はありません", "Try a broader search or clear your filters.": "検索語を変えるか、絞り込みを解除してください。",
  "Clear filters": "絞り込みを解除", "Reading tools": "閲覧ツール", "Reader views": "表示の切り替え",
  "Latest": "新着", "Pinned": "ピン留め", "Jump to first article": "最初の記事へ戻る",
  "Top": "先頭", "Mobile edition privacy": "プライバシー",
  "Your pins": "ピンの保存と同期",
  "Updates keep pins in this browser. To sync with another browser or make a backup, open Pinned. The private catalog has separate bookmarks.": "通常の更新でピンは消えません。「ピン留め」で端末間の同期やバックアップを設定できます。非公開版の保存記事とは別に管理されます。",
  "Open private cloud catalog": "非公開のクラウド版を開く", "Export pinned links": "リンクをテキストで保存",
  "Export pinned article IDs": "記事IDを保存", "Close source manager": "配信元の管理を閉じる", "In this browser": "このブラウザのみ",
  "Choose which published sources appear on this device. These preferences stay in your browser and are never sent to GitHub or your desktop.": "表示する配信元を選択してください。設定はこのブラウザにのみ保存され、GitHubやデスクトップ版には送信されません。",
  "Enabled mobile sources": "表示する配信元", "Enable all": "すべて有効にする", "Done": "完了",
  "Pinned signal": "ピン留め", "Keep these close": "保存した記事", "All pins": "すべてのピン",
  "Industry news": "業界ニュース", "Business news": "ビジネスニュース", "Tutorials & breakdowns": "チュートリアル・制作解説",
  "Tools & updates": "ツール・更新情報", "Research & techniques": "研究・技法", "Saved link": "保存済みリンク",
  "Single source": "配信元 1件", "Read original": "元記事を読む", "Related coverage": "関連記事",
  "Pin": "ピン留め", "Unpin": "ピンを外す", "Date unavailable": "日付不明", "just now": "たった今",
  "Latest is unavailable": "新着記事を取得できません", "Your saved links are available in Pinned.": "保存したリンクは「ピン留め」で確認できます。",
  "Open pins": "ピン留めを開く", "All mobile sources are disabled": "すべての配信元が無効です",
  "Enable at least one source to rebuild this phone’s feed.": "配信元を1つ以上有効にしてください。", "Enable all sources": "すべての配信元を有効にする",
  "Some pins may be unavailable or from hidden sources.": "非表示の配信元や、リンクを取得できない記事が含まれています。",
  "Tap the star on a story to keep it here.": "記事の☆を押すと、ここに保存されます。", "No pins to show": "表示できるピンはありません", "Browse latest": "新着記事を見る",
  "Offline · local pins only": "オフライン・ピン留めのみ表示", "Catalog ready · no articles yet": "記事はまだありません",
  "at an unknown time": "日時不明", "Catalog updated": "カタログ更新", "Last catalog update": "前回の更新",
  "Stored copy · checking for updates": "保存済み・更新を確認中", "Offline copy": "オフライン版", "Feed published": "フィード更新",
  "Feed unavailable. You can still open and back up local pins.": "フィードを取得できません。ピンの閲覧とバックアップは可能です。",
  "Live refresh unavailable · showing cached stories": "更新できないため、保存済みの記事を表示しています。",
  "Feed refresh is delayed.": "フィードの更新が遅れています。",
  "Some previews are unavailable; current articles are still shown.": "一部の画像を取得できませんが、最新の記事を表示しています。",
  "Saved articles are temporarily unavailable. You can still read the snapshot.": "保存記事を取得できません。配信済みの記事は閲覧できます。",
  "This browser has room for 1,500 pins. Unpin a story to make space. Your existing pins are unchanged.": "上限の1,500件に達しました。既存のピンを外すと追加できます。",
  "Could not read stored pins. Changes are paused to protect them. Check browser permissions and reload.": "ピンを読み込めないため、変更を停止しました。ブラウザの設定を確認して再読み込みしてください。",
  "This browser could not save your pins. Back up pins before reloading, then check available storage.": "ピンを保存できません。再読み込みの前にバックアップし、空き容量をご確認ください。",
  "Could not store the backup. Check free space or browser permissions and try again.": "復元できません。空き容量とブラウザの権限をご確認ください。",
  "Choose a valid CG Signal pin backup. Your pins are unchanged.": "正しいピンのバックアップを選択してください。既存のピンは変更されていません。",
  "These pins would exceed the 1,500 limit. Your pins are unchanged.": "復元すると1,500件を超えるため、ピンは変更されていません。",
  "This file is too large to be a pin backup.": "ファイルが大きすぎます。",
  "Saved links only": "保存済みのリンクのみ", "Disable": "無効にする", "Enable": "有効にする",
  "The mobile signal is unavailable": "フィードを利用できません", "Reconnect to the internet and try again.": "ネットワーク接続を確認してから再度お試しください。",
  "Private catalog": "非公開カタログ", "Sign-in required": "ログインが必要です", "Checking sign-in…": "ログインを確認中…",
  "Sign in again to open your private catalog": "もう一度ログインして非公開カタログを開く", "Saved to Pins.": "ピン留めしました。",
  "Removed from Pins.": "ピンを外しました。", "Could not update the saved article. Try again.": "保存記事を更新できません。再度お試しください。",
  "Live refresh unavailable · showing articles already loaded in this tab": "更新できないため、このタブで読み込み済みの記事を表示しています。",
  "CG Signal — Private Catalog": "CG Signal｜非公開カタログ", "Private": "非公開", "For this session": "このセッションのみ",
  "CG Signal private catalog home": "CG Signal 非公開カタログのホーム",
  "Saved articles sync between your signed-in devices. The feed is not stored for offline use.": "ログインした端末間で保存記事を同期します。フィードのオフライン閲覧には対応していません。",
  "Private preview · Coverage is limited to sources already in this catalog.": "非公開プレビュー・カタログに登録済みの配信元のみ表示します。",
  "Private preview · A reviewed public feed snapshot, not live collection.": "非公開プレビュー・確認済みの公開フィードを表示しています。",
  "Choose how much of the catalog to show": "表示する期間を選択", "Private Cloudflare catalog": "非公開のCloudflare版",
  "Choose which catalog sources to display in this tab. This does not change collection or remove any articles.": "このタブで表示する配信元を選んでください。配信元の収集設定や記事は変更されません。",
  "Export saves": "保存した記事を書き出す", "Restore saves": "保存した記事を復元", "Sign out": "ログアウト",
  "Export saved": "保存した記事を書き出す", "Restore saved": "保存した記事を復元",
  "Text view": "テキスト版", "Desktop dashboard": "デスクトップ版", "Morning briefing JSON": "朝の要約（JSON）",
  "Dashboard navigation": "ダッシュボードのナビゲーション", "Your creative-tech feed": "CG・ゲーム制作ニュース",
  "Views": "表示", "Learning library": "保存した記事", "History": "履歴", "Manage": "管理", "Reset": "リセット",
  "Restore every source and clear source filters": "すべての配信元と絞り込みをリセット", "Filter by source": "配信元で絞り込む",
  "Click to isolate · Ctrl-click to combine": "クリックで選択・Ctrl＋クリックで複数選択", "Private by design": "保存先はこのPC",
  "Your saved stories stay on this computer. The separate cloud catalog requires sign-in.": "保存した記事はこのPCで管理されます。クラウド版にはログインが必要です。",
  "Toggle theme": "テーマを切り替える", "Switch atmosphere": "テーマを切り替える",
  "Hide navigation panel": "ナビゲーションを閉じる", "Show navigation panel": "ナビゲーションを開く",
  "Return to Latest Signal": "新着記事に戻る", "Home": "ホーム", "Search articles or try #unreal…": "キーワード・#unreal などで検索…",
  "Combine words and tags": "キーワードとタグを組み合わせて検索", "Use a minus to exclude anything.": "除外する語の先頭に - を付けます。",
  'Also: #software:"Substance Painter" · #source:"80 Level" · #is:new': '検索例　#software:"Substance Painter" · #source:"80 Level" · #is:new',
  "Switch layout": "レイアウトを切り替える", "View": "表示", "Check all feeds for new articles now": "すべての配信元の更新を確認",
  "Bypass the 15-minute cache and check every source": "15分間のキャッシュを使わずに全配信元を確認", "Check feeds": "更新を確認",
  "Story filters": "記事の絞り込み", "Filter Latest Signal by information type": "新着記事を種類で絞り込む",
  "All current": "全期間", "— stories": "記事 —件", "Newest first": "新着順", "Filter Latest Signal by software or context": "ソフトウェアや分野で絞り込む",
  "All categories": "全カテゴリ", "Production subcategories": "制作技術の詳細", "Refine Production techniques by subcategory": "制作技術を分野で絞り込む",
  "All techniques": "すべての技法", "Loading saved stories and source preferences…": "保存記事と設定を読み込み中…",
  "No signal here yet": "記事はまだありません", "Try another category, clear your source filters, or refresh the feeds.": "カテゴリや配信元を変えるか、フィードを更新してください。",
  "Built for quiet research. Articles always open on the original publisher’s website.": "記事は配信元のウェブサイトで開きます。",
  "move ·": "移動・", "open ·": "開く・", "save": "保存", "Local feed controls": "このPCの設定",
  "Manage RSS sources": "RSS配信元の管理", "Add an RSS or Atom feed, verify it before saving, or temporarily disable noisy sources.": "RSSやAtomのURLを確認して追加したり、配信元を一時的に無効にできます。",
  "Add a source": "配信元の追加", "Nothing is saved until you choose Add source.": "「配信元を追加」を押すまで保存されません。",
  "RSS or Atom URL": "RSSまたはAtomのURL", "Required": "必須", "Name": "名前", "Optional": "任意", "Example Studio": "スタジオ名の例",
  "Website": "ウェブサイト", "Test URL": "URLを確認", "Add source": "配信元を追加", "Configured sources": "登録済みの配信元",
  "Disabled sources remain in your article history and can be restored at any time.": "無効にした配信元も履歴に残り、いつでも再開できます。",
  "Production techniques": "制作技術", "Industry context": "業界動向", "Business context": "ビジネス動向",
  "Modeling & sculpting": "モデリング・造形", "Materials & texturing": "マテリアル・テクスチャ",
  "Animation, rigging & mocap": "アニメーション・リグ・モーションキャプチャ", "Lighting & rendering": "ライティング・レンダリング",
  "VFX, simulation & procedural": "VFX・シミュレーション・プロシージャル", "Technical art & optimization": "テクニカルアート・最適化",
  "Pipeline, tools & automation": "パイプライン・ツール・自動化", "Game design & development": "ゲームデザイン・開発",
  "Breakdowns & production stories": "制作事例・舞台裏", "Research & emerging tech": "研究・新技術", "Releases & product updates": "リリース・更新情報",
  "Assets & inspiration": "素材・アイデア", "Other production": "その他の制作技術",
  "Tutorial or breakdown": "チュートリアル・制作解説", "Workflow or pipeline": "ワークフロー・パイプライン",
  "Rendering or shaders": "レンダリング・シェーダー", "Performance": "パフォーマンス", "Procedural technique": "プロシージャル技法",
  "Product update": "製品アップデート", "First-party or research source": "公式・研究機関", "Multiple sources": "複数の配信元",
  "This snapshot is older than 90 minutes. A refresh will only show a newer snapshot if one has been published.": "前回の更新から90分以上経過しています。公開済みの新しい記事があれば更新時に表示されます。",
  "This snapshot is older than 90 minutes. Checking does not run the RSS collector.": "前回の更新から90分以上経過しています。更新確認ではRSSの収集は行われません。",
  "Could not confirm the change. Try the same action again or check the current snapshot.": "変更を確認できません。再試行するか、現在の配信内容を確認してください。",
  "Stayed here because a bookmark change was not confirmed. Check your saved stories before leaving.": "保存を確認できなかったため、このページを表示しています。移動前に保存記事を確認してください。",
  "Save story": "この記事を保存", "Remove from saved": "保存を解除", "Bookmark not available for this story": "この記事は保存できません",
  "Source actions": "配信元の設定", "Restore this source": "この配信元を再表示", "Mute this source": "この配信元を非表示",
  "Muted — click to restore": "非表示・クリックで再表示", "Included": "表示中", "Filtered out": "絞り込み対象外",
  "Publication date unavailable": "掲載日不明", "Searching your local history…": "履歴を検索中…", "Searching the snapshot…": "配信済みの記事を検索中…",
  "Loading…": "読み込み中…", "Full history": "すべての履歴", "Snapshot history": "配信済みの記事",
  "Your learning library is empty": "保存した記事はありません", "Save a story to keep it available here.": "記事の☆を押すと、ここに保存されます。",
  "No articles match": "該当する記事はありません", "Try a broader search or restore your source filters.": "検索語や配信元の絞り込みを変更してください。",
  "Show unavailable sources": "取得できない配信元を表示", "The signal is temporarily quiet": "記事を取得できません",
  "Check your connection, then refresh the dashboard.": "接続を確認し、ページを更新してください。",
  "Built in": "標準", "Custom": "カスタム", "Loading configured sources…": "登録済みの配信元を読み込み中…",
  "Test": "確認", "Testing…": "確認中…", "Contacting the feed…": "配信元に接続中…", "Enabling…": "有効化中…", "Disabling…": "無効化中…",
  "Saving this source locally…": "このPCに保存中…", "Adding…": "追加中…", "Sign in to CG Signal": "CG Signalにログイン", "Sign in again": "再ログイン",
  "Latest is unavailable. The Learning Library uses a separate bookmark service.": "新着記事を取得できません。保存した記事は別のサービスで管理されています。",
  "Could not load a newer snapshot. Showing what was already loaded in this tab.": "更新できないため、読み込み済みの記事を表示しています。",
  "Saved to your Learning Library.": "記事を保存しました。", "Removed from your Learning Library.": "記事の保存を解除しました。",
  "Saving story…": "記事を保存中…", "Removing saved story…": "保存を解除中…",
  "Saved-item limit reached. Remove a saved story and try again.": "保存上限に達しました。保存済みの記事を外して再度お試しください。",
  "Status": "状態", "Publisher": "配信元", "Published source health": "配信元の状態", "RSS source status": "RSS配信元の状態",
  "Morning briefing": "朝の要約", "Check snapshot": "更新を確認", "Text catalog": "テキスト版", "Private desktop reader": "非公開デスクトップ版",
  "Private catalog tools": "非公開カタログの設定", "Available in snapshot": "取得済み", "Unavailable at collection": "取得不可",
  "Private desktop preview": "非公開デスクトップ版プレビュー",
  "Private desktop preview · Reviewed snapshot, not live RSS.": "非公開デスクトップ版プレビュー・確認済みの配信内容を表示しています。",
  "Saved stories sync with the phone reader.": "保存した記事はスマートフォン版と同期します。",
  "Reviewed snapshot, not live RSS. Saved stories sync with the phone reader.": "確認済みの配信内容を表示しています。保存した記事はスマートフォン版と同期します。",
  "Check for a newer snapshot": "更新を確認", "Check the current published snapshot": "最新の配信内容を確認",
  "Status from the loaded snapshot. Add, test, or disable collection sources in the original local desktop app.": "配信時点の状態です。配信元の追加やテスト、無効化はPCのローカル版で行えます。",
  "You can mute sources in this dashboard for the current tab without changing collection.": "このタブで配信元を非表示にしても、収集設定は変わりません。",
  "Searches this snapshot and older saved articles, not your local archive.": "配信済みの記事と過去に保存した記事が検索対象です。",
  "Search the full cloud catalog": "クラウド版の全記事を検索",
}));

const key = "cg-signal-ui:language";
const supported = code => code === "ja" || code === "en";

export function preferredLanguage(query, stored, browser) {
  if (supported(query)) return query;
  if (supported(stored)) return stored;
  return /^ja(?:-|$)/i.test(browser) ? "ja" : "en";
}

function initialLanguage() {
  if (typeof document === "undefined") return "en";
  const query = new URL(location.href).searchParams.get("lang");
  let stored;
  try {
    stored = localStorage.getItem(key);
    if (supported(query)) localStorage.setItem(key, query);
  } catch { /* The switch still works for the current tab. */ }
  return preferredLanguage(query, stored, navigator.language);
}

export let language = initialLanguage();
export function t(english, japanese = labels.get(english)) {
  return language === "ja" ? japanese ?? english : english;
}

export function storyCount(n) {
  return t(`${n} ${n === 1 ? "story" : "stories"}`, `${n}件`);
}

export function expandedWindowNotice(label) {
  return t(`No articles in the selected publication period. Showing ${label.toLowerCase()} instead.`,
    `指定した期間に記事がないため、表示範囲を「${t(label)}」に広げました。`);
}

const times = Object.fromEntries(["en", "ja"].map(code => [code, new Intl.RelativeTimeFormat(code, { numeric: "auto" })]));
export function relativeTime(value) {
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  if (!Number.isFinite(seconds)) return t("Date unavailable");
  for (const [size, unit] of [[31536000, "year"], [2592000, "month"], [604800, "week"],
    [86400, "day"], [3600, "hour"], [60, "minute"]]) {
    if (Math.abs(seconds) >= size) return times[language].format(Math.round(seconds / size), unit);
  }
  return t("just now");
}

// Capture only the bundled shell, before rendering any article or user data.
// Changes are in place so an open tab never loses an unsaved pin or position.
export function installLanguage(onChange) {
  const button = document.querySelector("[data-language-toggle]");
  if (!button) return;
  const bindings = [];
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const original = node.nodeValue, label = original.trim();
    if (labels.has(label)) bindings.push(() => { node.nodeValue = original.replace(label, t(label)); });
  }
  for (const element of document.querySelectorAll("[aria-label], [placeholder], [title]")) {
    for (const attr of ["aria-label", "placeholder", "title"]) {
      const label = element.getAttribute(attr);
      if (labels.has(label)) bindings.push(() => element.setAttribute(attr, t(label)));
    }
  }
  function apply() {
    document.documentElement.lang = language;
    for (const update of bindings) update();
    button.lang = language === "ja" ? "en" : "ja";
    button.textContent = t("日本語", "English");
    button.title = t("日本語で表示", "Switch to English");
  }
  button.addEventListener("click", () => {
    language = language === "ja" ? "en" : "ja";
    try { localStorage.setItem(key, language); } catch { /* Optional preference. */ }
    const url = new URL(location.href);
    url.searchParams.set("lang", language);
    history.replaceState(history.state, "", url);
    apply();
    onChange();
  });
  apply();
}
