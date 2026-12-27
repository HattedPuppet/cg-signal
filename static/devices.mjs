import {
  SyncError, base64url, decodeSnapshot, keys, open, random, rawKey, seal, send, versionOf,
} from "./pin-sync.mjs?v=20261227-v42";

const utf8 = new TextEncoder();
const json = value => utf8.encode(JSON.stringify(value));
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const aes = bytes => crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
const hash = text => crypto.subtle.digest("SHA-256", utf8.encode(text));
const pack = async (key, bytes, context) => base64url(await seal(key, bytes, context));

async function unpack(key, box, context) {
  if (typeof box !== "string" || !/^[\w-]{80}$/u.test(box)) throw new SyncError("invalid");
  const wire = Uint8Array.from(atob(box.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
  return open(key, { wire }, context);
}

export function generateSeed() {
  return crypto.subtle.importKey("raw", random(32), "HKDF", false, ["deriveBits"]);
}

// Only the non-extractable seed lives in IndexedDB. The invitation transfers
// a wrapping secret, never the seed or the independent bearer credential.
export async function deviceFromSeed(seed) {
  if (!seed || seed.extractable !== false || seed.algorithm?.name !== "HKDF") throw new SyncError("local");
  const derive = async purpose => new Uint8Array(await crypto.subtle.deriveBits({
    name: "HKDF", hash: "SHA-256", salt: utf8.encode("cg-signal-pins/v2"), info: utf8.encode(purpose),
  }, seed, 256));
  const token = base64url(await derive("access"));
  const secret = await derive("wrapping");
  const id = base64url(new Uint8Array(await hash(token)));
  return { id, token, secret, wrap: await aes(secret) };
}

async function storeKey(mode, operation) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new SyncError("local"));
    const db = indexedDB.open("cg-signal-pairing", 1);
    db.onupgradeneeded = () => db.result.createObjectStore("keys");
    db.onerror = db.onblocked = fail;
    db.onsuccess = () => {
      const connection = db.result;
      try {
        const tx = connection.transaction("keys", mode);
        tx.onerror = tx.onabort = fail;
        const request = operation(tx.objectStore("keys"));
        tx.oncomplete = () => resolve(request.result);
      } catch { fail(); }
      finally { connection.close(); }
    };
  }).catch(() => { throw new SyncError("local"); });
}

export const forgetDevice = id => storeKey("readwrite", store => store.delete(id));

// There is one sync profile per reader origin. This store contains only
// pairing seeds. Pins and pin metadata live separately in localStorage.
export function erasePairingKeys(stillDisconnected) {
  return storeKey("readwrite", store => {
    if (!stillDisconnected()) throw new SyncError("local");
    return store.clear();
  });
}

export async function checkDeviceStorage() {
  await storeKey("readwrite", store => store.count());
}

export async function loadDevice(id) {
  const device = await deviceFromSeed(await storeKey("readonly", store => store.get(id)));
  if (device.id !== id) throw new SyncError("local");
  return device;
}

export async function saveDevice(seed) {
  const { id } = await deviceFromSeed(seed);
  await storeKey("readwrite", store => store.add(seed, id));
  // Confirm that this browser can round-trip a CryptoKey before uploading.
  try { return await loadDevice(id); }
  catch (error) { await forgetDevice(id); throw error; }
}

function call(device, group, route, fetcher, { extra, ...init } = {}) {
  if (group) rawKey(group);
  return send(fetcher, "v2/" + route, device.token, {
    ...init, extra: { ...extra, ...(group ? { "X-Pin-Group": group } : {}) },
  });
}

const wrapLabel = (group, id) => "group/" + group + "/" + id;
const recoveryLabel = (group, id) => "recovery/" + group + "/" + id;

async function openSnapshot(device, group, response) {
  const raw = await unpack(device.wrap, response.headers.get("X-Pin-Wrap"), wrapLabel(group, device.id));
  const key = await aes(raw);
  const bytes = await open(key, response, "snapshot/" + group);
  return { raw, key, bytes };
}

export function deviceChannel(device, group, fetcher = fetch, create = false) {
  if (!group || (create && group !== device.id)) throw new SyncError("invalid");
  let key, box;
  return {
    identity: { version: 2, device: device.id, group }, create,
    read: version => call(device, group, "read", fetcher, { version }),
    async open(response) {
      const snapshot = await openSnapshot(device, group, response);
      key = snapshot.key;
      return snapshot.bytes;
    },
    async seal(bytes) {
      if (create) {
        const raw = random(32);
        key = await aes(raw);
        box = await pack(device.wrap, raw, wrapLabel(group, device.id));
      }
      return seal(key, bytes, "snapshot/" + group);
    },
    write: (version, body) => call(device, group, create ? "create" : "write", fetcher,
      { version, body, extra: create ? { "X-Pin-Wrap": box } : {} }),
  };
}

function invitation(code) {
  const compact = code.toUpperCase().replace(/[\s-]/gu, "");
  if (compact.length !== 20 || [...compact].some(c => !alphabet.includes(c))) throw new SyncError("code");
  return keys(utf8.encode(compact), "v2/invitation");
}

function parse(response) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(response.wire)); }
  catch { throw new SyncError("invalid"); }
}

function remaining(ms) {
  if (!Number.isInteger(ms) || ms <= 0 || ms > 600_000) throw new SyncError("code");
  return ms;
}

async function comparison({ id, box }) {
  const digest = await hash("cg-signal/confirm/" + id + "/" + box);
  return String(new DataView(digest).getUint32(0) % 1_000_000).padStart(6, "0");
}

export async function makeOffer(device, fetcher = fetch) {
  const code = [...random(20)].map(b => alphabet[b & 31]).join("").match(/.{4}/gu).join("-");
  const invite = await invitation(code);
  await call(device, device.id, "offer", fetcher, { extra: { "X-Pin-Invite": invite.token } });
  return { code, ...invite };
}

export function cancelOffer(device, invite, fetcher = fetch) {
  return call(device, device.id, "cancel", fetcher, { extra: { "X-Pin-Invite": invite.token } });
}

export function withdrawRequest(device, group, fetcher = fetch) {
  return call(device, group, "cancel", fetcher);
}

export async function requestPair(device, code, fetcher = fetch) {
  const invite = await invitation(code);
  const box = await pack(invite.key, device.secret, "request/" + device.id);
  const response = await call(device, "", "request", fetcher, {
    extra: { "X-Pin-Invite": invite.token }, body: json({ box }),
  });
  const { group, remaining: ms } = parse(response) ?? {};
  rawKey(group);
  return { group, remaining: remaining(ms), match: await comparison({ id: device.id, box }) };
}

export async function devices(device, invite, fetcher = fetch) {
  const response = await call(device, device.id, "devices", fetcher,
    { extra: invite ? { "X-Pin-Invite": invite.token } : {} });
  const { devices: list, waiting } = parse(response) ?? {};
  if (!Array.isArray(list) || list.length > 8 || list[0]?.id !== device.id ||
      new Set(list.map(d => d?.id)).size !== list.length) throw new SyncError("invalid");
  for (const member of list) {
    rawKey(member.id);
    if (!Number.isSafeInteger(member.joined)) throw new SyncError("invalid");
  }
  if (waiting) {
    remaining(waiting.remaining);
    if (waiting.applicant) {
      const applicant = waiting.applicant;
      rawKey(applicant.id);
      // Authenticate the request before displaying a number to the owner.
      await unpack(invite.key, applicant.box, "request/" + applicant.id);
      waiting.match = await comparison(applicant);
    }
  }
  return { list, waiting, version: versionOf(response) };
}

async function ownerSnapshot(device, version, fetcher) {
  const response = await call(device, device.id, "read", fetcher);
  if (versionOf(response) !== version) throw new SyncError("conflict");
  const snapshot = await openSnapshot(device, device.id, response);
  decodeSnapshot(snapshot.bytes);
  return snapshot;
}

export async function approve(device, invite, applicant, fetcher = fetch) {
  const { version, waiting } = await devices(device, invite, fetcher);
  if (!applicant || !waiting?.applicant || waiting.applicant.id !== applicant.id ||
      waiting.applicant.box !== applicant.box) throw new SyncError("code");
  const { raw } = await ownerSnapshot(device, version, fetcher);
  const { id } = applicant;
  const secret = await unpack(invite.key, applicant.box, "request/" + id);
  const box = await pack(await aes(secret), raw, wrapLabel(device.id, id));
  const recovery = await pack(device.wrap, secret, recoveryLabel(device.id, id));
  await call(device, device.id, "approve", fetcher, {
    version, extra: { "X-Pin-Invite": invite.token }, body: json({ id, box, recovery }),
  });
}

export async function revoke(device, id, fetcher = fetch) {
  const { list, version } = await devices(device, null, fetcher);
  if (id === device.id || !list.some(d => d.id === id)) throw new SyncError("invalid");
  const { bytes } = await ownerSnapshot(device, version, fetcher);
  const raw = random(32);
  const boxes = [];
  for (const peer of list) {
    if (peer.id === id) continue;
    const key = peer.id === device.id ? device.wrap :
      await aes(await unpack(device.wrap, peer.recovery, recoveryLabel(device.id, peer.id)));
    boxes.push(await pack(key, raw, wrapLabel(device.id, peer.id)));
  }
  const body = await seal(await aes(raw), bytes, "snapshot/" + device.id);
  await call(device, device.id, "revoke", fetcher, {
    version, extra: { "X-Pin-Removal": JSON.stringify({ id, boxes }) }, body,
  });
}
