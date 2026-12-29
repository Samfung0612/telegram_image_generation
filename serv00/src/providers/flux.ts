import type { DispatchJobPayload, GeneratedImage, ImageProvider } from "../types.js";

interface FluxJsonResponse {
  data?: Array<{
    b64_json?: string;
    url?: string;
  }>;
  image?: string;
  b64_json?: string;
  error?: { message?: string } | string;
}

function mimeToExtension(mimeType: string): string {
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  if (mimeType.includes("webp")) return "webp";
  return "png";
}

/**
 * Step [4]: FLUX Image Generation API provider.
 * Compatible with OpenAI Images / Together AI / HuggingFace / custom FLUX JSON or binary endpoints.
 */
export class FluxImageProvider implements ImageProvider {
  readonly name = "flux" as const;

  constructor(
    private readonly apiUrl: string,
    private readonly apiKey: string,
    private readonly model: string,
  ) {
    if (!apiUrl) {
      throw new Error("FLUX_API_URL is required when IMAGE_PROVIDER=flux");
    }
  }

  async generate(job: DispatchJobPayload): Promise<GeneratedImage> {
    const started = Date.now();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const response = await fetch(this.apiUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: this.model,
        prompt: job.enhanced_prompt,
        n: 1,
        response_format: "b64_json",
      }),
    });

    if (!response.ok) {
      const errBody = (await response.text()).slice(0, 300);
      throw new Error(`FLUX API HTTP ${response.status}: ${errBody}`);
    }

    const contentType = response.headers.get("content-type") || "";
    if (contentType.startsWith("image/")) {
      const buffer = Buffer.from(await response.arrayBuffer());
      const mimeType = contentType.split(";")[0]?.trim() || "image/png";
      return {
        buffer,
        mimeType,
        extension: mimeToExtension(mimeType),
        caption: `📚 ${job.concept_text}`,
        metadata: {
          provider: "flux",
          model: this.model,
          size_bytes: buffer.length,
          render_ms: Date.now() - started,
        },
      };
    }

    const json = (await response.json()) as FluxJsonResponse;
    const b64 = json.data?.[0]?.b64_json || json.b64_json || json.image;
    if (b64) {
      const cleaned = b64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
      const buffer = Buffer.from(cleaned, "base64");
      return {
        buffer,
        mimeType: "image/png",
        extension: "png",
        caption: `📚 ${job.concept_text}`,
        metadata: {
          provider: "flux",
          model: this.model,
          size_bytes: buffer.length,
          render_ms: Date.now() - started,
        },
      };
    }

    const imageUrl = json.data?.[0]?.url;
    if (imageUrl) {
      const imgResp = await fetch(imageUrl);
      if (!imgResp.ok) {
        throw new Error(`Failed downloading FLUX output image: HTTP ${imgResp.status}`);
      }
      const mimeType =
        (imgResp.headers.get("content-type") || "image/png").split(";")[0]?.trim() ||
        "image/png";
      const buffer = Buffer.from(await imgResp.arrayBuffer());
      return {
        buffer,
        mimeType,
        extension: mimeToExtension(mimeType),
        caption: `📚 ${job.concept_text}`,
        metadata: {
          provider: "flux",
          model: this.model,
          size_bytes: buffer.length,
          render_ms: Date.now() - started,
        },
      };
    }

    throw new Error("FLUX API response did not include b64_json, url, or image bytes");
  }
}
