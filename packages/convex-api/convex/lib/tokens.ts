/** A 256-bit random token, URL-safe base64 without padding (43 characters). */
export function newInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** SHA-256 of the token as lowercase hex; the only form of a token the database stores. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const AGENT_KEY_PREFIX = "rmk_";

/** An agent API key: `rmk_` plus a 256-bit random token (47 characters). Shown once, stored hashed. */
export function newAgentKey(): string {
  return `${AGENT_KEY_PREFIX}${newInviteToken()}`;
}

/** The only shape of a valid agent key; anything else is rejected before a database lookup. */
export const AGENT_KEY_PATTERN = /^rmk_[A-Za-z0-9_-]{43}$/;

/** The display prefix stored beside the hash (`rmk_` plus 8 characters). */
export function agentKeyPrefix(key: string): string {
  return key.slice(0, 12);
}
