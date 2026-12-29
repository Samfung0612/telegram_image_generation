/**
 * Parses comma-separated ALLOWED_USER_IDS into a Set of numeric Telegram User IDs.
 * Fail-closed: returns an empty Set if unset or malformed.
 */
export function parseAllowedUserIds(raw: string | undefined): Set<number> {
  const result = new Set<number>();
  if (!raw) return result;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      result.add(parsed);
    }
  }
  return result;
}

export function isUserAllowed(
  userId: number | undefined,
  allowedRaw: string | undefined,
): boolean {
  if (typeof userId !== "number" || !Number.isSafeInteger(userId)) {
    return false;
  }
  const allowed = parseAllowedUserIds(allowedRaw);
  return allowed.has(userId);
}
