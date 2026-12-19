import { describe, expect, it } from "vitest";
import { OAUTH_ERROR_CODE_PATTERN, oauthErrorNotice, signInErrorMessage } from "../oauth-errors";

describe("invite-only sign-up copy", () => {
  it("lets the server's refusal code through the deep-link code pattern", () => {
    expect(OAUTH_ERROR_CODE_PATTERN.test("SIGNUP_WAITLIST_ONLY")).toBe(true);
  });

  it("explains a Google sign-up without an invitation", () => {
    for (const code of ["signup_waitlist_only", "SIGNUP_WAITLIST_ONLY"]) {
      const notice = oauthErrorNotice(code);
      expect(notice.title).toMatch(/invite-only/i);
      expect(notice.body).toMatch(/invitation/i);
    }
  });

  it("explains an email sign-up refusal without naming any account", () => {
    expect(signInErrorMessage({ code: "SIGNUP_WAITLIST_ONLY", status: 422 })).toMatch(
      /invite-only/i,
    );
  });
});
