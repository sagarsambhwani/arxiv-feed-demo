CREATE TABLE IF NOT EXISTS papers (
  id TEXT PRIMARY KEY,
  arxiv_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  category TEXT NOT NULL,
  categories_json TEXT NOT NULL,
  title TEXT NOT NULL,
  authors TEXT NOT NULL,
  abstract TEXT NOT NULL,
  published_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_papers_category_published
  ON papers (category, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_papers_published
  ON papers (published_at DESC);

CREATE TABLE IF NOT EXISTS flashcards (
  paper_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  tldr TEXT NOT NULL,
  problem TEXT,
  approach TEXT,
  key_finding TEXT NOT NULL,
  limitations TEXT,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS paper_feedback (
  client_id TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('star', 'view', 'skip')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (client_id, paper_id, action),
  FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_feedback_client
  ON paper_feedback (client_id, action);

CREATE TABLE IF NOT EXISTS user_preferences (
  client_id TEXT PRIMARY KEY,
  display_name TEXT,
  categories_json TEXT NOT NULL DEFAULT '[]',
  keywords_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ingest_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
