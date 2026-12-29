import type { DispatchJobPayload, GeneratedImage, ImageProvider } from "../types.js";

interface ChatImageItem {
  type?: string;
  url?: string;
  b64_json?: string;
  image_url?: string | { url?: string };
  source?: { media_type?: string; data?: string };
}

interface ChatContentPart {
  type?: string;
  text?: string;
  url?: string;
  b64_json?: string;
  image_url?: string | { url?: string };
  source?: { media_type?: string; data?: string };
}

interface ChatCompletionMessage {
  content?: string | ChatContentPart[] | null;
  images?: ChatImageItem[];
  b64_json?: string;
}

interface ChatCompletionResponse {
  id?: string;
  model?: string;
  choices?: Array<{
    message?: ChatCompletionMessage;
  }>;
  error?: { message?: string } | string;
}

function mimeToExtension(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg";
  if (lower.includes("webp")) return "webp";
  if (lower.includes("gif")) return "gif";
  return "png";
}

function decodeDataUri(
  dataUri: string,
): { buffer: Buffer; mimeType: string } | null {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    dataUri.trim(),
  );
  if (!match?.[1] || !match[2]) return null;
  const mimeType = match[1].toLowerCase();
  const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  return buffer.length > 0 ? { buffer, mimeType } : null;
}

async function resolveImageUrlOrDataUri(
  urlOrDataUri: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const trimmed = urlOrDataUri.trim();
  if (trimmed.startsWith("data:image/")) {
    const decoded = decodeDataUri(trimmed);
    if (!decoded) {
      throw new Error("Invalid base64 image data URI in chat completion response");
    }
    return decoded;
  }

  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const resp = await fetch(trimmed);
    if (!resp.ok) {
      throw new Error(`Failed downloading generated image URL: HTTP ${resp.status}`);
    }
    const contentType =
      (resp.headers.get("content-type") || "image/png").split(";")[0]?.trim() ||
      "image/png";
    const buffer = Buffer.from(await resp.arrayBuffer());
    if (buffer.length === 0) {
      throw new Error("Downloaded image from chat completion URL was empty");
    }
    return { buffer, mimeType: contentType };
  }

  throw new Error("Unsupported image reference in chat completion response");
}

function extractUrlFromItem(item: ChatImageItem | ChatContentPart): string | null {
  if (typeof item.image_url === "string" && item.image_url.trim()) {
    return item.image_url.trim();
  }
  if (
    item.image_url &&
    typeof item.image_url === "object" &&
    typeof item.image_url.url === "string" &&
    item.image_url.url.trim()
  ) {
    return item.image_url.url.trim();
  }
  if (typeof item.url === "string" && item.url.trim()) {
    return item.url.trim();
  }
  return null;
}

function extractInlineBase64FromItem(
  item: ChatImageItem | ChatContentPart,
): { buffer: Buffer; mimeType: string } | null {
  if (typeof item.b64_json === "string" && item.b64_json.trim()) {
    const raw = item.b64_json.trim();
    if (raw.startsWith("data:image/")) {
      return decodeDataUri(raw);
    }
    return { buffer: Buffer.from(raw, "base64"), mimeType: "image/png" };
  }
  if (item.source?.data) {
    return {
      buffer: Buffer.from(item.source.data, "base64"),
      mimeType: item.source.media_type || "image/png",
    };
  }
  return null;
}

export function resolveChatCompletionsEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (clean.endsWith("/chat/completions")) {
    return clean;
  }
  return `${clean}/chat/completions`;
}

/**
 * Step [4]: OpenAI-Compatible Chat Completions image generation provider.
 * Works with OpenRouter, One-API / New-API, LiteLLM, Gemini OpenAI-compat proxies, etc.
 * Supports:
 *   1. choices[0].message.images[]
 *   2. choices[0].message.content[] multimodal image parts
 *   3. Markdown data URI or raw data:image/...;base64,... inside string content
 *   4. Markdown image URL ![alt](https://...) inside string content
 */
export class OpenAIChatImageProvider implements ImageProvider {
  readonly name = "openai-chat" as const;
  private readonly endpoint: string;
  private readonly extraBody: Record<string, unknown>;

  constructor(
    private readonly params: {
      baseUrl: string;
      apiKey: string;
      model: string;
      modalities: string[];
      extraBodyJson?: string;
    },
  ) {
    if (!params.baseUrl) {
      throw new Error("OPENAI_BASE_URL is required when IMAGE_PROVIDER=openai-chat");
    }
    if (!params.model) {
      throw new Error("OPENAI_IMAGE_MODEL is required when IMAGE_PROVIDER=openai-chat");
    }
    this.endpoint = resolveChatCompletionsEndpoint(params.baseUrl);
    if (params.extraBodyJson?.trim()) {
      const parsed = JSON.parse(params.extraBodyJson) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("OPENAI_EXTRA_BODY_JSON must be a valid JSON object");
      }
      this.extraBody = parsed as Record<string, unknown>;
    } else {
      this.extraBody = {};
    }
  }

  async generate(job: DispatchJobPayload): Promise<GeneratedImage> {
    const started = Date.now();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.params.apiKey) {
      headers.Authorization = `Bearer ${this.params.apiKey}`;
    }

    const requestBody: Record<string, unknown> = {
      model: this.params.model,
      messages: [
        {
          role: "user",
          content: job.enhanced_prompt,
        },
      ],
      ...(this.params.modalities.length > 0
        ? { modalities: this.params.modalities }
        : {}),
      ...this.extraBody,
    };

    const response = await fetch(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
    });

    const data = (await response.json()) as ChatCompletionResponse;
    if (!response.ok) {
      const errMsg =
        typeof data.error === "string"
          ? data.error
          : data.error?.message || `HTTP ${response.status}`;
      throw new Error(`OpenAI Chat Completions image API failed: ${errMsg}`);
    }

    const message = data.choices?.[0]?.message;
    if (!message) {
      throw new Error("Chat completion response contained no choices[0].message");
    }

    let resolvedImage: { buffer: Buffer; mimeType: string } | null = null;
    const textParts: string[] = [];

    // 1. OpenRouter / modern gateways: message.images[]
    if (Array.isArray(message.images)) {
      for (const img of message.images) {
        const inline = extractInlineBase64FromItem(img);
        if (inline) {
          resolvedImage = inline;
          break;
        }
        const url = extractUrlFromItem(img);
        if (url) {
          resolvedImage = await resolveImageUrlOrDataUri(url);
          break;
        }
      }
    }

    // 2. Multimodal content array: message.content[]
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
          textParts.push(part.text.trim());
          continue;
        }
        if (!resolvedImage) {
          const inline = extractInlineBase64FromItem(part);
          if (inline) {
            resolvedImage = inline;
            continue;
          }
          const url = extractUrlFromItem(part);
          if (url) {
            resolvedImage = await resolveImageUrlOrDataUri(url);
          }
        }
      }
    }

    // 3 & 4. String message.content (Markdown data URI, raw data URI, or Markdown URL)
    if (typeof message.content === "string" && message.content.trim()) {
      const rawContent = message.content;

      if (!resolvedImage) {
        const mdDataUriMatch =
          /!\[[^\]]*\]\((data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+)\)/i.exec(
            rawContent,
          );
        const rawDataUriMatch =
          /(data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+)/i.exec(rawContent);
        const mdUrlMatch = /!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/i.exec(rawContent);

        if (mdDataUriMatch?.[1]) {
          resolvedImage = await resolveImageUrlOrDataUri(mdDataUriMatch[1]);
        } else if (rawDataUriMatch?.[1]) {
          resolvedImage = await resolveImageUrlOrDataUri(rawDataUriMatch[1]);
        } else if (mdUrlMatch?.[1]) {
          resolvedImage = await resolveImageUrlOrDataUri(mdUrlMatch[1]);
        }
      }

      const cleanedCaption = rawContent
        .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
        .replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/gi, "")
        .trim();
      if (cleanedCaption) {
        textParts.push(cleanedCaption);
      }
    }

    // Fallback: top-level message.b64_json
    if (!resolvedImage && typeof message.b64_json === "string" && message.b64_json.trim()) {
      resolvedImage = {
        buffer: Buffer.from(message.b64_json.trim(), "base64"),
        mimeType: "image/png",
      };
    }

    if (!resolvedImage) {
      throw new Error(
        "Chat completion response did not include any recognizable image payload (images[], image_url, data URI, or markdown URL)",
      );
    }

    const extraText = textParts.join("\n").trim();
    const caption = extraText
      ? `📚 ${job.concept_text}\n${extraText.slice(0, 700)}`
      : `📚 ${job.concept_text}`;

    return {
      buffer: resolvedImage.buffer,
      mimeType: resolvedImage.mimeType,
      extension: mimeToExtension(resolvedImage.mimeType),
      caption,
      metadata: {
        provider: "openai-chat",
        model: data.model || this.params.model,
        response_id: data.id ?? null,
        size_bytes: resolvedImage.buffer.length,
        render_ms: Date.now() - started,
      },
    };
  }
}
