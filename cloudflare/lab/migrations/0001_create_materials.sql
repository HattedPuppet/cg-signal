CREATE TABLE materials (
  id TEXT NOT NULL PRIMARY KEY,
  title TEXT NOT NULL,
  topic TEXT NOT NULL,
  search_text TEXT NOT NULL, -- NFKC, trimmed and lowercased title + space + topic
  position INTEGER NOT NULL UNIQUE
);
