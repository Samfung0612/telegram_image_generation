import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ImageProviderName } from "./types.js";

export interface RunnerConfig {
  nodeId: string;
  cfWorkerUrl: string;
  sharedSecret: string;
  enableHttpServer: boolean;
  host: string;
  port: number;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  leaseSeconds: number;
  maxConcurrency: number;
  customDataFile: string;
  imageProvider: ImageProviderName;
  geminiApiKey: string;
  geminiImageModel: string;
  fluxApiUrl: string;
  fluxApiKey: string;
  fluxModel: string;
  openaiBaseUrl: string;
  openaiApiKey: string;
  openaiImageModel: string;
  openaiChatModalities: string[];
  openaiExtraBodyJson: string;
  r2DryRun: boolean;
  r2AccountId: string;
  r2AccessKeyId: string;
  r2SecretAccessKey: string;
  r2BucketName: string;
}

/**
 * Lightweight zero-dependency .env loader so Serv00 can run directly without extra packages.
 */
export function loadDotEnv(envFilePath = resolve(process.cwd(), ".env")): void {
  try {
    const content = readFileSync(envFilePath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // .env file is optional when env vars are set in shell / PM2 / supervisor
  }
}

function parseIntEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function parseBoolEnv(key: string, fallback: boolean): boolean {
  const raw = process.env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === "true" || raw === "1" || raw === "yes") return true;
  if (raw === "false" || raw === "0" || raw === "no") return false;
  return fallback;
}

export function loadConfig(): RunnerConfig {
  loadDotEnv();

  const cfWorkerUrl = (process.env.CF_WORKER_URL || "").trim().replace(/\/+$/, "");
  const sharedSecret = (process.env.SERV00_SHARED_SECRET || "").trim();
  const providerRaw = (process.env.IMAGE_PROVIDER || "mock").trim().toLowerCase();
  const imageProvider: ImageProviderName =
    providerRaw === "nano-banana" ||
    providerRaw === "flux" ||
    providerRaw === "openai-chat" ||
    providerRaw === "mock"
      ? providerRaw
      : "mock";

  const modalitiesRaw =
    process.env.OPENAI_CHAT_MODALITIES === undefined
      ? "image,text"
      : process.env.OPENAI_CHAT_MODALITIES.trim();
  const openaiChatModalities =
    !modalitiesRaw || modalitiesRaw.toLowerCase() === "none"
      ? []
      : modalitiesRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

  if (!cfWorkerUrl) {
    throw new Error("CF_WORKER_URL is required");
  }
  if (!sharedSecret) {
    throw new Error("SERV00_SHARED_SECRET is required");
  }

  return {
    nodeId: (process.env.NODE_ID || "serv00-node-1").trim(),
    cfWorkerUrl,
    sharedSecret,
    enableHttpServer: parseBoolEnv("ENABLE_HTTP_SERVER", true),
    host: (process.env.HOST || "0.0.0.0").trim(),
    port: parseIntEnv("PORT", 3000),
    pollIntervalMs: Math.max(0, parseIntEnv("POLL_INTERVAL_MS", 15000)),
    heartbeatIntervalMs: Math.max(5000, parseIntEnv("HEARTBEAT_INTERVAL_MS", 60000)),
    leaseSeconds: Math.max(60, parseIntEnv("LEASE_SECONDS", 600)),
    maxConcurrency: Math.max(1, parseIntEnv("MAX_CONCURRENCY", 1)),
    customDataFile: (process.env.CUSTOM_DATA_FILE || "").trim(),
    imageProvider,
    geminiApiKey: (process.env.GEMINI_API_KEY || "").trim(),
    geminiImageModel: (process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image").trim(),
    fluxApiUrl: (process.env.FLUX_API_URL || "").trim(),
    fluxApiKey: (process.env.FLUX_API_KEY || "").trim(),
    fluxModel: (process.env.FLUX_MODEL || "black-forest-labs/FLUX.1-schnell").trim(),
    openaiBaseUrl: (process.env.OPENAI_BASE_URL || "").trim(),
    openaiApiKey: (process.env.OPENAI_API_KEY || "").trim(),
    openaiImageModel: (process.env.OPENAI_IMAGE_MODEL || "").trim(),
    openaiChatModalities,
    openaiExtraBodyJson: (process.env.OPENAI_EXTRA_BODY_JSON || "").trim(),
    r2DryRun: parseBoolEnv("R2_DRY_RUN", false),
    r2AccountId: (process.env.R2_ACCOUNT_ID || "").trim(),
    r2AccessKeyId: (process.env.R2_ACCESS_KEY_ID || "").trim(),
    r2SecretAccessKey: (process.env.R2_SECRET_ACCESS_KEY || "").trim(),
    r2BucketName: (process.env.R2_BUCKET_NAME || "tg-monkey-images").trim(),
  };
}
