import { describe, expect, it } from "vitest";
import { sessionTwoFactor } from "../account-identity";

describe("sessionTwoFactor", () => {
  it.each([null, undefined, {}, { user: null }])("is unknown without a session (%j)", (data) => {
    expect(sessionTwoFactor(data)).toBeNull();
  });

  it.each([
    [{ user: {} }, false],
    [{ user: { twoFactorEnabled: false } }, false],
    [{ user: { twoFactorEnabled: true } }, true],
  ])("reads the session (%j)", (data, expected) => {
    expect(sessionTwoFactor(data)).toBe(expected);
  });
});
