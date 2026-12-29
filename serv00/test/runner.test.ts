import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudflareWorkerClient } from "../src/cf-client.js";
import { JobRunner } from "../src/job-runner.js";
import { MockImageProvider } from "../src/providers/mock.js";
import { createDispatchServer } from "../src/server.js";
import { collectHeartbeat } from "../src/telemetry.js";
import type { DispatchJobPayload, ImageProvider, R2Uploader } from "../src/types.js";

const SECRET = "test-shared-secret";

function makeSampleJob(overrides?: Partial<DispatchJobPayload>): DispatchJobPayload {
  return {
    job_id: "job-uuid-001",
    concept_key: "abcdef1234567890abcdef12",
    concept_text: "Cloudflare R2 Storage",
    enhanced_prompt: "Clean educational learning card for Cloudflare R2",
    suggested_r2_key: "cards/abcdef1234567890abcdef12/job-uuid-001.png",
    callback_url: "https://worker.test/api/callback/render-complete",
    fail_callback_url: "https://worker.test/api/callback/render-failed",
    ...overrides,
  };
}

describe("Serv00 Compute Node Runner", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("executes Step [4] mock PNG -> Step [5] R2 upload -> Step [6] render-complete callback", async () => {
    const uploads: Array<{ key: string; contentType: string; size: number; header: number[] }> = [];
    const fakeUploader: R2Uploader = {
      async upload({ key, body, contentType }) {
        uploads.push({
          key,
          contentType,
          size: body.length,
          header: Array.from(body.subarray(0, 4)),
        });
        return { r2Key: key, sizeBytes: body.length };
      },
    };

    const completedCalls: Array<{ url?: string; body: unknown }> = [];
    const cfClient = new CloudflareWorkerClient("https://worker.test", SECRET);
    vi.spyOn(cfClient, "reportComplete").mockImplementation(async (url, payload) => {
      completedCalls.push({ url, body: payload });
      return { ok: true, pushed: true };
    });

    const runner = new JobRunner({
      nodeId: "serv00-test-1",
      maxConcurrency: 1,
      provider: new MockImageProvider(),
      r2Uploader: fakeUploader,
      cfClient,
    });

    const job = makeSampleJob();
    const res = runner.enqueue(job);
    expect(res.accepted).toBe(true);

    // Duplicate enqueue while in-flight is rejected cleanly
    expect(runner.enqueue(job).accepted).toBe(false);

    await runner.waitUntilIdle();

    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.key).toBe(job.suggested_r2_key);
    expect(uploads[0]?.contentType).toBe("image/png");
    // Valid PNG magic bytes: 0x89 50 4E 47
    expect(uploads[0]?.header).toEqual([137, 80, 78, 71]);

    expect(completedCalls).toHaveLength(1);
    expect(completedCalls[0]?.url).toBe(job.callback_url);
    expect(completedCalls[0]?.body).toMatchObject({
      job_id: job.job_id,
      r2_key: job.suggested_r2_key,
      node_id: "serv00-test-1",
      mime_type: "image/png",
    });

    const stats = runner.getStats();
    expect(stats.completedCount).toBe(1);
    expect(stats.failedCount).toBe(0);
  });

  it("reports render-failed callback when Image Provider throws", async () => {
    const failingProvider: ImageProvider = {
      name: "flux",
      async generate() {
        throw new Error("FLUX upstream 429 rate limit");
      },
    };
    const noopUploader: R2Uploader = {
      async upload({ key, body }) {
        return { r2Key: key, sizeBytes: body.length };
      },
    };

    const failedCalls: unknown[] = [];
    const cfClient = new CloudflareWorkerClient("https://worker.test", SECRET);
    vi.spyOn(cfClient, "reportFailed").mockImplementation(async (_url, payload) => {
      failedCalls.push(payload);
      return { ok: true, status: "pending" };
    });

    const runner = new JobRunner({
      nodeId: "serv00-test-1",
      maxConcurrency: 1,
      provider: failingProvider,
      r2Uploader: noopUploader,
      cfClient,
    });

    runner.enqueue(makeSampleJob({ job_id: "job-fail-001" }));
    await runner.waitUntilIdle();

    expect(failedCalls).toHaveLength(1);
    expect(failedCalls[0]).toMatchObject({
      job_id: "job-fail-001",
      error_message: "FLUX upstream 429 rate limit",
      retryable: true,
      node_id: "serv00-test-1",
    });
    expect(runner.getStats().failedCount).toBe(1);
  });

  it("accepts authorized POST /dispatch with HTTP 202 and rejects invalid Bearer with 401", async () => {
    const cfClient = new CloudflareWorkerClient("https://worker.test", SECRET);
    vi.spyOn(cfClient, "reportComplete").mockResolvedValue({ ok: true, pushed: true });

    const runner = new JobRunner({
      nodeId: "serv00-http-1",
      maxConcurrency: 1,
      provider: new MockImageProvider(),
      r2Uploader: {
        async upload({ key, body }) {
          return { r2Key: key, sizeBytes: body.length };
        },
      },
      cfClient,
    });

    const server = createDispatchServer({
      nodeId: "serv00-http-1",
      sharedSecret: SECRET,
      jobRunner: runner,
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const healthResp = await fetch(`${base}/health`);
      expect(healthResp.status).toBe(200);

      const unauthResp = await fetch(`${base}/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(makeSampleJob()),
      });
      expect(unauthResp.status).toBe(401);

      const okResp = await fetch(`${base}/dispatch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SECRET}`,
        },
        body: JSON.stringify(makeSampleJob({ job_id: "job-http-202" })),
      });
      expect(okResp.status).toBe(202);
      const body = (await okResp.json()) as { ok: boolean; accepted: boolean };
      expect(body.ok).toBe(true);
      expect(body.accepted).toBe(true);

      await runner.waitUntilIdle();
      expect(runner.getStats().completedCount).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("collects system telemetry and optional CUSTOM_DATA_FILE for the Mini App Panel", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "serv00-test-"));
    const customPath = path.join(tmpDir, "metrics.json");
    await writeFile(
      customPath,
      JSON.stringify({ quota_left: 42, scraper_status: "healthy" }),
      "utf8",
    );

    try {
      const hb = await collectHeartbeat({
        nodeId: "serv00-s14",
        provider: "nano-banana",
        stats: {
          activeJobs: 1,
          queuedJobs: 2,
          completedCount: 5,
          failedCount: 0,
          lastJobId: "job-5",
          lastCompletedAt: "2026-12-29T15:00:00.000Z",
          lastError: null,
        },
        customDataFile: customPath,
      });

      expect(hb.node_id).toBe("serv00-s14");
      expect(hb.active_jobs).toBe(1);
      expect(hb.mem_total_mb).toBeGreaterThan(0);
      expect(hb.custom_data).toMatchObject({
        image_provider: "nano-banana",
        queued_jobs: 2,
        completed_since_boot: 5,
        external: {
          quota_left: 42,
          scraper_status: "healthy",
        },
      });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
