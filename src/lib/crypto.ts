const textEncoder = new TextEncoder();

/**
 * Constant-time string comparison using SHA-256 + crypto.subtle.timingSafeEqual.
 * Hashing first avoids leaking secret length via timing.
 */
export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", textEncoder.encode(a)),
    crypto.subtle.digest("SHA-256", textEncoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(hashA, hashB);
}

export function extractBearerToken(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() || null;
}

export interface TelegramWebAppUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export type InitDataValidationResult =
  | {
      valid: true;
      user: TelegramWebAppUser;
      authDate: number;
    }
  | {
      valid: false;
      reason: string;
    };

/**
 * Verifies Telegram Mini App window.Telegram.WebApp.initData using official HMAC-SHA256 spec.
 * Ref: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export async function verifyTelegramInitData(
  initData: string,
  botToken: string,
  options?: { maxAgeSeconds?: number; nowSeconds?: number },
): Promise<InitDataValidationResult> {
  if (!initData || !botToken) {
    return { valid: false, reason: "missing_init_data_or_token" };
  }

  const params = new URLSearchParams(initData);
  const providedHash = params.get("hash");
  if (!providedHash) {
    return { valid: false, reason: "missing_hash" };
  }

  const authDateRaw = params.get("auth_date");
  const authDate = authDateRaw ? Number.parseInt(authDateRaw, 10) : Number.NaN;
  if (!Number.isFinite(authDate)) {
    return { valid: false, reason: "invalid_auth_date" };
  }

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxAgeSeconds = options?.maxAgeSeconds ?? 3600;
  if (nowSeconds - authDate > maxAgeSeconds) {
    return { valid: false, reason: "expired_auth_date" };
  }
  if (authDate - nowSeconds > 60) {
    return { valid: false, reason: "future_auth_date" };
  }

  params.delete("hash");
  const sortedEntries = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
  const dataCheckString = sortedEntries
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const webAppKey = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const secretKeyBytes = await crypto.subtle.sign(
    "HMAC",
    webAppKey,
    textEncoder.encode(botToken),
  );

  const signingKey = await crypto.subtle.importKey(
    "raw",
    secretKeyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signatureBytes = await crypto.subtle.sign(
    "HMAC",
    signingKey,
    textEncoder.encode(dataCheckString),
  );

  const calculatedHash = Array.from(new Uint8Array(signatureBytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const hashMatches = await timingSafeEqualStrings(
    calculatedHash,
    providedHash.toLowerCase(),
  );
  if (!hashMatches) {
    return { valid: false, reason: "invalid_signature" };
  }

  const userRaw = params.get("user");
  if (!userRaw) {
    return { valid: false, reason: "missing_user" };
  }

  try {
    const parsed = JSON.parse(userRaw) as Partial<TelegramWebAppUser>;
    if (typeof parsed.id !== "number" || !Number.isFinite(parsed.id)) {
      return { valid: false, reason: "invalid_user_id" };
    }
    return {
      valid: true,
      user: {
        id: parsed.id,
        first_name: parsed.first_name,
        last_name: parsed.last_name,
        username: parsed.username,
        language_code: parsed.language_code,
      },
      authDate,
    };
  } catch {
    return { valid: false, reason: "invalid_user_json" };
  }
}
