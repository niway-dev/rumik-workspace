import { describe, expect, it } from "vitest";
import { LOGICAL_ID_PATTERN, newLogicalId } from "../ids";
import { ScopeKeyError, isScopeKey, parseScopeKey, scopeKey, scopeKeySchema } from "../scope-key";

const TEAM_ID = "01900000-0000-7000-8000-000000000002";
const MEMBER_ID = "01900000-0000-7000-8000-000000000003";
// Contains hex letters, so its uppercase form differs from the original.
const HEX_ID = "0190abcd-ef01-7abc-9def-0123456789ab";
const UUID_V4 = "550e8400-e29b-41d4-a716-446655440000";

describe("logical ids", () => {
  it("newLogicalId is a monotonic UUIDv7", () => {
    const ids = Array.from({ length: 1000 }, () => newLogicalId());

    for (const id of ids) {
      expect(id).toMatch(LOGICAL_ID_PATTERN);
    }
    expect(new Set(ids).size).toBe(1000);
    expect(ids).toEqual([...ids].sort());
  });
});

describe("scope keys", () => {
  it("scopeKey builders round-trip through parseScopeKey", () => {
    expect(scopeKey.ws()).toBe("ws");
    expect(scopeKey.team(TEAM_ID)).toBe(`team:${TEAM_ID}`);
    expect(scopeKey.user(MEMBER_ID)).toBe(`user:${MEMBER_ID}`);

    expect(parseScopeKey(scopeKey.ws())).toEqual({ kind: "ws" });
    expect(parseScopeKey(scopeKey.team(TEAM_ID))).toEqual({ kind: "team", teamId: TEAM_ID });
    expect(parseScopeKey(scopeKey.user(MEMBER_ID))).toEqual({
      kind: "user",
      memberId: MEMBER_ID,
    });

    expect(parseScopeKey(scopeKey.team(HEX_ID))).toEqual({ kind: "team", teamId: HEX_ID });

    const generated = newLogicalId();
    expect(parseScopeKey(scopeKey.team(generated))).toEqual({ kind: "team", teamId: generated });

    for (const valid of [scopeKey.ws(), scopeKey.team(TEAM_ID), scopeKey.user(MEMBER_ID)]) {
      expect(isScopeKey(valid)).toBe(true);
      expect(scopeKeySchema.safeParse(valid).success).toBe(true);
    }
  });

  it("scopeKey builders reject ids that are not logical ids", () => {
    expect(() => scopeKey.team("abc")).toThrow(ScopeKeyError);
    expect(() => scopeKey.team("")).toThrow(ScopeKeyError);
    expect(() => scopeKey.team(UUID_V4)).toThrow(ScopeKeyError);
    expect(() => scopeKey.user("abc")).toThrow(ScopeKeyError);
    expect(() => scopeKey.user(HEX_ID.toUpperCase())).toThrow(ScopeKeyError);
  });

  it("parseScopeKey rejects malformed keys", () => {
    const malformed = [
      "",
      "team:",
      "user:",
      "team:abc",
      "user:abc",
      `org:${TEAM_ID}`,
      `team:${HEX_ID.toUpperCase()}`,
      `user:${HEX_ID.toUpperCase()}`,
      "WS",
      "ws ",
      " ws",
      ` team:${TEAM_ID}`,
      `team:${TEAM_ID} `,
      `team: ${TEAM_ID}`,
      `team:${UUID_V4}`,
      `user:${UUID_V4}`,
      `team:${TEAM_ID}:extra`,
      `team${TEAM_ID}`,
      TEAM_ID,
    ];

    for (const value of malformed) {
      expect(() => parseScopeKey(value), JSON.stringify(value)).toThrow(ScopeKeyError);
      expect(isScopeKey(value), JSON.stringify(value)).toBe(false);
      expect(scopeKeySchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
  });

  it("ScopeKeyError carries the message and the unchanged input", () => {
    const value = ` team:${HEX_ID.toUpperCase()} `;
    let caught: unknown;
    try {
      parseScopeKey(value);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ScopeKeyError);
    expect(caught).toBeInstanceOf(Error);
    const error = caught as ScopeKeyError;
    expect(error.message).toBe(`Invalid scope key: ${value}`);
    expect(error.value).toBe(value);
    expect(error.name).toBe("ScopeKeyError");

    try {
      scopeKey.team("abc");
    } catch (builderError) {
      expect((builderError as ScopeKeyError).message).toBe("Invalid scope key: team:abc");
      expect((builderError as ScopeKeyError).value).toBe("team:abc");
    }
  });
});
