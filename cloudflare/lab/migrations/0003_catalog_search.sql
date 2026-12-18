ALTER TABLE collector_materials ADD COLUMN search_text TEXT NOT NULL DEFAULT '';

UPDATE collector_materials
SET search_text = lower(title || ' ' || source_name || ' ' || lane || ' ' || topic || ' ' || topic_tags || ' ' || software_tags);

CREATE INDEX collector_materials_page_idx
ON collector_materials (published_at DESC, source_id, url);
