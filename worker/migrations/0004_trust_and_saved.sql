CREATE TABLE IF NOT EXISTS qa_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('flashcard', 'chat')),
  rating INTEGER NOT NULL CHECK (rating IN (-1, 1)),
  reason TEXT,
  snippet TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_qf_paper
  ON qa_feedback (paper_id, target_type, created_at DESC);

CREATE TABLE IF NOT EXISTS saved_qa (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  source TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sqa_client_time
  ON saved_qa (client_id, created_at DESC);
