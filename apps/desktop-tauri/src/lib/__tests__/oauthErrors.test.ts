import { describe, expect, it } from "vitest";
import { oauthErrorNotice } from "../oauth-errors";

describe("oauthErrorNotice", () => {
  it("tells a password account owner how to sign in, without suggesting verification", () => {
    const notice = oauthErrorNotice("account_not_linked");
    expect(notice.body).toBe(
      "This email already has a Rumik account with a password, and it isn't linked to Google yet. Sign in with that password, or use Forgot password to set a new one.",
    );
    expect(notice.body).not.toMatch(/verif/i);
  });

  it("says a cancelled Google sign-in changed nothing", () => {
    expect(oauthErrorNotice("access_denied").title).toBe("Google sign-in was cancelled.");
  });

  it("names an unknown code in a plain sentence and never shows anything else", () => {
    expect(oauthErrorNotice("some_new_code")).toEqual({
      title: "Google sign-in didn't finish (some_new_code).",
      body: "Try again.",
    });
  });
});
