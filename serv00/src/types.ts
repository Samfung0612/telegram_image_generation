export type ImageProviderName = "mock" | "nano-banana" | "flux" | "openai-chat";

export interface DispatchJobPayload {
  job_id: string;
  concept_key: string;
  concept_text: string;
  enhanced_prompt: string;
  force_regenerate?: boolean;
  suggested_r2_key: string;
  callback_url?: string;
  fail_callback_url?: string;
  context?: {
    telegram_id?: number;
    chat_id?: number;
  };
}

export interface GeneratedImage {
  buffer: Buffer;
  mimeType: string;
  extension: string;
  caption?: string;
  metadata: Record<string, unknown>;
}

export interface ImageProvider {
  readonly name: ImageProviderName;
  generate(job: DispatchJobPayload): Promise<GeneratedImage>;
}

export interface R2Uploader {
  upload(params: {
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<{ r2Key: string; sizeBytes: number }>;
}

export interface HeartbeatPayload {
  node_id: string;
  status: string;
  cpu_load: number | null;
  mem_used_mb: number | null;
  mem_total_mb: number | null;
  disk_used_pct: number | null;
  uptime_sec: number | null;
  active_jobs: number;
  custom_data: Record<string, unknown>;
}
