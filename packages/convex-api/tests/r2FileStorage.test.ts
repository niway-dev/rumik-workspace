import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configuredStore, fileStorageFor } from "../convex/lib/fileStorage";
import { CloudflareR2FileStorage, r2KeyOf } from "../convex/lib/r2FileStorage";

const config = {
  accountId: "acct",
  accessKeyId: "AKID",
  secretAccessKey: "secret",
  bucket: "rumik-files",
};
const ID = "0190aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee";
const SHA = "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=";
const file = { id: ID, store: "r2" as const, key: r2KeyOf(ID) };
const at = (iso: string) => Date.parse(iso);
const q = (url: string, name: string) => new URL(url).searchParams.get(name);

describe("CloudflareR2FileStorage signing", () => {
  const r2 = new CloudflareR2FileStorage(config);

  it("signs the upload ticket for length, type, SHA-256 and no overwrite, for 5 minutes", async () => {
    vi.useFakeTimers({ now: at("2026-12-17T10:20:30Z") });
    const ticket = await r2.createUpload(
      { storage: {} as never },
      { attachmentId: ID, contentType: "image/png", size: 64, sha256: SHA },
    );
    vi.useRealTimers();
    if (ticket.store !== "r2") throw new Error("expected an r2 ticket");
    expect(new URL(ticket.url).pathname).toBe(`/rumik-files/files/${ID}`);
    expect(q(ticket.url, "X-Amz-Expires")).toBe("300");
    expect(q(ticket.url, "X-Amz-Date")).toBe("20261217T102030Z");
    expect(q(ticket.url, "X-Amz-SignedHeaders")).toBe(
      "content-length;content-type;host;if-none-match;x-amz-checksum-sha256",
    );
    expect(ticket.headers).toEqual({
      "content-type": "image/png",
      "if-none-match": "*",
      "x-amz-checksum-sha256": SHA,
    });
    expect(ticket.expiresAt).toBe(at("2026-12-17T10:25:30Z"));
  });

  it("a different declared size or digest gives a different signature", async () => {
    const sign = async (size: number, sha256: string) => {
      const t = await r2.createUpload(
        { storage: {} as never },
        { attachmentId: ID, contentType: "image/png", size, sha256 },
      );
      return t.store === "r2" ? q(t.url, "X-Amz-Signature") : null;
    };
    vi.useFakeTimers({ now: at("2026-12-17T10:20:30Z") });
    const base = await sign(64, SHA);
    expect(await sign(65, SHA)).not.toBe(base);
    expect(await sign(64, "9".repeat(43) + "=")).not.toBe(base);
    vi.useRealTimers();
  });

  it("AC4: the GET URL is the same all hour, changes at the boundary, and ends with the next hour", async () => {
    const a = await r2.readUrl(file, at("2026-12-17T10:00:05Z"));
    const b = await r2.readUrl(file, at("2026-12-17T10:59:55Z"));
    const c = await r2.readUrl(file, at("2026-12-17T11:00:05Z"));
    expect(a).toBe(b);
    expect(c).not.toBe(a);
    // Signed at the top of the hour, valid 7200 s: until the end of the next hour.
    expect(q(a, "X-Amz-Date")).toBe("20261217T100000Z");
    expect(q(a, "X-Amz-Expires")).toBe("7200");
    expect(q(c, "X-Amz-Date")).toBe("20261217T110000Z");
    expect(new URL(a).pathname).toBe(`/rumik-files/files/${ID}`);
  });
});

describe("the original file name on an R2 read", () => {
  const r2 = new CloudflareR2FileStorage(config);
  const now = at("2026-12-17T10:20:30Z");

  it("signs a Content-Disposition into the GET URL, the same one all hour", async () => {
    const named = { ...file, fileName: "Q3 plan.pdf" };
    const a = await r2.readUrl(named, at("2026-12-17T10:00:05Z"));
    const b = await r2.readUrl(named, at("2026-12-17T10:59:55Z"));
    expect(a).toBe(b);
    expect(q(a, "response-content-disposition")).toBe(
      `inline; filename="Q3 plan.pdf"; filename*=UTF-8''Q3%20plan.pdf`,
    );
    expect(q(a, "X-Amz-SignedHeaders")).toBe("host");
    // A space is `%20`, as the signer canonicalizes it, never a `+`.
    expect(new URL(a).search).not.toContain("+");
    // The name is part of what is signed: another name is another URL.
    expect(await r2.readUrl({ ...file, fileName: "other.pdf" }, now)).not.toBe(
      await r2.readUrl(named, now),
    );
  });

  it("leaves the URL as it was for a row with no name", async () => {
    expect(q(await r2.readUrl(file, now), "response-content-disposition")).toBeNull();
  });
});

describe("the store setting", () => {
  beforeEach(() => vi.unstubAllEnvs());
  afterEach(() => vi.unstubAllEnvs());

  it("defaults to convex and reads r2", () => {
    expect(configuredStore()).toBe("convex");
    vi.stubEnv("ATTACHMENT_STORE", "r2");
    expect(configuredStore()).toBe("r2");
  });

  it("AC20: r2 without its variables is a configuration error naming them", () => {
    expect(() => fileStorageFor("r2")).toThrow();
    vi.stubEnv("R2_ACCOUNT_ID", "acct");
    expect(() => fileStorageFor("r2")).toThrow(
      /R2_ACCESS_KEY_ID.*R2_SECRET_ACCESS_KEY.*R2_BUCKET/s,
    );
  });

  it("rejects an unknown store", () => {
    vi.stubEnv("ATTACHMENT_STORE", "s3");
    expect(() => configuredStore()).toThrow();
  });
});
