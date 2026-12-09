// Offline logical backup of the catalog only. No Cloudflare calls or writes.
import { createHash } from "node:crypto";

const fields = ["source_id", "url", "collector_id", "source_name", "title", "published_at",
  "lane", "topic", "topic_tags", "software_tags", "snapshot_at"];
export const catalogRowsSql = `SELECT ${fields.join(", ")} FROM collector_materials ORDER BY source_id, url`;
const encoded = rows => JSON.stringify(rows);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const hash = rows => createHash("sha256").update(encoded(rows), "utf8").digest("hex");

function normalizeRows(rows) {
  if (!Array.isArray(rows)) throw new Error("Catalog rows must be an array");
  const keys = new Set();
  return rows.map(row => {
    // Rebuild from an allowlist so the backup cannot retain arbitrary data.
    const record = Object.fromEntries(fields.map(field => {
      const value = row?.[field];
      if (typeof value !== "string") throw new Error(`Invalid backup field: ${field}`);
      if (["topic_tags", "software_tags"].includes(field)) {
        const tags = JSON.parse(value);
        if (!Array.isArray(tags) || tags.some(tag => typeof tag !== "string")) throw new Error(`Invalid backup field: ${field}`);
        return [field, JSON.stringify(tags)];
      }
      return [field, value];
    }));
    const key = JSON.stringify([record.source_id, record.url]);
    if (keys.has(key)) throw new Error("Duplicate catalog key in backup");
    keys.add(key);
    return record;
  }).sort((a, b) => compare(a.source_id, b.source_id) || compare(a.url, b.url));
}

export function makeCatalogBackup(rows) {
  const records = normalizeRows(rows);
  return { version: 1, dataset: "collector_materials", count: records.length, sha256: hash(records), records };
}

export function catalogRestoreBatches(backup) {
  if (backup?.version !== 1 || backup.dataset !== "collector_materials") throw new Error("Unknown backup format");
  const records = normalizeRows(backup.records);
  if (backup.count !== records.length || hash(records) !== backup.sha256) throw new Error("Backup integrity check failed");
  const bySnapshot = new Map();
  for (const { snapshot_at, topic_tags, software_tags, ...row } of records) {
    if (!bySnapshot.has(snapshot_at)) bySnapshot.set(snapshot_at, []);
    bySnapshot.get(snapshot_at).push({ ...row, topic_tags: JSON.parse(topic_tags), software_tags: JSON.parse(software_tags) });
  }
  return [...bySnapshot].flatMap(([snapshot_at, items]) => {
    const result = [];
    for (let start = 0; start < items.length; start += 25) {
      result.push({ version: 1, snapshot_at, records: items.slice(start, start + 25) });
    }
    return result;
  });
}
