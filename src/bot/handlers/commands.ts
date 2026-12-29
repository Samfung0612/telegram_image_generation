import { type Bot, InlineKeyboard } from "grammy";
import { Repository } from "../../db/repository";
import { submitConceptRequest } from "../../services/concept-workflow";
import { pushLearningCard } from "../../services/tg-gateway";

function getPanelUrl(env: Env): string | null {
  const base = env.APP_BASE_URL?.trim();
  if (!base || !base.startsWith("https://")) return null;
  return `${base.replace(/\/+$/, "")}/panel`;
}

export function buildMainKeyboard(env: Env): InlineKeyboard {
  const kb = new InlineKeyboard();
  const panelUrl = getPanelUrl(env);
  if (panelUrl) {
    kb.webApp("📊 打開 Serv00 Panel", panelUrl).row();
  }
  kb.text("🖥 Serv00 狀態", "action:status")
    .text("📋 最近任務", "action:jobs");
  return kb;
}

export async function formatStatusText(env: Env, repo: Repository): Promise<string> {
  const [nodes, stats] = await Promise.all([
    repo.listRunnerNodes(),
    repo.getStatsSummary(),
  ]);

  const timeoutSec = Number.parseInt(env.SERV00_NODE_TIMEOUT_SEC || "300", 10) || 300;
  const nowMs = Date.now();

  const nodeLines =
    nodes.length === 0
      ? ["• 暫未收到任何 Serv00 節點心跳"]
      : nodes.map((n) => {
          const ageSec = Math.max(
            0,
            Math.floor((nowMs - Date.parse(n.last_heartbeat_at)) / 1000),
          );
          const badge = ageSec <= timeoutSec ? "🟢 Online" : "🔴 Offline";
          const load = n.cpu_load !== null ? `Load ${n.cpu_load.toFixed(2)}` : "Load N/A";
          const mem =
            n.mem_used_mb !== null && n.mem_total_mb !== null
              ? `RAM ${Math.round(n.mem_used_mb)}/${Math.round(n.mem_total_mb)}MB`
              : "RAM N/A";
          return `• ${n.node_id}: ${badge} (${ageSec}s 前) | ${load} | ${mem} | Active: ${n.active_jobs}`;
        });

  return [
    "🖥 Serv00 節點狀態",
    ...nodeLines,
    "",
    "📦 學習卡 Cache 與任務統計",
    `• 已快取學習卡：${stats.totalCards}（命中 ${stats.totalCacheHits} 次）`,
    `• 佇列中 (Pending)：${stats.jobs.pending}`,
    `• 已派發 / 執行中：${stats.jobs.dispatched + stats.jobs.running}`,
    `• 已完成：${stats.jobs.completed} | 失敗：${stats.jobs.failed}`,
  ].join("\n");
}

export async function formatRecentJobsText(repo: Repository): Promise<string> {
  const jobs = await repo.listJobs({ limit: 5 });
  if (jobs.length === 0) {
    return "📋 暫時未有任何渲染任務。直接輸入概念文字或用 /card <概念> 開始！";
  }

  const iconMap: Record<string, string> = {
    pending: "⏳",
    dispatched: "🚀",
    running: "⚙️",
    completed: "✅",
    failed: "❌",
    cancelled: "🚫",
  };

  const lines = jobs.map((j) => {
    const icon = iconMap[j.status] ?? "•";
    const shortId = j.id.slice(0, 8);
    return `${icon} [${shortId}] ${j.concept_text} — ${j.status}`;
  });

  return ["📋 最近 5 個學習卡任務", ...lines].join("\n");
}

export async function executeConceptFlowAndReply(params: {
  env: Env;
  repo: Repository;
  rawConcept: string;
  telegramId: number;
  chatId: number;
  replyToMessageId?: number | null;
  forceRegenerate?: boolean;
  reply: (text: string, keyboard?: InlineKeyboard) => Promise<void>;
}): Promise<void> {
  const outcome = await submitConceptRequest(params.env, params.repo, {
    rawConcept: params.rawConcept,
    telegramId: params.telegramId,
    chatId: params.chatId,
    replyToMessageId: params.replyToMessageId,
    forceRegenerate: params.forceRegenerate,
  });

  if (outcome.kind === "cache_hit") {
    const caption =
      outcome.card.caption ||
      `📚 ${outcome.card.concept_text}\n(Cache Hit #${outcome.card.hit_count + 1})`;
    const pushed = await pushLearningCard(params.env, {
      chatId: params.chatId,
      r2Key: outcome.card.r2_key,
      caption,
      tgFileId: outcome.card.tg_file_id,
      replyToMessageId: params.replyToMessageId,
    });
    if (pushed.ok) {
      if (pushed.tgFileId && pushed.tgFileId !== outcome.card.tg_file_id) {
        await params.repo.updateCardTelegramFileId(
          outcome.card.concept_key,
          pushed.tgFileId,
        );
      }
      return;
    }
    await params.reply(
      `⚠️ 命中快取但推送圖片失敗：${pushed.error ?? "unknown error"}\n可以用 /regen ${outcome.card.concept_text} 重新生成。`,
    );
    return;
  }

  if (outcome.kind === "already_in_flight") {
    await params.reply(
      `⏳ 「${outcome.job.concept_text}」已經喺排程中（Job \`${outcome.job.id.slice(0, 8)}\`，狀態：${outcome.job.status}），Serv00 完成後會自動推送畀你。`,
    );
    return;
  }

  const dispatchNote = outcome.dispatch.dispatched
    ? "已即時派發到 Serv00（202 Accepted）"
    : outcome.dispatch.mode === "queued_for_pull"
      ? "已寫入 D1 佇列，等 Serv00 節點領取處理"
      : `已寫入 D1 佇列（即時派發暫時失敗，將由 Serv00 Pull 接手）`;

  await params.reply(
    [
      `🎨 已建立學習卡任務 #${outcome.job.id.slice(0, 8)}`,
      `• 概念：${outcome.job.concept_text}`,
      `• 狀態：${dispatchNote}`,
      "完成後會自動由 R2 推送學習卡返嚟呢度。",
    ].join("\n"),
    buildMainKeyboard(params.env),
  );
}

export function registerCommands(bot: Bot, env: Env, repo: Repository): void {
  bot.command("start", async (ctx) => {
    if (!ctx.from || !ctx.chat) return;
    await repo.upsertUser({
      telegramId: ctx.from.id,
      username: ctx.from.username,
      firstName: ctx.from.first_name,
    });
    await repo.logMessage({
      telegramId: ctx.from.id,
      chatId: ctx.chat.id,
      messageType: "command",
      content: "/start",
    });

    await ctx.reply(
      [
        `你好 ${ctx.from.first_name || "老友"} 👋 歡迎使用 tg-monkey！`,
        "",
        "直接輸入任何概念文字（或用 `/card <概念>`），我會先查 Cloudflare D1 快取；無快取就會非同步派發畀 Serv00 生成學習卡並上傳 R2，完成即刻推返畀你。",
        "",
        "常用指令：",
        "• `/card <概念>` — 生成或查快取學習卡",
        "• `/regen <概念>` — 略過快取強制重新生成",
        "• `/panel` — 打開 Telegram Mini App 管理面板",
        "• `/status` — 睇 Serv00 節點同任務統計",
        "• `/jobs` — 睇最近 5 個任務",
      ].join("\n"),
      { reply_markup: buildMainKeyboard(env) },
    );
  });

  bot.command("help", async (ctx) => {
    await ctx.reply(
      [
        "📖 指令一覽",
        "• 直接傳送文字 — 當作 Concept Input 查快取／派發任務",
        "• `/card <概念>` — 生成學習卡（命中 D1 快取即刻秒回）",
        "• `/regen <概念>` — 強制重新派發 Serv00 生成",
        "• `/panel` — 開啟 Serv00 + Jobs Mini App Panel",
        "• `/status` — 查詢 Serv00 心跳同 D1 統計",
        "• `/jobs` — 列出最近 5 個任務狀態",
      ].join("\n"),
      { reply_markup: buildMainKeyboard(env) },
    );
  });

  bot.command("panel", async (ctx) => {
    const panelUrl = getPanelUrl(env);
    if (!panelUrl) {
      await ctx.reply(
        "⚠️ 尚未喺 wrangler.jsonc 設定有效嘅 HTTPS `APP_BASE_URL`，設定並重新部署後即可開啟 Mini App Panel。",
      );
      return;
    }
    const kb = new InlineKeyboard().webApp("📊 打開 Serv00 Mini App Panel", panelUrl);
    await ctx.reply("按下面掣直接喺 Telegram 入面打開管理面板：", {
      reply_markup: kb,
    });
  });

  bot.command("status", async (ctx) => {
    const text = await formatStatusText(env, repo);
    await ctx.reply(text, { reply_markup: buildMainKeyboard(env) });
  });

  bot.command("jobs", async (ctx) => {
    const text = await formatRecentJobsText(repo);
    await ctx.reply(text, { reply_markup: buildMainKeyboard(env) });
  });

  bot.command("card", async (ctx) => {
    if (!ctx.from || !ctx.chat) return;
    const concept = ctx.match.trim();
    if (!concept) {
      await ctx.reply("用法：`/card <想生成學習卡嘅概念>`，例如 `/card Cloudflare Workers`");
      return;
    }
    await repo.upsertUser({
      telegramId: ctx.from.id,
      username: ctx.from.username,
      firstName: ctx.from.first_name,
    });
    await repo.logMessage({
      telegramId: ctx.from.id,
      chatId: ctx.chat.id,
      messageType: "card_command",
      content: concept,
    });

    await executeConceptFlowAndReply({
      env,
      repo,
      rawConcept: concept,
      telegramId: ctx.from.id,
      chatId: ctx.chat.id,
      replyToMessageId: ctx.msg?.message_id,
      forceRegenerate: false,
      reply: async (text, kb) => {
        await ctx.reply(text, kb ? { reply_markup: kb } : undefined);
      },
    });
  });

  bot.command("regen", async (ctx) => {
    if (!ctx.from || !ctx.chat) return;
    const concept = ctx.match.trim();
    if (!concept) {
      await ctx.reply("用法：`/regen <概念>`（會略過 D1 快取強制重新生成）");
      return;
    }
    await repo.upsertUser({
      telegramId: ctx.from.id,
      username: ctx.from.username,
      firstName: ctx.from.first_name,
    });
    await repo.logMessage({
      telegramId: ctx.from.id,
      chatId: ctx.chat.id,
      messageType: "regen_command",
      content: concept,
    });

    await executeConceptFlowAndReply({
      env,
      repo,
      rawConcept: concept,
      telegramId: ctx.from.id,
      chatId: ctx.chat.id,
      replyToMessageId: ctx.msg?.message_id,
      forceRegenerate: true,
      reply: async (text, kb) => {
        await ctx.reply(text, kb ? { reply_markup: kb } : undefined);
      },
    });
  });
}
