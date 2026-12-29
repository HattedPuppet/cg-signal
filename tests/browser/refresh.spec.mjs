import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { once } from "node:events";

// Playwright routing disables the browser HTTP cache. Use real loopback
// responses, with the public reader redirecting to a second origin like Pages.
test("public reader revalidates redirected feeds through its service worker", async ({ page, context }) => {
  const checks = [];
  const violations = [];
  await page.exposeFunction("recordPolicyViolation", name => violations.push(name));
  await page.addInitScript(() => {
    addEventListener("securitypolicyviolation", event => window.recordPolicyViolation(event.effectiveDirective));
  });
  const publicHeaders = readFileSync(new URL("../../cloudflare/public/_headers", import.meta.url), "utf8");
  let version = 1;
  const release = createServer((req, res) => {
    const etag = `"release-${version}"`;
    const status = req.headers["if-none-match"] === etag ? 304 : 200;
    checks.push(status);
    res.writeHead(status, {
      "Access-Control-Allow-Origin": "*", "Cache-Control": "max-age=600", ETag: etag,
      "Content-Type": "application/json",
    });
    if (status === 304) return res.end();
    const now = new Date().toISOString();
    res.end(JSON.stringify({
      feed_schema_version: 2, generated_at: now, sources: [{ id: "fixture", name: "Fixture" }],
      articles: [{
        id: "test", source_id: "fixture", source: "Fixture", title: `Release ${version}`,
        published_at: now, url: "https://example.test/story", summary: "News",
        lane: "Tech & Development", software_group: "Blender", accent: "#123456",
      }],
    }));
  });
  const files = new Map();
  for (const [dir, names] of Object.entries({
    "mobile/site": ["index.html", "app.js", "feed-list.mjs", "pairing.mjs", "styles.css", "sw.js", "manifest.json"],
    static: ["domain.mjs", "mobile-view.mjs", "language.mjs", "reader-controls.mjs", "pins.mjs", "pin-sync.mjs", "devices.mjs", "icon-192.png", "icon-512.png"],
  })) {
    for (const name of names) files.set("/" + name, readFileSync(new URL(`../../${dir}/${name}`, import.meta.url)));
  }
  const reader = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/feed.json") {
      res.writeHead(302, { Location: `http://127.0.0.1:${release.address().port}/feed.json` });
      return res.end();
    }
    const file = path === "/" ? "/index.html" : path;
    if (!files.has(file)) return res.writeHead(404).end();
    const type = { html: "text/html", js: "text/javascript", mjs: "text/javascript", css: "text/css", png: "image/png", json: "application/json" };
    res.setHeader("Content-Type", type[file.split(".").pop()] || "application/octet-stream");
    // The release origin is the only substitution in both enforced policies.
    const local = text => text.replaceAll("https://hattedpuppet.github.io/cg-signal", `http://127.0.0.1:${release.address().port}`);
    for (const [, name, value] of local(publicHeaders).matchAll(/^ +([\w-]+): (.+)$/gm)) res.setHeader(name, value);
    res.end(file === "/index.html" ? local(files.get(file).toString()) : files.get(file));
  });
  try {
    await once(release.listen(0, "127.0.0.1"), "listening");
    await once(reader.listen(0, "127.0.0.1"), "listening");
    await page.addInitScript(() => {
      // An unrelated cache must not be swallowed on activation or used
      // for offline navigation to the language-specific reader.
      window.otherCache = caches.open("unrelated").then(async cache => {
        await cache.put("./?lang=ja", new Response("other app", { headers: { "Content-Type": "text/html" } }));
      });
    });
    const response = await page.goto(`http://127.0.0.1:${reader.address().port}/`);
    expect(response.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(response.headers()["x-frame-options"]).toBe("DENY");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
    expect(response.headers()["referrer-policy"]).toBe("no-referrer");
    await page.evaluate(() => window.otherCache);
    await expect(page.locator("#story-list")).toContainText("Release 1");
    expect(await page.locator(".story-card").first().evaluate(card =>
      getComputedStyle(card).getPropertyValue("--story-accent").trim())).toBe("#123456");
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const refresh = page.locator("#refresh-feed");
    await refresh.click();
    await expect(refresh).toBeEnabled();
    expect(checks).toEqual([200, 304]);
    await expect(page.locator("#update-status")).toContainText("Feed published");

    version++;
    await refresh.click();
    await expect(page.locator("#story-list")).toContainText("Release 2");
    expect(checks).toEqual([200, 304, 200]);

    await page.evaluate(() => localStorage.removeItem("cg-signal-mobile:last-feed"));
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator("#update-status")).toContainText("Offline copy");
    await expect(page.locator("#story-list")).toContainText("Release 2");
    await expect(page.locator(".bottom-nav button small")).toHaveText(["Latest", "Pinned"]);
    await page.locator('[data-pin-id="test"]').click();
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await page.locator("[data-language-toggle]").click();
    await page.reload();
    await expect(page.locator("#story-list")).toContainText("Release 2");
    await expect(page.locator("#update-status")).toContainText("オフライン版");
    expect(await page.evaluate(() => caches.has("unrelated"))).toBe(true);
    await expect(page.locator(".bottom-nav button small")).toHaveText(["新着", "ピン留め"]);
    await page.locator('[data-view="pinned"]').click();
    await expect(page.locator('[data-pin-id="test"]')).toHaveAttribute("aria-pressed", "true");
    await page.locator('[data-view="latest"]').click();
    await page.goto(new URL("index.html?lang=ja", page.url()).href);
    await expect(page.locator("#update-status")).toContainText("オフライン版");
    await page.locator("[data-language-toggle]").click();
    await page.reload();
    await expect(page.locator("#update-status")).toContainText("Offline copy");
    await expect(page.locator("#story-list")).toContainText("Release 2");
    expect(violations).toEqual([]);
  } finally {
    reader.close();
    release.close();
  }
});
