import { describe, expect, test } from "vitest";
import { authorize, parseApiTokens } from "../src/auth";

const OPERATOR = "op_".padEnd(40, "o");
const READER = "rd_".padEnd(40, "r");
const tokens = parseApiTokens({ operator: OPERATOR, usageRead: READER });
const request = (authorization?: string) =>
  new Request("https://m.test/v1/x", authorization ? { headers: { authorization } } : {});

describe("parseApiTokens", () => {
  test("accepts two distinct tokens of at least 32 characters", () => {
    expect(tokens).toEqual({ operator: OPERATOR, usageRead: READER });
  });

  test.each([
    ["a short operator token", { operator: "short", usageRead: READER }],
    ["a short read token", { operator: OPERATOR, usageRead: "short" }],
    ["the same token twice", { operator: OPERATOR, usageRead: OPERATOR }],
    ["an empty token", { operator: "", usageRead: READER }],
  ])("rejects %s without echoing a token", (_label, raw) => {
    let message = "";
    try {
      parseApiTokens(raw);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/METERING_(OPERATOR|USAGE_READ)_TOKEN/);
    expect(message).not.toContain(OPERATOR);
    expect(message).not.toContain(READER);
  });
});

describe("authorize", () => {
  test("maps each bearer token to its scope", async () => {
    expect(await authorize(request(`Bearer ${OPERATOR}`), tokens)).toBe("operator");
    expect(await authorize(request(`Bearer ${READER}`), tokens)).toBe("usage_read");
  });

  test.each([
    ["no header", undefined],
    ["a wrong token", "Bearer nope"],
    ["a near miss", `Bearer ${OPERATOR}x`],
    ["a prefix of the token", `Bearer ${OPERATOR.slice(0, 39)}`],
    ["the wrong scheme", `Basic ${OPERATOR}`],
    ["no scheme", OPERATOR],
    ["an empty bearer", "Bearer "],
  ])("rejects %s", async (_label, header) => {
    expect(await authorize(request(header), tokens)).toBeNull();
  });
});
