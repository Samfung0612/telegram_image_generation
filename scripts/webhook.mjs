import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Helper CLI to manage Telegram Webhook and Menu Button (Mini App).
 * Reads BOT_TOKEN, TELEGRAM_SECRET_TOKEN, and APP_BASE_URL from env or .dev.vars.
 *
 * Usage:
 *   node scripts/webhook.mjs set
 *   node scripts/webhook.mjs info
 *   node scripts/webhook.mjs delete
 */

function loadDevVars() {
  const vars = {};
  try {
    const content = readFileSync(resolve(process.cwd(), ".dev.vars"), "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      if (key) vars[key] = val;
    }
  } catch {
    // .dev.vars is optional if env vars are passed directly
  }
  return vars;
}

const fileVars = loadDevVars();
const env = (key) => process.env[key] || fileVars[key] || "";

const action = process.argv[2] || "info";
const botToken = env("BOT_TOKEN");
const secretToken = env("TELEGRAM_SECRET_TOKEN");
const appBaseUrl = env("APP_BASE_URL").replace(/\/+$/, "");

if (!botToken) {
  console.error("Error: BOT_TOKEN is required (set in env or .dev.vars)");
  process.exit(1);
}

const api = async (method, payload) => {
  const resp = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: payload ? "POST" : "GET",
    headers: payload ? { "Content-Type": "application/json" } : undefined,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = await resp.json();
  if (!resp.ok || !data.ok) {
    throw new Error(`Telegram ${method} failed: ${JSON.stringify(data)}`);
  }
  return data.result;
};

if (action === "set") {
  if (!appBaseUrl || !appBaseUrl.startsWith("https://")) {
    console.error("Error: APP_BASE_URL (https://...) is required to set webhook");
    process.exit(1);
  }
  if (!secretToken) {
    console.error("Error: TELEGRAM_SECRET_TOKEN is required to set webhook");
    process.exit(1);
  }

  const webhookUrl = `${appBaseUrl}/webhook`;
  const panelUrl = `${appBaseUrl}/panel`;

  const setResult = await api("setWebhook", {
    url: webhookUrl,
    secret_token: secretToken,
    allowed_updates: ["message", "callback_query"],
  });
  console.log("setWebhook:", setResult);

  // Set default chat Menu Button to open the Telegram Mini App Panel directly
  const menuResult = await api("setChatMenuButton", {
    menu_button: {
      type: "web_app",
      text: "Panel",
      web_app: { url: panelUrl },
    },
  });
  console.log("setChatMenuButton:", menuResult);

  // Print getMe result so you can optionally copy into BOT_INFO var
  const me = await api("getMe");
  console.log("BOT_INFO (optional for wrangler.jsonc vars):", JSON.stringify(me));
} else if (action === "info") {
  const info = await api("getWebhookInfo");
  console.log(JSON.stringify(info, null, 2));
} else if (action === "delete") {
  const deleted = await api("deleteWebhook", { drop_pending_updates: false });
  console.log("deleteWebhook:", deleted);
} else {
  console.error(`Unknown action: ${action}. Use set | info | delete.`);
  process.exit(1);
}
