import { describe, expect, it } from "vitest";
import { authErrorMessage, oauthErrorNotice, parseOAuthErrorCode } from "./auth-errors";

describe("authErrorMessage", () => {
  it("maps Better Auth codes to plain sentences", () => {
    expect(authErrorMessage({ code: "INVALID_EMAIL_OR_PASSWORD", message: "x" })).toBe(
      "Wrong email or password.",
    );
    expect(authErrorMessage({ code: "email_not_verified" })).toMatch(/verify your email/i);
    expect(authErrorMessage({ code: "INVALID_TOKEN" })).toMatch(/invalid or has expired/i);
  });

  it("explains an invite-only refusal without naming any account", () => {
    const message = authErrorMessage({
      status: 422,
      code: "SIGNUP_WAITLIST_ONLY",
      message: "Sign-up on this instance is currently invite-only.",
    });
    expect(message).toMatch(/invite-only/i);
    expect(message).toMatch(/invitation/i);
    expect(authErrorMessage({ code: "signup_waitlist_only" })).toBe(message);
  });

  it("explains a rate limit, a server fault and a lost connection", () => {
    expect(authErrorMessage({ status: 429, message: "Too many requests" })).toMatch(
      /too many attempts/i,
    );
    expect(authErrorMessage({ status: 503, statusText: "Service Unavailable" })).toMatch(
      /server had a problem/i,
    );
    expect(authErrorMessage({ status: 0 })).toMatch(/can't reach the server/i);
    expect(authErrorMessage({ message: "Failed to fetch" })).toMatch(/can't reach the server/i);
  });

  it("falls back to the server message, then the status text, then the fallback", () => {
    expect(authErrorMessage({ status: 400, message: "Invalid email" })).toBe("Invalid email");
    expect(authErrorMessage({ status: 400, statusText: "Bad Request" })).toBe("Bad Request");
    expect(authErrorMessage({})).toBe("Something went wrong. Try again.");
    expect(authErrorMessage(null, "Could not reset password")).toBe("Could not reset password");
  });
});

describe("parseOAuthErrorCode", () => {
  it("keeps a plausible code, lowercased, and drops anything else", () => {
    expect(parseOAuthErrorCode("account_not_linked")).toBe("account_not_linked");
    expect(parseOAuthErrorCode("ACCESS_DENIED")).toBe("access_denied");
    expect(parseOAuthErrorCode("<script>alert(1)</script>")).toBeUndefined();
    expect(parseOAuthErrorCode("a".repeat(65))).toBeUndefined();
    expect(parseOAuthErrorCode(undefined)).toBeUndefined();
    expect(parseOAuthErrorCode(["x"])).toBeUndefined();
  });
});

describe("oauthErrorNotice", () => {
  it("tells a Google sign-up without an invitation that sign-up is invite-only", () => {
    const code = parseOAuthErrorCode("SIGNUP_WAITLIST_ONLY");
    expect(code).toBe("signup_waitlist_only");
    const notice = oauthErrorNotice(code!);
    expect(notice.title).toMatch(/invite-only/i);
    expect(notice.body).toMatch(/invitation/i);
  });

  it("tells an unlinked account how to recover without naming the password owner", () => {
    const notice = oauthErrorNotice("account_not_linked");
    expect(notice.title).toMatch(/already has an account/i);
    expect(notice.body).toMatch(/forgot password/i);
  });

  it("covers a cancelled consent, an expired attempt and an unknown code", () => {
    expect(oauthErrorNotice("access_denied").title).toMatch(/cancelled/i);
    expect(oauthErrorNotice("state_mismatch").title).toMatch(/expired/i);
    expect(oauthErrorNotice("something_new").title).toMatch(/failed/i);
  });
});
