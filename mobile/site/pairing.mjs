import { t } from "./language.mjs?v=20261227-v40";
import { claim, offer, offerPending, cancelOffer, exchange, readSession, SyncError } from "./pin-sync.mjs?v=20261227-v40";

const SESSION = "cg-signal-mobile:pin-sync-v1";

function problem(reason) {
  switch (reason) {
    case "code": return t("Use a new code from your other device. Codes work once for 10 minutes.",
      "コードが無効です。もう片方で新しいコードを発行してください。10分以内に1回だけ使えます。");
    case "invalid": return t("Could not verify the data. Back up your local pins before pairing again.",
      "データを確認できません。手元のピンをバックアップしてからペアリングし直してください。");
    case "full": return t("Combining these lists would exceed 1,500 pins. Both copies are unchanged.",
      "まとめると1,500件を超えるため、同期を保留しました。両方のピンはそのままです。");
    case "large": return t("Encrypted pins exceed 2 MiB. Back up your pins and reduce the list.",
      "暗号化したピンが2 MiBを超えました。バックアップしてから件数を減らしてください。");
    case "expired": return t("The synced copy expired. Disconnect and pair again to start a new copy.",
      "同期データの保存期限が切れました。同期を解除してペアリングし直してください。");
    case "local": return t("Check browser storage. Sync is paused to protect your pins.",
      "ピン保護のため同期を一時停止しました。ブラウザの保存設定と空き容量を確認してください。");
    default: return t("Could not sync. Local pins are available. Try again when connected.",
      "同期できませんでした。端末内のピンは使えます。接続を確認して再試行してください。");
  }
}

export function installPairing({ readPins, savePins }) {
  const root = document.querySelector("#pin-sync");
  const el = name => root.querySelector("#sync-" + name);
  if (!crypto.subtle) return;
  let linked = false, busy = false, queued = false, reason = "", message = "";
  let invite = "", checking = "", expires = 0, timer, lastSuccess = 0, generation = 0;

  function state() {
    try { return localStorage.getItem(SESSION); }
    catch { throw new SyncError("local"); }
  }

  function paint() {
    try { linked = state() !== null; } catch { reason = "local"; }
    el("state").textContent = reason ? t("Needs attention", "要確認") :
      invite ? t("Waiting for code", "入力待ち") :
      linked ? t("Auto-sync on", "自動同期オン") : t("This browser only");
    el("how").hidden = linked;
    el("create").hidden = Boolean(invite);
    el("enter").hidden = linked;
    if (linked) el("form").hidden = true;
    el("enter").setAttribute("aria-expanded", String(!el("form").hidden));
    el("retry").hidden = !linked;
    el("leave").hidden = !linked;
    el("invite").hidden = !invite;
    el("code").textContent = invite;
    for (const button of root.querySelectorAll("button")) button.disabled = busy && button !== el("leave");
    el("message").textContent = reason ? problem(reason) :
      message === "copied" ? t("Code copied.", "コードをコピーしました。") :
      message === "copy" ? t("Select and copy the code above.", "上のコードを選択してコピーしてください。") :
      message === "used" ? t("Code used. Checking for changes.", "コードが使用されました。ピンを確認しています。") :
      message === "timeout" ? t("Code expired. Create a new one.", "期限切れです。コードを再発行してください。") :
      message === "left" ? t("Disconnected. Pins are still saved here.", "同期を解除しました。ピンはこの端末に残っています。") :
      message === "left-code" ? t("Disconnected locally. The code may still work for up to 10 minutes after issue.",
        "この端末の同期を解除しました。発行したコードは発行後10分まで有効な場合があります。") :
      linked && lastSuccess ? t("Last sync ", "最終同期 ") + new Date(lastSuccess).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  }

  function clearInvite() {
    invite = "";
    clearTimeout(timer);
  }

  async function watch(code) {
    if (!invite || invite !== code || checking === code) return;
    clearTimeout(timer);
    let result;
    if (Date.now() >= expires) result = "timeout";
    else if (!document.hidden && navigator.onLine) {
      checking = code;
      try { if (!await offerPending(code)) result = "used"; } catch { /* recheck within the lifetime */ }
      finally { if (checking === code) checking = ""; }
    }
    if (invite !== code) return;
    if (!result) {
      timer = setTimeout(() => watch(code), 5_000);
      return;
    }
    clearInvite();
    message = result;
    paint();
    if (result === "used") changed();
  }

  // Local opt-out never depends on a lock or a reply from the relay.
  function disconnect() {
    try { localStorage.removeItem(SESSION); }
    catch { reason = "local"; paint(); return; }
    stopped();
  }

  function stopped() {
    const oldCode = invite;
    generation++;
    clearInvite();
    clearTimeout(debounce);
    queued = false;
    lastSuccess = 0;
    reason = "";
    message = oldCode ? "left-code" : "left";
    paint();
    if (oldCode) void cancelOffer(oldCode).then(() => {
      if (!linked && message === "left-code") { message = "left"; paint(); }
    }).catch(() => { /* the code will expire independently */ });
  }

  async function sync(mode, intent, intendedKey) {
    let original = state();
    // A different tab can advance the revision while we wait for its lock.
    // A disconnect or a different group must invalidate the queued action.
    const session = readSession(original);
    if (intent !== generation || session?.key !== intendedKey) return;
    const current = () => intent === generation && state() === original;
    function fetcher(url, options) {
      if (!current()) throw new SyncError("local");
      return fetch(url, options);
    }
    if (mode === "cancel") {
      try { await cancelOffer(invite); }
      catch (error) { if (error.message !== "code") throw error; }
      clearInvite();
      return;
    }
    if (!session && mode === "refresh") return;
    if (session && mode === "join") throw new SyncError("local");
    function read() {
      if (!current()) throw new SyncError("local");
      const file = readPins(Boolean(session));
      if (!file) throw new SyncError("local");
      return file;
    }
    read();
    const joinKey = mode === "join" ? await claim(el("input").value, fetcher) : undefined;
    const next = await exchange({ session, joinKey, read, fetcher,
      checkpoint(value) {
        if (!current()) throw new SyncError("local");
        const saved = JSON.stringify(value);
        try { localStorage.setItem(SESSION, saved); } catch { throw new SyncError("local"); }
        original = saved;
      },
      commit(next, file) {
        const data = JSON.stringify(next);
        if (!current() || !savePins(file, SESSION, data)) throw new SyncError("local");
        original = data;
      } });
    if (!current()) return;
    lastSuccess = Date.now();
    if (mode === "join") el("input").value = "";
    if (mode === "create") {
      const code = await offer(next.key, fetcher);
      if (!current()) {
        void cancelOffer(code).catch(() => {});
        return;
      }
      invite = code;
      expires = Date.now() + 600_000;
      timer = setTimeout(() => watch(code), 5_000);
    }
  }

  async function run(mode = "refresh") {
    if (busy) { queued = true; return; }
    const intent = generation;
    busy = true;
    message = "";
    paint();
    try {
      const intendedKey = readSession(state())?.key;
      const work = () => sync(mode, intent, intendedKey);
      if (navigator.locks) await navigator.locks.request(SESSION, work);
      else await work();
      if (intent === generation) reason = "";
    } catch (error) {
      if (intent === generation) {
        reason = error instanceof SyncError ? error.message : "network";
      }
    } finally {
      busy = false;
      paint();
      if (intent === generation && mode === "join" && linked && !reason) {
        root.querySelector("summary").focus({ preventScroll: true });
        root.scrollIntoView({ block: "center" });
      }
      if (queued) {
        queued = false;
        changed();
      }
    }
  }

  let debounce;
  function changed() {
    if (!linked && !busy) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => run(), 250);
  }

  el("create").addEventListener("click", () => run("create"));
  el("cancel").addEventListener("click", () => run("cancel"));
  el("copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(invite); message = "copied"; }
    catch { message = "copy"; }
    paint();
  });
  el("enter").addEventListener("click", () => {
    el("form").hidden = !el("form").hidden;
    if (!el("form").hidden) el("input").focus();
    paint();
  });
  el("form").addEventListener("submit", event => {
    event.preventDefault();
    if (el("input").value.trim()) run("join");
  });
  el("retry").addEventListener("click", () => run());
  el("leave").addEventListener("click", () => {
    if (confirm(t("Stop syncing in this browser? Its pins will stay here. Other devices will keep syncing.",
      "このブラウザの同期を解除しますか？ ピンは手元に残り、ほかの端末の同期は続きます。"))) disconnect();
  });

  window.addEventListener("storage", event => {
    if (event.key !== SESSION && event.key !== null) return;
    if (event.newValue == null) { stopped(); return; }
    reason = "";
    message = "";
    paint();
  });
  function resume() {
    if (document.hidden || !navigator.onLine) return;
    if (invite) void watch(invite);
    changed();
  }
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  window.addEventListener("pageshow", resume);
  window.addEventListener("focus", resume);
  setInterval(() => {
    if (linked && !busy && !document.hidden && navigator.onLine) void run();
  }, 60_000);
  root.hidden = false;
  paint();
  resume();
  return { changed, paint };
}
