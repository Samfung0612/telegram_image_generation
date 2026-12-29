-- Initial D1 schema for tg-monkey
-- Aligns with: Cloudflare Edge (D1 Metadata & R2 Key) + Serv00 Compute Node + Telegram Mini App Panel

CREATE TABLE IF NOT EXISTS users (
  telegram_id INTEGER PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS learning_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  concept_key TEXT NOT NULL UNIQUE,
  concept_text TEXT NOT NULL,
  enhanced_prompt TEXT,
  r2_key TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'image/png',
  caption TEXT,
  tg_file_id TEXT,
  metadata_json TEXT,
  hit_count INTEGER NOT NULL DEFAULT 0,
  created_by_telegram_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_learning_cards_updated
  ON learning_cards (updated_at DESC);

CREATE TABLE IF NOT EXISTS render_jobs (
  id TEXT PRIMARY KEY,
  telegram_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  reply_to_message_id INTEGER,
  concept_key TEXT NOT NULL,
  concept_text TEXT NOT NULL,
  enhanced_prompt TEXT NOT NULL,
  force_regenerate INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  serv00_node_id TEXT,
  r2_key TEXT,
  caption TEXT,
  metadata_json TEXT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  lease_expires_at TEXT,
  dispatched_at TEXT,
  completed_at TEXT,
  notified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_render_jobs_status_created
  ON render_jobs (status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_render_jobs_user_created
  ON render_jobs (telegram_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_render_jobs_concept_status
  ON render_jobs (concept_key, status);

CREATE TABLE IF NOT EXISTS runner_nodes (
  node_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'online',
  cpu_load REAL,
  mem_used_mb REAL,
  mem_total_mb REAL,
  disk_used_pct REAL,
  uptime_sec INTEGER,
  active_jobs INTEGER NOT NULL DEFAULT 0,
  custom_data_json TEXT,
  last_heartbeat_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS runner_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_runner_snapshots_node_created
  ON runner_snapshots (node_id, created_at DESC);

CREATE TABLE IF NOT EXISTS message_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  message_type TEXT NOT NULL,
  content TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_message_logs_user_created
  ON message_logs (telegram_id, created_at DESC);
