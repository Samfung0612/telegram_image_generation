import { Hono } from "hono";
import { Repository } from "../db/repository";
import type { JobStatus } from "../db/types";
import { isUserAllowed } from "../lib/auth";
import { type TelegramWebAppUser, verifyTelegramInitData } from "../lib/crypto";
import { submitConceptRequest } from "../services/concept-workflow";
import { dispatchJobToServ00 } from "../services/serv00-dispatcher";

interface PanelVariables {
  telegramUser: TelegramWebAppUser;
}

const VALID_JOB_STATUSES = new Set<JobStatus>([
  "pending",
  "dispatched",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

function safeJsonParse(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export const panelApiRoute = new Hono<{
  Bindings: Env;
  Variables: PanelVariables;
}>();

/**
 * Strict Telegram Mini App authentication middleware:
 * 1. Verifies HMAC-SHA256 signature & auth_date freshness of X-Telegram-Init-Data
 * 2. Enforces ALLOWED_USER_IDS private whitelist
 */
panelApiRoute.use("*", async (c, next) => {
  const initData = c.req.header("X-Telegram-Init-Data")?.trim();
  if (!initData) {
    return c.json(
      { ok: false, error: "Missing X-Telegram-Init-Data. Open inside Telegram Mini App." },
      401,
    );
  }

  const verification = await verifyTelegramInitData(initData, c.env.BOT_TOKEN);
  if (!verification.valid) {
    return c.json(
      { ok: false, error: `Invalid Telegram initData (${verification.reason})` },
      401,
    );
  }

  if (!isUserAllowed(verification.user.id, c.env.ALLOWED_USER_IDS)) {
    console.log(
      JSON.stringify({
        message: "blocked unauthorized mini app user",
        user_id: verification.user.id,
      }),
    );
    return c.json({ ok: false, error: "Forbidden" }, 403);
  }

  c.set("telegramUser", verification.user);
  await next();
});

panelApiRoute.get("/overview", async (c) => {
  const repo = new Repository(c.env.DB);
  const timeoutSec =
    Number.parseInt(c.env.SERV00_NODE_TIMEOUT_SEC || "300", 10) || 300;
  const nowMs = Date.now();

  const [nodes, stats, recentJobs, recentCards] = await Promise.all([
    repo.listRunnerNodes(),
    repo.getStatsSummary(),
    repo.listJobs({ limit: 15 }),
    repo.listLearningCards(12),
  ]);

  const enrichedNodes = nodes.map((n) => {
    const ageSec = Math.max(
      0,
      Math.floor((nowMs - Date.parse(n.last_heartbeat_at)) / 1000),
    );
    return {
      ...n,
      age_sec: ageSec,
      online: ageSec <= timeoutSec,
      custom_data: safeJsonParse(n.custom_data_json),
    };
  });

  return c.json({
    ok: true,
    user: c.get("telegramUser"),
    stats,
    nodes: enrichedNodes,
    recent_jobs: recentJobs,
    recent_cards: recentCards.map((card) => ({
      ...card,
      metadata: safeJsonParse(card.metadata_json),
    })),
  });
});

panelApiRoute.get("/nodes/:nodeId/snapshots", async (c) => {
  const nodeId = c.req.param("nodeId");
  const limitRaw = c.req.query("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) || 20 : 20;

  const repo = new Repository(c.env.DB);
  const snapshots = await repo.listNodeSnapshots(nodeId, limit);

  return c.json({
    ok: true,
    node_id: nodeId,
    snapshots: snapshots.map((s) => ({
      id: s.id,
      created_at: s.created_at,
      metrics: safeJsonParse(s.metrics_json),
    })),
  });
});

panelApiRoute.get("/jobs", async (c) => {
  const statusParam = c.req.query("status")?.trim();
  const limitRaw = c.req.query("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) || 30 : 30;

  const status =
    statusParam && VALID_JOB_STATUSES.has(statusParam as JobStatus)
      ? (statusParam as JobStatus)
      : undefined;

  const repo = new Repository(c.env.DB);
  const jobs = await repo.listJobs({ status, limit });

  return c.json({ ok: true, jobs });
});

panelApiRoute.post("/jobs", async (c) => {
  let body: { concept?: string; force_regenerate?: boolean };
  try {
    body = await c.req.json<{ concept?: string; force_regenerate?: boolean }>();
  } catch {
    return c.json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const concept = body.concept?.trim();
  if (!concept) {
    return c.json({ ok: false, error: "concept is required" }, 400);
  }

  const user = c.get("telegramUser");
  const repo = new Repository(c.env.DB);
  const outcome = await submitConceptRequest(c.env, repo, {
    rawConcept: concept,
    telegramId: user.id,
    chatId: user.id,
    forceRegenerate: Boolean(body.force_regenerate),
  });

  return c.json({ ok: true, outcome }, outcome.kind === "queued" ? 202 : 200);
});

panelApiRoute.post("/jobs/:id/retry", async (c) => {
  const jobId = c.req.param("id");
  const repo = new Repository(c.env.DB);
  const job = await repo.resetJobForRetry(jobId);

  if (!job) {
    return c.json({ ok: false, error: "Job not found" }, 404);
  }

  if (job.status !== "pending") {
    return c.json(
      { ok: false, error: `Job cannot be retried from status: ${job.status}` },
      409,
    );
  }

  const dispatch = await dispatchJobToServ00(c.env, job);
  if (dispatch.dispatched) {
    await repo.markJobDispatched(job.id);
  } else if (dispatch.error) {
    await repo.markJobDispatchError(job.id, dispatch.error);
  }

  const refreshed = (await repo.getJobById(job.id)) ?? job;
  return c.json({ ok: true, job: refreshed, dispatch });
});

panelApiRoute.post("/jobs/:id/cancel", async (c) => {
  const jobId = c.req.param("id");
  const repo = new Repository(c.env.DB);
  const job = await repo.cancelJob(jobId);

  if (!job) {
    return c.json({ ok: false, error: "Job not found" }, 404);
  }

  return c.json({ ok: true, job });
});

panelApiRoute.get("/cards", async (c) => {
  const limitRaw = c.req.query("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) || 24 : 24;
  const repo = new Repository(c.env.DB);
  const cards = await repo.listLearningCards(limit);

  return c.json({
    ok: true,
    cards: cards.map((card) => ({
      ...card,
      metadata: safeJsonParse(card.metadata_json),
    })),
  });
});

/**
 * Authenticated R2 image streaming endpoint for Mini App card previews.
 * Streams object.body directly without buffering in Worker memory.
 */
panelApiRoute.get("/images", async (c) => {
  const key = c.req.query("key")?.trim();
  if (!key || key.includes("..")) {
    return c.json({ ok: false, error: "Invalid image key" }, 400);
  }

  const object = await c.env.IMAGES_BUCKET.get(key);
  if (!object) {
    return c.json({ ok: false, error: "Image not found" }, 404);
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "image/png");
  }
  headers.set("Cache-Control", "private, max-age=300");

  return new Response(object.body, { headers });
});
