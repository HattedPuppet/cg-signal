import assert from "node:assert/strict";
import test from "node:test";
import config from "../cloudflare.config.ts";

test("staging cannot reuse the pilot D1 UUID in any casing", t => {
  // Do not load any operator settings into this synthetic config test.
  t.mock.method(process, "loadEnvFile", () => {});
  const uuid = "abcdef01-2345-6789-abcd-ef0123456789";
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = {
    CG_SIGNAL_STAGING_ISSUER: "https://fixture.cloudflareaccess.com",
    CG_SIGNAL_STAGING_READER_AUD: "reader",
    CG_SIGNAL_STAGING_COLLECTOR_AUD: "collector",
    CG_SIGNAL_STAGING_OWNER_EMAIL: "reader@example.test",
    CG_SIGNAL_STAGING_COLLECTOR_CLIENT_ID: "fixture",
  };
  const staging = () => config({ mode: "private-staging" });
  for (const pilot of [uuid, uuid.toUpperCase()]) {
    process.env.CG_SIGNAL_PILOT_DATABASE_ID = pilot;
    for (const id of [uuid, uuid.toUpperCase()]) {
      process.env.CG_SIGNAL_STAGING_DATABASE_ID = id;
      assert.throws(staging, /requires its own D1/);
    }
  }
  process.env.CG_SIGNAL_STAGING_DATABASE_ID = uuid.replace("01-", "02-");
  assert.equal(staging().worker.name, "cg-signal-catalog-staging");
});
