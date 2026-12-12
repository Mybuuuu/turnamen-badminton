CREATE TABLE IF NOT EXISTS tournament_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  initialized INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tournament_scores (
  match_id TEXT PRIMARY KEY,
  games_json TEXT NOT NULL,
  scoring TEXT NOT NULL CHECK (scoring = 'bwf-15x3'),
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO tournament_meta (id, initialized) VALUES (1, 0);
