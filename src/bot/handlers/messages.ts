import type { Bot } from "grammy";
import { Repository } from "../../db/repository";
import { executeConceptFlowAndReply } from "./commands";

export function registerMessages(bot: Bot, env: Env, repo: Repository): void {
  bot.on("message:text", async (ctx) => {
    if (!ctx.from || !ctx.chat) return;
    const text = ctx.message.text.trim();
    if (!text || text.startsWith("/")) return;

    await repo.upsertUser({
      telegramId: ctx.from.id,
      username: ctx.from.username,
      firstName: ctx.from.first_name,
    });
    await repo.logMessage({
      telegramId: ctx.from.id,
      chatId: ctx.chat.id,
      messageType: "concept_text",
      content: text,
    });

    await executeConceptFlowAndReply({
      env,
      repo,
      rawConcept: text,
      telegramId: ctx.from.id,
      chatId: ctx.chat.id,
      replyToMessageId: ctx.message.message_id,
      forceRegenerate: false,
      reply: async (replyText, kb) => {
        await ctx.reply(replyText, kb ? { reply_markup: kb } : undefined);
      },
    });
  });
}
