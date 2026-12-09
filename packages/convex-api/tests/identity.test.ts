import type { UserIdentity } from "convex/server";
import { describe, expect, it } from "vitest";
import { verifiedIdentityFrom } from "../convex/lib/identity";

const verified: UserIdentity = {
  tokenIdentifier: "t|u1",
  subject: "u1",
  issuer: "https://x.convex.site",
  email: "A@X.io",
  emailVerified: true,
  name: "Ann",
};

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

function expectUnauthenticated(identity: UserIdentity | null) {
  expect(thrownBy(() => verifiedIdentityFrom(identity))).toMatchObject({
    data: { code: "UNAUTHENTICATED" },
  });
}

describe("verifiedIdentityFrom", () => {
  it("verifiedIdentityFrom refuses missing and unverified identities", () => {
    expectUnauthenticated(null);
    expectUnauthenticated({ ...verified, emailVerified: false });

    const { emailVerified: _emailVerified, ...withoutEmailVerified } = verified;
    expectUnauthenticated(withoutEmailVerified);

    const { email: _email, ...withoutEmail } = verified;
    expectUnauthenticated(withoutEmail);
  });

  it("verifiedIdentityFrom lowercases the email", () => {
    expect(verifiedIdentityFrom(verified)).toEqual({
      tokenIdentifier: "t|u1",
      email: "a@x.io",
      name: "Ann",
    });
    const { name: _name, ...withoutName } = verified;
    expect(verifiedIdentityFrom(withoutName).name).toBeNull();
  });
});
