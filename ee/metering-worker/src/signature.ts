import { SIGNATURE_HEADER } from "./constants";

export { SIGNATURE_HEADER };

const SIGNATURE_RE = /^sha256=([0-9a-fA-F]{64})$/;
const encoder = new TextEncoder();

const toHex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const importKey = (secret: string, usage: "sign" | "verify") =>
  crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    usage,
  ]);

/** True when the header has the `sha256=<64 hex>` shape; says nothing about whether it is valid. */
export const hasSignatureShape = (header: string | null | undefined): header is string =>
  typeof header === "string" && SIGNATURE_RE.test(header.trim());

/** `sha256=<lowercase hex>` of HMAC-SHA256(secret, body). Used by tests and local tooling. */
export async function signBody(body: string | Uint8Array, secret: string): Promise<string> {
  const data = typeof body === "string" ? encoder.encode(body) : body;
  const key = await importKey(secret, "sign");
  return `sha256=${toHex(await crypto.subtle.sign("HMAC", key, data as BufferSource))}`;
}

/**
 * Constant-time check of `sha256=<hex>` against HMAC-SHA256(secret, rawBody). The comparison is
 * `crypto.subtle.verify`, never `===` on digests, so timing does not reveal how much matched.
 */
export async function verifySignature(
  body: Uint8Array,
  header: string | null | undefined,
  secret: string,
): Promise<boolean> {
  if (typeof header !== "string" || secret.length === 0) return false;
  const match = SIGNATURE_RE.exec(header.trim());
  if (match === null) return false;
  const key = await importKey(secret, "verify");
  return crypto.subtle.verify(
    "HMAC",
    key,
    fromHex(match[1] as string) as BufferSource,
    body as BufferSource,
  );
}

/**
 * Returns the deployment whose secret signed `body`, or `null`. Every secret is checked (no early
 * exit), so the time taken does not reveal which deployment matched (the number of secrets is not hidden).
 */
export async function findDeployment(
  body: Uint8Array,
  header: string | null | undefined,
  secrets: Readonly<Record<string, string>>,
): Promise<string | null> {
  let found: string | null = null;
  for (const [deployment, secret] of Object.entries(secrets)) {
    if ((await verifySignature(body, header, secret)) && found === null) found = deployment;
  }
  return found;
}
