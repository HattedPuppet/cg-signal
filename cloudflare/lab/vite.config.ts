import { cloudflare } from "@cloudflare/vite-plugin";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  publicDir: mode === "private-staging" && process.env.CG_SIGNAL_STAGING_PUBLIC_SNAPSHOT === "1"
    ? preparedAssets() : false,
  plugins: [cloudflare()],
  server: {
    host: "127.0.0.1",
    port: 8787,
    strictPort: true,
  },
}));

function preparedAssets() {
  const dir = resolve(process.env.CG_SIGNAL_STAGING_SNAPSHOT_DIR ?? ".cloudflare/parity/staged");
  const manifest = JSON.parse(readFileSync(resolve(dir, "manifest.json"), "utf8"));
  const invalid = () => new Error("The prepared public snapshot does not match its manifest.");
  if (manifest.kind !== "public-mobile-preview-v1") throw invalid();
  const assets = resolve(dir, "assets");
  if (!lstatSync(assets).isDirectory() || readdirSync(assets).sort().join(",") !== "briefing.json,feed.json,thumbnails") throw invalid();
  const sha256 = (body: Buffer) => createHash("sha256").update(body).digest("hex");
  const references = new Set<string>();
  for (const name of ["feed.json", "briefing.json"]) {
    const file = resolve(assets, name), info = lstatSync(file);
    if (!info.isFile() || info.size > 16 * 1024 * 1024) throw invalid();
    const bytes = readFileSync(file);
    if (sha256(bytes) !== manifest.sha256?.[name]) throw invalid();
    if (name !== "feed.json") continue;
    const feed = JSON.parse(bytes.toString("utf8"));
    if (!Array.isArray(feed.articles) || feed.articles.length !== manifest.articles) throw invalid();
    for (const article of feed.articles) {
      if (article?.image === "") continue;
      if (typeof article?.image !== "string" || !/^thumbnails\/[a-f0-9]{64}\.(jpg|png|webp)$/.test(article.image)) throw invalid();
      references.add(article.image.slice("thumbnails/".length));
    }
  }
  const thumbs = resolve(assets, "thumbnails");
  if (!lstatSync(thumbs).isDirectory()) throw invalid();
  const names = readdirSync(thumbs);
  if (names.length !== manifest.thumbnail_assets || names.length !== references.size || names.length > 1500) throw invalid();
  let totalBytes = 0;
  for (const name of names) {
    if (!references.has(name)) throw invalid();
    const file = resolve(thumbs, name), info = lstatSync(file);
    totalBytes += info.size;
    if (!info.isFile() || info.size > 2_000_000 || totalBytes > 64_000_000 || sha256(readFileSync(file)) !== name.slice(0, 64)) throw invalid();
  }
  return assets;
}
