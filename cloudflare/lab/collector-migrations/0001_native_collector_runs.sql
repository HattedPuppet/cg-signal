CREATE TABLE native_collector_runs (
  slot_ms INTEGER NOT NULL PRIMARY KEY,
  cron TEXT NOT NULL,
  started_ms INTEGER NOT NULL,
  finished_ms INTEGER,
  status TEXT NOT NULL CHECK (status IN ('running', 'fresh', 'not_modified', 'skipped', 'failed')),
  etag TEXT,
  last_modified TEXT,
  last_fetched_ms INTEGER,
  snapshot_json TEXT,
  error_code TEXT
);
