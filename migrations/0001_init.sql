-- Crew planner schema
CREATE TABLE crew (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',       -- JSON array of tag names (Skipper, Foredeck, First aid...)
  is_admin INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','removed')),
  apply_note TEXT,                       -- message from someone applying to join
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,                    -- ISO date of first day
  days INTEGER NOT NULL DEFAULT 1,
  series TEXT NOT NULL,
  race INTEGER,
  start_time TEXT,
  status TEXT NOT NULL DEFAULT 'estimated', -- estimated | provisional | confirmed | cancelled
  note TEXT
);
CREATE INDEX events_date ON events(date);

CREATE TABLE availability (
  crew_id INTEGER NOT NULL REFERENCES crew(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('in','out','maybe')),
  note TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by INTEGER REFERENCES crew(id),
  PRIMARY KEY (crew_id, event_id)
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
