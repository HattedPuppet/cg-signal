import assert from "node:assert/strict";

// In-memory bindings for the actual sync Worker. Each test gets a new
// Durable Object, with no network or production storage connection.
export function pinStoreFixture(bundle, origin) {
  const data = new Map();
  const kv = {
    get: k => structuredClone(data.get(k)), put: (k, v) => data.set(k, structuredClone(v)), delete: k => data.delete(k),
    list: ({ prefix }) => [...data].filter(([k]) => k.startsWith(prefix)),
  };
  let alarm;
  const store = new bundle.PinStore({ storage: {
    kv, transactionSync: fn => fn(), getAlarm: () => alarm, setAlarm: v => { alarm = v; },
  } });
  const env = {
    PIN_LIMIT: { limit: () => ({ success: true }) },
    PIN_STORE: { getByName(name) {
      assert.equal(name, "public-reader-v1");
      return { fetch: (url, init) => store.fetch(new Request(url, { ...init, duplex: "half" })) };
    } },
  };
  return { data, store, env, fetcher: (url, init) => {
    const headers = new Headers(init.headers);
    headers.set("Origin", origin);
    if (init.body) headers.set("Content-Length", String(init.body.byteLength));
    return bundle.default.fetch(new Request(url, { ...init, headers }), env);
  } };
}
