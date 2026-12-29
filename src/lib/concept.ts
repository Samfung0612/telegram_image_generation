const textEncoder = new TextEncoder();

export function normalizeConceptText(input: string): string {
  return input.trim().replace(/\s+/g, " ");
}

/**
 * Generates a deterministic cache key for D1 lookup (Step [2] Cache Check)
 * and R2 key namespacing.
 */
export async function computeConceptKey(input: string): Promise<string> {
  const normalized = normalizeConceptText(input).toLowerCase();
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(normalized));
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return hex.slice(0, 24);
}
