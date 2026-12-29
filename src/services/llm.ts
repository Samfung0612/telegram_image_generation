export interface EnrichedConcept {
  enhancedPrompt: string;
  suggestedCaption: string;
  source: "llm" | "template";
}

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
}

/**
 * CF Worker (Router & LLM) prompt preparation.
 * Uses an OpenAI-compatible LLM endpoint if configured (LLM_API_BASE_URL + LLM_API_KEY),
 * otherwise falls back cleanly to a structured visual learning-card prompt template.
 */
export async function enrichConceptPrompt(
  conceptText: string,
  env: Env,
): Promise<EnrichedConcept> {
  const fallback: EnrichedConcept = {
    enhancedPrompt: [
      `Clean educational visual learning card infographic explaining "${conceptText}".`,
      "Clear visual hierarchy, modern minimalist illustration, legible diagram layout,",
      "high contrast, balanced whitespace, crisp typography, 16:9 presentation card.",
    ].join(" "),
    suggestedCaption: `Learning Card: ${conceptText}`,
    source: "template",
  };

  if (!env.LLM_API_BASE_URL || !env.LLM_API_KEY) {
    return fallback;
  }

  try {
    const baseUrl = env.LLM_API_BASE_URL.replace(/\/+$/, "");
    const model = env.LLM_MODEL || "gpt-4o-mini";

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.LLM_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              'You design concise visual learning-card image prompts. Return JSON with keys "enhanced_prompt" (English image-generation prompt for FLUX/Nano Banana) and "caption" (brief 1-2 line summary for Telegram).',
          },
          {
            role: "user",
            content: `Concept: ${conceptText}`,
          },
        ],
      }),
    });

    if (!response.ok) {
      console.error(
        JSON.stringify({
          message: "llm enrichment non-ok response",
          status: response.status,
        }),
      );
      return fallback;
    }

    const data = (await response.json()) as OpenAIChatCompletionResponse;
    const rawContent = data.choices?.[0]?.message?.content;
    if (!rawContent) return fallback;

    const parsed = JSON.parse(rawContent) as {
      enhanced_prompt?: string;
      caption?: string;
    };
    if (!parsed.enhanced_prompt) return fallback;

    return {
      enhancedPrompt: parsed.enhanced_prompt.trim(),
      suggestedCaption: parsed.caption?.trim() || fallback.suggestedCaption,
      source: "llm",
    };
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "llm enrichment failed, using template fallback",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return fallback;
  }
}
