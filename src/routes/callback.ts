import { Hono } from "hono";
import { Repository } from "../db/repository";
import { extractBearerToken, timingSafeEqualStrings } from "../lib/crypto";
import { pushLearningCard, pushTextMessage } from "../services/tg-gateway";

export const callbackRoute = new Hono<{ Bindings: Env }>();

callbackRoute.use("*", async (c, next) => {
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

interface RenderCompletePayload {
  job_id?: string;
  r2_key?: string;
  caption?: string;
  mime_type?: string;
  metadata?: Record<string, unknown>;
  node_id?: string;
}

/**
 * Step [6] Webhook + R2 Key -> Step [7] Save Record (D1) -> Step [8] Push Learning Card (TG Gateway)
 */
callbackRoute.post("/render-complete", async (c) => {
  let body: RenderCompletePayload;
  try {
    body = await c.req.json<RenderCompletePayload>();
  } catch {
    return c.json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const jobId = body.job_id?.trim();
  const r2Key = body.r2_key?.trim();
  if (!jobId || !r2Key) {
    return c.json({ ok: false, error: "job_id and r2_key are required" }, 400);
  }

  const repo = new Repository(c.env.DB);
  const job = await repo.getJobById(jobId);
  if (!job) {
    return c.json({ ok: false, error: "Job not found" }, 404);
  }

  // Verify Serv00 actually uploaded the image to R2 (Step [5])
  const head = await c.env.IMAGES_BUCKET.head(r2Key);
  if (!head) {
    return c.json(
      { ok: false, error: `R2 object not found at key: ${r2Key}` },
      400,
    );
  }

  const metadataJson = body.metadata ? JSON.stringify(body.metadata) : null;
  const caption = body.caption?.trim() || `📚 ${job.concept_text}`;
  const mimeType =
    body.mime_type?.trim() || head.httpMetadata?.contentType || "image/png";

  // Step [7]: Save Record in Cloudflare D1 (both render_jobs & learning_cards cache)
  const completedJob = await repo.completeJob({
    jobId: job.id,
    r2Key,
    caption,
    metadataJson,
    serv00NodeId: body.node_id?.trim() || null,
  });

  const savedCard = await repo.upsertLearningCard({
    conceptKey: job.concept_key,
    conceptText: job.concept_text,
    enhancedPrompt: job.enhanced_prompt,
    r2Key,
    mimeType,
    caption,
    metadataJson,
    createdByTelegramId: job.telegram_id,
  });

  // Step [8]: Push Learning Card via TG Gateway (Push Hub)
  const pushResult = await pushLearningCard(c.env, {
    chatId: job.chat_id,
    r2Key,
    caption,
    replyToMessageId: job.reply_to_message_id,
    forceFromR2: true,
  });

  if (pushResult.ok) {
    await repo.markJobNotified(job.id);
    if (pushResult.tgFileId) {
      await repo.updateCardTelegramFileId(job.concept_key, pushResult.tgFileId);
    }
  } else {
    console.error(
      JSON.stringify({
        message: "failed to push completed learning card to telegram",
        job_id: job.id,
        error: pushResult.error,
      }),
    );
  }

  console.log(
    JSON.stringify({
      message: "render job completed",
      job_id: job.id,
      r2_key: r2Key,
      pushed: pushResult.ok,
    }),
  );

  return c.json({
    ok: true,
    job_id: completedJob?.id ?? job.id,
    card_id: savedCard.id,
    r2_key: r2Key,
    pushed: pushResult.ok,
    push_error: pushResult.error ?? null,
  });
});

interface RenderFailedPayload {
  job_id?: string;
  error_message?: string;
  retryable?: boolean;
  node_id?: string;
}

callbackRoute.post("/render-failed", async (c) => {
  let body: RenderFailedPayload;
  try {
    body = await c.req.json<RenderFailedPayload>();
  } catch {
    return c.json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const jobId = body.job_id?.trim();
  const errorMessage = body.error_message?.trim() || "Unknown Serv00 render error";
  if (!jobId) {
    return c.json({ ok: false, error: "job_id is required" }, 400);
  }

  const repo = new Repository(c.env.DB);
  const updated = await repo.failJob({
    jobId,
    errorMessage,
    retryable: Boolean(body.retryable),
    serv00NodeId: body.node_id?.trim() || null,
  });

  if (!updated) {
    return c.json({ ok: false, error: "Job not found" }, 404);
  }

  if (updated.status === "failed") {
    const notify = await pushTextMessage(c.env, {
      chatId: updated.chat_id,
      replyToMessageId: updated.reply_to_message_id,
      text: [
        `❌ 學習卡生成失敗 #${updated.id.slice(0, 8)}`,
        `• 概念：${updated.concept_text}`,
        `• 原因：${errorMessage}`,
        "可以喺 Mini App Panel 按重試，或再試 `/regen`。",
      ].join("\n"),
    });
    if (notify.ok) {
      await repo.markJobNotified(updated.id);
    }
  }

  return c.json({
    ok: true,
    job_id: updated.id,
    status: updated.status,
    attempts: updated.attempts,
  });
});
