import type { D1Migration } from "@cloudflare/vitest-pool-workers/config";
import {
  applyD1Migrations,
  env,
  fetchMock,
  SELF,
} from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const BOT_TOKEN = "123456:test-bot-token";
const WEBHOOK_SECRET = "test-webhook-secret";
const SERV00_SECRET = "test-serv00-secret";
const ALLOWED_USER_ID = 900001;
const UNAUTHORIZED_USER_ID = 999999;

interface TestEnv extends Env {
  TEST_MIGRATIONS: D1Migration[];
}

const testEnv = env as TestEnv;

async function signInitData(
  user: { id: number; first_name?: string; username?: string },
  botToken: string,
  authDate = Math.floor(Date.now() / 1000),
): Promise<string> {
  const encoder = new TextEncoder();
  const params = new URLSearchParams();
  params.set("auth_date", String(authDate));
  params.set("query_id", "AAHdF6IQAAAAAN0XohDhrOrc");
  params.set("user", JSON.stringify(user));

  const sorted = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
  const dataCheckString = sorted.map(([k, v]) => `${k}=${v}`).join("\n");

  const webAppKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const secretKeyBytes = await crypto.subtle.sign(
    "HMAC",
    webAppKey,
    encoder.encode(botToken),
  );
  const signingKey = await crypto.subtle.importKey(
    "raw",
    secretKeyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    signingKey,
    encoder.encode(dataCheckString),
  );
  const hash = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  params.set("hash", hash);
  return params.toString();
}

function makeTelegramTextUpdate(params: {
  updateId: number;
  userId: number;
  text: string;
}) {
  return {
    update_id: params.updateId,
    message: {
      message_id: params.updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: params.userId, type: "private", first_name: "Tester" },
      from: {
        id: params.userId,
        is_bot: false,
        first_name: "Tester",
        username: "tester",
      },
      text: params.text,
    },
  };
}

describe("tg-monkey Cloudflare Worker E2E", () => {
  beforeAll(async () => {
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  beforeEach(() => {
    fetchMock.activate();
    fetchMock.disableNetConnect();
  });

  afterEach(() => {
    fetchMock.deactivate();
  });

  it("returns 200 on GET /health", async () => {
    const resp = await SELF.fetch("https://example.com/health");
    expect(resp.status).toBe(200);
    const data = await resp.json<{ ok: boolean; service: string }>();
    expect(data.ok).toBe(true);
    expect(data.service).toBe("tg-monkey");
  });

  it("rejects POST /webhook with missing or invalid secret token", async () => {
    const resp1 = await SELF.fetch("https://example.com/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(resp1.status).toBe(401);

    const resp2 = await SELF.fetch("https://example.com/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": "wrong-secret",
      },
      body: JSON.stringify({}),
    });
    expect(resp2.status).toBe(401);
  });

  it("silently ignores unauthorized Telegram users", async () => {
    const update = makeTelegramTextUpdate({
      updateId: 1001,
      userId: UNAUTHORIZED_USER_ID,
      text: "Unauthorized concept",
    });

    const resp = await SELF.fetch("https://example.com/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify(update),
    });

    expect(resp.status).toBe(200);
    const row = await testEnv.DB.prepare(
      "SELECT COUNT(*) as c FROM render_jobs WHERE telegram_id = ?",
    )
      .bind(UNAUTHORIZED_USER_ID)
      .first<{ c: number }>();
    expect(Number(row?.c ?? 0)).toBe(0);
  });

  it("executes full 8-step architecture flow (concept -> dispatch -> R2 -> callback -> D1 -> TG push -> cache hit)", async () => {
    // Mock Step [3] Async Dispatch (202) to Serv00 Compute Node
    let dispatchedPayload: Record<string, unknown> | null = null;
    fetchMock
      .get("https://serv00.test.local")
      .intercept({ path: "/dispatch", method: "POST" })
      .reply(202, (opts) => {
        dispatchedPayload = JSON.parse(String(opts.body));
        return JSON.stringify({ accepted: true });
      });

    // Mock Telegram reply for queued notice
    fetchMock
      .get("https://api.telegram.org")
      .intercept({ path: `/bot${BOT_TOKEN}/sendMessage`, method: "POST" })
      .reply(200, JSON.stringify({ ok: true, result: { message_id: 501 } }));

    // Step [1]: Authorized user submits Concept Input
    const update = makeTelegramTextUpdate({
      updateId: 2001,
      userId: ALLOWED_USER_ID,
      text: "Cloudflare Workers Edge",
    });

    const webhookResp = await SELF.fetch("https://example.com/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify(update),
    });
    expect(webhookResp.status).toBe(200);
    expect(dispatchedPayload).not.toBeNull();

    const jobId = String(dispatchedPayload!["job_id"]);
    const r2Key = String(dispatchedPayload!["suggested_r2_key"]);
    expect(jobId).toBeTruthy();
    expect(r2Key).toContain("cards/");

    // Step [5]: Simulated Serv00 uploads rendered image to Cloudflare R2
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    await testEnv.IMAGES_BUCKET.put(r2Key, fakePng, {
      httpMetadata: { contentType: "image/png" },
    });

    // Mock Step [8]: TG Gateway sendPhoto from R2
    fetchMock
      .get("https://api.telegram.org")
      .intercept({ path: `/bot${BOT_TOKEN}/sendPhoto`, method: "POST" })
      .reply(
        200,
        JSON.stringify({
          ok: true,
          result: {
            message_id: 502,
            photo: [{ file_id: "AgACAgIAAxk_cached_file_1", width: 1024, height: 576 }],
          },
        }),
      );

    // Step [6] -> [7] -> [8]: Serv00 calls CF Worker Callback with R2 Key
    const cbResp = await SELF.fetch(
      "https://example.com/api/callback/render-complete",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SERV00_SECRET}`,
        },
        body: JSON.stringify({
          job_id: jobId,
          r2_key: r2Key,
          caption: "Cloudflare Workers Edge Learning Card",
          node_id: "serv00-node-1",
          metadata: { model: "flux-schnell", render_ms: 4200 },
        }),
      },
    );
    expect(cbResp.status).toBe(200);
    const cbJson = await cbResp.json<{
      ok: boolean;
      pushed: boolean;
      r2_key: string;
    }>();
    expect(cbJson.ok).toBe(true);
    expect(cbJson.pushed).toBe(true);
    expect(cbJson.r2_key).toBe(r2Key);

    // Step [2] Cache Hit: Same concept (different case/spaces) should hit D1 cache without calling Serv00
    let sendPhotoBody = "";
    fetchMock
      .get("https://api.telegram.org")
      .intercept({ path: `/bot${BOT_TOKEN}/sendPhoto`, method: "POST" })
      .reply(200, (opts) => {
        sendPhotoBody = String(opts.body);
        return JSON.stringify({
          ok: true,
          result: {
            message_id: 503,
            photo: [{ file_id: "AgACAgIAAxk_cached_file_1", width: 1024, height: 576 }],
          },
        });
      });

    const cachedUpdate = makeTelegramTextUpdate({
      updateId: 2002,
      userId: ALLOWED_USER_ID,
      text: "  cloudflare   workers edge ",
    });

    const cacheResp = await SELF.fetch("https://example.com/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify(cachedUpdate),
    });
    expect(cacheResp.status).toBe(200);
    expect(sendPhotoBody).toContain("AgACAgIAAxk_cached_file_1");

    // Verify hit_count incremented in D1
    const card = await testEnv.DB.prepare(
      "SELECT hit_count, tg_file_id FROM learning_cards WHERE r2_key = ?",
    )
      .bind(r2Key)
      .first<{ hit_count: number; tg_file_id: string }>();
    expect(card?.hit_count).toBe(1);
    expect(card?.tg_file_id).toBe("AgACAgIAAxk_cached_file_1");
  });

  it("handles Serv00 heartbeat telemetry & strict Telegram Mini App Panel auth + R2 preview", async () => {
    // Seed a card in D1 + R2 (each test has isolated storage)
    const seededKey = "cards/seeded-concept/card-1.png";
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    await testEnv.IMAGES_BUCKET.put(seededKey, fakePng, {
      httpMetadata: { contentType: "image/png" },
    });
    await testEnv.DB.prepare(
      `INSERT INTO learning_cards (concept_key, concept_text, r2_key, caption)
       VALUES (?, ?, ?, ?)`,
    )
      .bind("seededkey001", "Seeded Concept", seededKey, "Seeded Card")
      .run();

    // Mini App static HTML shell served at /panel
    const panelHtmlResp = await SELF.fetch("https://example.com/panel");
    expect(panelHtmlResp.status).toBe(200);
    expect(await panelHtmlResp.text()).toContain("tg-monkey Panel");

    // Serv00 pushes heartbeat + custom data
    const hbResp = await SELF.fetch("https://example.com/api/runner/heartbeat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${SERV00_SECRET}`,
      },
      body: JSON.stringify({
        node_id: "serv00-s14",
        cpu_load: 0.42,
        mem_used_mb: 185,
        mem_total_mb: 512,
        disk_used_pct: 37.5,
        uptime_sec: 86400,
        active_jobs: 1,
        custom_data: {
          llm_provider: "nano-banana",
          daily_quota_remaining: 48,
        },
      }),
    });
    expect(hbResp.status).toBe(200);

    // Mini App API without initData -> 401
    const unauthResp = await SELF.fetch("https://example.com/api/panel/overview");
    expect(unauthResp.status).toBe(401);

    // Mini App API with valid HMAC but non-whitelisted user -> 403
    const outsiderInitData = await signInitData(
      { id: UNAUTHORIZED_USER_ID, first_name: "Outsider" },
      BOT_TOKEN,
    );
    const forbiddenResp = await SELF.fetch(
      "https://example.com/api/panel/overview",
      {
        headers: { "X-Telegram-Init-Data": outsiderInitData },
      },
    );
    expect(forbiddenResp.status).toBe(403);

    // Mini App API with expired auth_date -> 401
    const expiredInitData = await signInitData(
      { id: ALLOWED_USER_ID, first_name: "Owner" },
      BOT_TOKEN,
      Math.floor(Date.now() / 1000) - 7200,
    );
    const expiredResp = await SELF.fetch(
      "https://example.com/api/panel/overview",
      {
        headers: { "X-Telegram-Init-Data": expiredInitData },
      },
    );
    expect(expiredResp.status).toBe(401);

    // Mini App API with valid HMAC + whitelisted user -> 200
    const validInitData = await signInitData(
      { id: ALLOWED_USER_ID, first_name: "Owner", username: "owner_hk" },
      BOT_TOKEN,
    );
    const overviewResp = await SELF.fetch(
      "https://example.com/api/panel/overview",
      {
        headers: { "X-Telegram-Init-Data": validInitData },
      },
    );
    expect(overviewResp.status).toBe(200);
    const overview = await overviewResp.json<{
      ok: boolean;
      nodes: Array<{
        node_id: string;
        online: boolean;
        custom_data: { daily_quota_remaining: number };
      }>;
      recent_cards: Array<{ r2_key: string }>;
    }>();
    expect(overview.ok).toBe(true);
    const node = overview.nodes.find((n: { node_id: string }) => n.node_id === "serv00-s14");
    expect(node?.online).toBe(true);
    expect(node?.custom_data.daily_quota_remaining).toBe(48);

    // Authenticated R2 image preview streaming
    const firstCard = overview.recent_cards[0];
    expect(firstCard?.r2_key).toBeTruthy();
    const imgResp = await SELF.fetch(
      `https://example.com/api/panel/images?key=${encodeURIComponent(firstCard!.r2_key)}`,
      {
        headers: { "X-Telegram-Init-Data": validInitData },
      },
    );
    expect(imgResp.status).toBe(200);
    expect(imgResp.headers.get("Content-Type")).toBe("image/png");
    const bytes = new Uint8Array(await imgResp.arrayBuffer());
    expect(bytes[0]).toBe(137);
    expect(bytes[1]).toBe(80);
  });

  it("allows Serv00 pull fallback via /api/runner/jobs/claim", async () => {
    // Create a pending job via Panel API where Serv00 dispatch fails (simulated 503)
    fetchMock
      .get("https://serv00.test.local")
      .intercept({ path: "/dispatch", method: "POST" })
      .reply(503, "Serv00 busy");

    const validInitData = await signInitData(
      { id: ALLOWED_USER_ID, first_name: "Owner" },
      BOT_TOKEN,
    );

    const createResp = await SELF.fetch("https://example.com/api/panel/jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Init-Data": validInitData,
      },
      body: JSON.stringify({ concept: "Distributed Consensus Raft" }),
    });
    expect(createResp.status).toBe(202);

    // Serv00 claims the pending job later via pull API
    const claimResp = await SELF.fetch("https://example.com/api/runner/jobs/claim", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${SERV00_SECRET}`,
      },
      body: JSON.stringify({ node_id: "serv00-s14", lease_seconds: 300 }),
    });
    expect(claimResp.status).toBe(200);
    const claimed = await claimResp.json<{
      ok: boolean;
      job: { job_id: string; concept_text: string } | null;
    }>();
    expect(claimed.ok).toBe(true);
    expect(claimed.job?.concept_text).toBe("Distributed Consensus Raft");
  });
});
