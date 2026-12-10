import { describe, expect, it } from "vitest";
import { requireAuthEnv } from "../convex/lib/authEnv";

const set = { BETTER_AUTH_SECRET: "s3cret", SITE_URL: "http://localhost:3004" };

describe("requireAuthEnv", () => {
  it("returns the secret and the site url when both are set", () => {
    expect(requireAuthEnv(set)).toEqual({ secret: "s3cret", siteUrl: "http://localhost:3004" });
  });

  it("throws naming BETTER_AUTH_SECRET when it is unset, empty or blank", () => {
    for (const value of [undefined, "", "   "]) {
      expect(() => requireAuthEnv({ ...set, BETTER_AUTH_SECRET: value })).toThrow(
        /BETTER_AUTH_SECRET/,
      );
    }
  });

  it("throws naming SITE_URL when it is unset, empty or blank", () => {
    for (const value of [undefined, "", "   "]) {
      expect(() => requireAuthEnv({ ...set, SITE_URL: value })).toThrow(/SITE_URL/);
    }
  });

  it("strips trailing slashes from the site url", () => {
    expect(requireAuthEnv({ ...set, SITE_URL: "https://app.example.com//" }).siteUrl).toBe(
      "https://app.example.com",
    );
  });

  it("does not put the secret value in the error message", () => {
    expect(() => requireAuthEnv({ BETTER_AUTH_SECRET: "topsecret", SITE_URL: "" })).toThrow(
      /^(?!.*topsecret)/s,
    );
  });
});
