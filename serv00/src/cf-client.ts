import type { DispatchJobPayload, HeartbeatPayload } from "./types.js";

export interface CompleteCallbackPayload {
  job_id: string;
  r2_key: string;
  caption?: string;
  mime_type?: string;
  node_id: string;
  metadata?: Record<string, unknown>;
}

export interface FailedCallbackPayload {
  job_id: string;
  error_message: string;
  retryable: boolean;
  node_id: string;
}

export class CloudflareWorkerClient {
  constructor(
    private readonly baseUrl: string,
    private readonly sharedSecret: string,
  ) {}

  private resolveUrl(pathOrUrl: string): string {
    if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) {
      return pathOrUrl;
    }
    const cleanBase = this.baseUrl.replace(/\/+$/, "");
    const cleanPath = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
    return `${cleanBase}${cleanPath}`;
  }

  private async postJson<T>(pathOrUrl: string, body: unknown): Promise<T> {
    const url = this.resolveUrl(pathOrUrl);
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.sharedSecret}`,
      },
      body: JSON.stringify(body),
    });

    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    if (!response.ok) {
      throw new Error(
        `CF Worker POST ${url} failed (${response.status}): ${typeof parsed === "string" ? parsed.slice(0, 300) : JSON.stringify(parsed).slice(0, 300)}`,
      );
    }

    return parsed as T;
  }

  async sendHeartbeat(payload: HeartbeatPayload): Promise<{ ok: boolean }> {
    return this.postJson<{ ok: boolean }>("/api/runner/heartbeat", payload);
  }

  async claimNextJob(
    nodeId: string,
    leaseSeconds: number,
  ): Promise<DispatchJobPayload | null> {
    const result = await this.postJson<{
      ok: boolean;
      job: DispatchJobPayload | null;
    }>("/api/runner/jobs/claim", {
      node_id: nodeId,
      lease_seconds: leaseSeconds,
    });
    return result.job ?? null;
  }

  async reportComplete(
    callbackUrl: string | undefined,
    payload: CompleteCallbackPayload,
  ): Promise<{ ok: boolean; pushed?: boolean }> {
    return this.postJson<{ ok: boolean; pushed?: boolean }>(
      callbackUrl || "/api/callback/render-complete",
      payload,
    );
  }

  async reportFailed(
    failCallbackUrl: string | undefined,
    payload: FailedCallbackPayload,
  ): Promise<{ ok: boolean; status?: string }> {
    return this.postJson<{ ok: boolean; status?: string }>(
      failCallbackUrl || "/api/callback/render-failed",
      payload,
    );
  }
}
