/**
 * Pure. The `sub` claim of a JWT, which Better Auth sets to the member's id: the same id
 * `authClient.getSession()` returns as `user.id`. Reading it from the token the server already
 * holds gives the first client render the member without a session round trip. The token is not
 * verified here (the server just obtained it from Better Auth); a malformed one yields `null`.
 */
export function userIdFromToken(token: string | null | undefined): string | null {
  if (typeof token !== "string") return null;
  const payload = token.split(".")[1];
  if (payload === undefined || payload === "") return null;
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const subject = (claims as { sub?: unknown }).sub;
    return typeof subject === "string" && subject !== "" ? subject : null;
  } catch {
    return null;
  }
}
