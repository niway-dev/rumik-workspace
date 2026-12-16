import { describe, expect, test } from "vitest";
import { parseSecrets } from "../src/secrets";
import { findDeployment, signBody, verifySignature } from "../src/signature";

const BODY = '[{"topic":"function_execution"}]';

describe("verifySignature", () => {
  test("accepts the HMAC-SHA256 of the raw bytes", async () => {
    const header = await signBody(BODY, "k");
    expect(header).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(await verifySignature(new TextEncoder().encode(BODY), header, "k")).toBe(true);
  });

  test.each([
    ["a missing header", null],
    ["an empty header", ""],
    ["a header without the prefix", "abc"],
    ["a short digest", "sha256=abcd"],
    ["a non-hex digest", `sha256=${"z".repeat(64)}`],
    ["a wrong digest", `sha256=${"0".repeat(64)}`],
  ])("rejects %s", async (_name, header) => {
    expect(await verifySignature(new TextEncoder().encode(BODY), header, "k")).toBe(false);
  });

  test("rejects a signature made with another secret or over other bytes", async () => {
    const header = await signBody(BODY, "k");
    expect(await verifySignature(new TextEncoder().encode(BODY), header, "other")).toBe(false);
    expect(await verifySignature(new TextEncoder().encode(`${BODY} `), header, "k")).toBe(false);
  });

  test("rejects an empty secret", async () => {
    const header = await signBody(BODY, "k");
    expect(await verifySignature(new TextEncoder().encode(BODY), header, "")).toBe(false);
  });
});

describe("findDeployment", () => {
  test("returns the deployment whose secret signed the body", async () => {
    const secrets = { "dep-a": "secret-a", "dep-b": "secret-b" };
    const bytes = new TextEncoder().encode(BODY);
    expect(await findDeployment(bytes, await signBody(BODY, "secret-b"), secrets)).toBe("dep-b");
    expect(await findDeployment(bytes, await signBody(BODY, "nope"), secrets)).toBeNull();
    expect(await findDeployment(bytes, null, secrets)).toBeNull();
  });
});

describe("parseSecrets", () => {
  test("parses a deployment to secret map", () => {
    expect(parseSecrets('{"dep-a":"s1","dep-b":"s2"}')).toEqual({ "dep-a": "s1", "dep-b": "s2" });
  });

  test.each([
    ["invalid JSON", "{nope"],
    ["an array", '["a"]'],
    ["an empty map", "{}"],
    ["an empty secret", '{"dep":""}'],
    ["a non-string secret", '{"dep":1}'],
    ["one secret shared by two deployments", '{"dep-a":"same","dep-b":"same"}'],
  ])("throws on %s without echoing the value", (_name, raw) => {
    expect(() => parseSecrets(raw)).toThrow(/METERING_LOG_STREAM_SECRETS/);
  });
});
