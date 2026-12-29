interface TelegramPhotoSize {
  file_id: string;
  width: number;
  height: number;
}

interface TelegramSendPhotoResponse {
  ok: boolean;
  description?: string;
  result?: {
    message_id: number;
    photo?: TelegramPhotoSize[];
  };
}

interface TelegramSendMessageResponse {
  ok: boolean;
  description?: string;
}

export interface PushCardResult {
  ok: boolean;
  tgFileId?: string;
  error?: string;
}

export function splitTelegramText(text: string, maxLength = 4000): string[] {
  if (text.length <= maxLength) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLength) {
    let splitAt = remaining.lastIndexOf("\n", maxLength);
    if (splitAt <= 0) {
      splitAt = maxLength;
    }
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).replace(/^\n/, "");
  }
  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

/**
 * Step [8]: TG Gateway (Push Hub).
 * Pushes a Learning Card (from cached Telegram file_id or Cloudflare R2 binding) to Telegram User.
 * Also supports delegating to an external TG Gateway endpoint when TG_GATEWAY_URL is configured.
 */
export async function pushLearningCard(
  env: Env,
  params: {
    chatId: number;
    r2Key: string;
    caption: string;
    tgFileId?: string | null;
    replyToMessageId?: number | null;
    forceFromR2?: boolean;
  },
): Promise<PushCardResult> {
  const safeCaption = params.caption.slice(0, 1024);

  // Optional external TG Gateway Hub mode
  if (env.TG_GATEWAY_URL?.trim()) {
    try {
      const gwResp = await fetch(env.TG_GATEWAY_URL.trim(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(env.TG_GATEWAY_TOKEN
            ? { Authorization: `Bearer ${env.TG_GATEWAY_TOKEN}` }
            : {}),
        },
        body: JSON.stringify({
          chat_id: params.chatId,
          r2_key: params.r2Key,
          caption: safeCaption,
          tg_file_id: params.tgFileId ?? null,
          reply_to_message_id: params.replyToMessageId ?? null,
        }),
      });
      if (!gwResp.ok) {
        return {
          ok: false,
          error: `TG Gateway HTTP ${gwResp.status}`,
        };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const tgApiUrl = `https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`;

  // Fast path: reuse cached Telegram file_id when available
  if (params.tgFileId && !params.forceFromR2) {
    const resp = await fetch(tgApiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: params.chatId,
        photo: params.tgFileId,
        caption: safeCaption,
        ...(params.replyToMessageId
          ? { reply_parameters: { message_id: params.replyToMessageId } }
          : {}),
      }),
    });

    const body = (await resp.json()) as TelegramSendPhotoResponse;
    if (resp.ok && body.ok) {
      const largest = body.result?.photo?.at(-1);
      return { ok: true, tgFileId: largest?.file_id ?? params.tgFileId };
    }
    // Fall through to R2 upload if cached file_id failed/expired
    console.error(
      JSON.stringify({
        message: "cached tg_file_id sendPhoto failed, falling back to R2",
        error: body.description ?? `HTTP ${resp.status}`,
      }),
    );
  }

  // Primary path: read image directly from Cloudflare R2 binding
  const r2Object = await env.IMAGES_BUCKET.get(params.r2Key);
  if (!r2Object) {
    return {
      ok: false,
      error: `R2 object not found for key: ${params.r2Key}`,
    };
  }

  const contentType = r2Object.httpMetadata?.contentType || "image/png";
  const filename = params.r2Key.split("/").pop() || "learning-card.png";
  const arrayBuffer = await r2Object.arrayBuffer();
  const imageBlob = new Blob([arrayBuffer], { type: contentType });

  const formData = new FormData();
  formData.append("chat_id", String(params.chatId));
  formData.append("caption", safeCaption);
  formData.append("photo", imageBlob, filename);
  if (params.replyToMessageId) {
    formData.append(
      "reply_parameters",
      JSON.stringify({ message_id: params.replyToMessageId }),
    );
  }

  const resp = await fetch(tgApiUrl, {
    method: "POST",
    body: formData,
  });

  const body = (await resp.json()) as TelegramSendPhotoResponse;
  if (!resp.ok || !body.ok) {
    return {
      ok: false,
      error: body.description ?? `Telegram sendPhoto HTTP ${resp.status}`,
    };
  }

  const largest = body.result?.photo?.at(-1);
  return {
    ok: true,
    tgFileId: largest?.file_id,
  };
}

export async function pushTextMessage(
  env: Env,
  params: {
    chatId: number;
    text: string;
    replyToMessageId?: number | null;
  },
): Promise<{ ok: boolean; error?: string }> {
  const chunks = splitTelegramText(params.text);
  const url = `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`;

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    if (!chunk) continue;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: params.chatId,
        text: chunk,
        ...(i === 0 && params.replyToMessageId
          ? { reply_parameters: { message_id: params.replyToMessageId } }
          : {}),
      }),
    });
    const body = (await resp.json()) as TelegramSendMessageResponse;
    if (!resp.ok || !body.ok) {
      return {
        ok: false,
        error: body.description ?? `Telegram sendMessage HTTP ${resp.status}`,
      };
    }
  }
  return { ok: true };
}
