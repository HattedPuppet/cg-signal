import assert from "node:assert/strict";
import test from "node:test";
import config from "../cloudflare.config.ts";

test("private deployments reject shared D1 UUIDs in both directions and any casing", t => {
  // Do not load any operator settings into this synthetic config test.
  t.mock.method(process, "loadEnvFile", () => {});
  const uuid = "abcdef01-2345-6789-abcd-ef0123456789";
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = {
    CG_SIGNAL_PILOT_ISSUER: "https://fixture.cloudflareaccess.com",
    CG_SIGNAL_PILOT_READER_AUD: "pilot-reader",
    CG_SIGNAL_PILOT_COLLECTOR_AUD: "pilot-collector",
    CG_SIGNAL_PILOT_OWNER_EMAIL: "reader@example.test",
    CG_SIGNAL_PILOT_COLLECTOR_CLIENT_ID: "pilot-fixture",
    CG_SIGNAL_STAGING_ISSUER: "https://fixture.cloudflareaccess.com",
    CG_SIGNAL_STAGING_READER_AUD: "reader",
    CG_SIGNAL_STAGING_COLLECTOR_AUD: "collector",
    CG_SIGNAL_STAGING_OWNER_EMAIL: "reader@example.test",
    CG_SIGNAL_STAGING_COLLECTOR_CLIENT_ID: "fixture",
  };
  const staging = () => config({ mode: "private-staging" });
  const pilotConfig = () => config({ mode: "private-pilot" });
  for (const pilot of [uuid, uuid.toUpperCase()]) {
    process.env.CG_SIGNAL_PILOT_DATABASE_ID = pilot;
    for (const id of [uuid, uuid.toUpperCase()]) {
      process.env.CG_SIGNAL_STAGING_DATABASE_ID = id;
      assert.throws(staging, /requires its own D1/);
      assert.throws(pilotConfig, /requires its own D1/);
    }
  }
  process.env.CG_SIGNAL_STAGING_DATABASE_ID = uuid.replace("01-", "02-");
  assert.equal(staging().worker.name, "cg-signal-catalog-staging");
  assert.equal(pilotConfig().worker.name, "cg-signal-catalog-pilot");
  process.env.CG_SIGNAL_SHADOW_DATABASE_ID = uuid;
  assert.throws(pilotConfig, /requires its own D1/);
  process.env.CG_SIGNAL_SHADOW_DATABASE_ID = process.env.CG_SIGNAL_STAGING_DATABASE_ID.toUpperCase();
  assert.throws(staging, /requires its own D1/);
  delete process.env.CG_SIGNAL_SHADOW_DATABASE_ID;
  process.env.CG_SIGNAL_PILOT_READER_AUD = process.env.CG_SIGNAL_STAGING_COLLECTOR_AUD;
  assert.throws(pilotConfig, /cannot share Access/);
  assert.throws(staging, /cannot share Access/);
});
