import type { UserIdentity } from "convex/server";
import { describe, expect, it } from "vitest";
import { jwtPayloadFromUser, verifiedIdentityFrom } from "../convex/lib/identity";

const verified: UserIdentity = {
  tokenIdentifier: "t|u1",
  subject: "u1",
  issuer: "https://x.convex.site",
  email: "A@X.io",
  emailVerified: true,
  name: "Ann",
};

function identityFromClaims(user: { email: string; emailVerified: boolean; name: string }) {
  return {
    tokenIdentifier: "t|u1",
    issuer: "https://x.convex.site",
    subject: "u1",
    sessionId: "s1",
    ...jwtPayloadFromUser({ user }),
  } as UserIdentity;
}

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

    expectUnauthenticated({ ...verified, email: "   " });
    expectUnauthenticated({ ...verified, email: 42 as unknown as string });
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

  it("accepts an identity built from the claims the auth config emits", () => {
    const identity = identityFromClaims({ email: "A@X.io", emailVerified: true, name: "Ann" });
    expect(verifiedIdentityFrom(identity)).toEqual({
      tokenIdentifier: "t|u1",
      email: "a@x.io",
      name: "Ann",
    });
  });

  it("returns name null when the claims carry no name", () => {
    const identity = identityFromClaims({ email: "A@X.io", emailVerified: true, name: "Ann" });
    const { name: _name, ...withoutName } = identity;
    expect(verifiedIdentityFrom(withoutName).name).toBeNull();
  });

  it("refuses an identity built from an unverified user", () => {
    expectUnauthenticated(
      identityFromClaims({ email: "A@X.io", emailVerified: false, name: "Ann" }),
    );
  });

  it("refuses an identity that only has the snake-case claim", () => {
    const { emailVerified: _emailVerified, ...rest } = verified;
    expectUnauthenticated({ ...rest, email_verified: true });
  });

  it.each([
    ["null", null],
    ["false", false],
    ["a missing claim", undefined],
    ['the string "true"', "true"],
    ["the number 1", 1],
  ])("fails closed when emailVerified is %s", (_label, value) => {
    const { emailVerified: _emailVerified, ...rest } = verified;
    const identity = value === undefined ? rest : { ...rest, emailVerified: value };
    expectUnauthenticated(identity as UserIdentity);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
  ])("fails closed when emailVerified is true but the email is %s", (_label, email) => {
    const { email: _email, ...rest } = verified;
    const identity = email === undefined ? rest : { ...rest, email };
    expectUnauthenticated(identity);
  });
});
