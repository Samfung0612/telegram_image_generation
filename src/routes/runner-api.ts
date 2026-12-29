import { Hono } from "hono";
import { Repository } from "../db/repository";
import { extractBearerToken, timingSafeEqualStrings } from "../lib/crypto";

export const runnerApiRoute = new Hono<{ Bindings: Env }>();

runnerApiRoute.use("*", async (c, next) => {
  const expected = c.env.SERV00_SHARED_SECRET?.trim();
  const provided = extractBearerToken(c.req.header("Authorization"));

  if (!expected || !provided) {
    return c.json({ ok: false, error: "Unauthorized" }, 401);
  }

  const valid = await timingSafeEqualStrings(provided, expected);
  if (!valid) {
    return c.json({ ok: false, error: "Unauthorized" }, 401);
  }

  await next();
});

interface HeartbeatPayload {
  node_id?: string;
  status?: string;
  cpu_load?: number;
  mem_used_mb?: number;
  mem_total_mb?: number;
  disk_used_pct?: number;
  uptime_sec?: number;
  active_jobs?: number;
  custom_data?: Record<string, unknown>;
}

/**
 * Serv00 Compute Node periodic heartbeat & custom telemetry push for the Mini App Panel.
 */
runnerApiRoute.post("/heartbeat", async (c) => {
  let body: HeartbeatPayload;
  try {
    body = await c.req.json<HeartbeatPayload>();
  } catch {
    return c.json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const nodeId = body.node_id?.trim();
  if (!nodeId) {
    return c.json({ ok: false, error: "node_id is required" }, 400);
  }

  const repo = new Repository(c.env.DB);
  const node = await repo.recordHeartbeat({
    nodeId,
    status: body.status?.trim() || "online",
    cpuLoad: typeof body.cpu_load === "number" ? body.cpu_load : null,
    memUsedMb: typeof body.mem_used_mb === "number" ? body.mem_used_mb : null,
    memTotalMb: typeof body.mem_total_mb === "number" ? body.mem_total_mb : null,
    diskUsedPct: typeof body.disk_used_pct === "number" ? body.disk_used_pct : null,
    uptimeSec: typeof body.uptime_sec === "number" ? body.uptime_sec : null,
    activeJobs: typeof body.active_jobs === "number" ? body.active_jobs : 0,
    customData: body.custom_data ?? null,
  });

  return c.json({
    ok: true,
    node_id: node.node_id,
    last_heartbeat_at: node.last_heartbeat_at,
  });
});

interface ClaimPayload {
  node_id?: string;
  lease_seconds?: number;
}

/**
 * Optional pull fallback for Serv00 to claim pending or expired-lease jobs.
 */
runnerApiRoute.post("/jobs/claim", async (c) => {
  let body: ClaimPayload;
  try {
    body = await c.req.json<ClaimPayload>();
  } catch {
    return c.json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const nodeId = body.node_id?.trim();
  if (!nodeId) {
    return c.json({ ok: false, error: "node_id is required" }, 400);
  }

  const leaseSeconds =
    typeof body.lease_seconds === "number" && body.lease_seconds >= 30
      ? Math.min(Math.floor(body.lease_seconds), 3600)
      : 600;

  const repo = new Repository(c.env.DB);
  const job = await repo.claimNextPendingJob(nodeId, leaseSeconds);

  if (!job) {
    return c.json({ ok: true, job: null });
  }

  const appBaseUrl = (c.env.APP_BASE_URL || "").replace(/\/+$/, "");

  return c.json({
    ok: true,
    job: {
      job_id: job.id,
      concept_key: job.concept_key,
      concept_text: job.concept_text,
      enhanced_prompt: job.enhanced_prompt,
      force_regenerate: job.force_regenerate === 1,
      suggested_r2_key: `cards/${job.concept_key}/${job.id}.png`,
      callback_url: appBaseUrl
        ? `${appBaseUrl}/api/callback/render-complete`
        : "/api/callback/render-complete",
      fail_callback_url: appBaseUrl
        ? `${appBaseUrl}/api/callback/render-failed`
        : "/api/callback/render-failed",
      attempts: job.attempts,
      lease_expires_at: job.lease_expires_at,
    },
  });
});
