import { mergePins, pinBackup, PIN_LIMIT } from "./pins.mjs?v=20261227-v37";

const SERVICE = "https://cg-signal-pin-sync.hattedpuppet.workers.dev/v1/";
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LIMIT = 2 * 1024 * 1024;
const utf8 = new TextEncoder();
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
const random = length => crypto.getRandomValues(new Uint8Array(length));
const uuid = /^[a-f0-9-]{36}$/u;

export class SyncError extends Error {}

// A random 256-bit group secret never leaves the paired browsers in clear.
// A separately generated 100-bit invite code seals it for one transfer.
// Domain separation keeps the server capability distinct from the AES key.
async function keys(material, kind) {
  const secret = await crypto.subtle.importKey("raw", material, "HKDF", false, ["deriveBits", "deriveKey"]);
  const params = purpose => ({ name: "HKDF", hash: "SHA-256", salt: utf8.encode("cg-signal-pins/v1"),
    info: utf8.encode(kind + "/" + purpose) });
  const bits = await crypto.subtle.deriveBits(params("access"), secret, 256);
  const key = await crypto.subtle.deriveKey(params("data"), secret, { name: "AES-GCM", length: 256 },
    false, ["encrypt", "decrypt"]);
  return { token: base64url(new Uint8Array(bits)), key };
}

async function seal(key, bytes) {
  const iv = random(12);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes));
  const wire = new Uint8Array(12 + data.length);
  wire.set(iv);
  wire.set(data, 12);
  if (wire.byteLength > LIMIT) throw new SyncError("large");
  return wire;
}

async function open(key, response) {
  const wire = new Uint8Array(await response.arrayBuffer());
  if (wire.length < 29 || wire.length > LIMIT) throw new SyncError("invalid");
  try {
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: wire.slice(0, 12) }, key, wire.slice(12));
    return new Uint8Array(bytes);
  } catch { throw new SyncError("invalid"); }
}

async function send(fetcher, route, token, { body, version } = {}) {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 12_000);
  try {
    const headers = { Authorization: "Bearer " + token };
    if (version) headers["X-Pin-Version"] = version;
    if (body) headers["Content-Type"] = "application/octet-stream";
    const response = await fetcher(SERVICE + route, {
      method: "POST", mode: "cors", credentials: "omit", cache: "no-store", redirect: "error",
      referrerPolicy: "no-referrer", signal: controller.signal, headers, body,
    });
    if (response.status === 404) throw new SyncError(route === "read" ? "expired" : "code");
    if (response.status === 409) throw new SyncError("conflict");
    if (!response.ok) throw new SyncError("network");
    return response;
  } finally { clearTimeout(deadline); }
}

function rawKey(encoded) {
  if (!/^[\w-]{43}$/u.test(encoded)) throw new SyncError("invalid");
  return Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt(0));
}

function inviteKeys(code) {
  const compact = code.toUpperCase().replace(/[\s-]/gu, "");
  if (compact.length !== 20 || [...compact].some(char => !ALPHABET.includes(char))) throw new SyncError("code");
  return keys(utf8.encode(compact), "invitation");
}

export async function offer(key, fetcher = fetch) {
  const code = [...random(20)].map(n => ALPHABET[n & 31]).join("").match(/.{4}/gu).join("-");
  const invite = await inviteKeys(code);
  await send(fetcher, "offer", invite.token, { body: await seal(invite.key, rawKey(key)) });
  return code;
}

export async function cancelOffer(code, fetcher = fetch) {
  await send(fetcher, "cancel", (await inviteKeys(code)).token);
}

export async function offerPending(code, fetcher = fetch) {
  try { await send(fetcher, "status", (await inviteKeys(code)).token); }
  catch (error) {
    if (error instanceof SyncError && error.message === "code") return false;
    throw error;
  }
  return true;
}

export async function claim(code, fetcher = fetch) {
  const invite = await inviteKeys(code);
  const data = await open(invite.key, await send(fetcher, "claim", invite.token));
  if (data.length !== 32) throw new SyncError("invalid");
  return base64url(data);
}

function checked(file) {
  if (file?.kind !== "cg-signal-pins") throw new SyncError("invalid");
  try { return mergePins(file, new Set(), new Map(), []); }
  catch { throw new SyncError("invalid"); }
}

// Apply only this device's changes since the last successful sync. On a
// first pairing the baseline is empty, so both collections are preserved.
export function reconcile(base, local, remote) {
  const current = checked(local);
  const { pinned, links } = checked(remote);
  const prior = new Set(base);
  for (const id of prior) if (!current.pinned.has(id)) {
    pinned.delete(id);
    links.delete(id);
  }
  for (const id of current.pinned) {
    if (!prior.has(id)) pinned.add(id);
    if (pinned.has(id) && !links.has(id) && current.links.has(id)) links.set(id, current.links.get(id));
  }
  if (pinned.size > PIN_LIMIT) throw new SyncError("full");
  return pinBackup(pinned, links);
}

function versionOf(response) {
  const revision = response.headers.get("X-Pin-Version");
  if (!uuid.test(revision)) throw new SyncError("invalid");
  return revision;
}

function matches(session, pins) {
  const ids = new Set(pins.article_ids);
  return session.ids.length === ids.size && session.ids.every(id => ids.has(id)) && session.links === pins.links.length;
}

export function readSession(text) {
  if (text === null) return null;
  let session;
  try { session = JSON.parse(text); } catch { throw new SyncError("invalid"); }
  if (!session || !uuid.test(session.revision) || !Array.isArray(session.ids) || session.ids.length > PIN_LIMIT ||
      session.ids.some(id => typeof id !== "string" || !/^[\w-]{1,200}$/u.test(id)) ||
      new Set(session.ids).size !== session.ids.length || !Number.isInteger(session.links) ||
      session.links < 0 || session.links > session.ids.length) throw new SyncError("invalid");
  rawKey(session.key);
  return session;
}

export async function exchange({ session, joinKey, read, commit, fetcher = fetch }) {
  const key = session?.key ?? joinKey ?? base64url(random(32));
  const vault = await keys(rawKey(key), "snapshot");
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = read();
    checked(before);
    let merged = before, revision = "new", upload = true;
    if (session || joinKey) {
      const unchanged = session && matches(session, before);
      const response = await send(fetcher, "read", vault.token, { version: unchanged ? session.revision : "" });
      if (response.status === 204 && unchanged && versionOf(response) === session.revision) return session;
      revision = versionOf(response);
      const bytes = await open(vault.key, response);
      let remote;
      try { remote = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
      catch { throw new SyncError("invalid"); }
      merged = reconcile(session?.ids ?? [], before, remote);
      upload = JSON.stringify(merged) !== JSON.stringify(remote);
    }
    if (upload) {
      const body = await seal(vault.key, utf8.encode(JSON.stringify(merged)));
      try {
        revision = versionOf(await send(fetcher, "write", vault.token, { version: revision, body }));
      } catch (error) {
        if (error instanceof SyncError && error.message === "conflict" && session) continue;
        throw error;
      }
    }
    const next = { key, revision, ids: merged.article_ids, links: merged.links.length };
    // Preserve edits made while the network was in flight. The committed
    // baseline describes the server, so the next pass will send those edits.
    const latest = read();
    const pending = reconcile(before.article_ids, latest, merged);
    commit(next, pending);
    return next;
  }
  throw new SyncError("conflict");
}
