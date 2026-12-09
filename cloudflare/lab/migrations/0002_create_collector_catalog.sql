-- Staged catalog, deliberately not exposed by the public lab routes.
CREATE TABLE collector_materials (
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  collector_id TEXT NOT NULL,
  source_name TEXT NOT NULL,
  title TEXT NOT NULL,
  published_at TEXT NOT NULL,
  lane TEXT NOT NULL,
  topic TEXT NOT NULL,
  topic_tags TEXT NOT NULL,
  software_tags TEXT NOT NULL,
  snapshot_at TEXT NOT NULL,
  PRIMARY KEY (source_id, url)
);
