import { test, expect, devices } from "@playwright/test";
import * as pinWorker from "../../cloudflare/lab/src/pin-sync.ts";
import { pinStoreFixture } from "../support/pin-store.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HELPER_PATH = join(dirname(fileURLToPath(import.meta.url)), "serve_smoke.py");
const PYTHON = process.env.PYTHON || "python";
const STARTUP_TIMEOUT_MS = 15_000;
const SHUTDOWN_TIMEOUT_MS = 10_000;
const { defaultBrowserType: _defaultBrowserType, ...PIXEL_7 } = devices["Pixel 7"];

let helper;
let fixtureUrls;
let helperStderr = "";

function startFixtureServers() {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(PYTHON, [HELPER_PATH], {
      cwd: PROJECT_ROOT,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    helper = child;
    let stdout = "";
    let settled = false;
    const startupTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      rejectPromise(new Error(`Timed out starting smoke fixture servers.\n${helperStderr}`));
    }, STARTUP_TIMEOUT_MS);

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      helperStderr += chunk;
      if (helperStderr.length > 20_000) helperStderr = helperStderr.slice(-20_000);
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      const newline = stdout.indexOf("\n");
      if (newline < 0 || settled) return;
      const line = stdout.slice(0, newline).trim();
      try {
        const parsed = JSON.parse(line);
        if (!parsed.desktop_url || !parsed.mobile_url) throw new Error("fixture URLs are missing");
        settled = true;
        clearTimeout(startupTimer);
        resolvePromise(parsed);
      } catch (error) {
        settled = true;
        clearTimeout(startupTimer);
        child.kill();
        rejectPromise(new Error(`Invalid smoke fixture startup line: ${line}\n${error}\n${helperStderr}`));
      }
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(startupTimer);
      rejectPromise(new Error(`Could not start smoke fixture helper: ${error}\n${helperStderr}`));
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(startupTimer);
      rejectPromise(new Error(`Smoke fixture helper exited before startup (${code ?? signal}).\n${helperStderr}`));
    });
  });
}

async function stopFixtureServers() {
  if (!helper) return;
  const child = helper;
  helper = null;
  child.stdin.end("\n");
  await new Promise((resolvePromise) => {
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      child.kill();
      resolvePromise();
    }, SHUTDOWN_TIMEOUT_MS);
    child.once("exit", () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolvePromise();
    });
  });
}

async function installBrowserGuards(page) {
  const pageErrors = [];
  const unexpectedHttp = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await page.context().route("**/*", async (route) => {
    const requestUrl = new URL(route.request().url());
    if (["http:", "https:"].includes(requestUrl.protocol) && requestUrl.hostname !== "127.0.0.1") {
      unexpectedHttp.push(requestUrl.href);
      await route.abort();
      return;
    }
    await route.continue();
  });
  return { pageErrors, unexpectedHttp };
}

async function expectCleanBrowser(guards) {
  expect(guards.unexpectedHttp, `unexpected HTTP(S) requests: ${guards.unexpectedHttp.join(", ")}`).toEqual([]);
  expect(guards.pageErrors.map((error) => error.stack || error.message), "page errors").toEqual([]);
}

async function readDesktopState(page) {
  return page.evaluate(async () => {
    const token = document.querySelector('meta[name="cg-signal-api-token"]').content;
    const response = await fetch("/api/state", {
      headers: { "X-CG-Signal-Token": token },
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`State read failed (${response.status})`);
    return response.json();
  });
}

test.beforeAll(async () => {
  fixtureUrls = await startFixtureServers();
});

test.afterAll(async () => {
  await stopFixtureServers();
});

test("desktop dashboard serves and persists the fixture workflow", async ({ page }) => {
  const guards = await installBrowserGuards(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem("cg-signal:legacy-state", "must be removed");
    localStorage.setItem("cg-signal:theme", "paper");
  });
  await page.goto(fixtureUrls.desktop_url, { waitUntil: "domcontentloaded" });

  const token = await page.locator('meta[name="cg-signal-api-token"]').getAttribute("content");
  expect(token).toBeTruthy();
  expect(token).not.toBe("__CG_SIGNAL_API_TOKEN__");
  await expect(page.locator("#stories")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("#story-grid .story-card")).toHaveCount(2);
  await expect(page.locator("#story-grid .skeleton-card")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("cg-signal:legacy-state"))).toBeNull();

  const cards = page.locator("#story-grid .story-card");
  await page.locator("#search-input").fill("Unreal");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Unreal Engine Rendering Techniques");
  await page.locator("[data-language-toggle]").click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await expect(page.locator("#sidebar-toggle")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#sidebar-toggle")).toHaveAccessibleName("ナビゲーションを開く");
  await expect(page.locator("#sidebar-toggle")).toHaveAttribute("title", "ナビゲーションを開く");
  await expect(page.locator("#search-input")).toHaveValue("Unreal");
  await expect(page.locator("[data-open-brief], #daily-brief")).toHaveCount(0);
  await expect(cards.first()).toContainText("レンダリング・シェーダー");
  await expect(cards.first()).toContainText("Unreal Engine Rendering Techniques");
  await page.locator("[data-language-toggle]").click();
  await expect(page.locator("#sidebar-toggle")).toHaveAccessibleName("Show navigation panel");
  await expect(page.locator("#search-input")).toHaveValue("Unreal");
  await page.keyboard.press("Control+k");
  await expect(page.locator("#search-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#search-input")).toHaveValue("");
  await expect(cards).toHaveCount(2);

  const stateResponse = page.waitForResponse(
    (response) => response.url().endsWith("/api/state") && response.request().method() === "POST",
  );
  await page.locator('[data-id="smoke-blender-article"] [data-save-id="smoke-blender-article"]').click();
  expect((await stateResponse).status()).toBe(200);
  if (await page.locator("#sidebar-toggle").getAttribute("aria-expanded") === "false") {
    await page.locator("#sidebar-toggle").click();
  }
  await expect(page.locator("#sidebar-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#desktop-sidebar")).toBeVisible();
  await page.locator('[data-view="saved"]').click();
  await expect(page.locator("#stories")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator('[data-id="smoke-blender-article"]')).toContainText("Blender Lighting Workflow");
  await expect(page.locator('textarea[data-note-id="smoke-blender-article"]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-save-id="smoke-blender-article"]')).toHaveAttribute("aria-pressed", "true");
  for (const width of [1024, 390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await page.locator("#search-input").focus();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.locator("#search-input").blur();
    await expect(page.locator("[data-language-toggle]")).toBeVisible();
  }
  await expectCleanBrowser(guards);
});

test("desktop state controls wait for authoritative recovery", async ({ page }) => {
  const guards = await installBrowserGuards(page);
  const statePosts = [];
  let abortedInitialStateGet = false;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/state") && request.method() === "POST") {
      statePosts.push(request.postDataJSON());
    }
  });
  await page.route("**/api/state", async (route) => {
    if (!abortedInitialStateGet && route.request().method() === "GET") {
      abortedInitialStateGet = true;
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.goto(`${fixtureUrls.desktop_url}?state_fault=1`, { waitUntil: "domcontentloaded" });

  await expect(page.locator("#user-state-status")).toContainText("Retry");
  await expect(page.locator('[data-id="smoke-unreal-article"] [data-save-id]')).toBeDisabled();
  await expect(page.locator("#reset-sources")).toBeDisabled();
  await page.locator('[data-id="smoke-unreal-article"] .source-menu summary').click();
  await expect(page.locator('[data-id="smoke-unreal-article"] [data-source-action]')).toBeDisabled();
  await page.keyboard.press("j");
  await page.keyboard.press("s");
  await page.locator('[data-id="smoke-unreal-article"] [data-save-id]').dispatchEvent("click");
  await page.locator('[data-id="smoke-unreal-article"] [data-source-action]').dispatchEvent("click");
  await page.locator("#reset-sources").dispatchEvent("click");
  await expect.poll(() => statePosts.length).toBe(0);

  await page.locator("[data-retry-user-state]").click();
  await expect(page.locator("#user-state-status")).toBeHidden();
  await expect(page.locator('[data-id="smoke-blender-article"] [data-save-id]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-source-id="smoke-unreal-source"]')).toHaveClass(/is-source-muted/);

  // The muted source is intentionally absent from Latest Signal. Restore it
  // through the recovered state UI, add a saved story, then mute it again so
  // the final merged write proves both seeded values survived the recovery.
  const restorePost = page.waitForRequest(
    (request) => request.url().endsWith("/api/state") && request.method() === "POST",
  );
  await page.locator('[data-source-id="smoke-unreal-source"]').dispatchEvent("click");
  await restorePost;
  await expect(page.locator('[data-id="smoke-unreal-article"] [data-save-id]')).toBeVisible();
  const statePost = page.waitForRequest((request) => {
    if (!request.url().endsWith("/api/state") || request.method() !== "POST") return false;
    const postedState = request.postDataJSON();
    return postedState.saved?.includes("smoke-unreal-article")
      && postedState.muted_sources?.includes("smoke-unreal-source");
  });
  await page.locator('[data-id="smoke-unreal-article"] [data-save-id]').click();
  await page.locator('[data-id="smoke-unreal-article"] .source-menu summary').click();
  await page.locator('[data-id="smoke-unreal-article"] [data-source-action="mute"]').click();
  expect((await statePost).postDataJSON()).toMatchObject({
    saved: expect.arrayContaining(["smoke-blender-article", "smoke-unreal-article"]),
    muted_sources: ["smoke-unreal-source"],
  });
  await expectCleanBrowser(guards);
});

test("desktop state writes serialize and coalesce the latest generation", async ({ page }) => {
  const guards = await installBrowserGuards(page);
  const postBodies = [];
  let heldFirstPost = null;
  await page.route("**/api/state", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    postBodies.push(route.request().postDataJSON());
    if (!heldFirstPost) {
      heldFirstPost = route;
      return;
    }
    await route.continue();
  });
  await page.goto(`${fixtureUrls.desktop_url}?state_control=1`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#user-state-status")).toBeHidden();
  await expect(page.locator("#story-grid .story-card")).toHaveCount(2);

  await page.locator('[data-id="smoke-unreal-article"] [data-save-id]').click();
  await expect.poll(() => postBodies.length).toBe(1);
  await page.locator('[data-id="smoke-blender-article"] [data-save-id]').click();
  await page.locator('[data-id="smoke-unreal-article"] .source-menu summary').click();
  await page.locator('[data-id="smoke-unreal-article"] [data-source-action="mute"]').click();
  await page.waitForTimeout(350);
  expect(postBodies).toHaveLength(1);

  await heldFirstPost.continue();
  await expect.poll(() => postBodies.length).toBe(2);
  expect(postBodies[1]).toEqual({
    saved: ["smoke-unreal-article"],
    muted_sources: ["smoke-unreal-source"],
  });
  await expect.poll(async () => (await readDesktopState(page)).saved).toEqual(["smoke-unreal-article"]);
  expect(await readDesktopState(page)).toMatchObject({ muted_sources: ["smoke-unreal-source"] });
  await expectCleanBrowser(guards);
});

test("desktop state save failure keeps latest state for accessible retry", async ({ page }) => {
  const guards = await installBrowserGuards(page);
  let abortedPost = false;
  await page.route("**/api/state", async (route) => {
    if (!abortedPost && route.request().method() === "POST") {
      abortedPost = true;
      await route.abort("failed");
      return;
    }
    await route.continue();
  });
  await page.goto(`${fixtureUrls.desktop_url}?state_failure=1`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#user-state-status")).toBeHidden();
  await page.locator('[data-id="smoke-unreal-article"] [data-save-id]').click();
  await expect(page.locator("#user-state-status")).toContainText("Changes not saved");
  await expect(page.locator("[data-retry-user-state-save]")).toBeVisible();
  expect(await readDesktopState(page)).toMatchObject({
    saved: ["smoke-blender-article"],
    muted_sources: [],
  });

  await page.locator("[data-retry-user-state-save]").click();
  await expect(page.locator("#user-state-status")).toBeHidden();
  expect(await readDesktopState(page)).toMatchObject({
    saved: ["smoke-blender-article", "smoke-unreal-article"],
    muted_sources: [],
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#user-state-status")).toBeHidden();
  await expect(page.locator('[data-id="smoke-unreal-article"] [data-save-id]')).toHaveAttribute("aria-pressed", "true");
  await expectCleanBrowser(guards);
});

test("stale desktop tabs preserve independent saves, removals and mutes", async ({ page, context }) => {
  const guards = await installBrowserGuards(page);
  const other = await context.newPage();
  const unreal = '[data-save-id="smoke-unreal-article"]';
  const blender = '[data-save-id="smoke-blender-article"]';
  await page.goto(fixtureUrls.desktop_url + "?library_size=0");
  await other.goto(fixtureUrls.desktop_url);
  for (const tab of [page, other]) await expect(tab.locator(unreal)).toBeEnabled();
  async function save(tab, selector) {
    await tab.locator(selector).click();
    await expect(tab.locator("#user-state-status")).toBeHidden();
  }
  await save(page, unreal);
  await save(other, blender);
  await expect(other.locator(unreal)).toHaveAttribute("aria-pressed", "true");
  await save(page, unreal);
  await expect(page.locator(blender)).toHaveAttribute("aria-pressed", "true");
  await other.locator('[data-id="smoke-unreal-article"] .source-menu summary').click();
  await other.locator('[data-id="smoke-unreal-article"] [data-source-action="mute"]').click();
  await expect(other.locator("#user-state-status")).toBeHidden();
  expect(await readDesktopState(page)).toMatchObject({
    saved: ["smoke-blender-article"], muted_sources: ["smoke-unreal-source"],
  });
  await expectCleanBrowser(guards);
});

test("desktop refuses an addition at capacity without dropping the first save", async ({ page }) => {
  await page.goto(fixtureUrls.desktop_url + "?library_size=5000");
  const save = page.locator('[data-save-id="smoke-unreal-article"]');
  await save.click();
  await expect(page.locator("#user-state-status")).toContainText("limit");
  await expect(save).toHaveAttribute("aria-pressed", "false");
  const stored = await readDesktopState(page);
  expect(stored.saved).toHaveLength(5000);
  expect(stored.saved).toContain("library-0");
  await expect(page.locator('[data-view="saved"]')).toBeEnabled();
});

test("unsaving before the last library page does not skip a story", async ({ page }) => {
  await page.goto(fixtureUrls.desktop_url + "?library_size=61");
  await page.locator('[data-view="saved"]').click();
  const cards = page.locator("#story-grid .story-card");
  await expect(cards).toHaveCount(60);
  await page.locator('[data-save-id="library-0"]').click();
  await expect(page.locator("#user-state-status")).toBeHidden();
  await page.locator("[data-load-more-history]").click();
  await expect(cards).toHaveCount(60);
  await expect(page.locator('[data-id="library-60"]')).toHaveCount(1);
  await expect(page.locator("#visible-count")).toContainText("60");
  await expect(page.locator("[data-load-more-history]")).toHaveCount(0);
  await page.locator("#sidebar-toggle").click();
  await page.locator('[data-view="history"]').click();
  await expect(page.locator("[data-load-more-history]")).toBeEnabled();
  const first = await cards.first().elementHandle();
  await page.route("**/api/history?*", route => route.abort(), { times: 1 });
  await page.locator("[data-load-more-history]").click();
  await expect(page.locator("#notice")).toContainText("could not be searched");
  await expect(page.locator("[data-load-more-history]")).toBeEnabled();
  await expect(cards).toHaveCount(60);
  expect(await first.evaluate(card => card.isConnected)).toBe(true);
  await page.locator("[data-load-more-history]").click();
  await expect(cards).toHaveCount(63);
  expect(await first.evaluate(card => card.isConnected)).toBe(true);
});

test("library paging reconciles a removal from a different tab", async ({ page, context }) => {
  await page.goto(fixtureUrls.desktop_url + "?library_size=61");
  const other = await context.newPage();
  await other.goto(fixtureUrls.desktop_url);
  for (const tab of [page, other]) {
    await tab.locator('[data-view="saved"]').click();
    await expect(tab.locator("[data-load-more-history]")).toBeEnabled();
  }
  await other.locator('[data-save-id="library-0"]').click();
  await expect(other.locator("#user-state-status")).toBeHidden();
  await page.locator("[data-load-more-history]").click();
  await expect(page.locator('[data-id="library-60"]')).toHaveCount(1);
  await expect(page.locator('[data-id="library-0"]')).toHaveCount(0);
  await expect(page.locator("#story-grid .story-card")).toHaveCount(60);
  await expect(page.locator("#saved-count")).toHaveText("60");
  await expect(page.locator("[data-load-more-history]")).toHaveCount(0);
});

for (const failure of ["read", "write"]) {
  test("desktop preferences survive storage " + failure + " errors", async ({ page }) => {
    const guards = await installBrowserGuards(page);
    await page.addInitScript(mode => {
      if (mode === "read") {
        Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Denied", "SecurityError"); } });
      } else {
        Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
      }
    }, failure);
    await page.goto(fixtureUrls.desktop_url + "?library_size=0");
    await expect(page.locator("#story-grid .story-card")).toHaveCount(2);
    await page.locator('[data-software="Blender"]').click();
    await expect(page.locator("#story-grid .story-card")).toHaveCount(1);
    await page.locator('[data-save-id="smoke-blender-article"]').click();
    await expect(page.locator("#user-state-status")).toBeHidden();
    expect((await readDesktopState(page)).saved).toEqual(["smoke-blender-article"]);
    await expectCleanBrowser(guards);
  });
}

test("desktop keyboard triage respects focused links and disclosures", async ({ page }) => {
  await page.goto(fixtureUrls.desktop_url + "?library_size=0");
  const cards = page.locator("#story-grid .story-card");
  await expect(cards).toHaveCount(2);
  await page.evaluate(() => {
    document.addEventListener("click", event => {
      if (!event.target.matches(".story-title a")) return;
      event.preventDefault();
      window.openedStory = event.target.closest("article").dataset.id;
    });
  });
  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  expect(await page.evaluate(() => window.openedStory)).toBe("smoke-unreal-article");
  await cards.last().locator(".story-title a").press("Enter");
  expect(await page.evaluate(() => window.openedStory)).toBe("smoke-blender-article");
  await cards.last().locator(".source-menu summary").press("Enter");
  await expect(cards.last().locator(".source-menu")).toHaveAttribute("open", "");
});

test("source managers keep focus inside and return it to their trigger", async ({ page }) => {
  for (const desktop of [true, false]) {
    const trigger = page.locator(desktop ? "#manage-sources" : "#source-manage-button");
    let pendingSources;
    if (desktop) {
      pendingSources = new Promise(resolve => page.route("**/api/sources", resolve));
      await page.goto(fixtureUrls.desktop_url);
    } else {
      await page.setViewportSize({ width: 375, height: 760 });
      await page.goto(fixtureUrls.mobile_url);
      await page.locator("#filter-drawer-handle").click();
    }
    await trigger.click();
    const panel = page.locator("#source-manager-panel");
    const close = panel.locator("header button").first();
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(panel.locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    if (desktop) {
      await page.keyboard.press("Control+k");
      await expect(close).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    if (pendingSources) {
      await (await pendingSources).continue();
      await expect(page.locator("#managed-source-list [data-test-source]").first()).toBeAttached();
      await expect(trigger).toBeFocused();
    }
  }
});

function expandedMobilePayload(payload, count = 120) {
  const now = Date.now();
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
  return {
    ...payload,
    articles: Array.from({ length: count }, (_, index) => ({
      ...payload.articles[index % payload.articles.length],
      id: `mobile-story-${String(index).padStart(3, "0")}`,
      title: `${index % 2 ? "Blender" : "Unreal"} story ${index}`,
      url: `https://example.test/story-${index}`,
      published_at: new Date(Math.max(monthStart, now - (index + 5) * 60_000)).toISOString(),
      image: index === 0 ? payload.articles[0].image : "",
    })),
  };
}

async function cardTop(page, id) {
  return page.locator(`[data-article-id="${id}"]`).evaluate((card) => card.getBoundingClientRect().top);
}

test("one-tap mobile sections, technical filters and remembered start lane work on a narrow phone", async ({ browser }) => {
  const context = await browser.newContext({ ...PIXEL_7, viewport: { width: 320, height: 700 }, serviceWorkers: "block" });
  const page = await context.newPage();
  try {
    const guards = await installBrowserGuards(page);
    const url = fixtureUrls.mobile_url;
    const payload = expandedMobilePayload(await (await page.request.get(url + "feed.json")).json(), 6);
    const [tutorial, update, paper, news, business, older] = payload.articles;
    for (const row of payload.articles) row.lane = "Tech & Development";
    expect(tutorial).toMatchObject({ story_type: "Tutorials & Breakdowns", story_type_source: "rules" });
    update.story_type = "Tools & Updates";
    // Old releases only used topic tags. Remove the fixture's generated label.
    delete paper.story_type;
    delete paper.story_type_source;
    paper.topic_tags = ["Research & emerging tech"];
    news.lane = "Industry";
    business.lane = "Business";
    older.published_at = new Date(Date.now() - 25 * 3600_000).toISOString();
    await page.route("**/feed.json", route => route.fulfill({ json: payload }));
    await page.goto(url);
    const cards = page.locator("#story-list .story-card");
    const tech = page.locator('[data-lane="Tech & Development"]');
    const industry = page.locator('[data-lane="Industry"]');
    const filters = page.locator("#filter-drawer-handle");
    await expect(filters).toHaveAttribute("aria-expanded", "false");
    for (const button of [tech, industry]) {
      await expect(button).toBeInViewport();
      expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    await industry.click();
    await expect(page.locator("#story-list h3")).toHaveText([news.title]);
    await expect(page.locator("#tech-sections")).toBeHidden();
    await tech.click();
    await filters.click();
    await page.locator('[data-time-window="day"]').click();
    await filters.click();
    await expect(cards).toHaveCount(3);
    for (const [key, row] of [["tutorials", tutorial], ["updates", update], ["research", paper]]) {
      await page.locator(`[data-section="${key}"]`).click();
      await expect(page.locator("#story-list h3")).toHaveText([row.title]);
      await expect(industry.locator("strong")).toHaveText("1");
    }
    await page.reload();
    await expect(page.locator('[data-section="research"]')).toHaveAttribute("aria-pressed", "true");
    await industry.click();
    await expect(cards).toHaveCount(1);
    await tech.click();
    await expect(cards).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    const freshTab = await context.newPage();
    await freshTab.route("**/feed.json", route => route.fulfill({ json: payload }));
    await freshTab.goto(url);
    await expect(freshTab.locator('[data-lane="Tech & Development"]')).toHaveAttribute("aria-pressed", "true");
    await expect(freshTab.locator("#story-list .story-card")).toHaveCount(3);
    await freshTab.close();
    await page.locator('[data-lane="All"]').click();
    await expect(cards).toHaveCount(5);
    await page.locator('[data-view="pinned"]').click();
    await expect(page.locator("#empty-state")).toContainText("Tap the star");
    await page.getByRole("button", { name: "Browse latest" }).click();
    await expect(cards).toHaveCount(5);
    await expectCleanBrowser(guards);
  } finally {
    await context.close();
  }
});

test("mobile incrementally renders compact cards and stages updates without moving the reader", async ({ browser }) => {
  const context = await browser.newContext({ ...PIXEL_7, serviceWorkers: "block" });
  const page = await context.newPage();
  try {
    const guards = await installBrowserGuards(page);
    const fixture = await (await page.request.get(`${fixtureUrls.mobile_url}feed.json`)).json();
    let payload = expandedMobilePayload(fixture);
    await page.route("**/feed.json", (route) => route.fulfill({ json: payload }));
    await page.goto(fixtureUrls.mobile_url, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#story-list")).toHaveClass(/is-compact/);
    await expect(page.locator("#story-list .story-card")).toHaveCount(40);
    await page.evaluate(() => {
      window.originalFirstCard = document.querySelector(".story-card");
      window.cardChanged = false;
      window.cardChanges = new MutationObserver(() => { window.cardChanged = true; });
      window.cardChanges.observe(window.originalFirstCard, { attributes: true, subtree: true, childList: true });
    });
    await page.locator("#more-stories").scrollIntoViewIfNeeded();
    await expect(page.locator("#story-list .story-card")).toHaveCount(80);
    expect(await page.evaluate(() => window.originalFirstCard === document.querySelector(".story-card"))).toBe(true);

    expect(await page.evaluate(() => {
      window.cardChanges.disconnect();
      return window.cardChanged;
    })).toBe(false);
    await page.locator('[data-article-id="mobile-story-020"]').evaluate((card) => card.scrollIntoView({ block: "start", behavior: "instant" }));
    const beforePin = await cardTop(page, "mobile-story-020");
    await page.locator('[data-pin-id="mobile-story-020"]').click();
    await expect(page.locator('[data-pin-id="mobile-story-020"]')).toHaveAttribute("aria-pressed", "true");
    expect(Math.abs(await cardTop(page, "mobile-story-020") - beforePin)).toBeLessThan(3);
    expect(await page.evaluate(() => window.originalFirstCard === document.querySelector(".story-card"))).toBe(true);

    payload.articles[20] = { ...payload.articles[20], title: "Updated existing Unreal story" };
    await page.locator("#refresh-feed").dispatchEvent("click");
    await expect(page.locator('[data-article-id="mobile-story-020"]')).toContainText("Updated existing Unreal story");
    expect(Math.abs(await cardTop(page, "mobile-story-020") - beforePin)).toBeLessThan(3);
    expect(await page.evaluate(() => window.originalFirstCard === document.querySelector(".story-card"))).toBe(true);
    await expect(page.locator("#new-stories")).toBeHidden();
    await expect(page.locator("#refresh-feed")).toBeEnabled();
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.locator("#update-status")).toContainText("Offline copy");
    expect(Math.abs(await cardTop(page, "mobile-story-020") - beforePin)).toBeLessThan(3);

    payload = {
      ...payload,
      articles: [...Array.from({ length: 3 }, (_, index) => ({
        ...payload.articles[1], id: `new-story-${index}`, title: `New Blender story ${index}`,
        url: `https://example.test/new-${index}`, published_at: new Date(Date.now() - index * 1000).toISOString(),
      })), ...payload.articles],
    };
    // The header refresh control is above the reading position; dispatching its
    // action avoids test-driver auto-scrolling before the update arrives.
    const beforeRefresh = await cardTop(page, "mobile-story-020");
    await page.locator("#refresh-feed").dispatchEvent("click");
    await expect(page.locator("#new-stories")).toContainText("3 new stories");
    await expect(page.locator("#story-list .story-card")).toHaveCount(80);
    await expect(page.locator("#story-list")).not.toContainText("New Blender story");
    expect(Math.abs(await cardTop(page, "mobile-story-020") - beforeRefresh)).toBeLessThan(3);
    expect(await page.evaluate(() => window.originalFirstCard === document.querySelector(".story-card"))).toBe(true);
    await expect(page.locator("#refresh-feed")).toBeEnabled();
    await page.locator("#refresh-feed").dispatchEvent("click");
    await expect(page.locator("#refresh-feed")).toBeEnabled();
    await expect(page.locator("#new-stories")).toContainText("3 new stories");

    await page.locator("#filter-drawer-handle").click();
    await page.locator('[data-category="Unreal Engine"]').click();
    await expect(page.locator("#new-stories")).toBeHidden();
    await page.locator('[data-category="All"]').click();
    await expect(page.locator("#new-stories")).toContainText("3 new stories");
    await page.locator("#filter-drawer-handle").click();
    await page.locator("#new-stories").click();
    await expect(page.locator("#new-stories")).toBeHidden();
    await expect(page.locator("#story-list .story-card")).toHaveCount(40);
    await expect(page.locator("#story-list .story-card").first()).toContainText("New Blender story 0");
    await expect(page.locator('[data-pin-id="mobile-story-020"]')).toHaveAttribute("aria-pressed", "true");
    expect(await cardTop(page, "new-story-0")).toBeGreaterThan(0);
    expect(await cardTop(page, "new-story-0")).toBeLessThan(200);
    payload = {
      ...payload, generated_at: new Date(Date.parse(payload.generated_at) - 60_000).toISOString(),
      articles: payload.articles.filter((article) => !article.id.startsWith("new-story-")),
    };
    await page.locator("#refresh-feed").dispatchEvent("click");
    await expect(page.locator("#refresh-feed")).toBeEnabled();
    await expect(page.locator("#story-list .story-card").first()).toContainText("New Blender story 0");
    await expectCleanBrowser(guards);
  } finally {
    await context.close();
  }
});

test("mobile preserves filters and reading anchors through view changes and reload", async ({ browser }) => {
  const context = await browser.newContext({ ...PIXEL_7, serviceWorkers: "block" });
  const page = await context.newPage();
  try {
    const guards = await installBrowserGuards(page);
    const fixture = await (await page.request.get(`${fixtureUrls.mobile_url}feed.json`)).json();
    const payload = expandedMobilePayload(fixture);
    await page.addInitScript(() => { delete window.IntersectionObserver; });
    await page.route("**/feed.json", (route) => route.fulfill({ json: payload }));
    await page.goto(fixtureUrls.mobile_url, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#story-list .story-card")).toHaveCount(40);
    await page.locator("#more-stories").click();
    await expect(page.locator("#story-list .story-card")).toHaveCount(80);
    await expect(page.locator('[data-article-id="mobile-story-040"] h3 a')).toBeFocused();
    await page.locator('[data-article-id="mobile-story-055"]').evaluate((card) => card.scrollIntoView({ block: "start", behavior: "instant" }));
    await page.locator('[data-pin-id="mobile-story-055"]').click();
    const beforeFilter = await cardTop(page, "mobile-story-055");
    // Search uses the same filtering path as typing, without moving focus away
    // from the article before the anchor-preservation assertion.
    await page.locator("#search-input").evaluate((input) => { input.value = "Blender story"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(Math.abs(await cardTop(page, "mobile-story-055") - beforeFilter)).toBeLessThan(3);
    await expect(page.locator("#story-list .story-card")).toHaveCount(40);
    const latestTop = await cardTop(page, "mobile-story-055");
    await page.locator('[data-view="pinned"]').click();
    await expect(page.locator("#story-list .story-card")).toHaveCount(1);
    await page.locator('[data-view="latest"]').click();
    expect(Math.abs(await cardTop(page, "mobile-story-055") - latestTop)).toBeLessThan(3);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("#search-input")).toHaveValue("Blender story");
    await expect(page.locator('[data-pin-id="mobile-story-055"]')).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => Math.abs(await cardTop(page, "mobile-story-055") - latestTop)).toBeLessThan(3);
    await expectCleanBrowser(guards);
  } finally {
    await context.close();
  }
});

for (const automaticLoading of [false, true]) {
  test(`mobile restores unfiltered deep and batch-boundary anchors with automatic loading ${automaticLoading}`, async ({ browser }) => {
    const context = await browser.newContext({ ...PIXEL_7, serviceWorkers: "block" });
    const page = await context.newPage();
    try {
      const guards = await installBrowserGuards(page);
      const fixture = await (await page.request.get(`${fixtureUrls.mobile_url}feed.json`)).json();
      const payload = expandedMobilePayload(fixture);
      if (!automaticLoading) await page.addInitScript(() => { delete window.IntersectionObserver; });
      await page.route("**/feed.json", (route) => route.fulfill({ json: payload }));
      await page.goto(fixtureUrls.mobile_url, { waitUntil: "domcontentloaded" });
      await expect(page.locator("#story-list .story-card")).toHaveCount(40);
      if (automaticLoading) await page.locator("#more-stories").scrollIntoViewIfNeeded();
      else await page.locator("#more-stories").click();
      await expect(page.locator("#story-list .story-card")).toHaveCount(80);
      if (!automaticLoading) {
        const firstNew = page.locator('[data-article-id="mobile-story-040"]');
        await expect(firstNew.locator("h3 a")).toBeFocused();
        // A focus animation from the relocated Show more button must not
        // compete with the next scroll or shift the stored reading anchor.
        const offset = await firstNew.evaluate(card =>
          card.getBoundingClientRect().top - parseFloat(getComputedStyle(card).scrollMarginTop));
        expect(Math.abs(offset)).toBeLessThan(2);
      }

      for (const index of [39, 40, 55]) {
        const id = `mobile-story-${String(index).padStart(3, "0")}`;
        await page.locator(`[data-article-id="${id}"]`).evaluate((card) => card.scrollIntoView({ block: "start", behavior: "instant" }));
        const top = await cardTop(page, id);
        const savedAnchor = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("cg-signal-mobile:reading-session"))?.positions?.latest?.id);
        await expect.poll(savedAnchor).toBe(id);
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator("#story-list")).toHaveAttribute("aria-busy", "false");
        await expect(page.locator("#refresh-feed")).toBeEnabled();
        await expect.poll(async () => Math.abs(await cardTop(page, id) - top)).toBeLessThan(3);
        await expect.poll(savedAnchor).toBe(id);
        expect(await page.locator("#story-list .story-card").count()).toBeLessThan(payload.articles.length);
      }
      await expectCleanBrowser(guards);
    } finally {
      await context.close();
    }
  });
}

test("mobile cleans legacy cached events and checks for fresh articles without losing preferences", async ({ browser }) => {
  const context = await browser.newContext({ ...PIXEL_7, serviceWorkers: "block" });
  const page = await context.newPage();
  try {
    const guards = await installBrowserGuards(page);
    const response = await page.request.get(`${fixtureUrls.mobile_url}feed.json`);
    const payload = await response.json();
    const event = {
      ...payload.articles[0], id: "legacy-calendar", title: "gamescom", source_id: "game-developer",
      published_at: "2099-08-23T07:00:00Z", url: "https://www.gamedeveloper.com/events/gamescom",
    };
    const cached = { ...payload, generated_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(), articles: [event, ...payload.articles] };
    let allowNetwork = false;
    let feedRequests = 0;
    const freshArticle = { ...payload.articles[0], id: "fresh-article", title: "Fresh production news", url: "https://example.test/fresh" };
    await page.addInitScript((offline) => {
      localStorage.setItem("cg-signal-mobile:last-feed", JSON.stringify(offline));
      localStorage.setItem("cg-signal-mobile:pinned", JSON.stringify(["smoke-blender-article"]));
      localStorage.setItem("cg-signal-mobile:density", "comfortable");
      localStorage.setItem("cg-signal-mobile:disabled-sources", JSON.stringify(["hidden-source"]));
    }, cached);
    await page.route("**/feed.json", async (route) => {
      feedRequests += 1;
      if (!allowNetwork) return route.abort();
      return route.fulfill({ json: { ...payload, articles: [event, freshArticle, ...payload.articles] } });
    });
    await page.goto(fixtureUrls.mobile_url, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#story-list .story-card:not(.skeleton)")).toHaveCount(2);
    await expect(page.locator("#story-list")).not.toContainText("gamescom");
    await expect(page.locator("#notice")).toContainText("Feed refresh is delayed");
    await expect(page.locator("#story-list")).not.toHaveClass(/is-compact/);
    await expect(page.locator("#update-status")).toContainText("Offline copy");
    await expect(page.locator("#pinned-total")).toHaveText("1");

    allowNetwork = true;
    await page.locator("#refresh-feed").click();
    await expect(page.locator("#new-stories")).toContainText("1 new story");
    await expect(page.locator("#story-list .story-card:not(.skeleton)")).toHaveCount(2);
    await page.locator("#new-stories").click();
    await expect(page.locator("#story-list .story-card:not(.skeleton)")).toHaveCount(3);
    await expect(page.locator("#story-list")).toContainText("Fresh production news");
    await expect(page.locator("#story-list")).not.toContainText("gamescom");
    await expect(page.locator("#notice")).toBeHidden();
    await expect(page.locator("#update-status")).toContainText("Feed published");
    await expect(page.locator("#update-status")).toContainText("newest story");
    await expect(page.locator("#refresh-feed")).toBeEnabled();
    expect(feedRequests).toBe(2);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("cg-signal-mobile:disabled-sources")))).toEqual(["hidden-source"]);
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await expectCleanBrowser(guards);
  } finally {
    await context.close();
  }
});

test("mobile bounds a stalled refresh and coalesces overlapping checks", async ({ browser }) => {
  const context = await browser.newContext({ ...PIXEL_7, serviceWorkers: "block" });
  const page = await context.newPage();
  try {
    const guards = await installBrowserGuards(page);
    const payload = await (await page.request.get(`${fixtureUrls.mobile_url}feed.json`)).json();
    await page.addInitScript((cached) => localStorage.setItem("cg-signal-mobile:last-feed", JSON.stringify(cached)), payload);
    let requests = 0;
    let held = null;
    await page.route("**/feed.json", async (route) => {
      requests += 1;
      if (requests === 1) { held = route; return; }
      await route.fulfill({ json: payload });
    });
    await page.clock.install({ time: Date.now() });
    await page.goto(fixtureUrls.mobile_url, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#story-list .story-card:not(.skeleton)")).toHaveCount(2);
    await expect(page.locator("#refresh-feed")).toBeDisabled();
    await expect.poll(() => requests).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    expect(requests).toBe(1);
    await page.clock.fastForward("00:21");
    await expect(page.locator("#refresh-feed")).toBeEnabled();
    await expect(page.locator("#notice")).toContainText("Live refresh unavailable");
    await held.abort().catch(() => {});
    await page.locator("#refresh-feed").click();
    await expect(page.locator("#notice")).toBeHidden();
    await expect(page.locator("#refresh-feed")).toBeEnabled();
    expect(requests).toBe(2);
    await expectCleanBrowser(guards);
  } finally {
    await context.close();
  }
});

test("AI groups hide the secondary card from Latest but preserve its pin", async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    const url = fixtureUrls.mobile_url;
    const payload = await (await page.request.get(`${url}feed.json`)).json();
    const [lead, duplicate] = payload.articles;
    lead.ai_group_lead = true;
    lead.lane = "Tech & Development";
    duplicate.lane = "Industry";
    lead.sources = [lead, duplicate].map(row => ({ id: row.source_id, name: row.source }));
    duplicate.ai_grouped_into = lead.id;
    duplicate.summary = "Shared deliberate term. The secondary mentions a uniquely searchable nebula color.";
    lead.summary = "Shared deliberate term.";
    lead.software_tags = ["Blender"];
    duplicate.software_tags = ["Houdini"];
    duplicate.title += " nebula";
    lead.related = [{ title: duplicate.title, url: duplicate.url, source: duplicate.source, source_id: duplicate.source_id, published_at: duplicate.published_at }];
    await page.addInitScript(id => localStorage.setItem("cg-signal-mobile:pinned", JSON.stringify([id])), duplicate.id);
    await page.route("**/feed.json", route => route.fulfill({ json: payload }));
    await page.goto(url);
    const cards = page.locator(".story-card:not(.skeleton)");
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText(lead.title);
    await expect(page.locator('[data-category="Houdini"] strong').first()).toHaveText("1");
    await expect(page.locator('[data-lane="Industry"] strong').first()).toHaveText("1");
    const related = cards.first().getByText("Related coverage (1)", { exact: true });
    await related.click();
    await expect(cards.first().getByRole("link", { name: duplicate.title })).toHaveAttribute("href", duplicate.url);
    await page.getByRole("searchbox").fill("deliberate -nebula");
    await expect(cards.first().getByRole("heading")).toHaveText(lead.title);
    await page.getByRole("searchbox").fill("");
    await page.locator(`[data-source-option="${duplicate.source_id}"]`).evaluate(button => button.click());
    await expect(cards.first().getByRole("heading")).toHaveText(duplicate.title);
    await page.locator('[data-source-option="All"]').evaluate(button => button.click());
    await page.getByRole("searchbox").fill("nebula");
    await expect(cards).toHaveCount(1);
    await expect(cards.first().getByRole("heading")).toHaveText(duplicate.title);
    await expect(page.locator('[data-source-option="All"] strong')).toHaveText("1");
    await page.getByRole("searchbox").fill("deliberate");
    await expect(cards.first().getByRole("heading")).toHaveText(lead.title);
    const category = page.locator('[data-category="Houdini"]').first();
    await expect(category).toHaveCount(1);
    await category.evaluate(button => button.click());
    await expect(cards.first().getByRole("heading")).toHaveText(duplicate.title);
    await category.evaluate(button => button.click());
    await page.getByRole("searchbox").fill("");
    await page.getByRole("button", { name: /Pinned/ }).click();
    await expect(cards).toHaveCount(1);
    await expect(cards.first().getByRole("heading")).toHaveText(duplicate.title);
    await page.getByRole("button", { name: /Latest/ }).click();
    payload.articles.push({ ...duplicate, id: "new-hidden-secondary" });
    payload.articles[0].title = "Updated grouped lead";
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(cards.first().getByRole("heading")).toHaveText("Updated grouped lead");
    payload.articles.pop();
    await category.evaluate(button => button.click());
    payload.articles[1] = { ...duplicate, id: "new-visible-secondary" };
    await page.getByRole("button", { name: "Check for updates" }).click();
    await expect(page.locator("#new-stories")).toBeVisible();
    await page.locator("#new-stories").click();
    await category.evaluate(button => button.click());
    await page.evaluate(id => localStorage.setItem("cg-signal-mobile:disabled-sources", JSON.stringify([id])), duplicate.source_id);
    await page.reload();
    await expect(cards.first().getByRole("heading")).toHaveText(lead.title);
    await expect(cards.first().locator(".story-related")).toHaveCount(0);
    await page.evaluate(id => localStorage.setItem("cg-signal-mobile:disabled-sources", JSON.stringify([id])), lead.source_id);
    await page.reload();
    await expect(cards).toHaveCount(1);
    await expect(cards.first().getByRole("heading")).toHaveText(duplicate.title);
    await expect(page.locator("#new-stories")).toBeHidden();
  } finally { await context.close(); }
});

test("mobile periodically checks the feed while it remains visible", async ({ browser }) => {
  const context = await browser.newContext({ ...PIXEL_7, serviceWorkers: "block" });
  const page = await context.newPage();
  try {
    const guards = await installBrowserGuards(page);
    const payload = await (await page.request.get(`${fixtureUrls.mobile_url}feed.json`)).json();
    let requests = 0;
    await page.route("**/feed.json", async (route) => {
      requests += 1;
      const articles = requests === 1 ? payload.articles : [
        { ...payload.articles[0], id: "automatic-refresh", title: "Automatically refreshed story", url: "https://example.test/automatic" },
        ...payload.articles,
      ];
      await route.fulfill({ json: { ...payload, articles } });
    });
    await page.clock.install({ time: Date.now() });
    await page.goto(fixtureUrls.mobile_url, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#story-list .story-card:not(.skeleton)")).toHaveCount(2);
    await expect(page.locator("#refresh-feed")).toBeEnabled();
    await page.clock.fastForward("06:00");
    await expect(page.locator("#new-stories")).toContainText("1 new story");
    await expect(page.locator("#story-list")).not.toContainText("Automatically refreshed story");
    await page.locator("#new-stories").click();
    await expect(page.locator("#story-list")).toContainText("Automatically refreshed story");
    expect(requests).toBe(2);
    await expectCleanBrowser(guards);
  } finally {
    await context.close();
  }
});

test("a new worker installs current offline HTML even with a fresh previous HTTP response", async ({ browser }) => {
  // Route interception disables Chromium's HTTP cache. Serve the real worker
  // on a loopback origin with a long-lived response for the unversioned page.
  const script = await readFile(join(PROJECT_ROOT, "mobile/site/sw.js"));
  let version = "previous";
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://localhost");
    if (pathname === "/reader/sw.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" }).end(script);
    } else if (pathname === "/reader/" || pathname === "/reader/index.html") {
      res.writeHead(200, { "Cache-Control": req.url.includes("?") ? "no-store" : "public, max-age=600",
        "Content-Type": "text/html" }).end(`<main>${version}</main>`);
    } else res.writeHead(200).end();
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const context = await browser.newContext({ serviceWorkers: "allow" });
  try {
    const page = await context.newPage();
    const root = `http://127.0.0.1:${server.address().port}/reader/`;
    await page.goto(root);
    await expect(page.locator("main")).toHaveText("previous");
    await page.evaluate(() => localStorage.setItem("cg-signal-mobile:pinned", '["kept"]'));
    version = "current";
    await page.goto(root + "?lang=ja");
    await expect(page.locator("main")).toHaveText("current");
    await page.evaluate(async () => {
      await navigator.serviceWorker.register("./sw.js");
      await navigator.serviceWorker.ready;
    });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    // A previous worker may also have cached the specific language URL.
    // The current worker must prefer its installed shell over that copy.
    await page.evaluate(async () => {
      const key = (await caches.keys()).find(name => name.startsWith("cg-signal-mobile-v"));
      const cache = await caches.open(key);
      await cache.put(location.href, new Response("<main>stale language URL</main>", {
        headers: { "Content-Type": "text/html" },
      }));
    });
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator("main")).toHaveText("current");
    expect(await page.evaluate(async () => (await fetch("./feed.json")).status)).toBe(503);
    expect(await page.evaluate(() => localStorage.getItem("cg-signal-mobile:pinned"))).toBe('["kept"]');
  } finally {
    await context.close();
    server.close();
    server.closeAllConnections();
  }
});

test("mobile feed survives an offline reload through its service worker", async ({ browser }) => {
  const context = await browser.newContext({ ...PIXEL_7, serviceWorkers: "allow" });
  const page = await context.newPage();
  try {
    const guards = await installBrowserGuards(page);
    await page.goto(fixtureUrls.mobile_url, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => ({
      touch: navigator.maxTouchPoints > 0,
      coarse: matchMedia("(pointer: coarse)").matches,
      mobile: matchMedia("(max-width: 700px)").matches,
    }))).toMatchObject({ touch: true, coarse: true, mobile: true });
    await expect(page.locator("#story-list")).toHaveAttribute("aria-busy", "false");
    await expect(page.locator("#story-list .story-card:not(.skeleton)")).toHaveCount(2);
    const thumbnail = page.locator("#story-list .story-card").first().locator(".story-image img");
    await expect(thumbnail).toBeVisible();
    await expect.poll(() => thumbnail.evaluate((image) => ({
      complete: image.complete,
      naturalWidth: image.naturalWidth,
      sameOrigin: new URL(image.currentSrc).origin === window.location.origin,
      bundledPath: new URL(image.currentSrc).pathname.includes("/thumbnails/"),
    }))).toEqual({ complete: true, naturalWidth: expect.any(Number), sameOrigin: true, bundledPath: true });
    expect((await thumbnail.evaluate((image) => image.naturalWidth))).toBeGreaterThan(0);
    const thumbnailUrl = await thumbnail.evaluate(image => image.currentSrc);

    await page.locator('[data-pin-id="smoke-blender-article"]').click();
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await page.locator('[data-view="pinned"]').click();
    await expect(page.locator("#story-list .story-card:not(.skeleton)")).toHaveCount(1);
    await expect(page.locator("#story-list")).toContainText("Blender Lighting Workflow");

    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolvePromise) => {
          navigator.serviceWorker.addEventListener("controllerchange", resolvePromise, { once: true });
        });
      }
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(async () => {
      for (const key of await caches.keys()) {
        if (await (await caches.open(key)).match(new URL("./feed.json", location.href))) return true;
      }
      return false;
    })).toBe(true);

    // Simulate a previously saved feed with one missing thumbnail.
    await page.evaluate(async url => {
      localStorage.removeItem("cg-signal-mobile:last-feed");
      for (const name of await caches.keys()) await (await caches.open(name)).delete(url);
    }, thumbnailUrl);
    const offlineFeedResponses = [];
    const recordOfflineFeed = (response) => {
      if (response.url().endsWith("/feed.json")) {
        offlineFeedResponses.push({ status: response.status(), fromServiceWorker: response.fromServiceWorker() });
      }
    };
    page.on("response", recordOfflineFeed);
    await page.context().setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => offlineFeedResponses.some(
      (response) => response.status === 200 && response.fromServiceWorker,
    )).toBe(true);
    page.off("response", recordOfflineFeed);
    await expect(page.locator('[data-view="pinned"]')).toHaveAttribute("aria-current", "page");
    await expect(page.locator("#story-list .story-card:not(.skeleton)")).toHaveCount(1);
    const missing = page.waitForResponse(r => r.url() === thumbnailUrl);
    await page.locator('[data-view="latest"]').click();
    await expect(page.locator("#story-list")).toHaveAttribute("aria-busy", "false");
    await expect(page.locator("#story-list .story-card:not(.skeleton)")).toHaveCount(2);
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await expect(page.locator("#update-status")).toContainText("Offline copy");
    await expect(page.locator("#notice")).toContainText("Live refresh unavailable");
    // A missing image must not leave a broken thumbnail or hide a saved link.
    expect((await missing).status()).toBe(503);
    await expect(page.locator("#story-list .story-card").first().locator(".story-image.no-image")).toBeVisible();
    await expect(thumbnail).toHaveCount(0);
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await expect.poll(() => page.evaluate(() => ({
      controlled: Boolean(navigator.serviceWorker.controller),
      feedCached: Boolean(document.querySelector("#story-list .story-card:not(.skeleton)")),
    }))).toEqual({ controlled: true, feedCached: true });
    await expectCleanBrowser(guards);
  } finally {
    await context.close();
  }
});

test("public navigation uses the available width for Latest and Pinned on phones and desktop", async ({ page }) => {
  const guards = await installBrowserGuards(page);
  await page.addInitScript(() => localStorage.setItem("cg-signal-mobile:disabled-sources", '["smoke-unreal-source"]'));
  await page.goto(fixtureUrls.mobile_url);
  const nav = page.locator(".bottom-nav");
  await expect(nav.locator("button small")).toHaveText(["Latest", "Pinned"]);
  await expect(page.locator("[data-open-brief], #daily-brief, .brief-panel")).toHaveCount(0);
  await expect(page.locator("#story-list h3")).toHaveText(["Blender Lighting Workflow"]);
  await page.locator('[data-pin-id="smoke-blender-article"]').click();
  await expect(page.locator("#pinned-total")).toHaveText("1");
  for (const width of [320, 390, 768, 1000, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(nav).toHaveCSS("position", width < 1000 ? "fixed" : "static");
    const geometry = await nav.evaluate(el => {
      const [latest, pinned] = [...el.querySelectorAll("button")].map(b => b.getBoundingClientRect());
      const css = getComputedStyle(el);
      return {
        used: latest.width + pinned.width,
        available: el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
        overlap: pinned.right > document.querySelector("#scroll-top-button").getBoundingClientRect().left,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(Math.abs(geometry.used - geometry.available)).toBeLessThan(1);
    expect(geometry.overlap || geometry.overflow).toBe(false);
    await nav.locator('[data-view="pinned"]').click();
    await expect(page.locator("#backup-pins")).toBeVisible();
    await expect(page.locator("#story-list h3")).toHaveText(["Blender Lighting Workflow"]);
    await nav.locator('[data-view="latest"]').click();
    await expect(page.locator("#backup-pins")).toBeHidden();
  }
  await expectCleanBrowser(guards);
});

test("the Japanese link, remembered language and in-place toggle keep original stories and pins", async ({ browser }) => {
  const context = await browser.newContext({ ...PIXEL_7, viewport: { width: 320, height: 690 },
    locale: "en-US", serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    const guards = await installBrowserGuards(page);
    const url = fixtureUrls.mobile_url;
    const payload = await (await page.request.get(url + "feed.json")).json();
    const article = payload.articles.find(row => row.id === "smoke-unreal-article");
    // A cached feed from a previous release may still contain these fields.
    payload.reading_tips = [{ id: article.id, ja: "旧要約", en: "Old note" }];
    payload.brief_leads = [{ ja: "旧比較", en: "Old comparison" }];
    await page.route("**/feed.json", route => route.fulfill({ json: payload }));
    await page.goto(url + "?lang=ja");
    await expect(page.locator("html")).toHaveAttribute("lang", "ja");
    const button = page.locator("[data-language-toggle]");
    const pin = page.locator('[data-pin-id="smoke-unreal-article"]');
    await expect(button).toHaveText("English");
    await page.locator('[data-lane="Tech & Development"]').click();
    await pin.click();
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await expect(page.locator(".bottom-nav button small")).toHaveText(["新着", "ピン留め"]);
    await expect(page.locator("#story-list")).toContainText(article.title);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator(".reader-rail")).toBeVisible();
    await expect(page.locator("body")).not.toContainText(/今日の要点|旧要約|旧比較/);
    await page.setViewportSize({ width: 320, height: 690 });
    await page.goto(url);
    await expect(page.locator("html")).toHaveAttribute("lang", "ja");
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-lane="Tech & Development"]')).toHaveAttribute("aria-pressed", "true");
    await page.evaluate(() => { window.sameDocument = true; });
    await button.click();
    expect(await page.evaluate(() => window.sameDocument)).toBe(true);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await expect(pin).toHaveAccessibleName("Unpin " + article.title);
    await expect(page.locator(".bottom-nav button small")).toHaveText(["Latest", "Pinned"]);
    await expect(page.locator("body")).not.toContainText(/Daily brief|Old note|Old comparison/);
    await button.click();
    await page.locator('[data-view="pinned"]').click();
    await expect(page.locator("#backup-pins")).toHaveText("バックアップ");
    await expect(page.locator("#restore-pins")).toHaveText("復元");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expectCleanBrowser(guards);
  } finally {
    await context.close();
  }
});

const readerSite = "https://cg-signal-public.hattedpuppet.workers.dev/";
const syncSite = "https://cg-signal-pin-sync.hattedpuppet.workers.dev/";
const pagesSite = "https://hattedpuppet.github.io/cg-signal/";

async function localReader(page, site) {
  // Keep the real origin boundary while serving only local fixtures.
  await page.route(site + "**", async route => {
    const target = new URL(route.request().url().slice(site.length), fixtureUrls.mobile_url);
    expect(target.origin).toBe(new URL(fixtureUrls.mobile_url).origin);
    await route.fulfill({ response: await page.request.get(target.href, { maxRedirects: 0 }) });
  });
}

test("the shared Pages origin keeps local pins and exports with no sync access", async ({ browser }) => {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const guard = await installBrowserGuards(page);
  try {
    await localReader(page, pagesSite);
    await page.goto(pagesSite + "?lang=ja");
    await page.locator('[data-pin-id="smoke-blender-article"]').click();
    await page.evaluate(() => localStorage.setItem("cg-signal-mobile:pin-sync-v1", "old-secret"));
    await page.reload();
    await page.locator('[data-view="pinned"]').click();
    await expect(page.locator("#pin-sync")).toBeHidden();
    await expect(page.locator("#sync-move a")).toHaveAttribute("href", readerSite);
    await expect(page.locator("#sync-move")).toContainText("バックアップ");
    page.once("dialog", dialog => dialog.accept());
    await page.locator("#sync-forget").click();
    await expect(page.locator("#sync-forget")).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem("cg-signal-mobile:pin-sync-v1"))).toBeNull();
    const download = page.waitForEvent("download");
    await page.locator("#backup-pins").click();
    const file = JSON.parse(await readFile(await (await download).path(), "utf8"));
    expect(file.article_ids).toEqual(["smoke-blender-article"]);
    expect(JSON.stringify(file)).not.toContain("old-secret");
    await expectCleanBrowser(guard);
  } finally { await page.close(); }
});

test("blocked device storage never falls back to a plaintext key or changes local pins", async ({ browser }) => {
  const page = await browser.newPage({ serviceWorkers: "block" });
  const guard = await installBrowserGuards(page);
  try {
    await localReader(page, readerSite);
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => { throw new DOMException("Storage unavailable", "SecurityError"); };
    });
    await page.goto(readerSite + "?lang=en");
    await page.locator('[data-pin-id="smoke-blender-article"]').click();
    await page.locator('[data-view="pinned"]').click();
    await page.locator("#pin-sync summary").click();
    await page.locator("#sync-create").click();
    await expect(page.locator("#sync-message")).toContainText("Check browser storage");
    await page.locator("#sync-enter").click();
    await page.locator("#sync-input").fill("ABCD-EFGH-JKLM-NPQR-STUV");
    await page.locator("#sync-join").click();
    await expect(page.locator("#sync-join")).toBeEnabled();
    await expect(page.locator("#sync-message")).toContainText("Check browser storage");
    expect(await page.evaluate(() => localStorage.getItem("cg-signal-mobile:pin-sync-v1"))).toBeNull();
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await expectCleanBrowser(guard);
  } finally { await page.close(); }
});

for (const blocked of ["writes", "writes and removals"]) {
  test("disconnect does not resume automatically when storage blocks " + blocked, async ({ browser }) => {
    const page = await browser.newPage({ serviceWorkers: "block" });
    const guard = await installBrowserGuards(page);
    const { fetcher } = pinStoreFixture(pinWorker, new URL(readerSite).origin);
    const requests = [];
    try {
      await localReader(page, readerSite);
      await page.route(syncSite + "**", async route => {
        const request = route.request();
        requests.push(new URL(request.url()).pathname);
        const response = await fetcher(request.url(), {
          method: request.method(), headers: await request.allHeaders(), body: request.postDataBuffer() || undefined,
        });
        await route.fulfill({
          status: response.status, headers: Object.fromEntries(response.headers),
          body: response.body ? Buffer.from(await response.arrayBuffer()) : undefined,
        });
      });
      await page.goto(readerSite + "?lang=en");
      await page.locator('[data-pin-id="smoke-blender-article"]').click();
      await page.locator('[data-view="pinned"]').click();
      await page.locator("#pin-sync summary").click();
      await page.locator("#sync-create").click();
      await page.locator("#sync-cancel").click();
      await expect(page.locator("#sync-invite")).toBeHidden();
      expect(await deviceKeyCount(page)).toBe(1);
      await page.evaluate(all => {
        const { setItem, removeItem } = Storage.prototype;
        const removeKey = IDBObjectStore.prototype.delete;
        window.restoreStorage = () => {
          Object.assign(Storage.prototype, { setItem, removeItem });
          IDBObjectStore.prototype.delete = removeKey;
        };
        const reject = () => { throw new DOMException("Quota exceeded", "QuotaExceededError"); };
        Storage.prototype.setItem = reject;
        if (all) {
          Storage.prototype.removeItem = reject;
          IDBObjectStore.prototype.delete = reject;
        }
      }, blocked !== "writes");
      const count = requests.length;
      page.once("dialog", dialog => dialog.accept());
      await page.locator("#sync-leave").click();
      if (blocked === "writes") {
        await expect(page.locator("#sync-state")).toHaveText("This browser only");
        expect(await deviceKeyCount(page)).toBe(0);
      } else {
        await expect(page.locator("#sync-message")).toContainText("in this tab");
        await expect(page.locator("#sync-clean")).toBeVisible();
        await expect(page.locator("#sync-retry")).toBeHidden();
      }
      await page.evaluate(async () => {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("online"));
        await new Promise(resolve => setTimeout(resolve, 450));
        window.restoreStorage();
      });
      expect(requests.length).toBe(count);
      if (blocked !== "writes") await page.locator("#sync-clean").click();
      await expect(page.locator("#sync-state")).toHaveText("This browser only");
      expect(await deviceKeyCount(page)).toBe(0);
      expect(await page.evaluate(() => localStorage.getItem("cg-signal-mobile:pin-sync-v1"))).toBeNull();
      await page.reload();
      await expect(page.locator("#pinned-total")).toHaveText("1");
      expect(requests.length).toBe(count);
      await expectCleanBrowser(guard);
    } finally { await page.close(); }
  });
}

for (const delayed of [false, true]) {
  test("an old removal retry cannot erase a fresh main device" + (delayed ? " with delayed storage events" : ""), async ({ browser }) => {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const first = await context.newPage();
    // Register before the app so the old tab cannot observe any of the
    // second tab's progress until the user taps the stale retry button.
    if (delayed) await first.addInitScript(() => {
      window.addEventListener("storage", event => event.stopImmediatePropagation(), { capture: true });
    });
    const guard = await installBrowserGuards(first);
    const { fetcher } = pinStoreFixture(pinWorker, new URL(readerSite).origin);
    const session = page => page.evaluate(() => JSON.parse(localStorage.getItem("cg-signal-mobile:pin-sync-v1")));
    const open = async page => {
      await localReader(page, readerSite);
      await page.route(syncSite + "**", async route => {
        const request = route.request();
        const response = await fetcher(request.url(), {
          method: request.method(), headers: await request.allHeaders(), body: request.postDataBuffer() || undefined,
        });
        await route.fulfill({
          status: response.status, headers: Object.fromEntries(response.headers),
          body: response.body ? Buffer.from(await response.arrayBuffer()) : undefined,
        });
      });
      await page.goto(readerSite + "?lang=en");
      await page.locator('[data-view="pinned"]').click();
      await page.locator("#pin-sync summary").click();
    };
    const create = async page => {
      await page.locator("#sync-create").click();
      await page.locator("#sync-cancel").click();
      await expect(page.locator("#sync-invite")).toBeHidden();
      return session(page);
    };
    try {
      await open(first);
      const original = await create(first);
      await first.evaluate(() => {
        const remove = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function () {
          IDBObjectStore.prototype.delete = remove;
          throw new DOMException("Temporarily blocked", "SecurityError");
        };
      });
      first.once("dialog", dialog => dialog.accept());
      await first.locator("#sync-leave").click();
      await expect(first.locator("#sync-clean")).toBeVisible();

      const second = await context.newPage();
      second.on("pageerror", error => guard.pageErrors.push(error));
      await open(second);
      await second.locator("#sync-clean").click();
      await expect(second.locator("#sync-state")).toHaveText("This browser only");
      expect(await deviceKeyCount(second)).toBe(0);
      const fresh = await create(second);
      expect(fresh.device).not.toBe(original.device);
      if (delayed) {
        await expect(first.locator("#sync-clean")).toBeVisible();
        await first.locator("#sync-clean").click();
      }
      await expect(first.locator("#sync-clean")).toBeHidden();
      await expect(first.locator("#sync-id")).toContainText(fresh.device.slice(0, 8));
      expect(await session(second)).toEqual(fresh);
      expect(await deviceKeyCount(second)).toBe(1);
      await second.locator("#sync-retry").click();
      await expect(second.locator("#sync-message")).toContainText("Last sync");
      await expectCleanBrowser(guard);
    } finally { await context.close(); }
  });
}

test("optional pairing retains approved identities when the very first merge is too large", async ({ browser }) => {
  await pairingScenario(browser, { initialOverflow: true });
});

test("optional pairing requires matching approval and protects existing pins after device removal", async ({ browser }) => {
  await pairingScenario(browser);
});

test("optional pairing recovers from a missed first acknowledgement and an offline undo across reload", async ({ browser }) => {
  await pairingScenario(browser, { loseFirstReply: true });
});

test("optional pairing allows removal at the pin limit and retries local key deletion after a storage error", async ({ browser }) => {
  await pairingScenario(browser, { fullList: true });
});

function deviceKeyCount(page) {
  return page.evaluate(() => new Promise(resolve => {
    const db = indexedDB.open("cg-signal-pairing");
    db.onsuccess = () => {
      const lookup = db.result.transaction("keys").objectStore("keys").count();
      lookup.onsuccess = () => { resolve(lookup.result); db.result.close(); };
    };
  }));
}

async function pairingScenario(browser, { loseFirstReply = false, fullList = false, initialOverflow = false } = {}) {
  const mobile = await browser.newPage({ ...PIXEL_7, viewport: { width: 320, height: 690 }, serviceWorkers: "block" });
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
  const { fetcher } = pinStoreFixture(pinWorker, new URL(readerSite).origin);
  const requests = [];
  let releaseStatus;
  const statusGate = new Promise(resolve => { releaseStatus = resolve; });
  let holdNextPoll = false, oldPollInFlight = false, releaseOldPoll;
  const oldPoll = new Promise(resolve => { releaseOldPoll = resolve; });
  const guards = [];
  let interrupted = false, reconnected = false;
  async function relay(route) {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (interrupted && !reconnected && request.frame().page() === mobile) return route.abort("internetdisconnected");
    const headers = await request.allHeaders();
    const body = request.postDataBuffer() || undefined;
    if (request.method() !== "OPTIONS") {
      requests.push({ path, body, headers });
      if (path === "/v2/devices") await statusGate;
    }
    const response = await fetcher(request.url(), { method: request.method(), headers, body });
    if (holdNextPoll && path === "/v2/devices" && response.status === 200) {
      holdNextPoll = false;
      oldPollInFlight = true;
      await oldPoll;
    }
    if (loseFirstReply && !interrupted && path === "/v2/write" && request.method() === "POST" && response.status === 204) {
      interrupted = true;
      return route.abort("internetdisconnected");
    }
    await route.fulfill({
      status: response.status, headers: Object.fromEntries(response.headers),
      body: response.body ? Buffer.from(await response.arrayBuffer()) : undefined,
    });
  }
  const open = async page => {
    await page.locator('[data-view="pinned"]').click();
    await page.locator("#pin-sync summary").click();
  };
  const resume = page => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const session = page => page.evaluate(() => JSON.parse(localStorage.getItem("cg-signal-mobile:pin-sync-v1")));
  try {
    for (const [page, name] of [[desktop, "blender"], [mobile, "unreal"]]) {
      guards.push(await installBrowserGuards(page));
      await localReader(page, readerSite);
      await page.route(syncSite + "**", relay);
      await page.goto(readerSite + "?lang=ja");
      await page.locator(`[data-pin-id="smoke-${name}-article"]`).click();
      await open(page);
      await expect(page.locator("#sync-state")).toHaveText("このブラウザのみ");
    }
    expect(requests).toHaveLength(0);
    if (initialOverflow) {
      await desktop.evaluate(() => {
        const key = "cg-signal-mobile:pinned";
        const ids = JSON.parse(localStorage.getItem(key));
        while (ids.length < 1500) ids.push("owner-" + ids.length);
        localStorage.setItem(key, JSON.stringify(ids));
      });
    }
    await desktop.locator("#sync-create").click();
    await expect(desktop.locator("#sync-code")).toBeVisible();
    const first = await desktop.locator("#sync-code").textContent();
    expect(first).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){4}$/);
    // Mobile browsers can fire several events while one check is in flight.
    await desktop.evaluate(() => {
      for (let i = 0; i < 3; i++) {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
      }
    });
    await expect.poll(() => requests.some(r => r.path === "/v2/devices")).toBe(true);
    expect(requests.filter(r => r.path === "/v2/devices")).toHaveLength(1);
    releaseStatus();
    await expect(desktop.locator("#sync-cancel")).toBeEnabled();
    await mobile.locator("#sync-enter").click();
    await mobile.locator("#sync-input").fill(first);
    await mobile.locator("#sync-join").click();
    await expect(mobile.locator("#sync-check")).toHaveText(/^\d{6}$/);
    // A pre-cancellation result arrives after the user resumes the owner
    // tab. It must recheck the invitation even when a poll was in flight.
    holdNextPoll = true;
    await resume(desktop);
    await expect.poll(() => oldPollInFlight).toBe(true);
    const cancelResponse = mobile.waitForResponse(response =>
      response.url() === syncSite + "v2/cancel" && response.request().method() === "POST");
    await mobile.locator("#sync-stop").click();
    expect((await cancelResponse).status()).toBe(204);
    await resume(desktop);
    releaseOldPoll();
    await expect(desktop.locator("#sync-invite")).toBeHidden();
    await expect(desktop.locator("#sync-approve")).toBeHidden();
    expect(await session(mobile)).toBeNull();
    await desktop.locator("#sync-create").click();
    await expect(desktop.locator("#sync-code")).toBeVisible();
    const code = await desktop.locator("#sync-code").textContent();
    expect(code).not.toBe(first);
    await mobile.locator("#sync-enter").click();
    await mobile.locator("#sync-input").fill(code);
    await mobile.locator("#sync-join").click();
    await expect(mobile.locator("#sync-check")).toHaveText(/^\d{6}$/);
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await resume(desktop);
    await expect(desktop.locator("#sync-check")).toHaveText(await mobile.locator("#sync-check").textContent());
    await resume(mobile);
    await expect(mobile.locator("#pinned-total")).toHaveText("1");
    if (!initialOverflow) await expect(desktop.locator("#pinned-total")).toHaveText("1");
    expect(await session(mobile)).toBeNull();
    expect(requests.some(r => r.path === "/v2/write")).toBe(false);
    await desktop.locator("#sync-approve").click();
    await expect(desktop.locator("#sync-invite")).toBeHidden();
    await resume(mobile);
    if (initialOverflow) {
      await expect(mobile.locator("#sync-message")).toContainText("1,500");
      const id = (await session(mobile)).device.slice(0, 8);
      await expect(desktop.locator("#sync-devices")).toContainText(id);
      await expect(mobile.locator("#sync-stop")).toBeHidden();
      await expect(mobile.locator("#sync-id")).toContainText(id);
      await mobile.reload();
      await open(mobile);
      await expect(mobile.locator("#sync-message")).toContainText("1,500");
      await expect(mobile.locator("#sync-id")).toContainText(id);
      const count = page => page.evaluate(() => JSON.parse(localStorage.getItem("cg-signal-mobile:pinned")).length);
      expect(await count(desktop)).toBe(1500);
      expect(await count(mobile)).toBe(1);
      expect(requests.some(r => r.path === "/v2/write")).toBe(false);
      for (const guard of guards) await expectCleanBrowser(guard);
      return;
    }
    if (loseFirstReply) {
      await expect(mobile.locator("#sync-message")).toContainText("同期できませんでした");
      expect(interrupted).toBe(true);
      const checkpoint = await session(mobile);
      expect(checkpoint.ids).toEqual(["smoke-unreal-article"]);
      expect(checkpoint.pending).toEqual(checkpoint.ids);
      await mobile.locator('[data-pin-id="smoke-unreal-article"]').click();
      await expect(mobile.locator("#pinned-total")).toHaveText("0");
      await mobile.reload();
      await open(mobile);
      await expect(mobile.locator("#sync-message")).toContainText("同期できませんでした");
      reconnected = true;
      await mobile.locator("#sync-retry").click();
      await expect.poll(async () => (await session(mobile)).pending).toBeUndefined();
      expect((await session(mobile)).device).toBe(checkpoint.device);
      await desktop.locator("#sync-retry").click();
      for (const page of [desktop, mobile]) {
        await expect.poll(async () => (await session(page)).ids).toEqual(["smoke-blender-article"]);
        await expect(page.locator("#pinned-total")).toHaveText("1");
        await expect(page.locator('[data-pin-id="smoke-blender-article"]')).toHaveAttribute("aria-pressed", "true");
      }
      for (const guard of guards) await expectCleanBrowser(guard);
      return;
    }
    await expect(mobile.locator("#sync-state")).toHaveText("自動同期オン");
    await expect(mobile.locator("#pinned-total")).toHaveText("2");
    const phone = await session(mobile), main = await session(desktop);
    expect(main.group).toBe(phone.group);
    expect(main.device).not.toBe(phone.device);
    expect(phone).not.toHaveProperty("key");
    for (const page of [mobile, desktop]) {
      const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
      expect(storage).not.toContain(code);
      expect(storage).not.toContain(first);
      for (const { headers } of requests) {
        expect(storage).not.toContain(headers.authorization.slice("Bearer ".length));
      }
    }
    await expect(mobile.locator("#sync-create")).toBeHidden();
    await expect(desktop.locator("#sync-devices")).toContainText(phone.device.slice(0, 8));
    await resume(desktop);
    await expect(desktop.locator("#pinned-total")).toHaveText("2");
    if (fullList) {
      const pinned = "cg-signal-mobile:pinned";
      await desktop.evaluate(k => {
        const ids = JSON.parse(localStorage.getItem(k));
        while (ids.length < 1500) ids.push("local-" + ids.length);
        localStorage.setItem(k, JSON.stringify(ids));
      }, pinned);
      await mobile.evaluate(k => {
        const ids = JSON.parse(localStorage.getItem(k));
        localStorage.setItem(k, JSON.stringify([...ids, "remote-only"]));
      }, pinned);
      await mobile.locator("#sync-retry").click();
      await expect.poll(async () => (await session(mobile)).ids).toContain("remote-only");
      // A fresh owner tab must be able to remove a lost device even though
      // the two collections cannot be combined without exceeding the limit.
      await desktop.reload();
      await open(desktop);
      await expect(desktop.locator("#sync-message")).toContainText("1,500");
      await expect(desktop.locator("#sync-devices")).toContainText(phone.device.slice(0, 8));
      desktop.once("dialog", dialog => dialog.accept());
      await desktop.locator("#sync-devices button").click();
      await expect(desktop.locator("#sync-management")).toBeHidden();
      await mobile.locator("#sync-retry").click();
      await expect(mobile.locator("#sync-message")).toContainText("アクセスは停止");

      // Damaged checkpoint metadata must not strand an owner credential.
      // Marker writes and key deletion fail together. The non-secret device
      // ID must still allow a retry from a fresh page.
      expect(await deviceKeyCount(desktop)).toBe(1);
      await desktop.evaluate(() => {
        const k = "cg-signal-mobile:pin-sync-v1";
        const old = JSON.parse(localStorage.getItem(k));
        localStorage.setItem(k, JSON.stringify({ ...old, links: -1 }));
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key === k) throw new DOMException("Full", "QuotaExceededError");
          return set.call(this, key, value);
        };
        IDBObjectStore.prototype.delete = () => { throw new DOMException("Blocked", "SecurityError"); };
      });
      desktop.once("dialog", dialog => dialog.accept());
      await desktop.locator("#sync-leave").click();
      await expect(desktop.locator("#sync-clean")).toBeVisible();
      await expect(desktop.locator("#sync-state")).toHaveText("同期オフ");
      expect(await session(desktop)).toBeNull();
      expect(await desktop.evaluate(() => localStorage.getItem("cg-signal-mobile:pin-device-v2"))).toBe(main.device);
      const stopped = requests.length;
      await desktop.reload();
      await open(desktop);
      await expect(desktop.locator("#sync-create")).toBeHidden();
      await expect(desktop.locator("#sync-message")).toContainText("再試行");
      await desktop.locator("#sync-clean").click();
      await expect(desktop.locator("#sync-state")).toHaveText("このブラウザのみ");
      expect(await deviceKeyCount(desktop)).toBe(0);
      expect(await session(desktop)).toBeNull();
      expect(await desktop.evaluate(() => localStorage.getItem("cg-signal-mobile:pin-device-v2"))).toBeNull();
      expect(await desktop.evaluate(k => JSON.parse(localStorage.getItem(k)).length, pinned)).toBe(1500);
      expect(requests.length).toBe(stopped);
      for (const guard of guards) await expectCleanBrowser(guard);
      return;
    }
    await desktop.locator('[data-pin-id="smoke-unreal-article"]').click();
    await expect.poll(() => requests.filter(entry => entry.path === "/v2/write").length).toBe(2);
    await mobile.reload();
    await expect(mobile.locator("#pinned-total")).toHaveText("1");
    await expect(mobile.locator('[data-pin-id="smoke-blender-article"]')).toHaveAttribute("aria-pressed", "true");
    await open(mobile);
    await mobile.locator("[data-language-toggle]").click();
    await expect(mobile.locator("#sync-state")).toHaveText("Auto-sync on");
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    desktop.once("dialog", dialog => dialog.accept());
    await desktop.locator("#sync-devices button").click();
    await expect(desktop.locator("#sync-management")).toBeHidden();
    await expect(desktop.locator("#sync-message")).toContainText("暗号鍵");
    await resume(mobile);
    await expect(mobile.locator("#sync-message")).toContainText("no longer has access");
    await expect(mobile.locator("#pinned-total")).toHaveText("1");
    const denied = requests.length;
    await resume(mobile);
    await mobile.evaluate(() => new Promise(resolve => setTimeout(resolve, 350)));
    expect(requests.length).toBe(denied);
    mobile.once("dialog", dialog => dialog.accept());
    await mobile.locator("#sync-leave").click();
    await expect(mobile.locator("#sync-state")).toHaveText("This browser only");
    await expect(mobile.locator("#pinned-total")).toHaveText("1");
    expect(await session(mobile)).toBeNull();
    await expect.poll(() => deviceKeyCount(mobile)).toBe(0);
    const before = requests.length;
    await mobile.evaluate(() => window.dispatchEvent(new Event("online")));
    await mobile.reload();
    await expect(mobile.locator("#pinned-total")).toHaveText("1");
    expect(requests.length).toBe(before);
    // Another tab holds the Web Lock. Disconnecting must invalidate the
    // queued request to create a code, even if the lock is released later.
    await desktop.evaluate(() => new Promise(ready => {
      window.holding = navigator.locks.request("cg-signal-mobile:pin-sync-v1", () =>
        new Promise(finish => { window.unlock = finish; ready(); }));
    }));
    await desktop.locator("#sync-create").click();
    await expect(desktop.locator("#sync-create")).toBeDisabled();
    desktop.once("dialog", dialog => dialog.accept());
    await desktop.locator("#sync-leave").click();
    await expect(desktop.locator("#sync-state")).toHaveText("このブラウザのみ");
    const beforeUnlock = requests.length;
    await desktop.evaluate(async () => {
      window.unlock();
      await window.holding;
      await navigator.locks.request("cg-signal-mobile:pin-sync-v1", () => {});
    });
    await expect(desktop.locator("#sync-create")).toBeEnabled();
    await expect(desktop.locator("#sync-message")).toContainText("同期を解除しました");
    expect(await desktop.evaluate(() => localStorage.getItem("cg-signal-mobile:pin-sync-v1") === null)).toBe(true);
    expect(requests.length).toBe(beforeUnlock);
    for (const { body, headers } of requests) {
      expect(headers.cookie).toBeUndefined();
      expect(headers.referer).toBeUndefined();
      expect(headers.origin).toBe(new URL(readerSite).origin);
      expect(body?.toString("utf8") || "").not.toContain("smoke-");
      expect(body?.toString("utf8") || "").not.toContain(code);
    }
    for (const guard of guards) await expectCleanBrowser(guard);
  } finally {
    releaseStatus();
    releaseOldPoll();
    await mobile.close();
    await desktop.close();
  }
}

test.describe("mobile pinned links", () => {
  test.use({ ...PIXEL_7, serviceWorkers: "block" });

  test("backup restores across browsers after feed rollover and can be read without a feed", async ({ page, browser }) => {
    const guards = await installBrowserGuards(page);
    const url = fixtureUrls.mobile_url;
    await page.goto(url);
    await page.locator('[data-pin-id="smoke-blender-article"]').click();
    await page.locator('[data-view="pinned"]').click();
    const download = page.waitForEvent("download");
    await page.locator("#backup-pins").click();
    const path = await (await download).path();
    const second = await browser.newPage({ serviceWorkers: "block" });
    try {
      const nextGuards = await installBrowserGuards(second);
      const payload = await (await page.request.get(url + "feed.json")).json();
      payload.articles = payload.articles.filter(row => row.id !== "smoke-blender-article");
      let offline = false;
      await second.route("**/feed.json", route => offline ? route.abort() : route.fulfill({ json: payload }));
      await second.goto(url);
      await second.locator('[data-pin-id="smoke-unreal-article"]').click();
      await second.locator('[data-view="pinned"]').click();
      const restore = second.locator("#pin-file");
      const result = second.locator("#pin-result");
      await restore.setInputFiles(path);
      await expect(result).toContainText("Added 1 pin.");
      await restore.setInputFiles(path);
      await expect(result).toContainText("Added 0 pins.");
      await restore.setInputFiles({ name: "broken.json", mimeType: "application/json", buffer: Buffer.from("{") });
      await expect(result).toContainText("unchanged");
      await expect(second.locator("#pinned-total")).toHaveText("2");
      offline = true;
      await second.evaluate(() => localStorage.removeItem("cg-signal-mobile:last-feed"));
      await second.reload();
      await expect(second.locator("#update-status")).toContainText("local pins only");
      await expect(second.locator("#story-list h3")).toHaveCount(2);
      await expect(second.locator("#story-list").getByRole("link", { name: "Blender Lighting Workflow" }))
        .toHaveAttribute("href", "https://example.test/articles/blender-lighting");
      await expect(second.locator("#backup-pins")).toBeEnabled();
      await expect(second.locator(".bottom-nav [data-open-brief]")).toHaveCount(0);
      await expectCleanBrowser(nextGuards);
    } finally {
      await second.close();
    }
    await expectCleanBrowser(guards);
  });

  test("an additional pin never evicts the oldest ID", async ({ page }) => {
    const guards = await installBrowserGuards(page);
    const ids = ["smoke-unreal-article", ...Array.from({ length: 1499 }, (_, i) => "saved-" + i)];
    await page.addInitScript(ids => localStorage.setItem("cg-signal-mobile:pinned", JSON.stringify(ids)), ids);
    await page.goto(fixtureUrls.mobile_url);
    await page.locator('[data-pin-id="smoke-blender-article"]').click();
    await expect(page.locator("#notice")).toContainText("1,500");
    await expect(page.locator("#bookmark-toast")).toContainText("1,500");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("cg-signal-mobile:pinned")))).toEqual(ids);
    await page.locator('[data-pin-id="smoke-unreal-article"]').click();
    await page.locator('[data-pin-id="smoke-blender-article"]').click();
    await expect(page.locator('[data-pin-id="smoke-blender-article"]')).toHaveAttribute("aria-pressed", "true");
    await expectCleanBrowser(guards);
  });

  test("a full ID-only restore can free one slot by explicit confirmation, even without article cards", async ({ page }) => {
    const guards = await installBrowserGuards(page);
    const ids = Array.from({ length: 1500 }, (_, i) => "archived-" + i);
    const data = { kind: "cg-signal-legacy-saved", version: 1, article_ids: ids };
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("cg-signal-mobile:pinned")));
    await page.goto(fixtureUrls.mobile_url);
    await page.locator('[data-view="pinned"]').click();
    await page.locator("#pin-file").setInputFiles({
      name: "legacy.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
    });
    await expect(page.locator("#pin-coverage")).toContainText("1500 saved by ID only");
    await expect(page.locator("#story-list .story-card")).toHaveCount(0);
    await page.locator("#missing-pins summary").click();
    const select = page.locator("#missing-pin");
    const unpin = page.locator("#unpin-missing");
    await expect(unpin).toBeDisabled();
    await select.selectOption("archived-9");
    page.once("dialog", dialog => dialog.dismiss());
    await unpin.click();
    expect(await stored()).toEqual(ids);
    let confirmation;
    page.once("dialog", async dialog => {
      confirmation = dialog.message();
      await dialog.accept();
    });
    await unpin.click();
    expect(confirmation).toContain("archived-9");
    await expect(page.locator("#pin-coverage")).toContainText("1499 saved by ID only");
    await expect(unpin).toBeDisabled();
    await page.locator('[data-view="latest"]').click();
    await page.locator('[data-pin-id="smoke-unreal-article"]').click();
    await page.reload();
    expect(await stored()).toEqual([...ids.filter(id => id !== "archived-9"), "smoke-unreal-article"]);
    await expect(page.locator('[data-pin-id="smoke-unreal-article"]')).toHaveAttribute("aria-pressed", "true");
    await expectCleanBrowser(guards);
  });

  test("two tabs keep each other's pins and refuse to overwrite unreadable storage", async ({ page, context }) => {
    const guards = await installBrowserGuards(page);
    const tab = await context.newPage();
    await Promise.all([page.goto(fixtureUrls.mobile_url), tab.goto(fixtureUrls.mobile_url)]);
    await page.locator('[data-pin-id="smoke-blender-article"]').click();
    await expect(tab.locator("#pinned-total")).toHaveText("1");
    await tab.locator('[data-pin-id="smoke-unreal-article"]').click();
    await expect(page.locator("#pinned-total")).toHaveText("2");
    await tab.evaluate(() => localStorage.setItem("cg-signal-mobile:pinned", "[broken"));
    await expect(page.locator("#notice")).toContainText("Could not read stored pins");
    await page.locator('[data-pin-id="smoke-unreal-article"]').click();
    expect(await page.evaluate(() => localStorage.getItem("cg-signal-mobile:pinned"))).toBe("[broken");
    await expect(page.locator("#pinned-total")).toHaveText("2");
    await expectCleanBrowser(guards);
  });

  test("an interrupted restore leaves the old IDs and links intact", async ({ page }) => {
    const guards = await installBrowserGuards(page);
    await page.goto(fixtureUrls.mobile_url);
    await page.locator('[data-pin-id="smoke-blender-article"]').click();
    await page.locator('[data-view="pinned"]').click();
    const snapshot = () => page.evaluate(() => [localStorage.getItem("cg-signal-mobile:pinned"),
      localStorage.getItem("cg-signal-mobile:pin-links")]);
    const before = await snapshot();
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "cg-signal-mobile:pinned") throw new DOMException("Full", "QuotaExceededError");
        return set.call(this, key, value);
      };
    });
    const ids = { kind: "cg-signal-legacy-saved", version: 1, article_ids: ["smoke-unreal-article"] };
    await page.locator("#pin-file").setInputFiles({
      name: "pins.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(ids)),
    });
    await expect(page.locator("#pin-result")).toContainText("Could not store");
    expect(await snapshot()).toEqual(before);
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await expectCleanBrowser(guards);
  });

  test("warns if a link cannot be stored and keeps the ID and in-tab export", async ({ page }) => {
    await page.addInitScript(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "cg-signal-mobile:pin-links") throw new DOMException("Full", "QuotaExceededError");
        return set.call(this, key, value);
      };
    });
    await page.goto(fixtureUrls.mobile_url);
    await page.locator('[data-pin-id="smoke-blender-article"]').click();
    await expect(page.locator("#notice")).toContainText("could not save your pins");
    await expect(page.locator("#export-links")).toBeEnabled();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("cg-signal-mobile:pinned"))))
      .toEqual(["smoke-blender-article"]);
  });

  test("interview pins survive rollover when only the section is enabled", async ({ page }) => {
    const guards = await installBrowserGuards(page);
    const url = fixtureUrls.mobile_url;
    const payload = await (await page.request.get(`${url}feed.json`)).json();
    const main = { id: "automaton", name: "AUTOMATON" };
    const section = { id: "automaton-interviews", name: "AUTOMATON Interviews", publisher_id: main.id };
    const legacy = { ...payload.articles[0], id: "older-interview", title: "Older interview",
      source: main.name, source_id: main.id, url: "https://automaton-media.com/articles/interviewsjp/old",
      summary: "", sources: undefined, related: undefined };
    // This link came from the section feed but does not use the legacy URL pattern.
    const fresh = { ...legacy, id: "fresh-interview", title: "Recent interview",
      url: "https://automaton-media.com/articles/other/new", summary: "Do not store this excerpt",
      sources: [main, { ...section, name: "Untrusted display name", extra: "discard me" }] };
    payload.sources.push(main, section);
    payload.articles.push(fresh);
    await page.addInitScript(legacy => {
      if (localStorage.getItem("cg-signal-mobile:pinned")) return;
      localStorage.setItem("cg-signal-mobile:disabled-sources", JSON.stringify(["automaton"]));
      localStorage.setItem("cg-signal-mobile:pinned", JSON.stringify([legacy.id]));
      localStorage.setItem("cg-signal-mobile:pin-links", JSON.stringify([legacy]));
    }, legacy);
    await page.route("**/feed.json", route => route.fulfill({ json: payload }));
    await page.goto(url);
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await page.locator('[data-pin-id="fresh-interview"]').click();
    await expect(page.locator("#pinned-total")).toHaveText("2");
    const links = await page.evaluate(() => JSON.parse(localStorage.getItem("cg-signal-mobile:pin-links")));
    expect(links.map(row => row.sources)).toEqual([[section], [section]]);
    expect(links.every(row => !row.summary && !row.related && !row.image)).toBe(true);

    payload.articles.pop();
    payload.sources = payload.sources.filter(item => ![section.id, main.id].includes(item.id));
    await page.evaluate(() => localStorage.removeItem("cg-signal-mobile:last-feed"));
    await page.reload();
    await expect(page.locator("#pinned-total")).toHaveText("2");
    await page.locator('[data-view="pinned"]').click();
    await expect(page.locator("#story-list h3")).toHaveCount(2);
    await page.locator("#filter-drawer-handle").click();
    await page.locator('[data-source-option="automaton-interviews"]').click();
    for (const article of [legacy, fresh]) {
      await expect(page.getByRole("link", { name: article.title })).toHaveAttribute("href", article.url);
    }
    await page.locator("#source-manage-button").click();
    await page.locator('[data-toggle-source="automaton-interviews"]').click();
    await expect(page.locator("#pinned-total")).toHaveText("0");
    await page.locator('[data-toggle-source="automaton"]').click();
    await expect(page.locator("#pinned-total")).toHaveText("2");
    await expectCleanBrowser(guards);
  });

  test("keeps old and new links after rollover without changing Latest or the ID export", async ({ page }) => {
    const guards = await installBrowserGuards(page);
    const url = fixtureUrls.mobile_url;
    const payload = await (await page.request.get(`${url}feed.json`)).json();
    const [legacy, added] = payload.articles;
    await page.addInitScript(({ legacy, added }) => {
      if (localStorage.getItem("cg-signal-mobile:pinned")) return;
      localStorage.setItem("cg-signal-mobile:pinned", JSON.stringify([legacy.id, "unknown"]));
      localStorage.setItem("cg-signal-mobile:pin-links", JSON.stringify([
        { ...added, id: "unknown", url: "javascript:alert(1)" }, null,
      ]));
    }, { legacy, added });
    await page.route("**/feed.json", route => route.fulfill({ json: payload }));
    await page.goto(url);
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await page.locator(`[data-pin-id="${added.id}"]`).click();
    await expect(page.locator("#pinned-total")).toHaveText("2");
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("cg-signal-mobile:pin-links")));
    expect(saved.map(row => row.id)).toEqual([legacy.id, added.id]);
    expect(saved.every(row => !row.summary && !row.related && !row.image)).toBe(true);

    payload.articles = [{ ...legacy, id: "fresh", title: "New release", url: "https://example.test/fresh" }];
    payload.sources = payload.sources.filter(source => source.id === legacy.source_id);
    await page.evaluate(() => localStorage.removeItem("cg-signal-mobile:last-feed"));
    await page.reload();
    await expect(page.locator("#story-list h3")).toHaveText(["New release"]);
    await expect(page.locator("#pinned-total")).toHaveText("2");
    await page.locator('[data-view="pinned"]').click();
    await expect(page.locator("#story-list h3")).toHaveCount(2);
    await expect(page.getByRole("link", { name: added.title })).toHaveAttribute("href", added.url);
    await page.locator("#filter-drawer-handle").click();
    await page.locator("#source-manage-button").click();
    await page.locator(`[data-toggle-source="${added.source_id}"]`).click();
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await expect(page.locator("#story-list h3")).toHaveText([legacy.title]);
    await page.locator("#enable-all-sources").click();
    await page.locator(".source-manager-done").click();
    await expect(page.locator("#pinned-total")).toHaveText("2");

    async function downloadText(button) {
      const pending = page.waitForEvent("download");
      await page.locator(button).click();
      const file = await pending;
      const { readFile } = await import("node:fs/promises");
      return readFile(await file.path(), "utf8");
    }
    const links = await downloadText("#export-links");
    expect(links).toContain(added.url);
    expect(links).toContain(legacy.title);
    expect(links).not.toContain("javascript:");
    expect(JSON.parse(await downloadText("#export-pins"))).toEqual({
      kind: "cg-signal-legacy-saved", version: 1, article_ids: [legacy.id, added.id, "unknown"].sort(),
    });
    await page.locator(`[data-pin-id="${added.id}"]`).click();
    await page.reload();
    await expect(page.locator("#story-list h3")).toHaveText([legacy.title]);
    await expect(page.locator("#pinned-total")).toHaveText("1");
    await expectCleanBrowser(guards);
  });
});
