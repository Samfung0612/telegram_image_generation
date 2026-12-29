# `tg-monkey`

Telegram AI Learning Card Bot + Pure Telegram Mini App Panel + Serv00 Async Compute Hub on **Cloudflare Workers + D1 + R2**.

## Architecture (Cloudflare Edge + Serv00 Compute Node)

1. **Concept Input**: Telegram user sends a concept (plain text or `/card <concept>`) to `POST /webhook` (`CF Worker Router & LLM`).
2. **Cache Check**: Worker checks `Cloudflare D1` (`learning_cards`) by normalized concept key.
   - **Cache Hit**: Immediately pushes the cached Learning Card via `TG Gateway` (using cached `tg_file_id` or `R2` binding).
3. **Async Dispatch (202)**: On cache miss, Worker optionally enriches the prompt via LLM, creates a `render_jobs` record in `D1`, and sends an async HTTP `POST` (`202 Accepted`) to `SERV00_DISPATCH_URL` (with automatic pull fallback via `POST /api/runner/jobs/claim`).
4. **Generate Image** *(Serv00)*: Serv00 Compute Node runs delayable LLM/Image Gen APIs (FLUX / Nano Banana) and renders the Learning Card.
5. **S3 API Upload** *(Serv00 -> R2)*: Serv00 uploads the image directly to `Cloudflare R2` (`tg-monkey-images`) using R2 S3-compatible credentials.
6. **Webhook + R2 Key** *(Serv00 -> CF)*: Serv00 calls `POST /api/callback/render-complete` with `job_id` and `r2_key`.
7. **Save Record**: Callback Worker verifies the R2 object exists, marks the job completed, and upserts `learning_cards` cache in `D1`.
8. **Push Learning Card**: Worker invokes `TG Gateway (Push Hub)` to stream the image from `R2` and send it to the Telegram user (caching Telegram's returned `file_id`).

---

## Local Development

```bash
# 1. Install dependencies
npm install

# 2. Copy local secrets template
cp .dev.vars.example .dev.vars
# Edit .dev.vars with your BOT_TOKEN, TELEGRAM_SECRET_TOKEN, ALLOWED_USER_IDS, SERV00_SHARED_SECRET

# 3. Apply D1 migrations locally
npm run db:migrate:local

# 4. Run typecheck and Workers runtime tests
npm run typecheck
npm test

# 5. Start local dev server
npm run dev
```

---

## Production Deployment (Cloudflare)

```bash
# 1. Authenticate Wrangler
npx wrangler login

# 2. Create Cloudflare D1 database and R2 bucket
npx wrangler d1 create tg-monkey-db
npx wrangler r2 bucket create tg-monkey-images

# 3. Put the returned D1 database_id and your deployed Worker URL (APP_BASE_URL) into wrangler.jsonc

# 4. Apply remote D1 migrations
npm run db:migrate:remote

# 5. Set production secrets (interactive prompts)
npx wrangler secret put BOT_TOKEN
npx wrangler secret put TELEGRAM_SECRET_TOKEN
npx wrangler secret put ALLOWED_USER_IDS
npx wrangler secret put SERV00_SHARED_SECRET

# Optional secrets:
# npx wrangler secret put LLM_API_KEY
# npx wrangler secret put TG_GATEWAY_TOKEN

# 6. Deploy Worker
npm run deploy

# 7. Register Telegram Webhook + Mini App Menu Button
APP_BASE_URL="https://tg-monkey.<your-subdomain>.workers.dev" npm run webhook:set
```

---

## Telegram Mini App Panel (`/panel`)

- Open directly inside Telegram via `/panel` or the chat **Menu Button**.
- Uses official Telegram `initData` HMAC-SHA256 verification (`X-Telegram-Init-Data` header) + `ALLOWED_USER_IDS` whitelist — no separate password needed.
- Tabs:
  - **Serv00 節點**: Online/Offline status, CPU/RAM/Disk/Uptime, arbitrary `custom_data` JSON, and recent snapshots.
  - **渲染任務**: Submit new concept jobs, filter by status, retry failed jobs, cancel pending jobs.
  - **學習卡 (R2)**: Browse D1 cached cards with authenticated R2 image previews.

---

## Serv00 Compute Node Integration Contract

> A ready-to-run Node.js implementation for Serv00 (FreeBSD) lives in [`serv00/`](./serv00/README.md) — covering Step [3] (`POST /dispatch` 202 + pull fallback), Step [4] (`nano-banana` / `flux` / `mock`), Step [5] (R2 S3 upload), Step [6] (callbacks), and periodic Heartbeat telemetry.

All `/api/callback/*` and `/api/runner/*` requests require:
```http
Authorization: Bearer <SERV00_SHARED_SECRET>
```

### 1. Incoming Dispatch Payload (Step [3]: CF Worker -> `SERV00_DISPATCH_URL`)

Your Serv00 HTTP endpoint should return `202 Accepted` immediately and run image generation asynchronously:

```json
{
  "job_id": "uuid",
  "concept_key": "24-char-sha256",
  "concept_text": "Cloudflare Workers Edge",
  "enhanced_prompt": "Clean educational visual learning card...",
  "force_regenerate": false,
  "suggested_r2_key": "cards/<concept_key>/<job_id>.png",
  "callback_url": "https://tg-monkey.example.workers.dev/api/callback/render-complete",
  "fail_callback_url": "https://tg-monkey.example.workers.dev/api/callback/render-failed",
  "context": { "telegram_id": 123456789, "chat_id": 123456789 }
}
```

### 2. Optional Pull Fallback (`POST /api/runner/jobs/claim`)

If you prefer Serv00 to poll (or recover missed dispatches), leave `SERV00_DISPATCH_URL` empty or run a cron calling:

```bash
curl -X POST https://<worker>/api/runner/jobs/claim \
  -H "Authorization: Bearer $SERV00_SHARED_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"node_id":"serv00-s14","lease_seconds":600}'
```

### 3. Completion Callback (Step [6]: Serv00 -> CF Worker after R2 S3 Upload)

```bash
curl -X POST https://<worker>/api/callback/render-complete \
  -H "Authorization: Bearer $SERV00_SHARED_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "job_id": "<job_id>",
    "r2_key": "cards/<concept_key>/<job_id>.png",
    "caption": "Learning Card: Cloudflare Workers Edge",
    "mime_type": "image/png",
    "node_id": "serv00-s14",
    "metadata": { "model": "flux", "render_ms": 4200 }
  }'
```

### 4. Failure Callback (`POST /api/callback/render-failed`)

```bash
curl -X POST https://<worker>/api/callback/render-failed \
  -H "Authorization: Bearer $SERV00_SHARED_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "job_id": "<job_id>",
    "error_message": "Image API timeout",
    "retryable": true,
    "node_id": "serv00-s14"
  }'
```

### 5. Serv00 Heartbeat & Custom Data (`POST /api/runner/heartbeat`)

```bash
curl -X POST https://<worker>/api/runner/heartbeat \
  -H "Authorization: Bearer $SERV00_SHARED_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "node_id": "serv00-s14",
    "cpu_load": 0.35,
    "mem_used_mb": 180,
    "mem_total_mb": 512,
    "disk_used_pct": 41.2,
    "uptime_sec": 172800,
    "active_jobs": 1,
    "custom_data": {
      "flux_credits": 92,
      "queue_depth": 0,
      "last_job": "Cloudflare Workers"
    }
  }'
```
