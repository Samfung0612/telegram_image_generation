import { Bot, type BotConfig, type Context } from "grammy";
import { Repository } from "../db/repository";
import { registerCallbacks } from "./handlers/callbacks";
import { registerCommands } from "./handlers/commands";
import { registerMessages } from "./handlers/messages";
import { createAuthMiddleware } from "./middleware/auth";

type BotInfo = NonNullable<BotConfig<Context>["botInfo"]>;

function parseBotInfo(raw: string | undefined): BotInfo | undefined {
  if (!raw?.trim()) return undefined;
  try {
    return JSON.parse(raw) as BotInfo;
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "invalid BOT_INFO JSON, falling back to getMe",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return undefined;
  }
}

/**
 * Per-request Bot factory (zero module-level mutable state).
 */
export function createBot(env: Env): Bot<Context> {
  const botInfo = parseBotInfo(env.BOT_INFO);
  const config: BotConfig<Context> = botInfo ? { botInfo } : {};
  const bot = new Bot<Context>(env.BOT_TOKEN, config);
  const repo = new Repository(env.DB);

  bot.use(createAuthMiddleware(env));

  registerCommands(bot, env, repo);
  registerCallbacks(bot, env, repo);
  registerMessages(bot, env, repo);

  bot.catch((err) => {
    console.error(
      JSON.stringify({
        message: "grammy error",
        update_id: err.ctx.update.update_id,
        error: err.error instanceof Error ? err.error.message : String(err.error),
      }),
    );
  });

  return bot;
}
