// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import { appError } from "./errors";

const MiB = 1024 * 1024;
/** An image is refused above 10 MiB (a retina screenshot or a short GIF fits). */
export const MAX_IMAGE_BYTES = 10 * MiB;
/** A video is refused above 100 MiB on R2. */
export const MAX_VIDEO_BYTES = 100 * MiB;
/** A PDF is refused above 20 MiB. */
export const MAX_PDF_BYTES = 20 * MiB;
/**
 * The cap on video in Convex file storage: decision 8's fallback. The `206` route has not been
 * measured on a deployed backend for a 100 MiB tail seek (the layer 2 spike), so the Convex store
 * caps video at what one in-memory slice can serve. Raise it to `MAX_VIDEO_BYTES` only with the
 * spike's numbers in `docs/features/issues.md`.
 */
export const CONVEX_VIDEO_MAX_BYTES = 20 * MiB;
/** At most this many attached files (of any kind) on one root. */
export const MAX_ATTACHMENTS_PER_ROOT = 25;

const HOUR = 3_600_000;
export const PENDING_TTL_MS = 24 * HOUR;
export const ORPHAN_TTL_MS = 30 * 24 * HOUR;
/** The path prefix the signed route is registered under. */
export const FILE_PATH_PREFIX = "/files/v1/";

export type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";
export type VideoType = "video/mp4" | "video/quicktime" | "video/webm";
export type AttachmentType = ImageType | VideoType | "application/pdf";

/** The fixed accepted set (decision 1): no SVG, no archives, no other `ftyp` file. */
export const ATTACHMENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "application/pdf",
] as const satisfies readonly AttachmentType[];

/** Where a file's bytes live; the limit of a type depends on it (decision 8). */
type Store = "convex" | "r2";

/** The largest file of a type in a store. Checked at `generateUploadUrl` and again at `finalize`. */
export function maxBytesFor(type: AttachmentType, store: Store): number {
  if (type.startsWith("image/")) return MAX_IMAGE_BYTES;
  if (type === "application/pdf") return MAX_PDF_BYTES;
  return store === "convex" ? CONVEX_VIDEO_MAX_BYTES : MAX_VIDEO_BYTES;
}

/**
 * The refusal text for a file over its limit. With no type (the check before the bytes name one)
 * it states the largest limit of the store.
 */
export function tooLargeMessage(type: AttachmentType | undefined, store: Store): string {
  if (type === undefined) return `A file is at most ${maxUploadBytes(store) / MiB} MB`;
  const kind = type.startsWith("image/")
    ? "An image"
    : type === "application/pdf"
      ? "A PDF"
      : "A video";
  return `${kind} is at most ${maxBytesFor(type, store) / MiB} MB`;
}

/** The largest file of any type in a store: the check that runs before a byte names the type. */
export const maxUploadBytes = (store: Store): number =>
  Math.max(...ATTACHMENT_TYPES.map((type) => maxBytesFor(type, store)));

/**
 * The bytes a type check reads. An `ftyp` box and an EBML header are a few dozen bytes; one that
 * declares more than this is refused instead of read further (the parser is bounded).
 */
export const SNIFF_BYTES = 256;

const startsWith = (bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + prefix.length && prefix.every((b, i) => bytes[offset + i] === b);

const asciiAt = (bytes: Uint8Array, offset: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(offset, offset + length));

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

/** `ftyp` brands of MP4 and MOV video. */
const VIDEO_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "iso7",
  "iso8",
  "iso9",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "qt  ",
]);
/** `ftyp` brands of still and animated images (AVIF, HEIF, HEIC): they share the box with video and are refused. */
const IMAGE_BRANDS = new Set([
  "avif",
  "avis",
  "heic",
  "heix",
  "heim",
  "heis",
  "hevc",
  "hevx",
  "mif1",
  "msf1",
  "miaf",
]);

/**
 * `video/mp4` or `video/quicktime` when the file opens with an ISO-BMFF `ftyp` box whose major or
 * compatible brand is an MP4 or MOV one. The box is bounded (16 to `SNIFF_BYTES` bytes, a whole
 * number of brands, inside the bytes read), and an image brand anywhere in it refuses the file,
 * because AVIF and HEIF share the box.
 */
function detectIsoVideo(bytes: Uint8Array): "video/mp4" | "video/quicktime" | null {
  if (!startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) return null; // "ftyp"
  const size = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
  // 16 bytes hold the size, "ftyp", the major brand and the minor version; brands come in fours.
  if (size < 16 || size > SNIFF_BYTES || size > bytes.length || (size - 16) % 4 !== 0) return null;
  const major = asciiAt(bytes, 8, 4);
  const brands = [major];
  for (let at = 16; at < size; at += 4) brands.push(asciiAt(bytes, at, 4));
  if (brands.some((brand) => IMAGE_BRANDS.has(brand))) return null;
  if (!brands.some((brand) => VIDEO_BRANDS.has(brand))) return null;
  return major === "qt  " ? "video/quicktime" : "video/mp4";
}

const trimNul = (text: string): string => {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0) end -= 1;
  return text.slice(0, end);
};

/** An EBML variable-length integer at `at`: its value (marker bit kept off) and its byte length. */
function ebmlVint(
  bytes: Uint8Array,
  at: number,
  keepMarker: boolean,
  maxLength = 4,
): { value: number; length: number } | null {
  const first = bytes[at];
  if (first === undefined || first === 0) return null;
  const length = Math.clz32(first) - 23; // leading zero bits of the byte, plus one
  if (length > maxLength || at + length > bytes.length) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  for (let i = 1; i < length; i += 1) value = value * 256 + bytes[at + i]!;
  return { value, length };
}

/**
 * `video/webm` when the file opens with an EBML header whose DocType is exactly `webm`. Matroska
 * (`matroska`) shares the container and is refused. The header must lie inside the bytes read.
 */
function detectWebm(bytes: Uint8Array): "video/webm" | null {
  if (!startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return null;
  // Some writers store the header size in 8 bytes; any value past the bytes read is refused below.
  const size = ebmlVint(bytes, 4, false, 8);
  if (size === null) return null;
  const start = 4 + size.length;
  const end = start + size.value;
  if (end > Math.min(bytes.length, SNIFF_BYTES)) return null;
  for (let at = start; at < end; ) {
    const id = ebmlVint(bytes, at, true);
    if (id === null) return null;
    const length = ebmlVint(bytes, at + id.length, false, 8);
    if (length === null) return null;
    const payload = at + id.length + length.length;
    if (payload + length.value > end) return null;
    if (id.value === 0x4282)
      // An EBML string may be padded with trailing NUL bytes.
      return trimNul(asciiAt(bytes, payload, length.value)) === "webm" ? "video/webm" : null;
    at = payload + length.value;
  }
  return null;
}

/**
 * The accepted type named by the first `SNIFF_BYTES` bytes of a file, or `null`. The client's
 * `Content-Type` and the file's name are never read. Images by magic number, video by the brand or
 * DocType the container declares (AVIF, HEIF and Matroska are refused), PDF by `%PDF-` at byte 0.
 */
export function detectFileType(bytes: Uint8Array): AttachmentType | null {
  const image = detectImageType(bytes);
  if (image !== null) return image;
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"; // "%PDF-"
  return detectIsoVideo(bytes) ?? detectWebm(bytes);
}

const MAX_FILE_NAME = 200;

/**
 * The name a member's file had, made safe to store and to put in a header: the last path segment,
 * no control characters, at most 200 characters (the extension kept). `undefined` when nothing is
 * left. The name is display text only; the type always comes from the bytes.
 */
export function cleanFileName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  // eslint-disable-next-line no-control-regex
  const withoutControls = name.replace(/[\u0000-\u001f\u007f]/g, "");
  // A lone surrogate (a cut emoji, or one a client sends) would make `encodeURIComponent` throw.
  const wellFormed = withoutControls.replace(
    /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
    "\ufffd",
  );
  const segment = wellFormed.split(/[\\/]/).pop()?.trim() ?? "";
  if (segment === "" || segment === "." || segment === "..") return undefined;
  const points = Array.from(segment); // code points, so a cut never lands inside an emoji
  if (points.length <= MAX_FILE_NAME) return segment;
  const dot = points.lastIndexOf(".");
  const extension = dot > 0 && points.length - dot <= 16 ? points.slice(dot) : [];
  return points
    .slice(0, MAX_FILE_NAME - extension.length)
    .concat(extension)
    .join("");
}

/** RFC 5987 `attr-char` encoding: `encodeURIComponent` leaves `'()*` alone. */
const encodeAttr = (text: string): string =>
  encodeURIComponent(text).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/**
 * `Content-Disposition` for a stored file: `inline` (the type is already safe to show, and a
 * `sandbox` CSP keeps it from running), with the original name as an ASCII fallback and as UTF-8.
 */
export function contentDisposition(fileName: string | undefined): string {
  const name = cleanFileName(fileName);
  if (name === undefined) return "inline";
  const ascii = name.replace(/[^\x20-\x7e]|["\\;%]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeAttr(name)}`;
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
