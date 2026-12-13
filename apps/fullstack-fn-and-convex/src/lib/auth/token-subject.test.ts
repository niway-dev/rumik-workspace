import { describe, expect, it } from "vitest";
import { userIdFromToken } from "./token-subject";

const encode = (value: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const token = (claims: unknown) => `${encode({ alg: "RS256" })}.${encode(claims)}.signature`;

describe("userIdFromToken", () => {
  it("reads the subject of a token", () => {
    expect(userIdFromToken(token({ sub: "user_123", email: "a@b.c" }))).toBe("user_123");
  });

  it("reads a subject with characters that base64url encodes differently", () => {
    expect(userIdFromToken(token({ sub: "usér~??>>id" }))).toBe("usér~??>>id");
  });

  it.each([
    ["no token", null],
    ["undefined", undefined],
    ["an empty string", ""],
    ["a string without a payload", "abc"],
    ["a payload that is not base64", "a.%%%.c"],
    ["a payload that is not JSON", `a.${btoa("nope")}.c`],
    ["a token without a subject", token({ email: "a@b.c" })],
    ["a subject that is not a string", token({ sub: 5 })],
    ["an empty subject", token({ sub: "" })],
  ])("returns null for %s", (_label, value) => {
    expect(userIdFromToken(value)).toBeNull();
  });
});
