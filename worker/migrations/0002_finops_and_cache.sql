CREATE TABLE IF NOT EXISTS ai_usage_daily (
  date_utc TEXT NOT NULL,
  client_id TEXT NOT NULL,
  action_type TEXT NOT NULL CHECK (action_type IN ('chat', 'flashcard')),
  source TEXT NOT NULL CHECK (source IN ('live', 'qa_cache', 'flashcard_reuse', 'flashcard_cache', 'error')),
  count INTEGER NOT NULL DEFAULT 0,
  est_neurons REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (date_utc, client_id, action_type, source)
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_date
  ON ai_usage_daily (date_utc);

CREATE TABLE IF NOT EXISTS qa_cache (
  paper_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  preset_key TEXT NOT NULL,
  reply TEXT NOT NULL,
  model TEXT NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (paper_id, version, preset_key),
  FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);
