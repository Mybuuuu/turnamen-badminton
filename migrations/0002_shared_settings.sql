CREATE TABLE IF NOT EXISTS tournament_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  groups_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
