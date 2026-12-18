/**
 * Everything GitHub needs from cryptography, in pure Web Crypto (`crypto.subtle`): no `"use node"`,
 * no `@types/node`, so it runs in the default Convex runtime and in `convex-test` / `edge-runtime`.
 * Every function takes its inputs (the environment included) as arguments; nothing here reads
 * `process.env` or the database.
 *
 * - `pkcs1ToPkcs8`, `importAppPrivateKey`, `signAppJwt`: a GitHub App private key is PKCS#1
 *   (`BEGIN RSA PRIVATE KEY`) and `crypto.subtle.importKey("pkcs8", ...)` wants PKCS#8, so the key
 *   is wrapped once at load (RFC 5208 `PrivateKeyInfo`) and then signs RS256 App JWTs.
 * - `encryptField` / `decryptField`: AES-256-GCM envelopes `v1:<keySource>:<iv_b64>:<ct_b64>` for
 *   the stored App config and the cached installation tokens.
 * - `verifyWebhookSignature`: `X-Hub-Signature-256` through `crypto.subtle.verify` (constant time).
 * - `resolveGitHubAppCredentials`: the environment first, else the encrypted stored config.
 */

// ---- bytes and base64 ---------------------------------------------------------------------------

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const textBytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

/** Lower-case or upper-case hex to bytes; `null` for an odd length or a non-hex character. */
export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

// ---- PKCS#1 -> PKCS#8 ---------------------------------------------------------------------------

/** DER length: short form below 128, else `0x80 | byteCount` followed by the big-endian length. */
function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return [0x80 | bytes.length, ...bytes];
}

function derTlv(tag: number, content: Uint8Array | number[]): Uint8Array {
  const body = content instanceof Uint8Array ? content : Uint8Array.from(content);
  const header = [tag, ...derLength(body.length)];
  const out = new Uint8Array(header.length + body.length);
  out.set(header, 0);
  out.set(body, header.length);
  return out;
}

const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

/** `AlgorithmIdentifier { OID rsaEncryption (1.2.840.113549.1.1.1), NULL }`. */
const RSA_ALGORITHM_IDENTIFIER = derTlv(
  0x30,
  concat(
    derTlv(0x06, [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01]),
    Uint8Array.from([0x05, 0x00]),
  ),
);

/** RFC 5208: `SEQUENCE { INTEGER 0, AlgorithmIdentifier, OCTET STRING <the PKCS#1 key> }`. */
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array<ArrayBuffer> {
  return concat(
    derTlv(0x30, concat(derTlv(0x02, [0x00]), RSA_ALGORITHM_IDENTIFIER, derTlv(0x04, pkcs1))),
  );
}

export type PemKey = { format: "pkcs1" | "pkcs8"; der: Uint8Array<ArrayBuffer> };

/** Reads a `BEGIN RSA PRIVATE KEY` (PKCS#1) or `BEGIN PRIVATE KEY` (PKCS#8) block; `null` for anything else. */
export function parsePrivateKeyPem(pem: string): PemKey | null {
  const match = /-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----([\s\S]+?)-----END \1-----/.exec(pem);
  if (match === null) return null;
  const body = match[2]!.replace(/\s+/g, "");
  try {
    return {
      format: match[1] === "RSA PRIVATE KEY" ? "pkcs1" : "pkcs8",
      der: base64ToBytes(body),
    };
  } catch {
    return null;
  }
}

/** An environment variable holds a PEM with literal `\n` escapes on one line; real newlines pass through. */
export function normalizePem(value: string): string {
  return value.trim().replace(/^"|"$/g, "").replace(/\\n/g, "\n");
}

/** The RS256 signing key of a GitHub App, from either PEM format. Throws `Error` when the PEM is not one. */
export async function importAppPrivateKey(pem: string): Promise<CryptoKey> {
  const parsed = parsePrivateKeyPem(normalizePem(pem));
  if (parsed === null) throw new Error("The GitHub App private key is not a PEM RSA private key.");
  const pkcs8 = parsed.format === "pkcs1" ? pkcs1ToPkcs8(parsed.der) : parsed.der;
  return await crypto.subtle.importKey(
    "pkcs8",
    pkcs8,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

// ---- App JWT ------------------------------------------------------------------------------------

/**
 * The App JWT GitHub asks for (`iat` a minute back for clock drift, `exp` under the 10 minute cap,
 * `iss` the App id). `nowMs` is injected so a test fixes the clock.
 */
export async function signAppJwt(input: {
  appId: string;
  privateKey: CryptoKey;
  nowMs: number;
}): Promise<string> {
  const now = Math.floor(input.nowMs / 1000);
  const header = bytesToBase64Url(textBytes(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = bytesToBase64Url(
    textBytes(JSON.stringify({ iat: now - 60, exp: now + 540, iss: input.appId })),
  );
  const signed = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    input.privateKey,
    textBytes(signed),
  );
  return `${signed}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

// ---- webhook signature --------------------------------------------------------------------------

/**
 * `X-Hub-Signature-256` (`sha256=<64 hex>`) against the raw body bytes. `crypto.subtle.verify`
 * compares in constant time; a missing, malformed or wrong-length header is simply `false`.
 */
export async function verifyWebhookSignature(
  secret: string,
  body: ArrayBuffer,
  header: string | null,
): Promise<boolean> {
  if (header === null || !header.startsWith("sha256=")) return false;
  const signature = hexToBytes(header.slice("sha256=".length));
  if (signature === null || signature.length !== 32) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    textBytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return await crypto.subtle.verify("HMAC", key, signature, body);
}

// ---- AES-256-GCM envelope -----------------------------------------------------------------------

export type KeySource = "dedicated" | "auth";
export type CryptoField = "pem" | "webhookSecret" | "clientSecret" | "installToken";

/** The key material of each source: `GITHUB_APP_ENCRYPTION_KEY` (dedicated) and `BETTER_AUTH_SECRET` (auth). */
export type EncryptionSecrets = { dedicated?: string | undefined; auth?: string | undefined };

export const ENCRYPTION_SALT = "rumik:github-app:salt:v1";
export const ENCRYPTION_INFO = "rumik:github-app-config:v1";

export class GitHubCryptoError extends Error {
  constructor(
    readonly code: "CONFIG_DECRYPT_FAILED" | "NO_ENCRYPTION_KEY",
    message: string,
  ) {
    super(message);
    this.name = "GitHubCryptoError";
  }
}

/** The secrets as the environment holds them; an empty value is no value. */
export function encryptionSecretsFrom(env: Record<string, string | undefined>): EncryptionSecrets {
  const read = (name: string) => env[name]?.trim() || undefined;
  return { dedicated: read("GITHUB_APP_ENCRYPTION_KEY"), auth: read("BETTER_AUTH_SECRET") };
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", textBytes(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: textBytes(ENCRYPTION_SALT),
      info: textBytes(ENCRYPTION_INFO),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Encrypts under the dedicated key when set, else under `BETTER_AUTH_SECRET`; the field name is the AAD. */
export async function encryptField(
  secrets: EncryptionSecrets,
  field: CryptoField,
  plaintext: string,
): Promise<string> {
  const source: KeySource | null =
    secrets.dedicated !== undefined ? "dedicated" : secrets.auth !== undefined ? "auth" : null;
  if (source === null) {
    throw new GitHubCryptoError(
      "NO_ENCRYPTION_KEY",
      "Set GITHUB_APP_ENCRYPTION_KEY (or BETTER_AUTH_SECRET) to store GitHub credentials.",
    );
  }
  const key = await deriveKey(secrets[source]!);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: textBytes(field) },
    key,
    textBytes(plaintext),
  );
  return `v1:${source}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(ciphertext))}`;
}

/**
 * Decrypts an envelope with the key source it records, then with the other source when that fails
 * (a deployment that added `GITHUB_APP_ENCRYPTION_KEY` later still opens its old config). Any
 * failure is a `GitHubCryptoError("CONFIG_DECRYPT_FAILED")`, never a raw `DOMException`.
 */
export async function decryptField(
  secrets: EncryptionSecrets,
  field: CryptoField,
  envelope: string,
): Promise<string> {
  const failure = (message: string) => new GitHubCryptoError("CONFIG_DECRYPT_FAILED", message);
  const parts = envelope.split(":");
  const [version, recorded, iv64, ct64] = parts;
  if (
    parts.length !== 4 ||
    version !== "v1" ||
    (recorded !== "dedicated" && recorded !== "auth") ||
    iv64 === undefined ||
    ct64 === undefined
  ) {
    throw failure("The stored GitHub credential is not a v1 envelope.");
  }
  let iv: Uint8Array<ArrayBuffer>;
  let ciphertext: Uint8Array<ArrayBuffer>;
  try {
    iv = base64ToBytes(iv64);
    ciphertext = base64ToBytes(ct64);
  } catch {
    throw failure("The stored GitHub credential is not valid base64.");
  }
  const other: KeySource = recorded === "dedicated" ? "auth" : "dedicated";
  for (const source of [recorded, other] as const) {
    const secret = secrets[source];
    if (secret === undefined) continue;
    try {
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: textBytes(field) },
        await deriveKey(secret),
        ciphertext,
      );
      return new TextDecoder().decode(plaintext);
    } catch {
      // Try the other key source; the loop ends in the failure below.
    }
  }
  throw failure("The stored GitHub credential cannot be decrypted with the deployment's keys.");
}

// ---- credentials --------------------------------------------------------------------------------

export type GitHubAppCredentials = {
  source: "env" | "manifest";
  appId: string;
  slug: string;
  privateKeyPem: string;
  webhookSecret: string;
  clientId: string;
  clientSecret: string;
};

export type CredentialsResult =
  | { status: "ok"; credentials: GitHubAppCredentials }
  | { status: "unconfigured" }
  | { status: "invalid"; code: "PARTIAL_ENV_CONFIG" | "CONFIG_DECRYPT_FAILED"; message: string };

/** The six variables of an env-var App, in the order a partial-config message names them. */
export const GITHUB_APP_ENV_KEYS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_SLUG",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
] as const;

/** The encrypted `githubAppConfig` row the Manifest Flow stores (Layer 9b.2). */
export type StoredGitHubAppConfig = {
  appId: string;
  slug: string;
  clientId: string;
  encryptedPem: string;
  encryptedWebhookSecret: string;
  encryptedClientSecret: string;
};

/**
 * The App's credentials. All six `GITHUB_APP_*` variables set: the environment wins
 * (`source: "env"`). One to five set: invalid, naming the missing variables, and the stored config
 * is NOT consulted (a half-edited environment must not silently fall back to another App). None
 * set: the stored config decrypted (`source: "manifest"`), or `unconfigured`.
 */
export async function resolveGitHubAppCredentials(
  env: Record<string, string | undefined>,
  loadStored: () => Promise<StoredGitHubAppConfig | null>,
): Promise<CredentialsResult> {
  const values = GITHUB_APP_ENV_KEYS.map((name) => [name, env[name]?.trim() ?? ""] as const);
  const present = values.filter(([, value]) => value !== "");
  if (present.length === GITHUB_APP_ENV_KEYS.length) {
    const read = (name: (typeof GITHUB_APP_ENV_KEYS)[number]) =>
      values.find(([n]) => n === name)![1];
    return {
      status: "ok",
      credentials: {
        source: "env",
        appId: read("GITHUB_APP_ID"),
        slug: read("GITHUB_APP_SLUG"),
        privateKeyPem: normalizePem(read("GITHUB_APP_PRIVATE_KEY")),
        webhookSecret: read("GITHUB_APP_WEBHOOK_SECRET"),
        clientId: read("GITHUB_APP_CLIENT_ID"),
        clientSecret: read("GITHUB_APP_CLIENT_SECRET"),
      },
    };
  }
  if (present.length > 0) {
    const missing = values.filter(([, value]) => value === "").map(([name]) => name);
    return {
      status: "invalid",
      code: "PARTIAL_ENV_CONFIG",
      message: `GitHub App environment is incomplete; missing ${missing.join(", ")}. Set all six or none.`,
    };
  }
  const stored = await loadStored();
  if (stored === null) return { status: "unconfigured" };
  const secrets = encryptionSecretsFrom(env);
  try {
    return {
      status: "ok",
      credentials: {
        source: "manifest",
        appId: stored.appId,
        slug: stored.slug,
        clientId: stored.clientId,
        privateKeyPem: await decryptField(secrets, "pem", stored.encryptedPem),
        webhookSecret: await decryptField(secrets, "webhookSecret", stored.encryptedWebhookSecret),
        clientSecret: await decryptField(secrets, "clientSecret", stored.encryptedClientSecret),
      },
    };
  } catch (error) {
    if (error instanceof GitHubCryptoError) {
      return { status: "invalid", code: "CONFIG_DECRYPT_FAILED", message: error.message };
    }
    throw error;
  }
}
