import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { isGoogleOAuthEnabled, requireAuthEnv } from "../convex/lib/authEnv";
import { newTest } from "./helpers";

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

  it("includes google oauth credentials when both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set", () => {
    expect(
      requireAuthEnv({
        ...set,
        GOOGLE_CLIENT_ID: " 123.apps.googleusercontent.com ",
        GOOGLE_CLIENT_SECRET: " gsecret ",
      }),
    ).toEqual({
      secret: "s3cret",
      siteUrl: "http://localhost:3004",
      google: {
        clientId: "123.apps.googleusercontent.com",
        clientSecret: "gsecret",
      },
    });
  });

  it("throws naming the missing Google OAuth variable when only one is set, without leaking values", () => {
    expect(() =>
      requireAuthEnv({ ...set, GOOGLE_CLIENT_ID: "cid-only", GOOGLE_CLIENT_SECRET: "   " }),
    ).toThrow(/GOOGLE_CLIENT_SECRET/);
    expect(() =>
      requireAuthEnv({ ...set, GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "top-google-secret" }),
    ).toThrow(/^(?!.*top-google-secret).*GOOGLE_CLIENT_ID/s);
  });
});

describe("isGoogleOAuthEnabled", () => {
  it("is true only when both variables are set and not blank", () => {
    expect(isGoogleOAuthEnabled({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" })).toBe(
      true,
    );
    expect(isGoogleOAuthEnabled({})).toBe(false);
    expect(isGoogleOAuthEnabled({ GOOGLE_CLIENT_ID: "id" })).toBe(false);
    expect(isGoogleOAuthEnabled({ GOOGLE_CLIENT_SECRET: "secret" })).toBe(false);
    expect(isGoogleOAuthEnabled({ GOOGLE_CLIENT_ID: " ", GOOGLE_CLIENT_SECRET: "secret" })).toBe(
      false,
    );
  });
});

describe("auth:getAuthProviders", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("tells a signed-out caller whether Google is enabled, as booleans only", async () => {
    const t = newTest();
    expect(await t.query(api.auth.getAuthProviders, {})).toEqual({
      google: false,
      inviteOnly: false,
    });
    vi.stubEnv("GOOGLE_CLIENT_ID", "id.apps.googleusercontent.com");
    expect(await t.query(api.auth.getAuthProviders, {})).toEqual({
      google: false,
      inviteOnly: false,
    });
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "super-secret");
    const result = await t.query(api.auth.getAuthProviders, {});
    expect(result).toEqual({ google: true, inviteOnly: false });
    expect(JSON.stringify(result)).not.toContain("super-secret");
  });

  it("reports inviteOnly only for the exact string true, and never an allowlist entry", async () => {
    const t = newTest();
    await t.mutation(internal.signupAllowlist.approveEmails, {
      emails: ["secret.person@example.com"],
    });
    for (const value of ["", "false", "TRUE", "1", " true"]) {
      vi.stubEnv("SIGNUP_INVITE_ONLY", value);
      expect(await t.query(api.auth.getAuthProviders, {})).toEqual({
        google: false,
        inviteOnly: false,
      });
    }
    vi.stubEnv("SIGNUP_INVITE_ONLY", "true");
    const result = await t.query(api.auth.getAuthProviders, {});
    expect(result).toEqual({ google: false, inviteOnly: true });
    expect(JSON.stringify(result)).not.toContain("secret.person");
  });
});
