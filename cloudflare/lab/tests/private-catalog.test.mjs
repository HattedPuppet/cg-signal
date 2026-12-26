import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { build } from "vite";
import { runNativeCollector } from "../src/native-collector.ts";
import { BLENDER_FEED } from "../src/native-rss.ts";
import { PRIMARY_CRON, RETRY_CRON } from "../src/native-schedule.ts";
import { catalogRestoreBatches, catalogRowsSql, makeCatalogBackup } from "../scripts/catalog-backup.mjs";

const origin = "https://catalog.example.test";
const issuer = "https://cg-signal-test.cloudflareaccess.com";
const readRoute = "/api/v1/materials";
const writeRoute = "/internal/catalog/snapshots";
const ownerEmail = "owner@example.test";
const collectorClientId = "synthetic-client.access";
const env = {
  ACCESS_ISSUER: issuer,
  ACCESS_READER_AUD: "test-reader-audience",
  ACCESS_COLLECTOR_AUD: "test-writer-audience",
  ACCESS_OWNER_EMAIL: ownerEmail,
  ACCESS_COLLECTOR_CLIENT_ID: collectorClientId,
};
let directory, runtime, db, privateKey, jwk, reader, collector, payload;

async function token({ aud = env.ACCESS_READER_AUD, claims = { email: ownerEmail }, sub = "owner-1",
  iss = issuer, expiration = "5m", key = privateKey } = {}) {
  return new SignJWT({ type: "app", ...claims }).setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(iss).setAudience([aud]).setSubject(sub).setIssuedAt().setExpirationTime(expiration).sign(key);
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "cg-signal-catalog-"));
  await build({ configFile: false, logLevel: "error", build: {
    outDir: directory,
    target: "es2022",
    lib: { entry: fileURLToPath(new URL("../src/private-index.ts", import.meta.url)), formats: ["es"], fileName: () => "catalog.mjs" },
  } });
  const keys = await generateKeyPair("RS256");
  privateKey = keys.privateKey;
  jwk = { ...await exportJWK(keys.publicKey), alg: "RS256", use: "sig", kid: "test-key" };
  ({ runtime, db } = await createRuntime());
  reader = await token();
  collector = await token({ aud: env.ACCESS_COLLECTOR_AUD, claims: { common_name: collectorClientId }, sub: "" });
  [payload] = python([
    "from cg_signal.catalog_handoff import catalog_payloads", "print(json.dumps(catalog_payloads(collector_snapshot())))",
  ]);
});

function python(statements) {
  const wire = execFileSync(process.env.PYTHON || "python", ["-c", [
    "import json, sys", "sys.path.insert(0, 'tests')", "from test_catalog_handoff import collector_snapshot", ...statements,
  ].join("; ")], { cwd: new URL("../../../", import.meta.url), encoding: "utf8", timeout: 15000 });
  return JSON.parse(wire);
}

async function createRuntime(extraBindings = {}, staticAssets, upstream) {
  const candidate = new Miniflare(convertV4MiniflareOptions({
    modules: true, scriptPath: join(directory, "catalog.mjs"), compatibilityDate: "2026-11-28",
    bindings: { ...env, ...extraBindings }, d1Databases: { CATALOG_DB: "synthetic-catalog" },
    ...(staticAssets ? { assets: { directory: staticAssets, binding: "MOBILE_SNAPSHOT", run_worker_first: true,
      routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
      assetConfig: { html_handling: "none", not_found_handling: "none" } } } : {}),
    async outboundService(request) {
      assert.equal(request.method, "GET");
      if (request.url === `${issuer}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
      assert.ok(upstream, `Unexpected outbound request: ${request.url}`);
      return upstream(request);
    },
  }));
  try {
    const database = await candidate.getD1Database("CATALOG_DB");
    const migrations = new URL("../migrations/", import.meta.url);
    for (const name of (await readdir(migrations)).filter(file => file.endsWith(".sql")).sort()) {
      const sql = await readFile(new URL(name, migrations), "utf8");
      await database.batch(sql.split(";").filter(part => part.trim()).map(part => database.prepare(part.trim())));
    }
    return { runtime: candidate, db: database };
  } catch (error) {
    await candidate.dispose();
    throw error;
  }
}

after(async () => {
  try { await runtime?.dispose(); } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});

async function request(path, signed, { method = "GET", body, contentType = "application/json", status = 200, target = runtime, requestOrigin } = {}) {
  const headers = new Headers();
  if (requestOrigin) headers.set("Origin", requestOrigin);
  if (signed) headers.set("Cf-Access-Jwt-Assertion", signed);
  if (body !== undefined) headers.set("Content-Type", contentType);
  const response = await target.dispatchFetch(`${origin}${path}`, { method, headers, body });
  const text = await response.text();
  assert.equal(response.status, status, text);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  return JSON.parse(text);
}

function write(value, signed = collector, status = 200, target = runtime) {
  return request(writeRoute, signed, { method: "POST", body: JSON.stringify(value), status, target });
}

test("private routes deny missing, expired, wrong-authority and wrong-role tokens", async () => {
  const other = await generateKeyPair("RS256");
  const invalidReads = [undefined, collector, await token({ expiration: "-1s" }),
    await token({ key: other.privateKey }), await token({ iss: "https://wrong.cloudflareaccess.com" }),
    await token({ claims: { email: "someone-else@example.test" } }), await token({ claims: { email: ownerEmail, type: "org" } })];
  for (const invalid of invalidReads) await request(readRoute, invalid, { status: 401 });
  for (const invalid of [reader, await token({ aud: env.ACCESS_COLLECTOR_AUD }),
    await token({ aud: env.ACCESS_COLLECTOR_AUD, claims: { common_name: "wrong-client.access" }, sub: "" })]) {
    await write(payload, invalid, 401);
  }
  await request(writeRoute, undefined, { method: "POST", status: 401 });
  await request(writeRoute, reader, { method: "GET", status: 401 });
  const preflight = await runtime.dispatchFetch(`${origin}${writeRoute}`, { headers: { "Cf-Access-Jwt-Assertion": collector } });
  assert.equal(preflight.status, 405);
  assert.equal(preflight.headers.get("Allow"), "POST");
  assert.deepEqual(await preflight.json(), { error: "Method not allowed" });
  await request("/", undefined, { status: 401 });
  await request("/", collector, { status: 401 });
  assert.equal(await db.prepare("SELECT COUNT(*) FROM collector_materials").first("COUNT(*)"), 0);
});

test("private readers stream the GitHub release and save new release articles without a collector credential", async () => {
  const { key, record } = python([
    "from mobile.build_mobile import build_site", "from tempfile import TemporaryDirectory", "from pathlib import Path",
    "scratch = TemporaryDirectory()", "feed = collector_snapshot()", "article = feed['articles'][0]",
    "article.update(title='新しい記事', url='https://example.com/制作', topic='x'*121)",
    "out = build_site(Path(scratch.name) / 'site', feed)", "path = next((out / 'catalog-records').glob('*.json'))",
    "print(json.dumps({'key': path.stem, 'record': json.loads(path.read_text(encoding='utf-8'))}))", "scratch.cleanup()",
  ]);
  assert.equal(key, createHash("sha256").update(JSON.stringify([record.source_id, record.url])).digest("hex"));
  const host = "https://hattedpuppet.github.io/cg-signal";
  const paths = [];
  const { runtime: live, db: liveDb } = await createRuntime({ PRIVATE_PHONE_VIEW: "1", LIVE_GITHUB_RELEASE: "1" }, undefined, req => {
    assert.equal(req.headers.get("Cookie"), null);
    assert.equal(req.headers.get("Cf-Access-Jwt-Assertion"), null);
    paths.push(req.url);
    if (req.url === `${host}/feed.json`) return Response.json({ articles: [record] }, { headers: { "Set-Cookie": "ignore=1" } });
    if (req.url === `${host}/catalog-records/${key}.json`) return Response.json(record);
    if (req.url === `${host}/briefing.json`) return Response.redirect("https://example.net/never");
    return Response.json({}, { status: 404 });
  });
  try {
    await request("/feed.json", undefined, { status: 401, target: live });
    await request("/feed.json", collector, { status: 401, target: live });
    assert.deepEqual(paths, []);
    const feed = await live.dispatchFetch(`${origin}/feed.json?ignored=1`, { headers: { "Cf-Access-Jwt-Assertion": reader, Cookie: "private=1" } });
    assert.equal(feed.status, 200);
    assert.equal(feed.headers.get("Set-Cookie"), null);
    assert.equal(feed.headers.get("X-CG-Signal-Snapshot"), "1");
    assert.deepEqual(await feed.json(), { articles: [record] });
    const desktop = await live.dispatchFetch(`${origin}/desktop`, { headers: { "Cf-Access-Jwt-Assertion": reader } });
    const desktopHtml = await desktop.text();
    assert.doesNotMatch(desktopHtml, /Open phone reader|Updated when GitHub publishes a new feed|href="\/catalog"/);
    assert.match(desktopHtml, /id="bookmark-toast"/);
    const catalog = await live.dispatchFetch(`${origin}/catalog`, { redirect: "manual", headers: { "Cf-Access-Jwt-Assertion": reader } });
    assert.equal(catalog.status, 303);
    assert.equal(catalog.headers.get("Location"), "/");
    await request("/briefing.json", reader, { status: 502, target: live });
    const body = JSON.stringify({ source_id: record.source_id, url: record.url, saved: true });
    await request("/api/v1/saved", reader, { method: "PUT", body, status: 403, target: live });
    await request("/api/v1/saved", reader, { method: "PUT", body, requestOrigin: origin, target: live });
    const saved = await request("/api/v1/saved/feed", reader, { target: live });
    assert.equal(saved.articles[0].title, record.title);
    assert.equal(await liveDb.prepare("SELECT count(*) AS n FROM catalog_bookmarks").first("n"), 1);
    assert.deepEqual(paths, [`${host}/feed.json`, `${host}/briefing.json`, `${host}/catalog-records/${key}.json`]);
  } finally {
    await live.dispose();
  }
});

test("read the current GitHub Pages release through a local protected Worker", {
  skip: process.env.CG_SIGNAL_LIVE_GITHUB !== "1",
}, async () => {
  const direct = await fetch("https://hattedpuppet.github.io/cg-signal/feed.json").then(result => result.json());
  const { runtime: live } = await createRuntime({ PRIVATE_PHONE_VIEW: "1", LIVE_GITHUB_RELEASE: "1" }, undefined, req => {
    assert.match(req.url, /^https:\/\/hattedpuppet\.github\.io\/cg-signal\//);
    return fetch(req.url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
  });
  try {
    const feed = await request("/feed.json", reader, { target: live });
    assert.equal(feed.generated_at, direct.generated_at);
    assert.equal(feed.articles.length, direct.articles.length);
    const briefing = await request("/briefing.json", reader, { target: live });
    assert.equal(briefing.generated_at, feed.generated_at);
    assert.equal(briefing.article_count, briefing.articles.length);
    const article = feed.articles.find(article => article.cloud_bookmarkable !== false);
    assert.ok(article);
    await request("/api/v1/saved", reader, { method: "PUT", requestOrigin: origin, target: live,
      body: JSON.stringify({ source_id: article.source_id, url: article.url, saved: true }) });
    const saved = await request("/api/v1/saved/feed", reader, { target: live });
    assert.equal(saved.articles[0].title, article.title);
  } finally {
    await live.dispose();
  }
});

// Exercise the handoff across both stores, without any cloud resource, token,
// or snapshot asset binding. Only the explicit opt-in reads the public feed.
for (const live of [false, true]) {
  test(`Blender collection reaches the D1-backed reader (${live ? "live local fetch" : "fixture"})`, {
    skip: live && process.env.CG_SIGNAL_LIVE_BLENDER !== "1",
  }, async t => {
    const stage = await createRuntime({ PRIVATE_PHONE_VIEW: "1" });
    try {
      // The source and catalog tables are local and distinct. The shadow has
      // no publisher binding; the test is the bridge, not the scheduled job.
      const migration = await readFile(new URL("../collector-migrations/0001_native_collector_runs.sql", import.meta.url), "utf8");
      await stage.db.prepare(migration).run();
      const at = Date.now();
      const day = 86_400_000;
      const primary = Math.floor((at - 22 * 3_600_000) / day) * day + 21 * 3_600_000;
      let requests = 0;
      const publisher = (url, init) => {
        assert.equal(url, BLENDER_FEED);
        assert.equal(init.redirect, "manual");
        assert.equal(++requests, 1);
        if (live) return fetch(url, init);
        return new Response('<rss><channel><item><link>https://code.blender.org/2025/10/lighting/</link><title>Blender lighting</title><pubDate>2025-10-01</pubDate></item></channel></rss>',
          { headers: { "Content-Type": "application/rss+xml" } });
      };
      const slot = (cron, scheduledTime) => runNativeCollector(stage.db, { cron, scheduledTime }, publisher);
      assert.equal(await slot(PRIMARY_CRON, primary), "fresh");
      assert.equal(await slot(PRIMARY_CRON, primary), "duplicate");
      assert.equal(await slot(RETRY_CRON, primary + 3_600_000), "skipped");
      const row = await stage.db.prepare("SELECT snapshot_json, finished_ms FROM native_collector_runs WHERE slot_ms = ?").bind(primary).first();
      const { eligible, retained_ids } = JSON.parse(row.snapshot_json);
      const kept = eligible.slice(0, retained_ids.length);
      assert.ok(kept.length);
      assert.deepEqual(kept.map(article => article.id), retained_ids);
      const records = execFileSync(process.env.PYTHON || "python", ["-c", `
import json, sys
from cg_signal.catalog_handoff import catalog_payloads
from cg_signal.classification import apply_article_classification
from cg_signal.config import CLASSIFICATION_REVISION, FEED_SCHEMA_VERSION
snapshot = json.load(sys.stdin)
for article in snapshot['articles']:
    article.update(source_id='blender-developers', source='Blender Developers', summary='')
    apply_article_classification(article)
print(json.dumps(catalog_payloads(dict(snapshot, feed_schema_version=FEED_SCHEMA_VERSION, classification_revision=CLASSIFICATION_REVISION, stale=False))))
`], { cwd: new URL("../../../", import.meta.url), encoding: "utf8", timeout: 15000,
        input: JSON.stringify({ articles: kept, generated_at: new Date(row.finished_ms).toISOString() }) });
      for (const batch of JSON.parse(records)) {
        const n = batch.records.length;
        assert.deepEqual(await write(batch, collector, 200, stage.runtime), { received: n, changed: n });
        assert.deepEqual(await write(batch, collector, 200, stage.runtime), { received: n, changed: 0 });
      }
      await request("/feed.json", collector, { status: 401, target: stage.runtime });
      const feed = await request("/feed.json", reader, { target: stage.runtime });
      const titles = new Map(feed.articles.map(a => [a.url, a.title]));
      assert.equal(titles.size, kept.length);
      for (const article of kept) assert.equal(titles.get(article.url), article.title);
      t.diagnostic(`${kept.length} articles read back; ${requests} publisher request; duplicate and retry made none. Local D1, synthetic Access keys.`);
    } finally { await stage.runtime.dispose(); }
  });
}

test("malformed or oversized writes do not partially apply", async () => {
  await write({ ...payload, records: [payload.records[0], { ...payload.records[1], url: "javascript:invalid" }] }, collector, 400);
  await write({ ...payload, records: [payload.records[0], { ...payload.records[1], note: "not permitted" }] }, collector, 400);
  await write({ ...payload, records: Array(26).fill(payload.records[0]) }, collector, 400);
  await write({ ...payload, records: Array(2).fill(payload.records[0]) }, collector, 400);
  await request(writeRoute, collector, { method: "POST", body: "x".repeat(2 * 1024 * 1024 + 1), status: 413 });
  await request(writeRoute, collector, { method: "POST", body: "{}", contentType: "text/plain", status: 415 });
  assert.equal(await db.prepare("SELECT COUNT(*) FROM collector_materials").first("COUNT(*)"), 0);
});

test("Python collector writes real D1 batches with idempotent replay and bilingual search", async () => {
  assert.deepEqual(await write(payload), { received: 2, changed: 2 });
  assert.deepEqual(await write(payload), { received: 2, changed: 0 });
  const english = await request(`${readRoute}?q=ＢＬＥＮＤＥＲ`, reader);
  assert.equal(english.next_cursor, null);
  assert.equal(english.materials.length, 1);
  assert.equal(english.materials[0].url, "https://catalog.example.test/rig");
  assert.equal(english.materials[0].source_name, "Synthetic Publisher");
  assert.deepEqual(english.materials[0].software_tags, ["Blender"]);
  assert.equal((await request(`${readRoute}?q=背景制作`, reader)).materials[0].title, "Houdini の背景制作");
  assert.deepEqual(await request(`${readRoute}?q=%25`, reader), { materials: [], next_cursor: null });
  assert.deepEqual(await write({ ...payload, snapshot_at: "2025-11-02T06:00:00.000000+00:00",
    records: [{ ...payload.records[0], title: "Updated Blender workflow" }] }), { received: 1, changed: 1 });
  assert.deepEqual(await write(payload), { received: 2, changed: 0 });
  assert.equal((await request(`${readRoute}?q=updated`, reader)).materials.length, 1);
});

test("reader can page through same-timestamp rows without duplication", async () => {
  const records = Array.from({ length: 41 }, (_, index) => ({ ...payload.records[0],
    title: `Pagination example ${index}`, url: `https://catalog.example.test/page-${String(index).padStart(2, "0")}`,
  }));
  await write({ ...payload, records: records.slice(0, 25) });
  await write({ ...payload, records: records.slice(25) });
  const first = await request(`${readRoute}?q=Pagination`, reader);
  assert.equal(first.materials.length, 40);
  assert.ok(first.next_cursor);
  const last = await request(`${readRoute}?q=Pagination&cursor=${first.next_cursor}`, reader);
  assert.deepEqual(last.materials.map(row => row.url), [records[40].url]);
  assert.equal(last.next_cursor, null);
  await request(`${readRoute}?cursor=malformed`, reader, { status: 400 });
});

test("private browser view renders search, source links, pagination and safe text", async () => {
  const headers = { "Cf-Access-Jwt-Assertion": reader };
  const view = async (path, status = 200) => {
    const response = await runtime.dispatchFetch(`${origin}${path}`, { headers });
    assert.equal(response.status, status);
    assert.match(response.headers.get("Content-Type"), /^text\/html/);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.get("Referrer-Policy"), "same-origin");
    assert.match(response.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
    return response.text();
  };
  const english = await view("/?q=updated");
  assert.match(english, /<label for="q">Search articles<\/label>/);
  assert.match(english, /href="https:\/\/catalog\.example\.test\/rig" rel="noreferrer">Updated Blender workflow/);
  assert.match(english, /Synthetic Publisher/);
  const japanese = await view("/?q=" + encodeURIComponent("背景制作"));
  assert.match(japanese, /Houdini の背景制作/);
  assert.match(await view("/?q=missing-word"), /No matching articles/);
  assert.match(await view("/?cursor=broken", 400), /Invalid catalog cursor/);
  const page = await view("/?q=Pagination");
  const link = page.match(/rel="next" href="([^\"]+)"/)[1].replaceAll("&amp;", "&");
  assert.match(await view(link), /Pagination example 40/);
  assert.doesNotMatch(await view(link), /Pagination example 39/);

  await write({ ...payload, records: [{ ...payload.records[0], title: 'CG & Animation <draft>',
    url: "https://catalog.example.test/draft?entry=animation&review=1" }] });
  const escaped = await view("/?q=" + encodeURIComponent("<draft>"));
  assert.match(escaped, /value="&lt;draft&gt;"/);
  assert.match(escaped, /CG &amp; Animation &lt;draft&gt;/);
  assert.match(escaped, /entry=animation&amp;review=1/);
  assert.doesNotMatch(escaped, /<draft>/);
});

test("browser search works at phone width", { skip: process.env.CG_SIGNAL_BROWSER_SMOKE !== "1" }, async () => {
  const { chromium, expect } = await import("@playwright/test");
  const candidate = await createRuntime();
  let browser, localOrigin;
  const server = createServer(async (request, reply) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const response = await candidate.runtime.dispatchFetch(localOrigin + request.url, {
        method: request.method, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual",
        headers: { ...request.headers, "Cf-Access-Jwt-Assertion": reader },
      });
      reply.writeHead(response.status, Object.fromEntries(response.headers));
      reply.end(await response.text());
    } catch {
      reply.writeHead(500).end("Smoke test proxy failed");
    }
  });
  try {
    await write(payload, collector, 200, candidate.runtime);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    localOrigin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.goto(localOrigin);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Private catalog");
    await page.getByRole("searchbox", { name: "Search articles" }).fill("背景制作");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByRole("link", { name: "Houdini の背景制作" })).toHaveAttribute("href", "https://catalog.example.test/houdini");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.getByRole("button", { name: "Save article" }).click();
    await expect(page.getByRole("button", { name: "Remove from saved" })).toBeVisible();
    await page.getByRole("link", { name: "Saved articles" }).click();
    await expect(page.getByRole("link", { name: "Houdini の背景制作" })).toBeVisible();
    await page.getByRole("button", { name: "Remove from saved" }).click();
    await expect(page.getByText("No matching articles.")).toBeVisible();
    await page.getByRole("link", { name: "Restore saved" }).click();
    const { source_id, url } = payload.records[1];
    await page.getByLabel("Saved-items JSON").fill(JSON.stringify({ version: 1, saved: [{ source_id, url }] }));
    await page.getByRole("button", { name: "Add these saves to the catalog" }).click();
    await expect(page.getByRole("status")).toContainText("Added 1 of 1 saved items");
    await page.getByRole("link", { name: "Back to saved articles" }).click();
    await expect(page.getByRole("link", { name: "Houdini の背景制作" })).toBeVisible();
    await page.getByRole("link", { name: "All articles" }).click();
    await page.getByRole("searchbox", { name: "Search articles" }).fill("nonexistent-result");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByText("No matching articles.")).toBeVisible();
    await page.getByRole("link", { name: "Clear", exact: true }).click();
    await expect(page.getByRole("searchbox", { name: "Search articles" })).toHaveValue("");
  } finally {
    try {
      await browser?.close();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    } finally {
      await candidate.runtime.dispose();
    }
  }
});

test("the reused mobile shell and its D1 feed are private, including script and image URLs", async () => {
  const candidate = await createRuntime({ PRIVATE_PHONE_VIEW: "1" });
  const target = candidate.runtime;
  try {
    for (const path of ["/", "/app.js", "/styles.css", "/domain.mjs", "/feed-list.mjs", "/mobile-view.mjs", "/language.mjs", "/daily-brief.mjs", "/daily-brief.css", "/pins.mjs", "/icon-192.png", "/manifest.json", "/feed.json"]) {
      await request(path, undefined, { status: 401, target });
      await request(path, collector, { status: 401, target });
    }
    await request("/sw.js", reader, { status: 404, target });
    const empty = await request("/feed.json", reader, { target });
    assert.equal(empty.feed_schema_version, 2);
    assert.deepEqual(empty.articles, []);
    await write(payload, collector, 200, target);
    const full = await request("/feed.json", reader, { target });
    assert.deepEqual(full.articles.map(row => [row.title, row.software_group]), [
      ["Blender rigging workflow", "Blender"], ["Houdini の背景制作", "Houdini"],
    ]);
    const png = await target.dispatchFetch(`${origin}/icon-192.png`, { headers: { "Cf-Access-Jwt-Assertion": reader } });
    assert.equal(png.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await png.arrayBuffer()).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  } finally {
    await target.dispose();
  }
});

test("Chrome finds an installable live reader using the signed-in manifest", {
  skip: process.env.CG_SIGNAL_BROWSER_SMOKE !== "1",
}, async () => {
  const { chromium } = await import("@playwright/test");
  const { runtime: target } = await createRuntime({ PRIVATE_PHONE_VIEW: "1", LIVE_GITHUB_RELEASE: "1" }, undefined,
    () => Response.json({ articles: [] }));
  let browser, localOrigin;
  const server = createServer(async (incoming, reply) => {
    try {
      // Stand in for Access: obtain the reader JWT only when the browser sent a session cookie.
      const signed = incoming.headers.cookie?.split(/;\s*/).includes("catalog_session=fixture");
      const response = await target.dispatchFetch(localOrigin + incoming.url, {
        method: incoming.method, headers: signed ? { "Cf-Access-Jwt-Assertion": reader } : {},
      });
      reply.writeHead(response.status, Object.fromEntries(response.headers));
      reply.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      reply.writeHead(500).end("Install test proxy failed");
    }
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    localOrigin = `http://127.0.0.1:${server.address().port}`;
    for (const path of ["/manifest.json", "/feed.json", "/api/v1/saved/feed"]) {
      assert.equal((await fetch(localOrigin + path)).status, 401);
    }
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.context().addCookies([{ name: "catalog_session", value: "fixture", url: localOrigin, httpOnly: true }]);
    await page.context().route(/^https:\/\/hattedpuppet\.github\.io\/cg-signal\/icon-(180|192|512)\.png$/, async route => {
      assert.equal((await route.request().allHeaders()).cookie, undefined);
      const file = new URL(route.request().url()).pathname.split("/").at(-1);
      await route.fulfill({ body: await readFile(new URL(`../../../static/${file}`, import.meta.url)), contentType: "image/png" });
    });
    await page.goto(localOrigin);
    const cdp = await page.context().newCDPSession(page);
    const { url, data, errors } = await cdp.send("Page.getAppManifest");
    assert.equal(url, `${localOrigin}/manifest.json`);
    assert.deepEqual(errors, []);
    const manifest = JSON.parse(data);
    assert.equal(manifest.id, "/");
    assert.equal(manifest.start_url, "/");
    assert.equal(manifest.display, "standalone");
    assert.deepEqual(manifest.icons.map(icon => icon.sizes), ["192x192", "512x512"]);
    assert.deepEqual((await cdp.send("Page.getInstallabilityErrors")).installabilityErrors, []);
    assert.equal(await page.locator("#install-button").count(), 0);
    assert.equal(await page.locator(".staging-context, a[href='./catalog']").count(), 0);
    assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("beforeinstallprompt", { cancelable: true }))), true);
    assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  } finally {
    try {
      await browser?.close();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    } finally {
      await target.dispose();
    }
  }
});

test("D1 separates bookmark-only rows beyond the 1250 most recent articles", async () => {
  const { runtime: target, db } = await createRuntime({ PRIVATE_PHONE_VIEW: "1" });
  try {
    await db.prepare(`WITH RECURSIVE series(n) AS (
      VALUES(1) UNION ALL SELECT n + 1 FROM series WHERE n < 1251
    ) INSERT INTO collector_materials
      (source_id, url, collector_id, source_name, title, published_at, lane, topic, topic_tags, software_tags, snapshot_at)
      SELECT 'fixture', 'https://example.test/' || n, 'fixture', 'Publisher', 'Story ' || n,
        CASE WHEN n = 1 THEN '2020-01-01T00:00:00Z' ELSE '2025-01-01T00:00:00Z' END,
        'Industry', 'News', '[]', '[]', '2025-01-01T00:00:00Z' FROM series`).run();
    await db.prepare("INSERT INTO catalog_bookmarks SELECT source_id, url FROM collector_materials WHERE title IN ('Story 1', 'Story 2')").run();
    const feed = await request("/feed.json", reader, { target });
    assert.equal(feed.articles.length, 1251);
    assert.deepEqual(feed.articles.filter(row => row.catalog_saved_only).map(row => row.title), ["Story 1"]);
    assert.equal(feed.articles.filter(row => row.saved).length, 2);
  } finally {
    await target.dispose();
  }
});

test("private mobile reader has the original controls and synchronizes saves without offline storage", {
  skip: process.env.CG_SIGNAL_BROWSER_SMOKE !== "1",
}, async () => {
  const { chromium, expect } = await import("@playwright/test");
  const { runtime: target } = await createRuntime({ PRIVATE_PHONE_VIEW: "1" });
  let browser, localOrigin, signedIn = true;
  const server = createServer(async (incoming, reply) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const headers = { ...incoming.headers };
      if (signedIn) headers["Cf-Access-Jwt-Assertion"] = reader;
      const res = await target.dispatchFetch(localOrigin + incoming.url, {
        method: incoming.method, body: chunks.length ? Buffer.concat(chunks) : undefined, headers, redirect: "manual",
      });
      reply.writeHead(res.status, Object.fromEntries(res.headers));
      reply.end(Buffer.from(await res.arrayBuffer()));
    } catch {
      reply.writeHead(500).end("Test proxy failed");
    }
  });
  try {
    await write(payload, collector, 200, target);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    localOrigin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(localOrigin);
    await expect(page.getByRole("heading", { name: "What is worth a look" })).toBeVisible();
    const cards = page.locator(".story-card:not(.skeleton)");
    await expect(cards).toHaveCount(2);
    await expect(page.locator("#pin-sync")).toHaveCount(0);
    assert.ok(!await page.evaluate(() => performance.getEntriesByType("resource")
      .some(entry => /pairing\.mjs|pin-sync\.mjs|cg-signal-pin-sync\./.test(entry.name))));
    await page.locator("[data-language-toggle]").click();
    await expect(page.locator('.catalog-links [download]')).toHaveText("保存した記事を書き出す");
    await expect(page.locator('.catalog-links [href="./catalog/saved/restore"]')).toHaveText("保存した記事を復元");
    await expect(page.locator(".private-boundary p")).toContainText("ログインした端末間で保存記事を同期します");
    await page.locator("[data-language-toggle]").click();
    await expect(page.locator('.catalog-links [download]')).toHaveText("Export saved");
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `horizontal overflow: ${width}px`);
    await page.getByRole("searchbox", { name: /search/i }).fill("背景制作");
    await expect(cards).toHaveCount(1);
    await expect(cards.first().getByRole("link", { name: /Houdini の背景制作/ })).toHaveAttribute("href", "https://catalog.example.test/houdini");
    const pin = cards.first().getByRole("button", { name: /^Pin / });
    await pin.scrollIntoViewIfNeeded();
    const beforePin = (await cards.first().boundingBox()).y;
    await pin.click();
    await expect(cards.first().getByRole("button", { name: /^Unpin / })).toBeVisible();
    await expect(page.locator("#bookmark-toast")).toHaveText("Saved to Pins.");
    await expect(page.locator("#bookmark-toast")).toHaveCSS("position", "fixed");
    assert.equal((await cards.first().boundingBox()).y, beforePin);
    await page.reload();
    await page.getByRole("button", { name: /Pinned/ }).click();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText("Houdini の背景制作");
    const storage = await page.evaluate(async () => ({ articles: localStorage.getItem("cg-signal-mobile:last-feed"),
      pinned: localStorage.getItem("cg-signal-mobile:pinned"), reading: sessionStorage.getItem("cg-signal-mobile:reading-session"),
      workers: (await navigator.serviceWorker.getRegistrations()).length }));
    assert.deepEqual(storage, { articles: null, pinned: null, reading: null, workers: 0 });
    await page.getByRole("button", { name: /Latest/ }).click();
    await page.route("**/feed.json", async route => {
      const current = await (await route.fetch()).json();
      const articles = current.articles.map(row => ({ ...row, saved: false }));
      articles.unshift({ ...articles[0], id: "incoming", title: "Incoming story", url: "https://catalog.example.test/incoming" });
      await route.fulfill({ json: { ...current, articles } });
    });
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.locator("#new-stories")).toBeVisible();
    await expect(cards).toHaveCount(2);
    await expect(page.locator("#pinned-total")).toHaveText("0");
    await expect(cards.filter({ hasText: "Houdini の背景制作" }).getByRole("button", { name: /^Pin / })).toBeEnabled();
    await page.unroute("**/feed.json");
    const d1Feed = await (await page.request.get(localOrigin + "/feed.json")).json();
    const recent = d1Feed.articles.map(row => ({ ...row, saved: false }));
    const archivedPin = { ...recent[0], id: "archive-only", source_id: "archive", catalog_saved_only: true, title: "Pinned from another device",
      published_at: "2020-01-01T00:00:00Z", url: "https://catalog.example.test/older", saved: true };
    const incoming = { ...recent[0], id: "fresh", title: "New story", url: "https://catalog.example.test/fresh" };
    let currentFeed = { ...d1Feed, generated_at: "2028-01-01T00:00:00Z", articles: [incoming, ...recent, archivedPin],
      sources: [...d1Feed.sources, { id: "archive", name: "Archived publisher" }] };
    await page.route("**/feed.json", route => route.fulfill({ json: currentFeed }));
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await expect(page.locator("#new-stories")).toHaveText("1 new story · Show latest");
    await page.getByRole("button", { name: /Pinned/ }).click();
    await page.locator('[data-source-option="archive"]').evaluate(button => button.click());
    await expect(page.locator('[data-source-option="archive"]')).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: /Latest/ }).click();
    await expect(page.locator('[data-source-option="All"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#new-stories")).toBeVisible();
    await expect(cards).toHaveCount(2);
    await page.getByRole("button", { name: /Pinned/ }).click();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText(archivedPin.title);
    currentFeed = { ...d1Feed, generated_at: "2027-01-01T00:00:00Z", articles: recent };
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.locator("#pinned-total")).toHaveText("0");
    await expect(cards).toHaveCount(0);
    currentFeed = { ...currentFeed, articles: [...recent, archivedPin] };
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText(archivedPin.title);
    await page.getByRole("button", { name: /Latest/ }).click();
    await expect(page.locator("#new-stories")).toBeHidden();
    await expect(cards).toHaveCount(2);
    await expect(cards.filter({ hasText: archivedPin.title })).toHaveCount(0);
    await page.unroute("**/feed.json");
    signedIn = false;
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.getByRole("link", { name: /Sign in again/ })).toBeVisible();
    await expect(cards).toHaveCount(0);
    assert.deepEqual(errors, []);
  } finally {
    try {
      await browser?.close();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    } finally {
      await target.dispose();
    }
  }
});

test("prepared public snapshot preserves article metadata, briefing, and protected thumbnails", async () => {
  const rehearsal = join(directory, "rehearsal");
  const manifest = python([
    "from pathlib import Path", "from test_catalog_preview import preview_fixture, SOURCES",
    "from cg_signal.catalog_preview import prepare_preview", `root = Path(${JSON.stringify(rehearsal)})`,
    "print(json.dumps(prepare_preview(preview_fixture(root), root / 'prepared', publishers=SOURCES)))",
  ]);
  assert.equal(manifest.thumbnail_assets, 1);
  const assets = join(rehearsal, "prepared", "assets");
  const batches = JSON.parse(await readFile(join(rehearsal, "prepared", "batches.json"), "utf8"));
  const baseline = JSON.parse(await readFile(join(rehearsal, "original", "feed.json"), "utf8"));
  const thumbnail = baseline.articles[0].image;
  const { runtime: target } = await createRuntime({ PRIVATE_PHONE_VIEW: "1" }, assets);
  let browser, server;
  try {
    for (const batch of batches) await write(batch, collector, 200, target);
    for (const path of ["/feed.json", "/briefing.json", `/${thumbnail}`, "/api/v1/saved/feed"]) {
      await request(path, undefined, { status: 401, target });
      await request(path, collector, { status: 401, target });
      const navigation = await target.dispatchFetch(`${origin}${path}`, { headers: { "Sec-Fetch-Mode": "navigate" } });
      assert.equal(navigation.status, 401);
    }
    await request("/batches.json", reader, { status: 404, target });
    await request("/manifest.json", undefined, { status: 401, target });
    assert.deepEqual(await request("/feed.json", reader, { target }), baseline);
    assert.deepEqual(await request("/briefing.json", reader, { target }),
      JSON.parse(await readFile(join(rehearsal, "original", "briefing.json"), "utf8")));
    const image = await target.dispatchFetch(`${origin}/${thumbnail}`, { headers: { "Cf-Access-Jwt-Assertion": reader } });
    assert.equal(image.headers.get("Content-Type"), "image/png");
    assert.equal(image.headers.get("Cache-Control"), "private, no-store");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), await readFile(join(rehearsal, "original", thumbnail)));
    const archived = { ...batches[0].records[0], source_id: "older-publisher", source_name: "Older studio", published_at: new Date(Date.parse(baseline.articles[0].published_at) + 1000).toISOString().replace("Z", "000+00:00"), title: "Saved beyond the latest snapshot", url: "https://code.blender.org/archive-test" };
    await write({ ...batches[0], records: [archived] }, collector, 200, target);
    const save = item => request("/api/v1/saved", reader, { target, method: "PUT", requestOrigin: origin,
      body: JSON.stringify({ source_id: item.source_id, url: item.url, saved: true }) });
    await save(batches[0].records[0]);
    await save(archived);
    assert.equal((await request("/api/v1/saved/feed", reader, { target })).articles.length, 2);
    for (const path of ["/desktop", "/desktop/", "/desktop/app.js", "/desktop/cloud-dashboard.mjs", "/desktop/domain.mjs", "/desktop/styles.css", "/desktop/language.mjs", "/desktop/daily-brief.mjs", "/desktop/daily-brief.css"]) {
      await request(path, undefined, { status: 401, target });
      await request(path, collector, { status: 401, target });
      const res = await target.dispatchFetch(`${origin}${path}`, { headers: { "Cf-Access-Jwt-Assertion": reader } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("Cache-Control"), "private, no-store");
      if (path === "/desktop") {
        const shell = await res.text();
        assert.match(shell, /desktop-sidebar/);
        assert.doesNotMatch(shell, /__CG_SIGNAL_API_TOKEN__/);
      }
    }
    for (const path of ["/api/state", "/api/history", "/api/sources", "/api/sources/test", "/api/sources/toggle"]) {
      await request(path, reader, { method: "POST", status: 404, target, body: "{}" });
    }

    if (process.env.CG_SIGNAL_BROWSER_SMOKE !== "1") return;
    const { chromium, expect } = await import("@playwright/test");
    let localOrigin;
    server = createServer(async (incoming, reply) => {
      try {
        const chunks = [];
        for await (const chunk of incoming) chunks.push(chunk);
        const res = await target.dispatchFetch(localOrigin + incoming.url, { method: incoming.method,
          body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual",
          headers: { ...incoming.headers, "Cf-Access-Jwt-Assertion": reader } });
        reply.writeHead(res.status, Object.fromEntries(res.headers));
        reply.end(Buffer.from(await res.arrayBuffer()));
      } catch { reply.writeHead(500).end("Test proxy failed"); }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    localOrigin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
    // Cross a month boundary even on the last evening of a month in UTC,
    // while keeping the fixture inside the three-month window in Japan.
    const later = new Date(Date.parse(baseline.generated_at) + 35 * 86400_000);
    for (const path of ["/desktop/", "/"]) {
      const readerPage = await browser.newPage({ timezoneId: "Asia/Tokyo",
        viewport: { width: path === "/" ? 390 : 1360, height: 844 } });
      await readerPage.clock.install({ time: later });
      await readerPage.goto(localOrigin + path + "?lang=ja");
      await expect(readerPage.locator("#notice")).toContainText("表示範囲を「過去3か月」に広げました");
      await readerPage.locator("[data-language-toggle]").click();
      await expect(readerPage.locator("#notice")).toContainText("Showing last 3 months instead.");
      await readerPage.close();
    }
    for (const path of ["/desktop/", "/?saved=1"]) {
      const stalled = await browser.newPage({ viewport: { width: 1360, height: 900 } });
      let release;
      const hold = new Promise(resolve => { release = resolve; });
      await stalled.route("**/feed.json", async route => {
        await hold;
        await route.fulfill({ status: 401 }).catch(() => {});
      });
      try {
        await stalled.goto(localOrigin + path, { waitUntil: "domcontentloaded" });
        if (path.startsWith("/desktop")) {
          const menu = stalled.locator("#sidebar-toggle");
          if (await menu.getAttribute("aria-expanded") !== "true") await menu.click();
          await stalled.getByRole("button", { name: /^Learning library/ }).click({ timeout: 4000 });
        }
        await expect(stalled.getByText(archived.title, { exact: true }).first()).toBeVisible();
      } finally { release(); }
      await expect(stalled.getByRole("link", { name: /Sign in again/ })).toBeVisible();
      await expect(stalled.getByText(archived.title, { exact: true })).toHaveCount(0);
      await stalled.close();
    }
    const earlyHistory = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    let allowSaved, failLatest;
    const savedGate = new Promise(resolve => { allowSaved = resolve; });
    const latestGate = new Promise(resolve => { failLatest = resolve; });
    await earlyHistory.route("**/api/v1/saved/feed", async route => { await savedGate; await route.continue(); });
    await earlyHistory.route("**/feed.json", async route => { await latestGate; await route.fulfill({ status: 503 }); });
    try {
      await earlyHistory.goto(localOrigin + "/desktop/", { waitUntil: "domcontentloaded" });
      const menu = earlyHistory.locator("#sidebar-toggle");
      if (await menu.getAttribute("aria-expanded") !== "true") await menu.click();
      await earlyHistory.getByRole("button", { name: /^Snapshot history/ }).click();
      allowSaved();
      const savedStory = earlyHistory.getByText(archived.title, { exact: true }).first();
      await expect(savedStory).toBeVisible();
      failLatest();
      await expect(earlyHistory.getByRole("button", { name: "Check for a newer snapshot" })).toBeEnabled();
      await expect(savedStory).toBeVisible();
    } finally {
      allowSaved();
      failLatest();
      await earlyHistory.close();
    }
    const releaseFirst = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    let deliverRelease, deliverSaves;
    const releaseReady = new Promise(resolve => { deliverRelease = resolve; });
    const savesReady = new Promise(resolve => { deliverSaves = resolve; });
    await releaseFirst.route("**/feed.json", async route => { await releaseReady; await route.continue(); }, { times: 1 });
    await releaseFirst.route("**/api/v1/saved/feed", async route => { await savesReady; await route.continue().catch(() => {}); });
    try {
      await releaseFirst.goto(localOrigin + "/desktop/", { waitUntil: "domcontentloaded" });
      const menu = releaseFirst.locator("#sidebar-toggle");
      if (await menu.getAttribute("aria-expanded") !== "true") await menu.click();
      await releaseFirst.getByRole("button", { name: /^Snapshot history/ }).click();
      deliverRelease();
      const historyCards = releaseFirst.locator(".story-card:not(.skeleton-card)");
      await expect(historyCards.filter({ hasText: baseline.articles[0].title })).toHaveCount(1);
      await expect(historyCards.filter({ hasText: archived.title })).toHaveCount(0);
      deliverSaves();
      await expect(historyCards).toHaveCount(3);
      const added = { ...baseline.articles[0], id: "manual-refresh", title: "Manual refresh story",
        url: "https://example.test/manual-refresh" };
      await releaseFirst.route("**/feed.json", route => route.fulfill({
        headers: { "X-CG-Signal-Snapshot": "1" }, json: { ...baseline, articles: [added, ...baseline.articles] },
      }));
      await releaseFirst.route("**/api/v1/saved/feed", route => route.fulfill({ status: 503 }));
      const failedSaves = releaseFirst.waitForResponse(res => res.url().endsWith("/api/v1/saved/feed") && res.status() === 503);
      await releaseFirst.getByRole("button", { name: "Check for a newer snapshot" }).click();
      await failedSaves;
      await expect(releaseFirst.locator("#user-state-status")).toContainText("Saved stories and source preferences are unavailable");
      await expect(historyCards.filter({ hasText: added.title })).toHaveCount(1);
      await releaseFirst.unroute("**/api/v1/saved/feed");
      let finishOldRead;
      const oldRead = new Promise(resolve => { finishOldRead = resolve; });
      await releaseFirst.route("**/api/v1/saved/feed", async route => {
        await oldRead;
        await route.fulfill({ json: { ...baseline, articles: [] } });
      }, { times: 1 });
      const refreshHistory = releaseFirst.getByRole("button", { name: "Check for a newer snapshot" });
      const reading = releaseFirst.waitForRequest("**/api/v1/saved/feed");
      await refreshHistory.click();
      await reading;
      try {
        await refreshHistory.click();
        await expect(releaseFirst.locator("#user-state-status")).toBeHidden();
        await expect(releaseFirst.locator("#saved-count")).toHaveText("2");
      } finally {
        const oldResponse = releaseFirst.waitForResponse("**/api/v1/saved/feed");
        finishOldRead();
        await (await oldResponse).finished();
      }
      await releaseFirst.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(releaseFirst.locator("#saved-count")).toHaveText("2");
      await expect(historyCards.filter({ hasText: archived.title })).toHaveCount(1);
    } finally {
      deliverRelease();
      deliverSaves();
      await releaseFirst.close();
    }
    const outage = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    await outage.route("**/feed.json", route => route.fulfill({ status: 503 }));
    await outage.goto(localOrigin + "/desktop/");
    const toggle = outage.locator("#sidebar-toggle");
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    const library = outage.getByRole("button", { name: /^Learning library/ });
    await expect(library).toBeEnabled();
    const outageCards = outage.locator(".story-card:not(.skeleton-card)");
    let finishRetry;
    const retry = new Promise(resolve => { finishRetry = resolve; });
    await outage.route("**/feed.json", async route => {
      await retry;
      await route.fulfill({ status: 503 });
    }, { times: 1 });
    const requested = outage.waitForRequest("**/feed.json");
    const refresh = outage.getByRole("button", { name: "Check for a newer snapshot" });
    await refresh.click();
    await requested;
    try {
      if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
      await library.click();
      await expect(outageCards).toHaveCount(2);
    } finally { finishRetry(); }
    await expect(refresh).toBeEnabled();
    await expect(outageCards).toHaveCount(2);
    await expect(outageCards.filter({ hasText: archived.title })).toHaveCount(1);
    await outage.unroute("**/feed.json");
    await outage.getByRole("button", { name: "Check for a newer snapshot" }).click();
    await expect(outage.locator("#history-count")).toHaveText("3");
    await outage.close();
    const desktop = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    const desktopErrors = [], puts = [];
    desktop.on("pageerror", error => desktopErrors.push(error.message));
    desktop.on("request", request => {
      if (request.method() === "PUT" && request.url().endsWith("/api/v1/saved")) puts.push(request.postDataJSON());
    });
    await desktop.clock.install();
    await desktop.goto(`${localOrigin}/desktop/`);
    await expect(desktop.getByText(/Private desktop preview · Reviewed snapshot/)).toBeVisible();
    await expect(desktop.getByRole("link", { name: /(?:Open )?Phone reader/i })).toHaveCount(0);
    const sidebar = desktop.locator("#sidebar-toggle");
    const setSidebar = async open => {
      if ((await sidebar.getAttribute("aria-expanded") === "true") !== open) await sidebar.click();
    };
    await setSidebar(false);
    const desktopStories = desktop.locator(".story-card:not(.skeleton-card)");
    await expect(desktopStories).toHaveCount(2);
    const rig = desktopStories.filter({ hasText: baseline.articles[0].title });
    await expect(rig).toContainText("Rigging and animation in Blender.");
    await expect.poll(() => rig.locator("img").evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    await rig.getByText("1 related report").click();
    await expect(rig.getByRole("link", { name: /Publisher follow-up/ })).toHaveAttribute("href", baseline.articles[1].url);
    assert.ok(await desktop.evaluate(() => document.documentElement.scrollWidth) <= 1360);
    const matchSearch = desktop.getByRole("searchbox");
    await matchSearch.fill("#blender rigging -houdini");
    await expect(desktopStories).toHaveCount(1);
    await matchSearch.fill("");
    const ensureSidebar = () => setSidebar(true);
    await desktop.locator("[data-language-toggle]").click();
    await expect(desktop.locator(".cloud-snapshot-label")).toContainText("非公開デスクトップ版");
    await ensureSidebar();
    await desktop.locator("#manage-sources").click();
    await expect(desktop.locator(".managed-source p").first()).toContainText("件");
    await expect(desktop.locator("#source-manager-panel")).not.toContainText(/Last success| stories/);
    await desktop.locator("#source-manager-close").click();
    await desktop.locator("[data-language-toggle]").click();
    await ensureSidebar();
    await desktop.getByRole("button", { name: /^Snapshot history/ }).click();
    await expect(desktop.getByRole("link", { name: "Search the full cloud catalog" })).toHaveAttribute("href", "/catalog");
    await expect(desktop.locator("#history-count")).toHaveText("3");
    await expect(desktop.locator('[data-source-id="older-publisher"] strong')).toHaveText("1");
    await desktop.locator('[data-source-id="older-publisher"]').click();
    await expect(desktopStories).toHaveCount(1);
    await expect(desktopStories.first()).toContainText(archived.title);
    await desktop.locator('[data-source-id="older-publisher"]').click();
    await matchSearch.fill("背景制作");
    await expect(desktopStories).toHaveCount(1);
    await expect(desktopStories.first()).toContainText(baseline.articles[1].title);
    await matchSearch.fill("");
    await ensureSidebar();
    await desktop.getByRole("button", { name: /^Latest signal/ }).click();
    await setSidebar(false);
    const second = desktopStories.filter({ hasText: baseline.articles[1].title });
    let capacityReached = true;
    await desktop.route("**/api/v1/saved", async route => {
      const intent = route.request().postDataJSON();
      if (intent.saved && capacityReached) return route.fulfill({ status: 409 });
      if (!intent.saved) capacityReached = false;
      return route.continue();
    });
    const saveSecond = second.getByRole("button", { name: "Save story" });
    await saveSecond.scrollIntoViewIfNeeded();
    const beforeSave = (await second.boundingBox()).y;
    await saveSecond.click();
    await expect(desktop.getByText(/Saved-item limit reached/)).toBeVisible();
    await expect(desktop.locator("#bookmark-toast")).toHaveCSS("position", "fixed");
    await expect(saveSecond).toBeEnabled();
    assert.equal((await second.boundingBox()).y, beforeSave);
    await setSidebar(true);
    await desktop.getByRole("button", { name: /^Learning library/ }).click();
    await setSidebar(false);
    await expect(desktop.getByText(archived.title)).toBeVisible();
    await expect(rig.getByRole("button", { name: "Remove from saved" })).toBeEnabled();
    await rig.getByRole("button", { name: "Remove from saved" }).click();
    await expect.poll(async () => (await request("/api/v1/saved", reader, { target })).saved.length).toBe(1);
    await ensureSidebar();
    await desktop.getByRole("button", { name: /^Latest signal/ }).click();
    await setSidebar(false);
    await desktop.unroute("**/api/v1/saved");
    let releaseA, releaseB;
    const heldA = new Promise(resolve => { releaseA = resolve; });
    const heldB = new Promise(resolve => { releaseB = resolve; });
    await desktop.route("**/api/v1/saved", async route => {
      await (route.request().postDataJSON().url === baseline.articles[1].url ? heldA : heldB);
      await route.continue();
    });
    try {
      await second.getByRole("button", { name: "Save story" }).click();
      await expect(second.getByRole("button", { name: "Save story" })).toBeDisabled();
      await setSidebar(true);
      await desktop.getByRole("link", { name: "Text catalog" }).click();
      await setSidebar(false);
      await rig.getByRole("button", { name: "Save story" }).click();
      releaseA();
      await expect(second.getByRole("button", { name: "Remove from saved" })).toBeEnabled();
      await expect(rig.getByRole("button", { name: "Save story" })).toBeDisabled();
      await expect(desktop).toHaveURL(`${localOrigin}/desktop/?lang=en`);
    } finally { releaseA(); releaseB(); }
    await expect(desktop).toHaveURL(`${localOrigin}/catalog`);
    await desktop.unroute("**/api/v1/saved");
    await expect.poll(async () => (await request("/api/v1/saved", reader, { target })).saved.length).toBe(3);
    assert.deepEqual(puts, [
      { source_id: baseline.articles[1].source_id, url: baseline.articles[1].url, saved: true },
      { source_id: baseline.articles[0].source_id, url: baseline.articles[0].url, saved: false },
      { source_id: baseline.articles[1].source_id, url: baseline.articles[1].url, saved: true },
      { source_id: baseline.articles[0].source_id, url: baseline.articles[0].url, saved: true },
    ]);
    await desktop.goto(`${localOrigin}/desktop/`);
    await expect(second.getByRole("button", { name: "Remove from saved" })).toBeEnabled();
    let releaseFirstRemoval;
    const firstRemoval = new Promise(resolve => { releaseFirstRemoval = resolve; });
    await desktop.route("**/api/v1/saved", async route => {
      if (route.request().postDataJSON().url === baseline.articles[1].url) return route.fulfill({ status: 503 });
      await firstRemoval;
      return route.continue();
    });
    try {
      await rig.getByRole("button", { name: "Remove from saved" }).click();
      await setSidebar(true);
      await desktop.getByRole("link", { name: "Text catalog" }).click();
      await setSidebar(false);
      await second.getByRole("button", { name: "Remove from saved" }).click();
      await expect(desktop.getByText(/Could not confirm the change/)).toBeVisible();
    } finally { releaseFirstRemoval(); }
    await expect(rig.getByRole("button", { name: "Save story" })).toBeEnabled();
    await expect(desktop.getByText(/Stayed here because a bookmark change was not confirmed/)).toBeVisible();
    await expect(desktop).toHaveURL(`${localOrigin}/desktop/`);
    await desktop.unroute("**/api/v1/saved");
    await desktop.route("**/api/v1/saved", async route => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.fulfill({ status: 503 }); // The write committed but acknowledgement was lost.
    });
    await second.getByRole("button", { name: "Remove from saved" }).click();
    await expect(desktop.getByText(/Could not confirm the change/)).toBeVisible();
    await expect(second.getByRole("button", { name: "Remove from saved" })).toBeEnabled();
    await desktop.unroute("**/api/v1/saved");
    await second.getByRole("button", { name: "Remove from saved" }).click();
    await expect(second.getByRole("button", { name: "Save story" })).toBeEnabled();
    assert.deepEqual(puts.slice(-2).map(put => put.saved), [false, false]);
    await saveSecond.scrollIntoViewIfNeeded();
    const beforeSuccess = (await second.boundingBox()).y;
    await saveSecond.click();
    await expect(second.getByRole("button", { name: "Remove from saved" })).toBeEnabled();
    await expect(desktop.locator("#bookmark-toast")).toHaveText("Saved to your Learning Library.");
    assert.equal((await second.boundingBox()).y, beforeSuccess);
    const remapped = { ...baseline, articles: baseline.articles.map((article, index) => index ? { ...article, id: "same-key-new-id" } : article) };
    await desktop.route("**/feed.json", route => route.fulfill({ headers: { "X-CG-Signal-Snapshot": "1" }, json: remapped }));
    await desktop.clock.fastForward(15 * 60 * 1000);
    const remappedCard = desktop.locator('[data-id="same-key-new-id"]');
    await expect(remappedCard.getByRole("button", { name: "Remove from saved" })).toBeEnabled();
    await desktop.unroute("**/feed.json");
    await ensureSidebar();
    await desktop.getByRole("button", { name: "Status", exact: true }).click();
    const statusDialog = desktop.getByRole("dialog", { name: "RSS source status" });
    await expect(statusDialog).toContainText("Available in snapshot");
    await expect(statusDialog.getByRole("button", { name: "Add source" })).toHaveCount(0);
    await desktop.locator("#source-manager-close").click();
    await desktop.setViewportSize({ width: 800, height: 900 });
    const compactTools = desktop.getByRole("navigation", { name: "Private catalog tools" });
    await expect(compactTools.getByRole("link", { name: "Sign out" })).toBeVisible();
    await expect(compactTools.getByRole("link", { name: "Restore saves" })).toBeVisible();
    await desktop.setViewportSize({ width: 1360, height: 900 });
    const mobileSaved = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await mobileSaved.goto(`${localOrigin}/?saved=1`);
    await expect(mobileSaved.locator(".story-card:not(.skeleton)").filter({ hasText: baseline.articles[1].title })).toBeVisible();
    await expect(mobileSaved.locator(".story-card:not(.skeleton)").filter({ hasText: baseline.articles[0].title })).toHaveCount(0);
    await mobileSaved.locator('[data-source-option="older-publisher"]').evaluate(button => button.click());
    await expect(mobileSaved.locator(".story-card:not(.skeleton)")).toHaveCount(1);
    await expect(mobileSaved.locator(".story-card:not(.skeleton)")).toContainText(archived.title);
    await mobileSaved.getByRole("button", { name: /Latest/ }).click();
    await expect(mobileSaved.locator('[data-source-option="All"]')).toHaveAttribute("aria-pressed", "true");
    await mobileSaved.close();
    const latestPhone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await latestPhone.goto(localOrigin);
    const latestPhoneCards = latestPhone.locator(".story-card:not(.skeleton)");
    await expect(latestPhoneCards).toHaveCount(2);
    const [firstRow, secondRow] = baseline.articles;
    const groupedPhoneFeed = { ...baseline, articles: [firstRow, secondRow,
      { ...secondRow, id: "new-hidden-secondary", ai_grouped_into: firstRow.id }] };
    const groupedLead = { ...firstRow, ai_group_lead: true, cloud_bookmarkable: false, lane: "Tech & Development",
      related: [{ title: secondRow.title, url: secondRow.url, source: secondRow.source,
        source_id: secondRow.source_id, published_at: secondRow.published_at }] };
    groupedPhoneFeed.articles[0] = { ...groupedLead, title: "Updated grouped private lead" };
    await latestPhone.route("**/feed.json", route => route.fulfill({ headers: { "X-CG-Signal-Snapshot": "1" }, json: groupedPhoneFeed }));
    await latestPhone.getByRole("button", { name: "Check for updates" }).click();
    await expect(latestPhoneCards.first().getByRole("heading")).toHaveText("Updated grouped private lead");
    await expect(latestPhoneCards).toHaveCount(2);
    await expect(latestPhone.locator("#new-stories")).toBeHidden();
    await expect(latestPhoneCards.first().locator(".pin-button")).toBeDisabled();
    await expect(latestPhoneCards.last().locator(".pin-button")).toBeEnabled();
    await latestPhone.unroute("**/feed.json");
    const aliases = [
      { ...secondRow, title: "Rigging guide", lane: "Tech & Development" },
      { ...secondRow, title: "Studio news", lane: "Industry", id: "same-bookmark-different-id" },
    ];
    await latestPhone.route("**/feed.json", route => route.fulfill({
      headers: { "X-CG-Signal-Snapshot": "1" }, json: { ...baseline, articles: aliases },
    }));
    await latestPhone.reload();
    const aliasButtons = latestPhoneCards.locator(".pin-button");
    await expect(aliasButtons.first()).toBeVisible();
    await expect(latestPhoneCards.locator('.pin-button[aria-pressed="true"]')).toHaveCount(2);
    // The fixture also includes one archived bookmark outside Latest.
    await expect(latestPhone.locator("#pinned-total")).toHaveText("2");
    await aliasButtons.first().click();
    await expect(latestPhoneCards.locator('.pin-button[aria-pressed="false"]')).toHaveCount(2);
    await expect(latestPhone.locator("#pinned-total")).toHaveText("1");
    await aliasButtons.last().click();
    await expect(latestPhone.locator("#pinned-total")).toHaveText("2");
    await expect(latestPhoneCards.locator('.pin-button[aria-pressed="true"]')).toHaveCount(2);
    await latestPhone.close();
    const savedCount = await desktop.locator("#saved-count").textContent();
    await desktop.route("**/feed.json", route => route.fulfill({
      headers: { "X-CG-Signal-Snapshot": "1" },
      json: { ...baseline, articles: aliases.map(row => ({ ...row, cloud_bookmarkable: false })) },
    }));
    await desktop.getByRole("button", { name: "Check for a newer snapshot" }).click();
    const removeAlias = desktopStories.getByRole("button", { name: "Remove from saved" });
    await expect(removeAlias).toHaveCount(2);
    await expect(desktop.locator("#saved-count")).toHaveText(savedCount);
    await ensureSidebar();
    await desktop.getByRole("button", { name: /^Learning library/ }).click();
    await matchSearch.fill("Rigging #is:saved");
    await expect(desktopStories).toHaveCount(1);
    await expect(desktopStories.first()).toContainText("Rigging guide");
    await matchSearch.fill("");
    await desktop.locator('[data-lane="Industry"]').press("Enter");
    await expect(desktopStories.first()).toContainText("Studio news");
    await desktop.locator('[data-lane="All"]').press("Enter");
    await ensureSidebar();
    await desktop.getByRole("button", { name: /^Latest signal/ }).click();
    await expect(removeAlias).toHaveCount(2);
    await removeAlias.first().click();
    await expect(desktopStories.locator(".save-button:disabled[aria-pressed=false]")).toHaveCount(2);
    await expect(desktop.locator("#saved-count")).toHaveText(String(Number(savedCount) - 1));
    await save(secondRow);
    await desktop.unroute("**/feed.json");
    const grouped = { ...baseline, articles: [groupedLead,
      { ...secondRow, lane: "Industry", ai_grouped_into: firstRow.id, cloud_bookmarkable: false }] };
    await desktop.route("**/feed.json", route => route.fulfill({ headers: { "X-CG-Signal-Snapshot": "1" }, json: grouped }));
    await desktop.getByRole("button", { name: "Check for a newer snapshot" }).click();
    await expect(desktopStories).toHaveCount(1);
    await expect(desktopStories.locator(".save-button")).toBeDisabled();
    await desktop.locator('[data-lane="Industry"]').click();
    await expect(desktopStories).toHaveCount(1);
    await expect(desktopStories).toContainText(secondRow.title);
    await expect(desktopStories.locator(".save-button")).toBeEnabled();
    await desktop.locator('[data-lane="All"]').click();
    await ensureSidebar();
    await desktop.getByRole("button", { name: /^Learning library/ }).click();
    await expect(second.getByRole("button", { name: "Remove from saved" })).toBeEnabled();
    await desktop.unroute("**/feed.json");
    await desktop.route("**/api/v1/saved/feed", route => route.fulfill({ status: 401 }));
    await desktop.getByRole("button", { name: "Check for a newer snapshot" }).click();
    await expect(desktop.getByRole("link", { name: "Sign in again" })).toBeVisible();
    await expect(desktopStories).toHaveCount(0);
    assert.deepEqual(desktopErrors, []);
    await desktop.close();
    await save(batches[0].records[0]);
    await request("/api/v1/saved", reader, { target, method: "PUT", requestOrigin: origin,
      body: JSON.stringify({ source_id: baseline.articles[1].source_id, url: baseline.articles[1].url, saved: false }) });

    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.goto(localOrigin);
    await expect(page.getByText("Private preview · A reviewed public feed snapshot, not live collection.")).toBeVisible();
    const cards = page.locator(".story-card:not(.skeleton)");
    await expect(cards).toHaveCount(2);
    const first = cards.filter({ hasText: baseline.articles[0].title });
    await expect(first).toContainText("Rigging and animation in Blender.");
    await expect(first.getByRole("button", { name: /^Unpin / })).toBeVisible();
    await expect.poll(() => first.locator("img").evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    await first.getByText("Related coverage (1)").click();
    await expect(first.getByRole("link", { name: "Publisher follow-up" })).toHaveAttribute("href", baseline.articles[1].url);
    await expect(page.getByText("Saved beyond the latest snapshot")).toHaveCount(0);
    await page.getByRole("button", { name: /Pinned/ }).click();
    await expect(cards.first()).toContainText("Saved beyond the latest snapshot");
    await expect(page.getByRole("link", { name: "Morning briefing JSON" })).toHaveAttribute("href", "./briefing.json");
    await page.route("**/feed.json", route => route.fulfill({ status: 503 }));
    const refreshPins = page.getByRole("button", { name: "Check for updates" });
    await save(baseline.articles[1]);
    await refreshPins.click();
    await expect(page.locator("#pinned-total")).toHaveText("3");
    await expect(cards).toHaveCount(3);
    await request("/api/v1/saved", reader, { target, method: "PUT", requestOrigin: origin,
      body: JSON.stringify({ source_id: baseline.articles[1].source_id, url: baseline.articles[1].url, saved: false }) });
    await refreshPins.click();
    await expect(cards).toHaveCount(2);
    await page.goto(localOrigin + "/?saved=1");
    await expect(cards).toHaveCount(2);
    await expect(page.locator("#pinned-total")).toHaveText("2");
    await page.unroute("**/feed.json");
    await refreshPins.click();
    await expect(first.getByRole("button", { name: /^Unpin / })).toBeVisible();
    await page.goto(localOrigin);
    let releaseSaves;
    const holdSaves = new Promise(resolve => { releaseSaves = resolve; });
    await page.route("**/api/v1/saved/feed", async route => { await holdSaves; await route.fulfill({ status: 503 }); });
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(cards).toHaveCount(2);
      await expect(first.getByRole("button", { name: /^Pin / })).toBeDisabled();
      await expect(page.getByText("Saved articles are temporarily unavailable.", { exact: false })).toHaveCount(0);
    } finally { releaseSaves(); }
    await expect(page.getByText("Saved articles are temporarily unavailable.", { exact: false })).toBeVisible();
    await expect(first.getByRole("button", { name: /^Pin / })).toBeDisabled();
    const selectedSource = page.locator('[data-source-option]').filter({ hasText: baseline.articles[0].source }).first();
    await selectedSource.evaluate(button => button.click());
    await expect(page.locator("#filter-drawer-summary")).toContainText(baseline.articles[0].source);
    await page.unroute("**/api/v1/saved/feed");
    await page.route("**/api/v1/saved/feed", route => route.fulfill({ status: 401 }));
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.getByRole("link", { name: /Sign in again/ })).toBeVisible();
    await expect(cards).toHaveCount(0);
    await expect(page.locator("#filter-drawer-summary")).not.toContainText(baseline.articles[0].source);
    await page.unroute("**/api/v1/saved/feed");

    for (const firstFailure of ["saved", "feed"]) {
      await page.goto(`${localOrigin}/?saved=1`, { waitUntil: "domcontentloaded" });
      const oldSave = page.getByText("Saved beyond the latest snapshot");
      await expect(oldSave).toBeVisible();
      let releaseOther;
      const otherFailure = new Promise(resolve => { releaseOther = resolve; });
      await page.route("**/api/v1/saved/feed", async route => {
        if (firstFailure === "feed") await otherFailure;
        await route.fulfill({ status: 401 }).catch(() => {});
      });
      await page.route("**/feed.json", async route => {
        if (firstFailure === "saved") await otherFailure;
        await route.fulfill({ status: 503 }).catch(() => {});
      });
      try {
        await page.getByRole("button", { name: "Check for updates" }).click();
        if (firstFailure === "feed") {
          await expect(page.getByText(/Live refresh unavailable/)).toBeVisible();
          await expect(oldSave).toBeVisible();
          releaseOther();
        }
        await expect(page.getByRole("link", { name: /Sign in again/ })).toBeVisible();
        await expect(oldSave).toHaveCount(0);
        assert.ok((await page.locator("[data-lane] strong").allTextContents()).every(count => count === "0"));
        await expect(page.locator("#filter-drawer-summary")).toContainText("All types · All categories · All sources");
      } finally {
        releaseOther();
        await page.unroute("**/feed.json");
        await page.unroute("**/api/v1/saved/feed");
      }
    }
    const extra = Array.from({ length: 50 }, (_, i) => ({ ...baseline.articles[0], id: `zz-scrolled-${String(i).padStart(2, "0")}`, title: `Scrolling article ${i}`,
      url: `${baseline.articles[0].url}-${i}`, image: "", related: [] }));
    await page.route("**/feed.json", route => route.fulfill({ headers: { "X-CG-Signal-Snapshot": "1" },
      json: { ...baseline, articles: [...baseline.articles, ...extra], unique_count: baseline.articles.length + extra.length } }));
    await page.goto(localOrigin, { waitUntil: "domcontentloaded" });
    // Wait for the first bookmark reconciliation before measuring an anchor.
    await expect(first.getByRole("button", { name: /^Unpin / }).first()).toBeEnabled();
    const anchor = page.locator('[data-article-id="zz-scrolled-20"]');
    await anchor.evaluate(element => element.scrollIntoView({ block: "center", behavior: "instant" }));
    const top = () => anchor.evaluate(element => element.getBoundingClientRect().top);
    const before = await top();
    await page.locator('[data-view="pinned"]').click();
    await page.locator('[data-view="latest"]').click();
    await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(3);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("cg-signal-mobile:reading-session")), null);
  } finally {
    try {
      await browser?.close();
      if (server?.listening) await new Promise(resolve => server.close(resolve));
    } finally { await target.dispose(); }
  }
});

test("a recorded public release can be read and indexed through the protected Worker", {
  skip: !process.env.CG_SIGNAL_PARITY_PREPARED || !process.env.CG_SIGNAL_PARITY_ORIGINAL,
}, async () => {
  const prepared = process.env.CG_SIGNAL_PARITY_PREPARED;
  const manifest = JSON.parse(await readFile(join(prepared, "manifest.json"), "utf8"));
  const batches = JSON.parse(await readFile(join(prepared, "batches.json"), "utf8"));
  const baseline = JSON.parse(await readFile(join(process.env.CG_SIGNAL_PARITY_ORIGINAL, "feed.json"), "utf8"));
  const { runtime: target, db: database } = await createRuntime({ PRIVATE_PHONE_VIEW: "1" }, join(prepared, "assets"));
  try {
    assert.equal(manifest.missing_previews, 0, "collect the original thumbnail assets for this comparison");
    for (const batch of batches) assert.equal((await write(batch, collector, 200, target)).changed, batch.records.length);
    for (const batch of batches) assert.equal((await write(batch, collector, 200, target)).changed, 0);
    assert.equal(await database.prepare("SELECT count(*) AS n FROM collector_materials").first("n"), baseline.articles.length);
    const { results } = await database.prepare(catalogRowsSql).all();
    const columns = Object.keys(batches[0].records[0]).concat("snapshot_at");
    const d1Export = join(directory, "snapshot-d1-rows.json");
    await writeFile(d1Export, JSON.stringify([{ success: true, results: { columns, rows: results.map(row => columns.map(key => row[key])) } }]));
    const fingerprint = createHash("sha256").update(await readFile(join(prepared, "manifest.json"))).digest("hex");
    assert.deepEqual(python([
      "from pathlib import Path", "from cg_signal.catalog_preview_upload import reconcile_preview",
      `print(json.dumps(reconcile_preview(Path(${JSON.stringify(resolve(prepared))}), '${fingerprint}', Path(${JSON.stringify(d1Export)}))))`,
    ]), { matched: baseline.articles.length, unchanged_outside_snapshot: 0 });
    assert.deepEqual(await request("/feed.json", reader, { target }), baseline);
    const briefing = await request("/briefing.json", reader, { target });
    assert.equal(briefing.feed_article_count, baseline.articles.length);
    for (const path of ["/feed.json", "/briefing.json", `/${baseline.articles.find(row => row.image).image}`]) {
      await request(path, undefined, { status: 401, target });
    }
    if (process.env.CG_SIGNAL_BROWSER_SMOKE !== "1") return;
    const { chromium, expect } = await import("@playwright/test");
    const proxy = createServer(async (req, reply) => {
      try {
        const response = await target.dispatchFetch(`http://${req.headers.host}${req.url}`, {
          headers: { ...req.headers, "Cf-Access-Jwt-Assertion": reader }, redirect: "manual",
        });
        reply.writeHead(response.status, Object.fromEntries(response.headers));
        reply.end(Buffer.from(await response.arrayBuffer()));
      } catch { reply.writeHead(500).end("Test proxy failed"); }
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    let desktopBrowser;
    try {
      desktopBrowser = await chromium.launch();
      const application = `http://127.0.0.1:${proxy.address().port}`;
      const rollover = new Date(Date.parse(baseline.generated_at));
      rollover.setUTCDate(1);
      rollover.setUTCMonth(rollover.getUTCMonth() + 1);
      rollover.setUTCHours(12, 0, 0, 0);
      const page = await desktopBrowser.newPage({ viewport: { width: 1440, height: 950 }, timezoneId: "Asia/Tokyo" });
      await page.clock.install({ time: rollover });
      await page.goto(`${application}/desktop`);
      await expect(page.getByText(/No articles in the selected publication period/)).toBeVisible();
      await expect(page.getByRole("button", { name: "Last 3 months" })).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".story-card:not(.skeleton-card)").first()).toBeVisible();
      await page.getByRole("button", { name: "All current" }).click();
      const cards = page.locator(".story-card:not(.skeleton-card)");
      const { articleIsPublishable } = await import("../../../static/domain.mjs");
      const expected = baseline.articles.filter(article => articleIsPublishable(article))
        .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at) || a.id.localeCompare(b.id));
      await expect(page.locator("#visible-count")).toHaveText(`${expected.length} stories`);
      await expect(cards).toHaveCount(Math.min(48, expected.length));
      if (expected.length > 49) {
        const more = page.locator("#more-latest");
        await more.evaluate(button => button.focus({ preventScroll: true }));
        await page.keyboard.press("Enter");
        await expect(cards.nth(48)).toBeFocused();
        await expect(cards.nth(48)).toHaveClass(/is-keyboard-active/);
        await page.keyboard.press("j");
        await expect(cards.nth(49)).toHaveClass(/is-keyboard-active/);
      }
      while (await cards.count() < expected.length) await page.locator("#more-latest").evaluate(button => button.click());
      assert.deepEqual(await cards.evaluateAll(elements => elements.map(card => card.dataset.id)), expected.map(article => article.id));
      await expect(page.locator("#more-latest")).toBeHidden();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 1440);
      if (process.env.CG_SIGNAL_DESKTOP_SCREENSHOT) await page.screenshot({ path: process.env.CG_SIGNAL_DESKTOP_SCREENSHOT });
      const style = await (await page.request.get(`${application}/desktop/styles.css`)).text();
      const originalCss = await readFile(new URL("../../../static/styles.css", import.meta.url), "utf8");
      assert.ok(style.replaceAll("\r\n", "\n").startsWith(originalCss.replaceAll("\r\n", "\n")));
      const panelStart = await page.locator(".main-panel").evaluate(panel => panel.getBoundingClientRect().left);
      if (await page.locator("#sidebar-toggle").getAttribute("aria-expanded") === "false") await page.locator("#sidebar-toggle").click();
      assert.equal(await page.locator(".main-panel").evaluate(panel => panel.getBoundingClientRect().left), panelStart,
        "the original desktop overlay sidebar does not move the grid");
      await page.getByRole("button", { name: /^Snapshot history/ }).click();
      await expect(cards).toHaveCount(60);
      await page.getByRole("button", { name: /^Load more/ }).click();
      await expect(cards).toHaveCount(120);
      const phone = await desktopBrowser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, timezoneId: "Asia/Tokyo" });
      await phone.clock.install({ time: rollover });
      await phone.goto(application);
      await expect(phone.getByText(/No articles in the selected publication period/)).toBeVisible();
      await expect(phone.locator(".story-card:not(.skeleton)").first()).toBeVisible();
    } finally {
      await desktopBrowser?.close();
      await new Promise(resolve => proxy.close(resolve));
    }
  } finally { await target.dispose(); }
});

test("only the owner can modify saved items; export and additive restore preserve article keys", async () => {
  const savedApi = "/api/v1/saved";
  const [blender, houdini] = payload.records.map(({ source_id, url }) => ({ source_id, url }));
  const put = (key, saved, requestOrigin, status = 200, token = reader) => request(savedApi, token, {
    method: "PUT", body: JSON.stringify({ ...key, saved }), requestOrigin, status,
  });
  await request(savedApi, collector, { status: 401 });
  await put(blender, true, origin, 401, collector);
  await put(blender, true, undefined, 403);
  await put(blender, true, "https://unrelated.example.test", 403);
  await put({ ...blender, url: "https://catalog.example.test/unknown" }, true, origin, 404);
  await put(blender, true, origin);
  await put(blender, true, origin);
  const exported = await request(savedApi, reader);
  assert.deepEqual(exported, { version: 1, saved: [blender] });
  const restore = (saved, status = 200) => request(`${savedApi}/restore`, reader, {
    method: "POST", body: JSON.stringify({ version: 1, saved }), requestOrigin: origin, status,
  });
  await restore([houdini, { ...blender, url: "https://catalog.example.test/unknown" }], 409);
  assert.deepEqual(await request(savedApi, reader), exported);
  assert.deepEqual(await restore([houdini]), { received: 1, added: 1 });
  assert.deepEqual(await restore(exported.saved), { received: 1, added: 0 });
  assert.deepEqual(await request(savedApi, reader), { version: 1, saved: [houdini, blender] });
  await put(blender, false, origin);
  assert.deepEqual(await restore(exported.saved), { received: 1, added: 1 });
  assert.deepEqual(await request(savedApi, reader), { version: 1, saved: [houdini, blender] });
});

test("first import: exact scope, independent backup, replay, and rollback to a fresh D1", async () => {
  const plan = python([
    "import base64", "from cg_signal.catalog_import_plan import plan_first_import",
    "snapshot = collector_snapshot()", "first = snapshot['articles'][0]",
    "snapshot.update(generated_at='2025-11-02T06:00:00Z', articles=[" +
      "{**first, 'title': 'Updated Blender workflow'}, " +
      "{**first, 'id': 'new-fixture', 'title': 'New Blender example', 'url': 'https://catalog.example.test/new'}, " +
      "{**first, 'url': 'https://catalog.example.test/link?ignored=1'}, " +
      "{**first, 'source_id': 'unapproved', 'note': 'omit this'}])",
    "plan=plan_first_import(snapshot, approved_hosts={'catalog-test': frozenset({'catalog.example.test'})})",
    "print(json.dumps({'manifest': plan['manifest'], 'payload': base64.b64encode(plan['payload']).decode('ascii')}))",
  ]);
  const bytes = Buffer.from(plan.payload, "base64");
  assert.equal(bytes.length, plan.manifest.payload_bytes);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), plan.manifest.payload_sha256);
  assert.equal(plan.manifest.records, 2);
  assert.deepEqual(plan.manifest.excluded, { link_out_of_scope: 1, source_not_approved: 1 });
  const [candidate] = JSON.parse(bytes);
  const stage = await createRuntime();
  let restored;
  try {
    assert.deepEqual(await write(payload, collector, 200, stage.runtime), { received: 2, changed: 2 });
    const backup = makeCatalogBackup((await stage.db.prepare(catalogRowsSql).all()).results);
    assert.equal(backup.count, 2);
    const persisted = JSON.parse(JSON.stringify(backup));
    const corrupt = structuredClone(persisted);
    corrupt.records[0].title = "Unexpected alteration";
    assert.throws(() => catalogRestoreBatches(corrupt), /integrity check failed/);

    assert.deepEqual(await write(candidate, collector, 200, stage.runtime), { received: 2, changed: 2 });
    assert.deepEqual(await write(candidate, collector, 200, stage.runtime), { received: 2, changed: 0 });
    const staged = makeCatalogBackup((await stage.db.prepare(catalogRowsSql).all()).results);
    assert.equal(staged.count, 3);
    assert.notEqual(staged.sha256, backup.sha256);
    assert.deepEqual((await request(`${readRoute}?q=Blender`, reader, { target: stage.runtime })).materials.map(row => row.title),
      ["New Blender example", "Updated Blender workflow"]);

    restored = await createRuntime();
    for (const batch of catalogRestoreBatches(persisted)) await write(batch, collector, 200, restored.runtime);
    assert.deepEqual(makeCatalogBackup((await restored.db.prepare(catalogRowsSql).all()).results), backup);
    assert.equal((await request(`${readRoute}?q=Blender`, reader, { target: restored.runtime })).materials[0].title,
      "Blender rigging workflow");
    assert.equal((await request(`${readRoute}?q=背景制作`, reader, { target: restored.runtime })).materials.length, 1);
    assert.equal(makeCatalogBackup((await stage.db.prepare(catalogRowsSql).all()).results).sha256, staged.sha256);
  } finally {
    try { await restored?.runtime.dispose(); } finally { await stage.runtime.dispose(); }
  }
});
