import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudflareWorkerClient } from "../src/cf-client.js";
import { JobRunner } from "../src/job-runner.js";
import { MockImageProvider } from "../src/providers/mock.js";
import { OpenAIChatImageProvider } from "../src/providers/openai-chat.js";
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

  it("supports OpenAI-compatible Chat Completions image generation across all response shapes", async () => {
    const fakePngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const fakePngB64 = fakePngBytes.toString("base64");
    const fakeJpgBytes = Buffer.from([255, 216, 255, 224]);
    const fakeJpgB64 = fakeJpgBytes.toString("base64");

    // 1. OpenRouter-style message.images[] + modalities + extraBody
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          id: "chatcmpl-1",
          model: "google/gemini-2.5-flash-image-preview",
          choices: [
            {
              message: {
                role: "assistant",
                content: "Here is your visual card.",
                images: [
                  {
                    type: "image_url",
                    image_url: { url: `data:image/png;base64,${fakePngB64}` },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const provider = new OpenAIChatImageProvider({
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-test",
      model: "google/gemini-2.5-flash-image-preview",
      modalities: ["image", "text"],
      extraBodyJson: '{"image_config":{"aspect_ratio":"16:9"}}',
    });

    const r1 = await provider.generate(makeSampleJob());
    expect(capturedUrl).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(capturedBody).toMatchObject({
      model: "google/gemini-2.5-flash-image-preview",
      modalities: ["image", "text"],
      image_config: { aspect_ratio: "16:9" },
    });
    expect(r1.mimeType).toBe("image/png");
    expect(r1.extension).toBe("png");
    expect(r1.buffer.equals(fakePngBytes)).toBe(true);
    expect(r1.caption).toContain("Here is your visual card.");

    // 2. One-API / New-API Markdown data URI inside string content
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: `Summary note\n![card](data:image/jpeg;base64,${fakeJpgB64})`,
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const r2 = await provider.generate(makeSampleJob());
    expect(r2.mimeType).toBe("image/jpeg");
    expect(r2.extension).toBe("jpg");
    expect(r2.buffer.equals(fakeJpgBytes)).toBe(true);
    expect(r2.caption).toContain("Summary note");
    expect(r2.caption).not.toContain("data:image/");

    // 3. Markdown remote image URL download
    vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(async () => {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "Done! ![card](https://cdn.example.com/card.webp)",
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      })
      .mockImplementationOnce(async () => {
        return new Response(new Uint8Array([82, 73, 70, 70]), {
          status: 200,
          headers: { "Content-Type": "image/webp" },
        });
      });

    const r3 = await provider.generate(makeSampleJob());
    expect(r3.mimeType).toBe("image/webp");
    expect(r3.extension).toBe("webp");
    expect(r3.buffer.length).toBe(4);
  });
});
