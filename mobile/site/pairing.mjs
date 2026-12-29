import { t } from "./language.mjs?v=20261230-v44";
import { exchange, readSession, SyncError } from "./pin-sync.mjs?v=20261230-v44";
import {
  approve, cancelOffer, checkDeviceStorage, deviceChannel, deviceFromSeed, devices, forgetDevice, generateSeed,
  loadDevice, makeOffer, requestPair, revoke, saveDevice, withdrawRequest,
} from "./devices.mjs?v=20261230-v44";

const SESSION = "cg-signal-mobile:pin-sync-v1";
// Commit this public ID with the session. It is neither a key nor a token.
// Keep it until the matching IndexedDB key has actually been removed.
const DEVICE = "cg-signal-mobile:pin-device-v2";
const DISCONNECTING = "erase-pairing-key/";
const marker = raw => raw?.startsWith(DISCONNECTING);
const detached = profile => marker(profile.raw) || (profile.raw === null && profile.device);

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
    case "revoked": return t("This browser no longer has access. Your local pins are safe. Disconnect to pair again.",
      "この端末のアクセスは停止されました。ピンは手元に残ります。同期を解除すると再登録できます。");
    case "conflict": return t("The group changed. Check your devices and try again.",
      "同期状況が変わりました。端末を確認して、再度お試しください。");
    case "capacity": return t("No pairing slots available. A group can have up to eight devices.",
      "登録できる空きがありません。1グループにつき最大8台までです。");
    case "local": return t("Check browser storage. Sync is paused to protect your pins.",
      "ピン保護のため同期を一時停止しました。ブラウザの保存設定と空き容量を確認してください。");
    default: return t("Could not sync. Local pins are available. Try again when connected.",
      "同期できませんでした。端末内のピンは使えます。接続を確認して再試行してください。");
  }
}

const identity = session => session?.version === 2 ? session.group + "/" + session.device : session?.key;
const owner = session => session?.version === 2 && session.device === session.group;
const shortId = id => id.slice(0, 8);

export function installPairing({ readPins, savePins }) {
  const root = document.querySelector("#pin-sync");
  const el = name => root.querySelector("#sync-" + name);
  if (!crypto.subtle) return;
  let linked = false, busy = false, queued = false, erasing = false, reason = "", message = "";
  let displayed, optOut, tabOnly = false, pollAgain = false;
  let offer, pending, roster = [], rosterLabel = "", timer, debounce, lastSuccess = 0, generation = 0;

  function state() {
    try { return localStorage.getItem(SESSION); }
    catch { throw new SyncError("local"); }
  }

  function profile() {
    const raw = state();
    let device;
    try { device = localStorage.getItem(DEVICE); }
    catch { throw new SyncError("local"); }
    if (marker(raw)) device = raw.slice(DISCONNECTING.length) || device;
    else if (raw) {
      try {
        const data = JSON.parse(raw);
        if (data.version === 2 && typeof data.device === "string" && /^[\w-]{43}$/u.test(data.device)) device = data.device;
        else if (data.version === undefined && typeof data.key === "string") device = null;
      } catch { /* the independent device ID survives a damaged session */ }
    }
    return { raw, device };
  }

  function sameProfile(target, now) {
    if (target.device || now.device) return target.device === now.device;
    if (now.raw === null) return false;
    if (marker(now.raw) || target.raw === now.raw) return true;
    try { return identity(readSession(target.raw)) === identity(readSession(now.raw)); }
    catch { return false; }
  }

  function paintDevices(session) {
    const visible = owner(session) && roster.length > 1 && roster[0]?.id === session.device;
    el("management").hidden = !visible;
    const label = visible ? document.documentElement.lang + roster.map(d => d.id + d.joined).join() : "";
    if (rosterLabel === label) return;
    rosterLabel = label;
    const list = el("devices");
    list.replaceChildren();
    if (!visible) return;
    for (const peer of roster.slice(1)) {
      const item = document.createElement("li");
      const date = new Date(peer.joined).toLocaleDateString(document.documentElement.lang);
      item.textContent = shortId(peer.id) + " · " + date;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = t("Remove", "端末を削除");
      button.setAttribute("aria-label", button.textContent + " " + shortId(peer.id));
      button.addEventListener("click", () => {
        const name = shortId(peer.id);
        if (confirm(t(`Stop future sync for ${name}? Its downloaded pins will remain. Any open code will close.`,
          `${name} の今後の同期を停止しますか？ その端末に保存済みのピンは残り、発行中のコードは無効になります。`))) {
          void run("remove", peer.id);
        }
      });
      item.append(button);
      list.append(item);
    }
  }

  function paint() {
    let session, cleanup = !!optOut;
    try {
      displayed = profile();
      if (optOut && !sameProfile(optOut, displayed)) optOut = undefined;
      cleanup = !!optOut || !!detached(displayed);
      linked = displayed.raw !== null && !cleanup;
      if (linked) session = readSession(displayed.raw);
    } catch (error) { reason = error.message; }
    const match = pending?.match || offer?.waiting?.match;
    el("state").textContent = cleanup ? t("Sync off", "同期オフ") : reason ? t("Needs attention", "要確認") :
      match ? t("Check numbers", "番号を確認") : offer ? t("Waiting for code", "入力待ち") :
      linked ? t("Auto-sync on", "自動同期オン") : t("This browser only");
    el("how").hidden = el("private").hidden = cleanup || linked || !!pending;
    el("clean").hidden = !cleanup || erasing;
    el("legacy").hidden = !session?.key;
    el("id").hidden = session?.version !== 2;
    el("id").textContent = session?.version === 2 ?
      (owner(session) ? t("Main device ", "メイン端末 ") : t("This device ", "この端末 ")) + shortId(session.device) : "";
    el("create").hidden = cleanup || !!offer || !!pending || (linked && !owner(session));
    el("enter").hidden = cleanup || linked || !!pending;
    if (cleanup || linked || pending) el("form").hidden = true;
    el("enter").setAttribute("aria-expanded", String(!el("form").hidden));
    el("retry").hidden = el("leave").hidden = !linked;
    el("invite").hidden = !offer && !pending;
    el("guide").hidden = el("code").hidden = el("copy").hidden = !offer || !!match;
    el("code").textContent = match ? "" : offer?.code ?? "";
    el("cancel").hidden = !offer;
    el("stop").hidden = !pending;
    el("confirm").hidden = !match;
    el("check").textContent = match || "";
    el("compare").textContent = pending ?
      t("Keep this tab open. Approve on your main device only if both numbers match.",
        "この画面を開いたまま、番号が一致した場合だけメイン端末で承認してください。") :
      t("Approve only if your other device shows this number. Otherwise cancel the code.",
        "もう一方の端末に同じ番号が出ている場合だけ承認してください。違う場合はコードを無効にしてください。");
    el("approve").hidden = !offer?.waiting?.applicant;
    paintDevices(session);
    for (const button of root.querySelectorAll("button")) {
      button.disabled = busy && button !== el("leave") && button !== el("stop") && button !== el("clean");
    }
    el("message").textContent = cleanup ? (erasing ? t("Removing device key…", "端末の鍵を削除中…") :
      tabOnly ? t("Sync stopped in this tab. Allow browser storage and retry before reloading. Other tabs may still sync.",
        "このタブの同期を停止しました。ほかのタブは同期する場合があります。再読み込みの前に保存を許可して再試行してください。") :
      t("Sync is off. Retry to finish removing this browser’s device key.", "同期は停止しました。再試行してこのブラウザの鍵を削除してください。")) :
      reason && message === "removed" ? t("Device removed. ", "端末を削除しました。") + problem(reason) :
      reason ? problem(reason) :
      message === "copied" && !match ? t("Code copied to your clipboard. Keep it private.", "クリップボードにコピーしました。ほかの人には共有しないでください。") :
      message === "copy" && !match ? t("Select and copy the code above.", "上のコードを選択してコピーしてください。") :
      message === "approved" ? t("Device approved.", "端末を承認しました。") :
      message === "removed" ? t("Device removed. The encryption key changed.", "端末を削除し、暗号鍵を更新しました。") :
      message === "closed" ? t("Pairing closed. Create a new code to try again.", "ペアリングを終了しました。再度行うにはコードを発行してください。") :
      message === "left" ? t("Disconnected. Pins are still saved here.", "同期を解除しました。ピンはこの端末に残っています。") :
      linked && lastSuccess ? t("Last sync ", "最終同期 ") + new Date(lastSuccess).toLocaleTimeString(document.documentElement.lang, { hour: "2-digit", minute: "2-digit" }) : "";
  }

  function clearPairing() {
    clearTimeout(timer);
    offer = pending = undefined;
    el("input").value = "";
  }

  function schedule() {
    clearTimeout(timer);
    if (!offer && !pending) return;
    timer = setTimeout(() => {
      if (Date.now() >= (offer ?? pending).expires) {
        clearPairing();
        message = "closed";
        paint();
      } else if (!busy && !document.hidden && navigator.onLine) void run("poll");
      else schedule();
    }, 5_000);
  }

  function stopped() {
    generation++;
    const old = offer, request = pending;
    clearPairing();
    clearTimeout(debounce);
    roster = [];
    queued = pollAgain = false;
    lastSuccess = 0;
    reason = "";
    message = "left";
    paint();
    // Local opt-out never waits for the network. Unapproved requests expire.
    if (old) void cancelOffer(old.device, old).catch(() => {});
    if (request) void withdrawRequest(request.device, request.group).catch(() => {});
  }

  function paused() {
    return optOut || reason === "revoked" || reason === "expired";
  }

  async function finishDisconnect(target) {
    if (erasing || !target) return;
    // Stop this tab first. A retry applies only to the device whose removal
    // was requested, even if another tab has already finished and re-paired.
    erasing = true;
    optOut = target;
    tabOnly = false;
    stopped();
    try {
      const current = profile();
      if (!sameProfile(target, current)) return;
      if (!detached(current)) {
        try { localStorage.setItem(SESSION, DISCONNECTING + (target.device || "")); }
        catch {
          // Quota can block writes but allow removal. The separate device
          // ID keeps cleanup visible across reloads in that case.
          try { localStorage.removeItem(SESSION); }
          catch { tabOnly = true; }
        }
      }
      if (target.device) await forgetDevice(target.device);
      const after = profile();
      if (!sameProfile(target, after)) return;
      if (after.raw !== null) localStorage.removeItem(SESSION);
      if (target.device && state() === null && localStorage.getItem(DEVICE) === target.device) {
        localStorage.removeItem(DEVICE);
      }
    } catch {
      try { tabOnly = !detached(profile()); } catch { tabOnly = true; }
    } finally {
      erasing = false;
      paint();
    }
  }

  async function sync(mode, intent, intended, target) {
    let original = state();
    // A different tab may advance the revision while this tab waits for
    // its lock. A disconnect or a different identity cancels queued work.
    const session = readSession(original);
    if (intent !== generation || identity(session) !== intended) return;
    const current = () => intent === generation && state() === original;
    function fetcher(url, options) {
      if (!current()) throw new SyncError("local");
      return fetch(url, options);
    }
    function read() {
      if (!current()) throw new SyncError("local");
      const file = readPins(original !== null);
      if (!file) throw new SyncError("local");
      return file;
    }
    if (mode === "join") {
      if (session || pending) return;
      read();
      await checkDeviceStorage();
      const seed = await generateSeed();
      const device = await deviceFromSeed(seed);
      const result = await requestPair(device, el("input").value, fetcher);
      if (!current()) {
        void withdrawRequest(device, result.group).catch(() => {});
        return;
      }
      pending = { ...result, seed, device, expires: Date.now() + result.remaining };
      el("input").value = "";
      return;
    }
    if (mode === "cancel" && offer) {
      try { await cancelOffer(offer.device, offer, fetcher); }
      catch (error) { if (error.message !== "code") throw error; }
      if (current()) clearPairing();
      return;
    }
    if (mode === "poll" && offer) {
      const result = await devices(offer.device, offer, fetcher);
      if (!current()) return;
      roster = result.list;
      if (!result.waiting) { clearPairing(); message = "closed"; }
      else offer.waiting = result.waiting;
      return;
    }
    if (mode === "poll" && !pending) return;
    if (!session && !pending && mode !== "create") return;
    if (pending && (session || mode !== "poll")) return;
    if (["approve", "remove", "create"].includes(mode) && session && !owner(session)) return;

    let device, channel, provisional, onVerified, rosterError;
    try {
      if (session?.version === 2) {
        device = await loadDevice(session.device);
        channel = deviceChannel(device, session.group, fetcher);
      } else if (pending) {
        device = pending.device;
        channel = deviceChannel(device, pending.group, fetcher);
        // An unapproved browser holds its seed only in this tab. Persist it
        // after a successful read, before any local pins can be uploaded.
        onVerified = async () => {
          if (!current()) throw new SyncError("local");
          await saveDevice(pending.seed);
          provisional = device.id;
        };
      } else if (!session) {
        read();
        device = await saveDevice(await generateSeed());
        provisional = device.id;
        channel = deviceChannel(device, device.id, fetcher, true);
      }

      if (mode === "approve" || mode === "remove") {
        if (mode === "approve") {
          if (!offer || target !== offer.waiting?.applicant || Date.now() >= offer.expires) throw new SyncError("code");
          await approve(device, offer, target, fetcher);
        } else await revoke(device, target, fetcher);
        if (!current()) return;
        clearPairing();
        roster = [];
        message = mode === "approve" ? "approved" : "removed";
      }

      const joining = Boolean(pending);
      function persist(next, file) {
        const data = JSON.stringify(next);
        if (!current() || !savePins(file, SESSION, data, DEVICE, next.device)) throw new SyncError("local");
        original = data;
        provisional = undefined;
      }
      await exchange({ session, channel, read, fetcher, onVerified,
        checkpoint(value) {
          if (!current()) throw new SyncError("local");
          if (pending) {
            // Persist the verified device and a local-only baseline before
            // sending the first merged write. A lost reply can now resume
            // even if the user closes this tab or undoes a pin offline.
            persist(value, read());
            clearPairing();
            paint();
            return;
          }
          const saved = JSON.stringify(value);
          try { localStorage.setItem(SESSION, saved); } catch { throw new SyncError("local"); }
          original = saved;
        },
        commit: persist });
      if (!current()) return;
      lastSuccess = Date.now();
      if (joining) {
        clearPairing();
        root.querySelector("summary").focus({ preventScroll: true });
        root.scrollIntoView({ block: "center" });
      }
      if (mode === "create") {
        const created = await makeOffer(device, fetcher);
        if (!current()) {
          void cancelOffer(device, created).catch(() => {});
          return;
        }
        offer = { ...created, device, expires: Date.now() + 600_000 };
      }
    } finally {
      if (provisional) await forgetDevice(provisional);
      // A local merge error (including overflow) must not hide the removal
      // controls for a lost device. The roster requires no local pin data.
      if (device && owner(session) && current() && root.open && !offer) {
        try {
          const result = await devices(device, null, fetcher);
          if (current()) roster = result.list;
        } catch (error) { rosterError = error; }
      }
    }
    if (rosterError) throw rosterError;
  }

  async function run(mode = "refresh", target) {
    if (optOut) return;
    if (busy) {
      if (mode === "poll") pollAgain = true;
      else queued = true;
      return;
    }
    const intent = generation;
    clearTimeout(timer);
    busy = true;
    if (mode !== "poll") message = "";
    paint();
    try {
      const selected = profile();
      if (detached(selected)) return;
      const intended = identity(readSession(selected.raw));
      const work = () => sync(mode, intent, intended, target);
      if (navigator.locks) await navigator.locks.request(SESSION, work);
      else await work();
      if (intent === generation) reason = "";
    } catch (error) {
      if (intent === generation) {
        reason = error instanceof SyncError ? error.message : "network";
        if (mode === "poll" && pending && reason === "waiting") reason = "";
        if (pending && ["revoked", "expired"].includes(reason)) {
          clearPairing();
          reason = "";
          message = "closed";
        }
      }
    } finally {
      busy = false;
      paint();
      schedule();
      if (queued) { queued = false; changed(); }
      if (pollAgain) {
        pollAgain = false;
        if (offer || pending) void run("poll");
      }
    }
  }

  function changed() {
    if (paused() || (!linked && !busy)) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => run(), 250);
  }

  el("create").addEventListener("click", () => run("create"));
  el("cancel").addEventListener("click", () => run("cancel"));
  el("approve").addEventListener("click", () => run("approve", offer?.waiting?.applicant));
  el("stop").addEventListener("click", () => {
    if (!pending) return;
    stopped();
    message = "closed";
    paint();
  });
  el("copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(offer.code); message = "copied"; }
    catch { message = "copy"; }
    paint();
  });
  el("enter").addEventListener("click", () => {
    el("form").hidden = !el("form").hidden;
    if (!el("form").hidden) el("input").focus();
    else el("input").value = "";
    paint();
  });
  el("form").addEventListener("submit", event => {
    event.preventDefault();
    if (el("input").value.trim()) void run("join");
  });
  el("retry").addEventListener("click", () => run());
  el("clean").addEventListener("click", () => {
    if (!el("clean").hidden) void finishDisconnect(optOut || displayed);
  });
  el("leave").addEventListener("click", () => {
    const target = displayed;
    let main;
    try { main = owner(readSession(state())); } catch { /* allow local disconnect */ }
    const question = main ?
      t("Disconnect the main device? You will lose device management. Your pins stay here. Other devices keep syncing until disconnected.",
        "メイン端末の同期を解除すると、端末の管理ができなくなります。ピンは手元に残り、ほかの端末の同期は続きます。解除しますか？") :
      t("Stop syncing in this browser? Its pins will stay here. Other devices will keep syncing.",
        "このブラウザの同期を解除しますか？ ピンは手元に残り、ほかの端末の同期は続きます。");
    if (confirm(question)) void finishDisconnect(target);
  });

  window.addEventListener("storage", event => {
    if (event.key === DEVICE) { paint(); return; }
    if (event.key !== SESSION && event.key !== null) return;
    if (event.newValue == null || marker(event.newValue)) { stopped(); return; }
    if (pending) stopped();
    reason = message = "";
    paint();
  });
  function resume() {
    if (document.hidden || !navigator.onLine) return;
    if (offer || pending) void run("poll");
    else changed();
  }
  root.addEventListener("toggle", () => { if (root.open) resume(); });
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  window.addEventListener("pageshow", resume);
  window.addEventListener("focus", resume);
  setInterval(() => {
    if (linked && !busy && !paused() && !document.hidden && navigator.onLine) void run();
  }, 60_000);
  root.hidden = false;
  paint();
  resume();
  return { changed, paint };
}
