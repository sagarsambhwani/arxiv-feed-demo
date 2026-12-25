CREATE TABLE IF NOT EXISTS paper_signals (
  paper_id TEXT PRIMARY KEY,
  momentum_score REAL NOT NULL DEFAULT 0,
  hf_upvotes INTEGER NOT NULL DEFAULT 0,
  citation_count INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS paper_embeddings (
  paper_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  model TEXT NOT NULL,
  vec_int8 BLOB NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (paper_id, version),
  FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);

ALTER TABLE papers ADD COLUMN has_html INTEGER;
ALTER TABLE papers ADD COLUMN html_checked_at TEXT;
