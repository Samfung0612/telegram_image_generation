import { webhookCallback } from "grammy";
import { Hono } from "hono";
import { createBot } from "../bot";
import { timingSafeEqualStrings } from "../lib/crypto";

export const webhookRoute = new Hono<{ Bindings: Env }>();

webhookRoute.post("/", async (c) => {
  const expectedSecret = c.env.TELEGRAM_SECRET_TOKEN?.trim();
  const providedSecret = c.req.header("X-Telegram-Bot-Api-Secret-Token")?.trim();

  if (!expectedSecret || !providedSecret) {
    return c.json({ ok: false, error: "Unauthorized" }, 401);
  }

  const valid = await timingSafeEqualStrings(providedSecret, expectedSecret);
  if (!valid) {
    console.log(
      JSON.stringify({
        message: "rejected telegram webhook with invalid secret token",
      }),
    );
    return c.json({ ok: false, error: "Unauthorized" }, 401);
  }

  const bot = createBot(c.env);
  const handler = webhookCallback(bot, "cloudflare-mod", {
    secretToken: expectedSecret,
  });

  return handler(c.req.raw);
});
