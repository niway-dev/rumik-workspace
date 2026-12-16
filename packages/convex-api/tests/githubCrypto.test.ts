import { describe, expect, it } from "vitest";
import {
  GITHUB_APP_ENV_KEYS,
  base64ToBytes,
  bytesToBase64,
  bytesToBase64Url,
  decryptField,
  encryptField,
  encryptionSecretsFrom,
  hexToBytes,
  importAppPrivateKey,
  normalizePem,
  parsePrivateKeyPem,
  pkcs1ToPkcs8,
  resolveGitHubAppCredentials,
  signAppJwt,
  verifyWebhookSignature,
  type StoredGitHubAppConfig,
} from "../convex/lib/githubCrypto";

// ---- fixtures -----------------------------------------------------------------------------------

const RSA_ALGORITHM = {
  name: "RSASSA-PKCS1-v1_5",
  hash: "SHA-256",
  publicExponent: new Uint8Array([1, 0, 1]),
};

const pemOf = (label: string, der: Uint8Array) =>
  `-----BEGIN ${label}-----\n${bytesToBase64(der).replace(/(.{64})/g, "$1\n")}\n-----END ${label}-----\n`;

/** The PKCS#1 key inside a PKCS#8 `PrivateKeyInfo`: `SEQUENCE { INTEGER 0, SEQUENCE { OID, NULL }, OCTET STRING }`. */
function pkcs1Of(pkcs8: Uint8Array): Uint8Array {
  const readLength = (offset: number): { length: number; next: number } => {
    const first = pkcs8[offset]!;
    if (first < 0x80) return { length: first, next: offset + 1 };
    const count = first & 0x7f;
    let length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + pkcs8[offset + 1 + i]!;
    return { length, next: offset + 1 + count };
  };
  let offset = 1; // the outer SEQUENCE tag
  offset = readLength(offset).next;
  expect(pkcs8.slice(offset, offset + 3)).toEqual(new Uint8Array([0x02, 0x01, 0x00]));
  offset += 3;
  expect(pkcs8[offset]).toBe(0x30);
  const algorithm = readLength(offset + 1);
  offset = algorithm.next + algorithm.length;
  expect(pkcs8[offset]).toBe(0x04);
  const octets = readLength(offset + 1);
  return pkcs8.slice(octets.next, octets.next + octets.length);
}

async function makeKeyPair(modulusLength: 2048 | 4096) {
  const pair = await crypto.subtle.generateKey({ ...RSA_ALGORITHM, modulusLength }, true, [
    "sign",
    "verify",
  ]);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return { pair, pkcs8, pkcs1: pkcs1Of(pkcs8) };
}

const decodeJson = (segment: string) =>
  JSON.parse(
    new TextDecoder().decode(base64ToBytes(segment.replace(/-/g, "+").replace(/_/g, "/"))),
  );

// ---- PKCS#1 -> PKCS#8 and the App JWT -----------------------------------------------------------

describe("PKCS#1 to PKCS#8 and the App JWT", () => {
  for (const bits of [2048, 4096] as const) {
    it(`wraps a ${bits}-bit PKCS#1 key into the PKCS#8 the platform exports, and signs RS256`, async () => {
      const { pair, pkcs8, pkcs1 } = await makeKeyPair(bits);
      // The same DER the platform produced for the same key.
      expect(pkcs1ToPkcs8(pkcs1)).toEqual(pkcs8);

      for (const pem of [pemOf("RSA PRIVATE KEY", pkcs1), pemOf("PRIVATE KEY", pkcs8)]) {
        const key = await importAppPrivateKey(pem);
        const jwt = await signAppJwt({ appId: "12345", privateKey: key, nowMs: 1_700_000_000_000 });
        const [header, payload, signature] = jwt.split(".") as [string, string, string];
        expect(decodeJson(header)).toEqual({ alg: "RS256", typ: "JWT" });
        expect(decodeJson(payload)).toEqual({
          iat: 1_700_000_000 - 60,
          exp: 1_700_000_000 + 540,
          iss: "12345",
        });
        const valid = await crypto.subtle.verify(
          "RSASSA-PKCS1-v1_5",
          pair.publicKey,
          base64ToBytes(signature.replace(/-/g, "+").replace(/_/g, "/")),
          new TextEncoder().encode(`${header}.${payload}`),
        );
        expect(valid).toBe(true);
      }
    }, 60_000);
  }

  it("reads a PEM with literal \\n escapes and surrounding quotes, as an environment holds it", async () => {
    const { pkcs1 } = await makeKeyPair(2048);
    const oneLine = `"${pemOf("RSA PRIVATE KEY", pkcs1).trim().replace(/\n/g, "\\n")}"`;
    expect(normalizePem(oneLine)).toContain("\n");
    await expect(importAppPrivateKey(oneLine)).resolves.toBeDefined();
  });

  it("rejects text that is not a private key PEM", async () => {
    expect(parsePrivateKeyPem("hello")).toBeNull();
    expect(
      parsePrivateKeyPem("-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----"),
    ).toBeNull();
    await expect(importAppPrivateKey("not a pem")).rejects.toThrow(/PEM/);
  });

  it("encodes a long DER length (a 4096-bit key exceeds 255 bytes)", async () => {
    const wrapped = pkcs1ToPkcs8(new Uint8Array(2500));
    // 0x30 then the long form `0x82 <hi> <lo>`.
    expect(wrapped[0]).toBe(0x30);
    expect(wrapped[1]).toBe(0x82);
    expect(wrapped.length).toBe(4 + ((wrapped[2]! << 8) | wrapped[3]!));
  });
});

// ---- the webhook signature ----------------------------------------------------------------------

async function sign(secret: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return `sha256=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

describe("verifyWebhookSignature", () => {
  const body = new TextEncoder().encode('{"action":"opened"}');
  const buffer = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);

  it("accepts the right signature over the raw bytes", async () => {
    expect(await verifyWebhookSignature("s3cret", buffer, await sign("s3cret", body))).toBe(true);
  });

  it("refuses a wrong secret, a changed body and a malformed header", async () => {
    const good = await sign("s3cret", body);
    expect(await verifyWebhookSignature("other", buffer, good)).toBe(false);
    const changed = new TextEncoder().encode('{"action":"closed"}');
    expect(
      await verifyWebhookSignature("s3cret", changed.buffer.slice(0) as ArrayBuffer, good),
    ).toBe(false);
    for (const header of [
      null,
      "",
      "sha1=abcd",
      "sha256=",
      "sha256=zz",
      good.slice(0, -2),
      `${good}00`,
    ]) {
      expect(await verifyWebhookSignature("s3cret", buffer, header), String(header)).toBe(false);
    }
  });

  it("parses hex strictly", () => {
    expect(hexToBytes("00ff")).toEqual(new Uint8Array([0, 255]));
    expect(hexToBytes("abc")).toBeNull();
    expect(hexToBytes("gg")).toBeNull();
  });
});

// ---- the AES-GCM envelope -----------------------------------------------------------------------

describe("AES-256-GCM envelope", () => {
  const both = { dedicated: "dedicated-secret", auth: "auth-secret" };

  it("round-trips, prefers the dedicated key and records the source", async () => {
    const envelope = await encryptField(both, "pem", "-----BEGIN-----");
    expect(envelope).toMatch(/^v1:dedicated:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(await decryptField(both, "pem", envelope)).toBe("-----BEGIN-----");
    const authOnly = await encryptField({ auth: "auth-secret" }, "pem", "x");
    expect(authOnly.startsWith("v1:auth:")).toBe(true);
  });

  it("uses a fresh IV, so the same plaintext never repeats", async () => {
    const a = await encryptField(both, "webhookSecret", "same");
    const b = await encryptField(both, "webhookSecret", "same");
    expect(a).not.toBe(b);
  });

  it("binds the field name: a ciphertext moved to another field does not open", async () => {
    const envelope = await encryptField(both, "pem", "secret");
    await expect(decryptField(both, "clientSecret", envelope)).rejects.toMatchObject({
      code: "CONFIG_DECRYPT_FAILED",
    });
  });

  it("opens an envelope under the recorded key even after the other key was added", async () => {
    const old = await encryptField({ auth: "auth-secret" }, "installToken", "ghs_x");
    // The deployment later set GITHUB_APP_ENCRYPTION_KEY: new writes use it, old ones still open.
    expect(await decryptField(both, "installToken", old)).toBe("ghs_x");
  });

  it("falls back to the other key source when the recorded one is gone", async () => {
    const envelope = await encryptField({ dedicated: "k", auth: "auth-secret" }, "pem", "p");
    // An envelope recorded as `dedicated` whose key now lives in the `auth` slot still opens.
    const rotated = await encryptField({ dedicated: "auth-secret" }, "pem", "p");
    expect(rotated.startsWith("v1:dedicated:")).toBe(true);
    expect(await decryptField({ auth: "auth-secret" }, "pem", rotated)).toBe("p");
    await expect(decryptField({ auth: "wrong" }, "pem", envelope)).rejects.toMatchObject({
      code: "CONFIG_DECRYPT_FAILED",
    });
  });

  it("answers CONFIG_DECRYPT_FAILED for a malformed envelope or a missing key, never a raw error", async () => {
    for (const envelope of [
      "",
      "v2:auth:AAAA:AAAA",
      "v1:auth:AAAA",
      "v1:other:AAAA:AAAA",
      "v1:auth:!!:!!",
    ]) {
      await expect(decryptField(both, "pem", envelope), envelope).rejects.toMatchObject({
        code: "CONFIG_DECRYPT_FAILED",
      });
    }
    const envelope = await encryptField(both, "pem", "p");
    await expect(decryptField({}, "pem", envelope)).rejects.toMatchObject({
      code: "CONFIG_DECRYPT_FAILED",
    });
  });

  it("refuses to encrypt with no key at all", async () => {
    await expect(encryptField({}, "pem", "p")).rejects.toMatchObject({ code: "NO_ENCRYPTION_KEY" });
  });

  it("reads both secrets from the environment, ignoring blanks", () => {
    expect(
      encryptionSecretsFrom({ GITHUB_APP_ENCRYPTION_KEY: " ", BETTER_AUTH_SECRET: "a" }),
    ).toEqual({ dedicated: undefined, auth: "a" });
  });
});

// ---- credentials --------------------------------------------------------------------------------

describe("resolveGitHubAppCredentials", () => {
  const fullEnv = {
    GITHUB_APP_ID: "123",
    GITHUB_APP_SLUG: "rumik-dev",
    GITHUB_APP_PRIVATE_KEY:
      "-----BEGIN RSA PRIVATE KEY-----\\nAAAA\\n-----END RSA PRIVATE KEY-----",
    GITHUB_APP_WEBHOOK_SECRET: "whsec",
    GITHUB_APP_CLIENT_ID: "Iv1.abc",
    GITHUB_APP_CLIENT_SECRET: "csec",
  };
  const never = async (): Promise<StoredGitHubAppConfig | null> => {
    throw new Error("the stored config must not be read");
  };

  it("takes all six variables, normalizing the PEM, without reading the database", async () => {
    const result = await resolveGitHubAppCredentials(fullEnv, never);
    expect(result).toEqual({
      status: "ok",
      credentials: {
        source: "env",
        appId: "123",
        slug: "rumik-dev",
        privateKeyPem: "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----",
        webhookSecret: "whsec",
        clientId: "Iv1.abc",
        clientSecret: "csec",
      },
    });
  });

  it("fails closed on every partial configuration, naming the missing keys and never the stored one", async () => {
    for (const [index, name] of GITHUB_APP_ENV_KEYS.entries()) {
      const partial = { ...fullEnv, [name]: "  " };
      const result = await resolveGitHubAppCredentials(partial, never);
      expect(result, name).toMatchObject({ status: "invalid", code: "PARTIAL_ENV_CONFIG" });
      expect((result as { message: string }).message, String(index)).toContain(name);
    }
    const onlyOne = await resolveGitHubAppCredentials({ GITHUB_APP_ID: "1" }, never);
    expect(onlyOne).toMatchObject({ status: "invalid", code: "PARTIAL_ENV_CONFIG" });
    expect((onlyOne as { message: string }).message).not.toContain("GITHUB_APP_ID,");
    expect(JSON.stringify(onlyOne)).not.toContain("whsec");
  });

  it("is unconfigured with neither the environment nor a stored config", async () => {
    expect(await resolveGitHubAppCredentials({}, async () => null)).toEqual({
      status: "unconfigured",
    });
  });

  it("decrypts the stored config when no variable is set", async () => {
    const env = { BETTER_AUTH_SECRET: "auth-secret" };
    const secrets = encryptionSecretsFrom(env);
    const stored: StoredGitHubAppConfig = {
      appId: "77",
      slug: "stored-app",
      clientId: "Iv1.stored",
      encryptedPem: await encryptField(secrets, "pem", "PEM-TEXT"),
      encryptedWebhookSecret: await encryptField(secrets, "webhookSecret", "hook"),
      encryptedClientSecret: await encryptField(secrets, "clientSecret", "client"),
    };
    expect(await resolveGitHubAppCredentials(env, async () => stored)).toEqual({
      status: "ok",
      credentials: {
        source: "manifest",
        appId: "77",
        slug: "stored-app",
        clientId: "Iv1.stored",
        privateKeyPem: "PEM-TEXT",
        webhookSecret: "hook",
        clientSecret: "client",
      },
    });
  });

  it("reports CONFIG_DECRYPT_FAILED, not a throw, when the stored config cannot be opened", async () => {
    const stored: StoredGitHubAppConfig = {
      appId: "77",
      slug: "s",
      clientId: "c",
      encryptedPem: await encryptField({ auth: "old-secret" }, "pem", "x"),
      encryptedWebhookSecret: "v1:auth:AAAA:AAAA",
      encryptedClientSecret: "v1:auth:AAAA:AAAA",
    };
    const result = await resolveGitHubAppCredentials(
      { BETTER_AUTH_SECRET: "new-secret" },
      async () => stored,
    );
    expect(result).toMatchObject({ status: "invalid", code: "CONFIG_DECRYPT_FAILED" });
  });

  it("base64url never emits padding or the unsafe alphabet", () => {
    expect(bytesToBase64Url(new Uint8Array([251, 255, 254]))).toBe("-__-");
  });
});
