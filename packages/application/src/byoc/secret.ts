/**
 * Fills `bytes` with cryptographically secure random values (Web Crypto; no Node, no browser APIs).
 * The buffer is an `ArrayBuffer`, not a `SharedArrayBuffer`: the DOM's `getRandomValues` accepts
 * only that, and TypeScript 7 checks it.
 */
export type RandomFill = (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>;

const webCryptoFill: RandomFill = (bytes) => globalThis.crypto.getRandomValues(bytes);

/** base64url without padding (RFC 4648 section 5), no `Buffer`, no `btoa`. */
export function base64url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const chunk = (a << 16) | (b << 8) | c;
    out += alphabet[(chunk >> 18) & 63]!;
    out += alphabet[(chunk >> 12) & 63]!;
    if (i + 1 < bytes.length) out += alphabet[(chunk >> 6) & 63]!;
    if (i + 2 < bytes.length) out += alphabet[chunk & 63]!;
  }
  return out;
}

export const AUTH_SECRET_BYTES = 32;

/** The shape of a generated secret: 32 random bytes as 43 base64url characters. */
export const AUTH_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * A 256-bit `BETTER_AUTH_SECRET`: 32 bytes from the platform CSPRNG, base64url without padding
 * (43 characters). It is generated on the owner's device and goes only to their own deployment.
 * `fill` is injectable for tests; it defaults to `crypto.getRandomValues`.
 */
export function generateAuthSecret(fill: RandomFill = webCryptoFill): string {
  return base64url(fill(new Uint8Array(AUTH_SECRET_BYTES)));
}
