import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { JobRunner } from "./job-runner.js";
import type { DispatchJobPayload } from "./types.js";

const MAX_BODY_BYTES = 256 * 1024;

function timingSafeBearerMatch(
  authHeader: string | undefined,
  expectedSecret: string,
): boolean {
  if (!authHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const token = match?.[1]?.trim();
  if (!token) return false;
  const hashA = createHash("sha256").update(token).digest();
  const hashB = createHash("sha256").update(expectedSecret).digest();
  return timingSafeEqual(hashA, hashB);
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error("Payload too large");
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(raw);
}

function isValidDispatchPayload(obj: unknown): obj is DispatchJobPayload {
  if (!obj || typeof obj !== "object") return false;
  const p = obj as Partial<DispatchJobPayload>;
  return (
    typeof p.job_id === "string" &&
    p.job_id.trim().length > 0 &&
    typeof p.concept_key === "string" &&
    p.concept_key.trim().length > 0 &&
    typeof p.concept_text === "string" &&
    p.concept_text.trim().length > 0 &&
    typeof p.enhanced_prompt === "string" &&
    p.enhanced_prompt.trim().length > 0 &&
    typeof p.suggested_r2_key === "string" &&
    p.suggested_r2_key.trim().length > 0
  );
}

/**
 * Step [3]: HTTP Dispatch Server on Serv00 Compute Node.
 * Accepts POST /dispatch from CF Worker and immediately returns HTTP 202 Accepted.
 */
export function createDispatchServer(params: {
  nodeId: string;
  sharedSecret: string;
  jobRunner: JobRunner;
}): Server {
  return createServer(async (req, res) => {
    const method = req.method || "GET";
    const url = new URL(req.url || "/", "http://localhost");

    if (method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        node_id: params.nodeId,
        stats: params.jobRunner.getStats(),
      });
      return;
    }

    if (method === "POST" && url.pathname === "/dispatch") {
      if (!timingSafeBearerMatch(req.headers.authorization, params.sharedSecret)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }

      let body: unknown;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Invalid JSON";
        const code = msg === "Payload too large" ? 413 : 400;
        sendJson(res, code, { ok: false, error: msg });
        return;
      }

      if (!isValidDispatchPayload(body)) {
        sendJson(res, 400, {
          ok: false,
          error:
            "Missing required fields: job_id, concept_key, concept_text, enhanced_prompt, suggested_r2_key",
        });
        return;
      }

      const result = params.jobRunner.enqueue(body);
      sendJson(res, 202, {
        ok: true,
        accepted: result.accepted,
        reason: result.reason ?? null,
        job_id: body.job_id,
        stats: params.jobRunner.getStats(),
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  });
}
