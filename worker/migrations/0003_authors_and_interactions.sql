ALTER TABLE papers ADD COLUMN authors_json TEXT;

CREATE TABLE IF NOT EXISTS paper_interactions (
  client_id TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('ai_ask','flashcard_open','pdf_open','html_open','bibtex_copy','quick_pass','more_like_this')),
  weight_hint REAL,
  expires_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (client_id, paper_id, action),
  FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pi_client_time
  ON paper_interactions (client_id, updated_at DESC);

ALTER TABLE user_preferences ADD COLUMN muted_keywords_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE user_preferences ADD COLUMN profile_reset_at TEXT;
ALTER TABLE user_preferences ADD COLUMN digest_size INTEGER;
