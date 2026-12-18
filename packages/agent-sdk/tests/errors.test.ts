import { describe, expect, it } from "vitest";
import { RumikApiError, SERVER_ERROR_CODES, exitCodeFor, localError } from "../src/errors";

describe("exitCodeFor", () => {
  it("maps every server code to the documented exit code", () => {
    const expected: Record<string, number> = {
      UNAUTHENTICATED: 3,
      MEMBER_REVOKED: 3,
      FORBIDDEN: 3,
      ACCESS_LOST: 3,
      TRIAL_LIMIT_REACHED: 3,
      QUOTA_EXCEEDED: 3,
      VALIDATION: 2,
      CONFLICT: 4,
      LAST_OWNER: 4,
      ALREADY_MEMBER: 4,
      NOT_FOUND: 1,
      RATE_LIMITED: 1,
      INTERNAL: 1,
    };
    expect(Object.keys(expected).sort()).toEqual([...SERVER_ERROR_CODES].sort());
    for (const code of SERVER_ERROR_CODES) {
      expect(exitCodeFor(new RumikApiError({ code, message: "x", status: 400 })), code).toBe(
        expected[code],
      );
    }
    expect(exitCodeFor(new RumikApiError({ code: "NETWORK", message: "x", status: 0 }))).toBe(1);
    expect(exitCodeFor(localError("bad input"))).toBe(2);
    expect(exitCodeFor(new Error("boom"))).toBe(1);
  });
});
