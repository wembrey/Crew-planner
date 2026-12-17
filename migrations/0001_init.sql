-- Crew planner schema: many boats (crews) sharing one club calendar.

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  is_system_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE boats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,             -- used in URLs, e.g. silverback
  name TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}',   -- JSON: minCrew, tags, requiredTags, heroVersion
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A person's place on a boat's crew. Someone can crew on more than one boat.
CREATE TABLE memberships (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  boat_id INTEGER NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
  tags TEXT NOT NULL DEFAULT '[]',
  is_admin INTEGER NOT NULL DEFAULT 0,   -- crew admin for this boat
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','removed')),
  apply_note TEXT,
  requested_at TEXT,
  joined_at TEXT,                        -- when they became active
  PRIMARY KEY (user_id, boat_id)
);

-- Race days. boat_id NULL = club calendar shared by every boat; otherwise boat-specific.
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  boat_id INTEGER REFERENCES boats(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  days INTEGER NOT NULL DEFAULT 1,
  series TEXT NOT NULL,
  race INTEGER,
  start_time TEXT,
  status TEXT NOT NULL DEFAULT 'estimated',
  note TEXT
);
CREATE INDEX events_date ON events(date);

CREATE TABLE availability (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  boat_id INTEGER NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('in','out','maybe')),
  note TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by INTEGER REFERENCES users(id),
  PRIMARY KEY (user_id, boat_id, event_id)
);

-- App-wide settings: appName, club, clubUrl.
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Uploaded images, e.g. key 'hero:<boat_id>'. Resized in the browser, so well under D1's 2 MB row limit.
CREATE TABLE images (
  key TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  boat_id INTEGER,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_email TEXT,
  detail TEXT
);
CREATE INDEX audit_boat ON audit_log(boat_id, id);

-- Hashed client IPs for rate limiting the public join form (kept a day).
CREATE TABLE join_attempts (ip_hash TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX join_attempts_ip ON join_attempts(ip_hash, at);
