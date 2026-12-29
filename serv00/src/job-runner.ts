import type { CloudflareWorkerClient } from "./cf-client.js";
import type {
  DispatchJobPayload,
  ImageProvider,
  R2Uploader,
} from "./types.js";

export interface RunnerStats {
  activeJobs: number;
  queuedJobs: number;
  completedCount: number;
  failedCount: number;
  lastJobId: string | null;
  lastCompletedAt: string | null;
  lastError: string | null;
}

function adjustKeyExtension(suggestedKey: string, extension: string): string {
  if (!extension) return suggestedKey;
  if (/\.[a-zA-Z0-9]+$/.test(suggestedKey)) {
    return suggestedKey.replace(/\.[a-zA-Z0-9]+$/, `.${extension}`);
  }
  return `${suggestedKey}.${extension}`;
}

/**
 * Bounded-concurrency async job runner for Serv00 Compute Node.
 * Executes Step [4] Generate Image -> Step [5] S3 Upload to R2 -> Step [6] Webhook + R2 Key.
 */
export class JobRunner {
  private readonly queue: DispatchJobPayload[] = [];
  private readonly knownJobIds = new Set<string>();
  private activeCount = 0;
  private completedCount = 0;
  private failedCount = 0;
  private lastJobId: string | null = null;
  private lastCompletedAt: string | null = null;
  private lastError: string | null = null;
  private idleResolvers: Array<() => void> = [];

  constructor(
    private readonly deps: {
      nodeId: string;
      maxConcurrency: number;
      provider: ImageProvider;
      r2Uploader: R2Uploader;
      cfClient: CloudflareWorkerClient;
    },
  ) {}

  enqueue(job: DispatchJobPayload): { accepted: boolean; reason?: string } {
    if (this.knownJobIds.has(job.job_id)) {
      return { accepted: false, reason: "duplicate_job" };
    }
    this.knownJobIds.add(job.job_id);
    this.queue.push(job);
    this.drain();
    return { accepted: true };
  }

  hasCapacityForPull(): boolean {
    return this.activeCount + this.queue.length < this.deps.maxConcurrency;
  }

  getStats(): RunnerStats {
    return {
      activeJobs: this.activeCount,
      queuedJobs: this.queue.length,
      completedCount: this.completedCount,
      failedCount: this.failedCount,
      lastJobId: this.lastJobId,
      lastCompletedAt: this.lastCompletedAt,
      lastError: this.lastError,
    };
  }

  waitUntilIdle(): Promise<void> {
    if (this.activeCount === 0 && this.queue.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  private notifyIfIdle(): void {
    if (this.activeCount === 0 && this.queue.length === 0) {
      const resolvers = this.idleResolvers.splice(0, this.idleResolvers.length);
      for (const resolve of resolvers) resolve();
    }
  }

  private drain(): void {
    while (this.activeCount < this.deps.maxConcurrency && this.queue.length > 0) {
      const job = this.queue.shift();
      if (!job) break;
      this.activeCount += 1;
      void this.processJob(job).finally(() => {
        this.activeCount -= 1;
        this.knownJobIds.delete(job.job_id);
        this.drain();
        this.notifyIfIdle();
      });
    }
  }

  private async processJob(job: DispatchJobPayload): Promise<void> {
    this.lastJobId = job.job_id;
    const startedAt = Date.now();
    console.log(
      JSON.stringify({
        message: "starting render job",
        job_id: job.job_id,
        concept: job.concept_text,
        provider: this.deps.provider.name,
      }),
    );

    try {
      // Step [4]: Generate Image (FLUX / Nano Banana / Mock)
      const generated = await this.deps.provider.generate(job);

      // Step [5]: Upload directly to Cloudflare R2 via S3 API
      const r2Key = adjustKeyExtension(job.suggested_r2_key, generated.extension);
      const uploaded = await this.deps.r2Uploader.upload({
        key: r2Key,
        body: generated.buffer,
        contentType: generated.mimeType,
      });

      // Step [6]: Notify CF Worker Callback with R2 Key
      await this.deps.cfClient.reportComplete(job.callback_url, {
        job_id: job.job_id,
        r2_key: uploaded.r2Key,
        caption: generated.caption || `📚 ${job.concept_text}`,
        mime_type: generated.mimeType,
        node_id: this.deps.nodeId,
        metadata: {
          ...generated.metadata,
          size_bytes: uploaded.sizeBytes,
          total_ms: Date.now() - startedAt,
        },
      });

      this.completedCount += 1;
      this.lastCompletedAt = new Date().toISOString();
      this.lastError = null;
      console.log(
        JSON.stringify({
          message: "render job completed and callback delivered",
          job_id: job.job_id,
          r2_key: uploaded.r2Key,
          total_ms: Date.now() - startedAt,
        }),
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.failedCount += 1;
      this.lastError = errorMessage;
      console.error(
        JSON.stringify({
          message: "render job failed",
          job_id: job.job_id,
          error: errorMessage,
        }),
      );

      try {
        await this.deps.cfClient.reportFailed(job.fail_callback_url, {
          job_id: job.job_id,
          error_message: errorMessage,
          retryable: true,
          node_id: this.deps.nodeId,
        });
      } catch (cbError) {
        console.error(
          JSON.stringify({
            message: "failed to deliver render-failed callback",
            job_id: job.job_id,
            error: cbError instanceof Error ? cbError.message : String(cbError),
          }),
        );
      }
    }
  }
}
