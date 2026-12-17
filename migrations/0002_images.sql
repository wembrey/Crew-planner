-- Uploaded images (e.g. the header photo). Stored in D1 so no R2 bucket is needed;
-- the browser resizes photos to well under 1 MB before upload.
CREATE TABLE images (
  key TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
