import { articleIsPublishable, articleIsRenderSafe } from "./domain.mjs?v=20261227-v37";

export const PIN_LIMIT = 1500;
export const PIN_FILE_LIMIT = 16 * 1024 * 1024;
export const LIMIT_MESSAGE = "This browser has room for 1,500 pins. Unpin a story to make space. Your existing pins are unchanged.";
export const INTERVIEWS = Object.freeze({
  id: "automaton-interviews", name: "AUTOMATON Interviews", publisher_id: "automaton",
});

// Keep only the link and its filter labels. Ignore untrusted extra fields in
// browser storage and never copy publisher excerpts, related links or images.
export function pinLink({ id, title, url, published_at, source, source_id, lane, software_group,
    software_tags = [], topic_tags = [], story_type, sources, related }) {
  const link = { id, title, url, published_at, source, source_id, lane, software_group, software_tags, topic_tags,
    story_type: typeof story_type === "string" ? story_type : undefined, summary: "" };
  if (source_id === INTERVIEWS.publisher_id && (
    url.startsWith("https://automaton-media.com/articles/interviewsjp/")
    || (sources?.some(s => s.id === INTERVIEWS.id && s.publisher_id === source_id)
      && !related?.some(r => r.source === INTERVIEWS.name || r.source_id === INTERVIEWS.id))
  )) link.sources = [INTERVIEWS];
  return link;
}

export function pinBackup(pinned, links) {
  return { kind: "cg-signal-pins", version: 1, article_ids: [...pinned],
    links: [...links.values()].filter(row => pinned.has(row.id)).map(pinLink) };
}

// Validate the whole file before merging. Old ID-only exports can only
// recover a link when the same story is available from another local source.
export function mergePins(data, current, savedLinks, articles) {
  const legacy = data?.kind === "cg-signal-legacy-saved";
  const ids = data?.article_ids;
  const rows = legacy && data.links === undefined ? [] : data?.links;
  const invalid = "Choose a valid CG Signal pin backup. Your pins are unchanged.";
  if (data?.version !== 1 || (!legacy && data.kind !== "cg-signal-pins") ||
      !Array.isArray(ids) || ids.length > PIN_LIMIT || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(id)) ||
      !Array.isArray(rows) || rows.length > ids.length || (legacy && data.links !== undefined)) {
    throw new Error(invalid);
  }
  const requested = new Set(ids);
  const incoming = new Map();
  for (const row of rows) {
    if (!articleIsRenderSafe(row) || !articleIsPublishable(row) || !requested.has(row.id) || incoming.has(row.id)) {
      throw new Error(invalid);
    }
    incoming.set(row.id, pinLink(row));
  }
  const pinned = new Set([...current, ...ids]);
  if (pinned.size > PIN_LIMIT) throw new Error("These pins would exceed the 1,500 limit. Your pins are unchanged.");
  const available = new Map(articles.map(row => [row.id, row]));
  const links = new Map();
  for (const id of pinned) {
    const link = savedLinks.get(id) || available.get(id) || incoming.get(id);
    if (link) links.set(id, pinLink(link));
  }
  return { pinned, links, added: pinned.size - current.size };
}
