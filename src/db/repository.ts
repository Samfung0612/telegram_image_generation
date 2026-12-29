import type {
  JobStatus,
  JobStatusCounts,
  LearningCardRow,
  RenderJobRow,
  RunnerNodeRow,
  RunnerSnapshotRow,
} from "./types";

export class Repository {
  constructor(private readonly db: D1Database) {}

  async upsertUser(params: {
    telegramId: number;
    username?: string | null;
    firstName?: string | null;
  }): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT INTO users (telegram_id, username, first_name, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(telegram_id) DO UPDATE SET
           username = excluded.username,
           first_name = excluded.first_name,
           last_seen_at = excluded.last_seen_at`,
      )
      .bind(
        params.telegramId,
        params.username ?? null,
        params.firstName ?? null,
        now,
        now,
      )
      .run();
  }

  async logMessage(params: {
    telegramId: number;
    chatId: number;
    messageType: string;
    content?: string | null;
  }): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO message_logs (telegram_id, chat_id, message_type, content)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(
        params.telegramId,
        params.chatId,
        params.messageType,
        params.content ? params.content.slice(0, 2000) : null,
      )
      .run();
  }

  // --- Step [2]: Cache Check & Step [7]: Save Record ---

  async findCardByConceptKey(conceptKey: string): Promise<LearningCardRow | null> {
    const row = await this.db
      .prepare(`SELECT * FROM learning_cards WHERE concept_key = ? LIMIT 1`)
      .bind(conceptKey)
      .first<LearningCardRow>();
    return row ?? null;
  }

  async incrementCardHitCount(conceptKey: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE learning_cards
         SET hit_count = hit_count + 1, updated_at = ?
         WHERE concept_key = ?`,
      )
      .bind(now, conceptKey)
      .run();
  }

  async updateCardTelegramFileId(conceptKey: string, fileId: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE learning_cards
         SET tg_file_id = ?, updated_at = ?
         WHERE concept_key = ?`,
      )
      .bind(fileId, now, conceptKey)
      .run();
  }

  async upsertLearningCard(params: {
    conceptKey: string;
    conceptText: string;
    enhancedPrompt?: string | null;
    r2Key: string;
    mimeType?: string;
    caption?: string | null;
    tgFileId?: string | null;
    metadataJson?: string | null;
    createdByTelegramId?: number | null;
  }): Promise<LearningCardRow> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT INTO learning_cards (
           concept_key, concept_text, enhanced_prompt, r2_key, mime_type,
           caption, tg_file_id, metadata_json, created_by_telegram_id,
           created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(concept_key) DO UPDATE SET
           concept_text = excluded.concept_text,
           enhanced_prompt = excluded.enhanced_prompt,
           r2_key = excluded.r2_key,
           mime_type = excluded.mime_type,
           caption = excluded.caption,
           tg_file_id = COALESCE(excluded.tg_file_id, learning_cards.tg_file_id),
           metadata_json = excluded.metadata_json,
           updated_at = excluded.updated_at`,
      )
      .bind(
        params.conceptKey,
        params.conceptText,
        params.enhancedPrompt ?? null,
        params.r2Key,
        params.mimeType ?? "image/png",
        params.caption ?? null,
        params.tgFileId ?? null,
        params.metadataJson ?? null,
        params.createdByTelegramId ?? null,
        now,
        now,
      )
      .run();

    const saved = await this.findCardByConceptKey(params.conceptKey);
    if (!saved) {
      throw new Error("Failed to read back upserted learning card");
    }
    return saved;
  }

  async listLearningCards(limit = 20): Promise<LearningCardRow[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const { results } = await this.db
      .prepare(`SELECT * FROM learning_cards ORDER BY updated_at DESC LIMIT ?`)
      .bind(safeLimit)
      .all<LearningCardRow>();
    return results;
  }

  // --- Render Jobs Lifecycle ---

  async createRenderJob(params: {
    id: string;
    telegramId: number;
    chatId: number;
    replyToMessageId?: number | null;
    conceptKey: string;
    conceptText: string;
    enhancedPrompt: string;
    forceRegenerate?: boolean;
  }): Promise<RenderJobRow> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT INTO render_jobs (
           id, telegram_id, chat_id, reply_to_message_id,
           concept_key, concept_text, enhanced_prompt, force_regenerate,
           status, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .bind(
        params.id,
        params.telegramId,
        params.chatId,
        params.replyToMessageId ?? null,
        params.conceptKey,
        params.conceptText,
        params.enhancedPrompt,
        params.forceRegenerate ? 1 : 0,
        now,
        now,
      )
      .run();

    const row = await this.getJobById(params.id);
    if (!row) {
      throw new Error("Failed to read back created render job");
    }
    return row;
  }

  async getJobById(jobId: string): Promise<RenderJobRow | null> {
    const row = await this.db
      .prepare(`SELECT * FROM render_jobs WHERE id = ? LIMIT 1`)
      .bind(jobId)
      .first<RenderJobRow>();
    return row ?? null;
  }

  async findInFlightJobByConcept(conceptKey: string): Promise<RenderJobRow | null> {
    const row = await this.db
      .prepare(
        `SELECT * FROM render_jobs
         WHERE concept_key = ? AND status IN ('pending', 'dispatched', 'running')
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .bind(conceptKey)
      .first<RenderJobRow>();
    return row ?? null;
  }

  async markJobDispatched(jobId: string, leaseSeconds = 600): Promise<void> {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000).toISOString();
    const nowIso = now.toISOString();
    await this.db
      .prepare(
        `UPDATE render_jobs
         SET status = 'dispatched',
             attempts = attempts + 1,
             dispatched_at = ?,
             lease_expires_at = ?,
             error_message = NULL,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(nowIso, leaseExpiresAt, nowIso, jobId)
      .run();
  }

  async markJobDispatchError(jobId: string, errorMessage: string): Promise<void> {
    const now = new Date().toISOString();
    // Keep job in 'pending' so Serv00 pull/retry can still pick it up
    await this.db
      .prepare(
        `UPDATE render_jobs
         SET error_message = ?, updated_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .bind(errorMessage.slice(0, 1000), now, jobId)
      .run();
  }

  async claimNextPendingJob(
    nodeId: string,
    leaseSeconds = 600,
  ): Promise<RenderJobRow | null> {
    const now = new Date();
    const nowIso = now.toISOString();
    const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000).toISOString();

    const candidate = await this.db
      .prepare(
        `SELECT * FROM render_jobs
         WHERE (
           status = 'pending'
           OR (status IN ('dispatched', 'running') AND lease_expires_at IS NOT NULL AND lease_expires_at < ?)
         )
         AND attempts < max_attempts
         ORDER BY created_at ASC
         LIMIT 1`,
      )
      .bind(nowIso)
      .first<RenderJobRow>();

    if (!candidate) return null;

    const update = await this.db
      .prepare(
        `UPDATE render_jobs
         SET status = 'running',
             serv00_node_id = ?,
             attempts = attempts + 1,
             lease_expires_at = ?,
             updated_at = ?
         WHERE id = ?
           AND status = ?`,
      )
      .bind(nodeId, leaseExpiresAt, nowIso, candidate.id, candidate.status)
      .run();

    if ((update.meta.changes ?? 0) === 0) {
      return null;
    }

    return this.getJobById(candidate.id);
  }

  async completeJob(params: {
    jobId: string;
    r2Key: string;
    caption?: string | null;
    metadataJson?: string | null;
    serv00NodeId?: string | null;
  }): Promise<RenderJobRow | null> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE render_jobs
         SET status = 'completed',
             r2_key = ?,
             caption = ?,
             metadata_json = ?,
             serv00_node_id = COALESCE(?, serv00_node_id),
             error_message = NULL,
             lease_expires_at = NULL,
             completed_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        params.r2Key,
        params.caption ?? null,
        params.metadataJson ?? null,
        params.serv00NodeId ?? null,
        now,
        now,
        params.jobId,
      )
      .run();

    return this.getJobById(params.jobId);
  }

  async markJobNotified(jobId: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE render_jobs
         SET notified_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(now, now, jobId)
      .run();
  }

  async failJob(params: {
    jobId: string;
    errorMessage: string;
    retryable?: boolean;
    serv00NodeId?: string | null;
  }): Promise<RenderJobRow | null> {
    const existing = await this.getJobById(params.jobId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const shouldRequeue =
      Boolean(params.retryable) && existing.attempts < existing.max_attempts;
    const nextStatus: JobStatus = shouldRequeue ? "pending" : "failed";

    await this.db
      .prepare(
        `UPDATE render_jobs
         SET status = ?,
             error_message = ?,
             serv00_node_id = COALESCE(?, serv00_node_id),
             lease_expires_at = NULL,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        nextStatus,
        params.errorMessage.slice(0, 1500),
        params.serv00NodeId ?? null,
        now,
        params.jobId,
      )
      .run();

    return this.getJobById(params.jobId);
  }

  async resetJobForRetry(jobId: string): Promise<RenderJobRow | null> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE render_jobs
         SET status = 'pending',
             attempts = 0,
             error_message = NULL,
             lease_expires_at = NULL,
             updated_at = ?
         WHERE id = ? AND status IN ('failed', 'cancelled', 'dispatched')`,
      )
      .bind(now, jobId)
      .run();
    return this.getJobById(jobId);
  }

  async cancelJob(jobId: string): Promise<RenderJobRow | null> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE render_jobs
         SET status = 'cancelled',
             lease_expires_at = NULL,
             updated_at = ?
         WHERE id = ? AND status IN ('pending', 'dispatched')`,
      )
      .bind(now, jobId)
      .run();
    return this.getJobById(jobId);
  }

  async listJobs(params?: {
    status?: JobStatus;
    limit?: number;
  }): Promise<RenderJobRow[]> {
    const safeLimit = Math.min(Math.max(params?.limit ?? 20, 1), 100);
    if (params?.status) {
      const { results } = await this.db
        .prepare(
          `SELECT * FROM render_jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?`,
        )
        .bind(params.status, safeLimit)
        .all<RenderJobRow>();
      return results;
    }
    const { results } = await this.db
      .prepare(`SELECT * FROM render_jobs ORDER BY created_at DESC LIMIT ?`)
      .bind(safeLimit)
      .all<RenderJobRow>();
    return results;
  }

  async getJobCounts(): Promise<JobStatusCounts> {
    const { results } = await this.db
      .prepare(`SELECT status, COUNT(*) as count FROM render_jobs GROUP BY status`)
      .all<{ status: JobStatus; count: number }>();

    const counts: JobStatusCounts = {
      pending: 0,
      dispatched: 0,
      running: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      total: 0,
    };

    for (const row of results) {
      const n = Number(row.count);
      if (row.status in counts) {
        counts[row.status] = n;
      }
      counts.total += n;
    }

    return counts;
  }

  // --- Serv00 Compute Node Telemetry ---

  async recordHeartbeat(params: {
    nodeId: string;
    status?: string;
    cpuLoad?: number | null;
    memUsedMb?: number | null;
    memTotalMb?: number | null;
    diskUsedPct?: number | null;
    uptimeSec?: number | null;
    activeJobs?: number;
    customData?: Record<string, unknown> | null;
  }): Promise<RunnerNodeRow> {
    const now = new Date().toISOString();
    const customDataJson = params.customData ? JSON.stringify(params.customData) : null;

    await this.db
      .prepare(
        `INSERT INTO runner_nodes (
           node_id, status, cpu_load, mem_used_mb, mem_total_mb,
           disk_used_pct, uptime_sec, active_jobs, custom_data_json,
           last_heartbeat_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(node_id) DO UPDATE SET
           status = excluded.status,
           cpu_load = excluded.cpu_load,
           mem_used_mb = excluded.mem_used_mb,
           mem_total_mb = excluded.mem_total_mb,
           disk_used_pct = excluded.disk_used_pct,
           uptime_sec = excluded.uptime_sec,
           active_jobs = excluded.active_jobs,
           custom_data_json = excluded.custom_data_json,
           last_heartbeat_at = excluded.last_heartbeat_at,
           updated_at = excluded.updated_at`,
      )
      .bind(
        params.nodeId,
        params.status ?? "online",
        params.cpuLoad ?? null,
        params.memUsedMb ?? null,
        params.memTotalMb ?? null,
        params.diskUsedPct ?? null,
        params.uptimeSec ?? null,
        params.activeJobs ?? 0,
        customDataJson,
        now,
        now,
      )
      .run();

    const snapshotPayload = JSON.stringify({
      status: params.status ?? "online",
      cpu_load: params.cpuLoad ?? null,
      mem_used_mb: params.memUsedMb ?? null,
      mem_total_mb: params.memTotalMb ?? null,
      disk_used_pct: params.diskUsedPct ?? null,
      uptime_sec: params.uptimeSec ?? null,
      active_jobs: params.activeJobs ?? 0,
      custom_data: params.customData ?? null,
    });

    await this.db
      .prepare(
        `INSERT INTO runner_snapshots (node_id, metrics_json, created_at)
         VALUES (?, ?, ?)`,
      )
      .bind(params.nodeId, snapshotPayload, now)
      .run();

    // Keep snapshots bounded per node (latest 100 entries)
    await this.db
      .prepare(
        `DELETE FROM runner_snapshots
         WHERE node_id = ?
           AND id NOT IN (
             SELECT id FROM runner_snapshots
             WHERE node_id = ?
             ORDER BY created_at DESC
             LIMIT 100
           )`,
      )
      .bind(params.nodeId, params.nodeId)
      .run();

    const node = await this.db
      .prepare(`SELECT * FROM runner_nodes WHERE node_id = ? LIMIT 1`)
      .bind(params.nodeId)
      .first<RunnerNodeRow>();

    if (!node) {
      throw new Error("Failed to read back runner node");
    }
    return node;
  }

  async listRunnerNodes(): Promise<RunnerNodeRow[]> {
    const { results } = await this.db
      .prepare(`SELECT * FROM runner_nodes ORDER BY last_heartbeat_at DESC`)
      .all<RunnerNodeRow>();
    return results;
  }

  async listNodeSnapshots(nodeId: string, limit = 20): Promise<RunnerSnapshotRow[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const { results } = await this.db
      .prepare(
        `SELECT * FROM runner_snapshots
         WHERE node_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .bind(nodeId, safeLimit)
      .all<RunnerSnapshotRow>();
    return results;
  }

  async getStatsSummary(): Promise<{
    totalCards: number;
    totalCacheHits: number;
    totalMessages: number;
    jobs: JobStatusCounts;
  }> {
    const [cardRow, msgRow, jobs] = await Promise.all([
      this.db
        .prepare(
          `SELECT COUNT(*) as total_cards, COALESCE(SUM(hit_count), 0) as total_hits FROM learning_cards`,
        )
        .first<{ total_cards: number; total_hits: number }>(),
      this.db
        .prepare(`SELECT COUNT(*) as total_messages FROM message_logs`)
        .first<{ total_messages: number }>(),
      this.getJobCounts(),
    ]);

    return {
      totalCards: Number(cardRow?.total_cards ?? 0),
      totalCacheHits: Number(cardRow?.total_hits ?? 0),
      totalMessages: Number(msgRow?.total_messages ?? 0),
      jobs,
    };
  }
}
