// Adapt the approved D1 metadata to the existing mobile reader's v2 contract.
// Include saved items beyond the latest window without scanning all rows into JS.
const RECENT_LIMIT = 1250;
const groups = new Set(["Unreal Engine", "Unity", "Blender", "Substance 3D", "Houdini", "AI"]);
const fallbackAccent = "#7fa9ff";

interface FeedRow {
  source_id: string;
  source_name: string;
  url: string;
  title: string;
  topic: string;
  lane: string;
  published_at: string;
  snapshot_at: string;
  software_tags: string;
  topic_tags: string;
  saved: number;
  saved_only: number;
}

const projection = `c.source_id, c.source_name, c.url, c.title, c.topic, c.lane, c.published_at, c.snapshot_at, c.software_tags, c.topic_tags`;

function tags(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((tag): tag is string => typeof tag === "string" && !!tag.trim() && tag.length <= 120).slice(0, 32);
}

export async function mobileFeed(db: D1Database, { savedOnly = false } = {}) {
  const recentAndSaved = `WITH recent AS (
    SELECT * FROM collector_materials ORDER BY published_at DESC, source_id, url LIMIT ${RECENT_LIMIT}
  )
  SELECT ${projection}, coalesce(b.url IS NOT NULL, 0) AS saved, 0 AS saved_only FROM recent c
  LEFT JOIN catalog_bookmarks b USING (source_id, url)
  UNION ALL
  SELECT ${projection}, 1 AS saved, 1 AS saved_only FROM catalog_bookmarks b
  JOIN collector_materials c USING (source_id, url)
  WHERE NOT EXISTS (SELECT 1 FROM recent r WHERE r.source_id = b.source_id AND r.url = b.url)
  ORDER BY published_at DESC, source_id, url`;
  const saved = `SELECT ${projection}, 1 AS saved, 1 AS saved_only FROM catalog_bookmarks b
    JOIN collector_materials c USING (source_id, url) ORDER BY c.published_at DESC, c.source_id, c.url`;
  const { results } = await db.prepare(savedOnly ? saved : recentAndSaved).all<FeedRow>();

  let latest = "";
  const sources = new Map<string, { id: string; name: string; accent: string; count: number }>();
  const articles = results.flatMap(row => {
    const url = new URL(row.url);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return [];
    const id = row.source_id.slice(0, 200), name = row.source_name.slice(0, 300);
    const accent = row.source_id === "blender-developers" ? "#f18a21" : fallbackAccent;
    if (!sources.has(id)) {
      if (sources.size >= 300) return [];
      sources.set(id, { id, name, accent, count: 0 });
    }
    sources.get(id)!.count++;
    if (row.snapshot_at > latest) latest = row.snapshot_at;
    const lane = row.lane === "Industry" || row.lane === "Business" ? row.lane : "Tech & Development";
    const softwareTags = tags(row.software_tags);
    const group = softwareTags.find(tag => groups.has(tag)) ??
      (lane === "Industry" ? "Industry context" : lane === "Business" ? "Business context" : "Production techniques");
    return [{
      id: JSON.stringify([row.source_id, row.url]), source_id: id, source: name, title: row.title.slice(0, 5000), url: row.url,
      published_at: row.published_at, lane, topic: row.topic.slice(0, 120), software_group: group,
      software_tags: softwareTags, topic_tags: tags(row.topic_tags), summary: "", accent, saved: row.saved === 1, catalog_saved_only: row.saved_only === 1,
    }];
  });
  return { feed_schema_version: 2, generated_at: latest || "1970-01-01T00:00:00.000Z",
    unique_count: articles.length, articles, sources: [...sources.values()] };
}
