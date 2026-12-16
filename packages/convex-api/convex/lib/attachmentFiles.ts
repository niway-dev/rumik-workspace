// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import { appError } from "./errors";

/** A file is refused above 10 MiB (a retina screenshot or a short GIF fits). */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** At most this many attached images on one root. */
export const MAX_ATTACHMENTS_PER_ROOT = 25;

const HOUR = 3_600_000;
export const PENDING_TTL_MS = 24 * HOUR;
export const ORPHAN_TTL_MS = 30 * 24 * HOUR;
/** The path prefix the signed route is registered under. */
export const FILE_PATH_PREFIX = "/files/v1/";

export type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

/** The bytes a type check needs: WebP has its marker at offset 8 to 11. */
export const SNIFF_BYTES = 12;

const startsWith = (bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + prefix.length && prefix.every((b, i) => bytes[offset + i] === b);

/**
 * The image type named by the first bytes of a file, or `null`. PNG, JPEG, GIF and WebP only: the
 * client's `Content-Type` is never read, and SVG (which can carry script) is not on the list.
 */
export function detectImageType(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  // "GIF87a" or "GIF89a"
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39)) {
    if (bytes[5] === 0x61) return "image/gif";
  }
  // "RIFF" <size> "WEBP"
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  return null;
}

/** The server's clock, in whole hours: the unit `window` and the expiry are built on. */
export const hourOf = (now: number): number => Math.floor(now / HOUR);

/**
 * When a URL signed `now` stops working: the end of the next hour, so between 1 and 2 hours ahead.
 * Only the server's clock decides it; the client's `window` never reaches this function.
 */
export const urlExpiry = (now: number): number => (hourOf(now) + 2) * HOUR;

/** The key-derivation label; a new label invalidates every URL signed with the old one. */
export const SIGNING_INFO = "rumik-attachment-url-v1";

const encoder = new TextEncoder();

/** The signing secret: Better Auth's own, so a deployment needs no new variable. */
export function readSigningSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (secret === undefined || secret.trim() === "") {
    throw appError("INTERNAL", "BETTER_AUTH_SECRET is not set on this deployment");
  }
  return secret;
}

/** HKDF-SHA-256 over the secret with `SIGNING_INFO`, as an HMAC-SHA-256 key. */
async function signingKey(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(SIGNING_INFO) },
    base,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
}

const message = (attachmentId: string, exp: number): Uint8Array<ArrayBuffer> =>
  encoder.encode(`${attachmentId}.${exp}`);

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const padded =
      text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
  } catch {
    return null;
  }
}

/** The signature of `<attachmentId>.<exp>`: HMAC-SHA-256, base64url. */
export async function signAttachment(
  secret: string,
  attachmentId: string,
  exp: number,
): Promise<string> {
  const mac = await crypto.subtle.sign(
    "HMAC",
    await signingKey(secret),
    message(attachmentId, exp),
  );
  return toBase64Url(new Uint8Array(mac));
}

/** Verifies a signature in constant time (`crypto.subtle.verify`), never by comparing strings. */
export async function verifyAttachmentSignature(
  secret: string,
  attachmentId: string,
  exp: number,
  signature: string,
): Promise<boolean> {
  const bytes = fromBase64Url(signature);
  // Only the one canonical spelling of a 32-byte tag: `atob` ignores the unused trailing bits of the
  // last character, so another spelling of the same bytes would otherwise verify.
  if (bytes === null || bytes.length !== 32 || toBase64Url(bytes) !== signature) return false;
  return await crypto.subtle.verify(
    "HMAC",
    await signingKey(secret),
    bytes,
    message(attachmentId, exp),
  );
}

/** The signed path `/files/v1/<id>?exp=<ms>&sig=<signature>`. */
export const signedPath = (attachmentId: string, exp: number, signature: string): string =>
  `${FILE_PATH_PREFIX}${attachmentId}?exp=${exp}&sig=${signature}`;

/** The deployment's HTTP origin (`https://<name>.convex.site`), set by Convex; empty in tests. */
export const siteOrigin = (): string => process.env.CONVEX_SITE_URL?.replace(/\/+$/, "") ?? "";
