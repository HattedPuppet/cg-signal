CREATE TABLE catalog_bookmarks (
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  PRIMARY KEY (source_id, url),
  FOREIGN KEY (source_id, url) REFERENCES collector_materials (source_id, url)
);
