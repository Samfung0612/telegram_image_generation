export type JobStatus =
  | "pending"
  | "dispatched"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface UserRow {
  telegram_id: number;
  username: string | null;
  first_name: string | null;
  created_at: string;
  last_seen_at: string;
}

export interface LearningCardRow {
  id: number;
  concept_key: string;
  concept_text: string;
  enhanced_prompt: string | null;
  r2_key: string;
  mime_type: string;
  caption: string | null;
  tg_file_id: string | null;
  metadata_json: string | null;
  hit_count: number;
  created_by_telegram_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface RenderJobRow {
  id: string;
  telegram_id: number;
  chat_id: number;
  reply_to_message_id: number | null;
  concept_key: string;
  concept_text: string;
  enhanced_prompt: string;
  force_regenerate: number;
  status: JobStatus;
  serv00_node_id: string | null;
  r2_key: string | null;
  caption: string | null;
  metadata_json: string | null;
  error_message: string | null;
  attempts: number;
  max_attempts: number;
  lease_expires_at: string | null;
  dispatched_at: string | null;
  completed_at: string | null;
  notified_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RunnerNodeRow {
  node_id: string;
  status: string;
  cpu_load: number | null;
  mem_used_mb: number | null;
  mem_total_mb: number | null;
  disk_used_pct: number | null;
  uptime_sec: number | null;
  active_jobs: number;
  custom_data_json: string | null;
  last_heartbeat_at: string;
  updated_at: string;
}

export interface RunnerSnapshotRow {
  id: number;
  node_id: string;
  metrics_json: string;
  created_at: string;
}

export interface JobStatusCounts {
  pending: number;
  dispatched: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
  total: number;
}
