import { mergePins, pinBackup, PIN_LIMIT } from "./pins.mjs?v=20261230-v44";

const SERVICE = "https://cg-signal-pin-sync.hattedpuppet.workers.dev/";
const LIMIT = 2 * 1024 * 1024;
const utf8 = new TextEncoder();
export const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
export const random = length => crypto.getRandomValues(new Uint8Array(length));
const uuid = /^[a-f0-9-]{36}$/u;

export class SyncError extends Error {}

// v1 snapshot compatibility and the one-time invitation use separate HKDF domains.
export async function keys(material, kind) {
  const secret = await crypto.subtle.importKey("raw", material, "HKDF", false, ["deriveBits", "deriveKey"]);
  const params = purpose => ({ name: "HKDF", hash: "SHA-256", salt: utf8.encode("cg-signal-pins/v1"),
    info: utf8.encode(kind + "/" + purpose) });
  const bits = await crypto.subtle.deriveBits(params("access"), secret, 256);
  const key = await crypto.subtle.deriveKey(params("data"), secret, { name: "AES-GCM", length: 256 },
    false, ["encrypt", "decrypt"]);
  return { token: base64url(new Uint8Array(bits)), key };
}

export async function seal(key, bytes, context = "") {
  const iv = random(12);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8.encode(context) }, key, bytes));
  const wire = new Uint8Array(12 + data.length);
  wire.set(iv);
  wire.set(data, 12);
  if (wire.byteLength > LIMIT) throw new SyncError("large");
  return wire;
}

export async function open(key, { wire }, context = "") {
  if (wire.length < 29 || wire.length > LIMIT) throw new SyncError("invalid");
  try {
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: wire.slice(0, 12), additionalData: utf8.encode(context) }, key, wire.slice(12));
    return new Uint8Array(bytes);
  } catch { throw new SyncError("invalid"); }
}

export async function send(fetcher, route, token, { body, version, extra } = {}) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SyncError("network"));
    }, 12_000);
  });
  async function transfer() {
    const headers = { ...extra, Authorization: "Bearer " + token };
    if (version) headers["X-Pin-Version"] = version;
    if (body) headers["Content-Type"] = "application/octet-stream";
    const response = await fetcher(SERVICE + route, {
      method: "POST", mode: "cors", credentials: "omit", cache: "no-store", redirect: "error",
      referrerPolicy: "no-referrer", signal: controller.signal, headers, body,
    });
    if (response.status === 202) throw new SyncError("waiting");
    if (response.status === 403) throw new SyncError("revoked");
    if (response.status === 404) throw new SyncError(route.endsWith("/read") ? "expired" : "code");
    if (response.status === 507) throw new SyncError("capacity");
    if (response.status === 409) throw new SyncError("conflict");
    if (response.status !== 200 && response.status !== 204) throw new SyncError("network");
    if (Number(response.headers.get("Content-Length")) > LIMIT) throw new SyncError("invalid");
    // Fetch can resolve when only headers have arrived. Keep the same
    // deadline through the body read to release the tab's lock on stalls.
    const wire = new Uint8Array(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, wire };
  }
  try { return await Promise.race([transfer(), deadline]); }
  finally { clearTimeout(timer); }
}

export function rawKey(encoded) {
  if (typeof encoded !== "string" || !/^[\w-]{43}$/u.test(encoded)) throw new SyncError("invalid");
  return Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt(0));
}

function checked(file) {
  if (file?.kind !== "cg-signal-pins") throw new SyncError("invalid");
  try { return mergePins(file, new Set(), new Map(), []); }
  catch { throw new SyncError("invalid"); }
}

export function decodeSnapshot(bytes) {
  try {
    const file = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    checked(file);
    return file;
  } catch { throw new SyncError("invalid"); }
}

// Apply only this device's changes since the last successful sync. On a
// first pairing the baseline is empty, so both collections are preserved.
export function reconcile(base, local, remote, pending = []) {
  const current = checked(local);
  const { pinned, links } = checked(remote);
  const prior = new Set(base), uncertain = new Set(pending);
  for (const id of new Set([...prior, ...uncertain])) if (!current.pinned.has(id)) {
    pinned.delete(id);
    links.delete(id);
  }
  for (const id of current.pinned) {
    if (uncertain.has(id) || !prior.has(id)) pinned.add(id);
    if (pinned.has(id) && !links.has(id) && current.links.has(id)) links.set(id, current.links.get(id));
  }
  if (pinned.size > PIN_LIMIT) throw new SyncError("full");
  return pinBackup(pinned, links);
}

export function versionOf(response) {
  const revision = response.headers.get("X-Pin-Version");
  if (!uuid.test(revision)) throw new SyncError("invalid");
  return revision;
}

function matches(session, pins) {
  const ids = new Set(pins.article_ids);
  return session.pending === undefined && session.ids.length === ids.size &&
    session.ids.every(id => ids.has(id)) && session.links === pins.links.length;
}

function validIds(ids, limit) {
  return Array.isArray(ids) && ids.length <= limit && new Set(ids).size === ids.length &&
    ids.every(id => typeof id === "string" && /^[\w-]{1,200}$/u.test(id));
}

export function readSession(text) {
  if (text === null) return null;
  let session;
  try { session = JSON.parse(text); } catch { throw new SyncError("invalid"); }
  if (!session || !uuid.test(session.revision) || !validIds(session.ids, PIN_LIMIT) ||
      (session.pending !== undefined && !validIds(session.pending, 2 * PIN_LIMIT)) || !Number.isInteger(session.links) ||
      session.links < 0 || session.links > session.ids.length) throw new SyncError("invalid");
  if (session.version === 2) {
    if (typeof session.device !== "string" || typeof session.group !== "string" || "key" in session) throw new SyncError("invalid");
    rawKey(session.device);
    rawKey(session.group);
  } else {
    if (session.version !== undefined) throw new SyncError("invalid");
    rawKey(session.key);
  }
  return session;
}

// Existing v1 sessions can finish syncing. The reader never creates or joins a v1 group.
async function legacyChannel(session, fetcher) {
  if (!session?.key || session.version) throw new SyncError("invalid");
  const vault = await keys(rawKey(session.key), "snapshot");
  return {
    identity: { key: session.key },
    read: version => send(fetcher, "v1/read", vault.token, { version }),
    open: response => open(vault.key, response),
    seal: bytes => seal(vault.key, bytes),
    write: (version, body) => send(fetcher, "v1/write", vault.token, { version, body }),
  };
}

export async function exchange({ session, channel, read, checkpoint, commit, fetcher = fetch, onVerified }) {
  channel ??= await legacyChannel(session, fetcher);
  if (session && (channel.identity.device !== session.device || channel.identity.group !== session.group ||
      channel.identity.version !== session.version || channel.identity.key !== session.key || channel.create)) throw new SyncError("invalid");
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = read();
    checked(before);
    let merged = before, revision = "new", upload = true;
    if (session || !channel.create) {
      const unchanged = session && matches(session, before);
      const response = await channel.read(unchanged ? session.revision : "");
      if (response.status === 204 && unchanged && versionOf(response) === session.revision) return session;
      revision = versionOf(response);
      const bytes = await channel.open(response);
      const remote = decodeSnapshot(bytes);
      if (!session) {
        // Approval is complete even if merging exceeds the local pin limit.
        // Retain the verified device and show its ID for management. An
        // empty pending set forces a full read on retry without deleting
        // remote-only pins or assuming the first merge succeeded.
        await onVerified?.();
        session = { ...channel.identity, revision, ids: [], links: 0, pending: [] };
        checkpoint(session);
      }
      merged = reconcile(session.ids, before, remote, session.pending);
      upload = JSON.stringify(merged) !== JSON.stringify(remote);
      if (upload) {
        // Anchor the next retry to this local snapshot. A previous change
        // may now be confirmed by the read, so undoing it after a second
        // lost reply must be compared with the most recent local state.
        // Only membership differences still awaiting this write need to
        // override the server. Both lists stay bounded, even on many retries.
        const changed = new Set(remote.article_ids);
        for (const id of merged.article_ids) if (!changed.delete(id)) changed.add(id);
        // The first approved write may also lose its reply. Its baseline
        // must exclude pins this browser has not yet received.
        session = { ...channel.identity, revision, ids: before.article_ids, links: before.links.length, pending: [...changed] };
        checkpoint(session);
      }
    }
    if (upload) {
      const body = await channel.seal(utf8.encode(JSON.stringify(merged)));
      read(); // a disconnect or unreadable storage during encryption must stop the write
      try {
        revision = versionOf(await channel.write(revision, body));
      } catch (error) {
        if (error?.message === "conflict" && !channel.create) continue;
        throw error;
      }
    }
    const next = { ...channel.identity, revision, ids: merged.article_ids, links: merged.links.length };
    // Preserve edits made while the network was in flight. The committed
    // baseline describes the server, so the next pass will send those edits.
    const latest = read();
    const pending = reconcile(before.article_ids, latest, merged);
    commit(next, pending);
    return next;
  }
  throw new SyncError("conflict");
}
