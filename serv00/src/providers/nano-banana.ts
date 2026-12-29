import type { DispatchJobPayload, GeneratedImage, ImageProvider } from "../types.js";

interface GeminiInlineData {
  mimeType?: string;
  mime_type?: string;
  data?: string;
}

interface GeminiPart {
  text?: string;
  inlineData?: GeminiInlineData;
  inline_data?: GeminiInlineData;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
    };
  }>;
  error?: {
    message?: string;
  };
}

function mimeToExtension(mimeType: string): string {
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  if (mimeType.includes("webp")) return "webp";
  return "png";
}

/**
 * Step [4]: Nano Banana (Google Gemini Image Generation API) provider.
 */
export class NanoBananaProvider implements ImageProvider {
  readonly name = "nano-banana" as const;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is required when IMAGE_PROVIDER=nano-banana");
    }
  }

  async generate(job: DispatchJobPayload): Promise<GeneratedImage> {
    const started = Date.now();
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: job.enhanced_prompt }],
          },
        ],
        generationConfig: {
          responseModalities: ["IMAGE", "TEXT"],
        },
      }),
    });

    const data = (await response.json()) as GeminiResponse;
    if (!response.ok) {
      throw new Error(
        `Gemini image API HTTP ${response.status}: ${data.error?.message || "unknown error"}`,
      );
    }

    const parts = data.candidates?.[0]?.content?.parts ?? [];
    let imageData: GeminiInlineData | undefined;
    let textCaption = "";

    for (const part of parts) {
      const inline = part.inlineData ?? part.inline_data;
      if (inline?.data && !imageData) {
        imageData = inline;
      }
      if (part.text) {
        textCaption = `${textCaption} ${part.text}`.trim();
      }
    }

    if (!imageData?.data) {
      throw new Error("Gemini API response did not contain inline image data");
    }

    const mimeType = imageData.mimeType || imageData.mime_type || "image/png";
    const buffer = Buffer.from(imageData.data, "base64");

    return {
      buffer,
      mimeType,
      extension: mimeToExtension(mimeType),
      caption: textCaption
        ? `📚 ${job.concept_text}\n${textCaption.slice(0, 700)}`
        : `📚 ${job.concept_text}`,
      metadata: {
        provider: "nano-banana",
        model: this.model,
        size_bytes: buffer.length,
        render_ms: Date.now() - started,
      },
    };
  }
}
