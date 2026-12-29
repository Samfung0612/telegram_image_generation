import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";
import type { RunnerStats } from "./job-runner.js";
import type { HeartbeatPayload, ImageProviderName } from "./types.js";

const execFileAsync = promisify(execFile);

async function readDiskUsedPercent(): Promise<number | null> {
  try {
    // Works on both FreeBSD (Serv00) and macOS/Linux
    const { stdout } = await execFileAsync("df", ["-k", "."], { timeout: 2000 });
    const lines = stdout.trim().split(/\r?\n/);
    if (lines.length < 2) return null;
    const cols = lines[1]!.trim().split(/\s+/);
    const pctCol = cols.find((c) => /^\d+%$/.test(c));
    if (!pctCol) return null;
    const parsed = Number.parseFloat(pctCol.replace("%", ""));
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function readCustomDataFile(
  filePath: string,
): Promise<Record<string, unknown> | null> {
  if (!filePath) return null;
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch (error) {
    return {
      custom_data_file_error:
        error instanceof Error ? error.message : String(error),
    };
  }
}

export async function collectHeartbeat(params: {
  nodeId: string;
  provider: ImageProviderName;
  stats: RunnerStats;
  customDataFile: string;
}): Promise<HeartbeatPayload> {
  const totalMemMb = Math.round((os.totalmem() / (1024 * 1024)) * 10) / 10;
  const freeMemMb = Math.round((os.freemem() / (1024 * 1024)) * 10) / 10;
  const usedMemMb = Math.max(0, Math.round((totalMemMb - freeMemMb) * 10) / 10);
  const loadAvg1m = os.loadavg()[0];

  const [diskUsedPct, externalData] = await Promise.all([
    readDiskUsedPercent(),
    readCustomDataFile(params.customDataFile),
  ]);

  const customData: Record<string, unknown> = {
    hostname: os.hostname(),
    platform: `${os.platform()}/${os.arch()}`,
    node_version: process.version,
    image_provider: params.provider,
    queued_jobs: params.stats.queuedJobs,
    completed_since_boot: params.stats.completedCount,
    failed_since_boot: params.stats.failedCount,
    last_job_id: params.stats.lastJobId,
    last_completed_at: params.stats.lastCompletedAt,
    last_error: params.stats.lastError,
    ...(externalData ? { external: externalData } : {}),
  };

  return {
    node_id: params.nodeId,
    status: "online",
    cpu_load: typeof loadAvg1m === "number" ? Math.round(loadAvg1m * 100) / 100 : null,
    mem_used_mb: usedMemMb,
    mem_total_mb: totalMemMb,
    disk_used_pct: diskUsedPct,
    uptime_sec: Math.floor(os.uptime()),
    active_jobs: params.stats.activeJobs,
    custom_data: customData,
  };
}
