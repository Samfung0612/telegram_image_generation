# `tg-monkey` — Serv00 Compute Node (`serv00/`)

Long-running Node.js worker designed for **Serv00 (FreeBSD)** to execute delayable AI image generation jobs and report node telemetry back to the Cloudflare Worker & Telegram Mini App Panel.

## Responsibilities in Architecture

- **Step [3] Async Dispatch (`202`) + Pull Fallback**:
  - Runs a lightweight HTTP server (`POST /dispatch`) that immediately returns `202 Accepted` and enqueues jobs into a bounded-concurrency worker queue (`MAX_CONCURRENCY=1` by default to keep Serv00 RAM low).
  - Also polls `POST /api/runner/jobs/claim` on an interval (`POLL_INTERVAL_MS`), so even if you set `ENABLE_HTTP_SERVER=false` (no public Serv00 port needed!) or Serv00 restarts mid-dispatch, pending jobs are still picked up automatically.
- **Step [4] Generate Image**: Pluggable provider (`IMAGE_PROVIDER`):
  - `openai-chat`: OpenAI-compatible `POST /v1/chat/completions` image generation (`OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_IMAGE_MODEL`, optional `OPENAI_CHAT_MODALITIES` & `OPENAI_EXTRA_BODY_JSON`) — supports OpenRouter `message.images[]`, multimodal `content[]`, Markdown Base64 data URIs, and Markdown image URLs
  - `nano-banana`: Google Gemini native image generation (`GEMINI_API_KEY`, `GEMINI_IMAGE_MODEL`)
  - `flux`: OpenAI/Together/BFL/custom FLUX API (`FLUX_API_URL`, `FLUX_API_KEY`, `FLUX_MODEL`)
  - `mock`: Pure-JS PNG generator (zero native deps) for free end-to-end testing
- **Step [5] S3 API Upload**: Uploads generated image directly to Cloudflare R2 via `@aws-sdk/client-s3`.
- **Step [6] Callback Webhook + Heartbeat**:
  - Notifies CF Worker `POST /api/callback/render-complete` (or `/render-failed`) with `r2_key` and metadata.
  - Sends periodic heartbeats (`POST /api/runner/heartbeat`) with CPU load, RAM, disk %, uptime, queue stats, and optional `CUSTOM_DATA_FILE` JSON for your Telegram Mini App Panel.

---

## Setup & Local Run

```bash
cd serv00
npm install
cp .env.example .env
# Edit .env with CF_WORKER_URL, SERV00_SHARED_SECRET, R2 S3 credentials, and provider API key

npm run typecheck
npm test
npm run build
npm start
```

---

## Deploying on Serv00 (FreeBSD)

1. **Create Cloudflare R2 S3 API Token**:
   - In Cloudflare Dashboard -> R2 -> *Manage R2 API Tokens* -> create an Object Read & Write token scoped to `tg-monkey-images`.
   - Copy `Account ID`, `Access Key ID`, and `Secret Access Key` into `serv00/.env`.
2. **Choose Push vs Pull-only mode on Serv00**:
   - **Pull-only mode (easiest, zero port config)**: Set `ENABLE_HTTP_SERVER=false`, `POLL_INTERVAL_MS=15000`, and leave `SERV00_DISPATCH_URL` empty in `wrangler.jsonc`.
   - **Push + Pull hybrid mode (instant 202 dispatch)**: Reserve a port in Serv00 (`devil port add tcp <PORT>`), map a domain/proxy to that port, set `PORT=<PORT>` in `serv00/.env`, and set `SERV00_DISPATCH_URL="https://<your-serv00-domain>/dispatch"` in `wrangler.jsonc`.
3. **Upload & build on Serv00**:
   ```bash
   cd ~/domains/tg-monkey/serv00
   npm install
   npm run build
   ```
4. **Keep it running on Serv00**:
   - Run under `pm2` / `screen` / `tmux` or a `@reboot` / `*/5 * * * *` cron watchdog script checking `pgrep -f "tg-monkey/serv00/dist/index.js"`.
5. **Expose extra Serv00 data to your Mini App Panel**:
   - Have any other Serv00 script write JSON to e.g. `~/tg-monkey-metrics.json` and set `CUSTOM_DATA_FILE=/usr/home/<user>/tg-monkey-metrics.json` in `.env` — it will automatically appear inside the **Serv00 Custom Data** card in your Telegram Mini App!
