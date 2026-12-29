import type { RenderJobRow } from "../db/types";

export interface DispatchResult {
  dispatched: boolean;
  mode: "http_push" | "queued_for_pull";
  statusCode?: number;
  error?: string;
}

/**
 * Step [3]: Async Dispatch (202) from CF Worker -> Serv00 Compute Node.
 * If SERV00_DISPATCH_URL is configured, pushes the job expecting HTTP 202 Accepted.
 * If unset or unreachable, leaves the job in D1 ('pending') so Serv00 can pull via /api/runner/jobs/claim.
 */
export async function dispatchJobToServ00(
  env: Env,
  job: RenderJobRow,
): Promise<DispatchResult> {
  const dispatchUrl = env.SERV00_DISPATCH_URL?.trim();
  if (!dispatchUrl) {
    return {
      dispatched: false,
      mode: "queued_for_pull",
    };
  }

  const appBaseUrl = (env.APP_BASE_URL || "").replace(/\/+$/, "");
  const payload = {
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
    context: {
      telegram_id: job.telegram_id,
      chat_id: job.chat_id,
    },
  };

  try {
    const response = await fetch(dispatchUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.SERV00_SHARED_SECRET}`,
        "X-Job-Id": job.id,
      },
      body: JSON.stringify(payload),
    });

    if (response.status >= 200 && response.status < 300) {
      return {
        dispatched: true,
        mode: "http_push",
        statusCode: response.status,
      };
    }

    const errText = (await response.text()).slice(0, 300);
    return {
      dispatched: false,
      mode: "http_push",
      statusCode: response.status,
      error: `Serv00 returned HTTP ${response.status}: ${errText}`,
    };
  } catch (error) {
    return {
      dispatched: false,
      mode: "http_push",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
