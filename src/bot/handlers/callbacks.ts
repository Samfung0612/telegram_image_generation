import type { Bot } from "grammy";
import { Repository } from "../../db/repository";
import {
  buildMainKeyboard,
  formatRecentJobsText,
  formatStatusText,
} from "./commands";

export function registerCallbacks(bot: Bot, env: Env, repo: Repository): void {
  bot.callbackQuery("action:status", async (ctx) => {
    const text = await formatStatusText(env, repo);
    await ctx.answerCallbackQuery();
    await ctx.reply(text, { reply_markup: buildMainKeyboard(env) });
  });

  bot.callbackQuery("action:jobs", async (ctx) => {
    const text = await formatRecentJobsText(repo);
    await ctx.answerCallbackQuery();
    await ctx.reply(text, { reply_markup: buildMainKeyboard(env) });
  });
}
