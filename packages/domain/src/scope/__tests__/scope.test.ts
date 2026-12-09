import { describe, expect, expectTypeOf, it } from "vitest";
import {
  LOGICAL_ID_PATTERN,
  OPERATION_KINDS,
  OPERATION_SOURCES,
  ScopeKeyError,
  actorSchema,
  isScopeKey,
  newLogicalId,
  operationEnvelopeSchema,
  parseScopeKey,
  scopeKey,
  scopeKeySchema,
} from "../index";
import type { OperationEnvelope, ScopeKey } from "../index";

const TEAM_ID = "01900000-0000-7000-8000-000000000002";
const MEMBER_ID = "01900000-0000-7000-8000-000000000003";
// Contains hex letters, so its uppercase form differs from the original.
const HEX_ID = "0190abcd-ef01-7abc-9def-0123456789ab";
const UUID_V4 = "550e8400-e29b-41d4-a716-446655440000";

// Returns what `fn` throws, or undefined when it does not throw, so the caller's expects always run.
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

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
    const caught = thrownBy(() => parseScopeKey(value));

    expect(caught).toBeInstanceOf(ScopeKeyError);
    expect(caught).toBeInstanceOf(Error);
    const error = caught as ScopeKeyError;
    expect(error.message).toBe(`Invalid scope key: ${value}`);
    expect(error.value).toBe(value);
    expect(error.name).toBe("ScopeKeyError");

    const builderError = thrownBy(() => scopeKey.team("abc"));
    expect(builderError).toBeInstanceOf(ScopeKeyError);
    expect((builderError as ScopeKeyError).message).toBe("Invalid scope key: team:abc");
    expect((builderError as ScopeKeyError).value).toBe("team:abc");
  });
});

const validCreate = {
  operationId: "op-1",
  kind: "create",
  rootKind: "issue",
  rootId: "01900000-0000-7000-8000-000000000001",
  entityKind: "issue",
  entityId: "01900000-0000-7000-8000-000000000001",
  scopeKey: "team:01900000-0000-7000-8000-000000000002",
  patch: { title: "A" },
  actor: { kind: "member", id: "01900000-0000-7000-8000-000000000003" },
  source: "app",
};
const exit = { ...validCreate, kind: "exit", fromScopeKey: "ws" };

function issuePaths(input: unknown): string[][] {
  const result = operationEnvelopeSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map((issue) => issue.path.map(String));
}

describe("operation envelope", () => {
  it("operationEnvelopeSchema enforces exit and ids", () => {
    expect(operationEnvelopeSchema.safeParse(validCreate).success).toBe(true);
    expect(operationEnvelopeSchema.safeParse(exit).success).toBe(true);

    const { fromScopeKey: _omitted, ...exitWithoutFrom } = exit;
    expect(issuePaths(exitWithoutFrom)).toEqual([["fromScopeKey"]]);

    // fromScopeKey on a non-exit kind is allowed.
    expect(operationEnvelopeSchema.safeParse({ ...validCreate, fromScopeKey: "ws" }).success).toBe(
      true,
    );

    expect(issuePaths({ ...validCreate, operationId: "" })).toEqual([["operationId"]]);
    expect(issuePaths({ ...validCreate, operationId: "a".repeat(201) })).toEqual([["operationId"]]);
    expect(
      operationEnvelopeSchema.safeParse({ ...validCreate, operationId: "a".repeat(200) }).success,
    ).toBe(true);
    expect(
      operationEnvelopeSchema.safeParse({ ...validCreate, operationId: `${newLogicalId()}:3` })
        .success,
    ).toBe(true);

    // A bad scope key surfaces on its own path.
    expect(issuePaths({ ...validCreate, scopeKey: "org:x" })).toEqual([["scopeKey"]]);
    expect(issuePaths({ ...validCreate, kind: "delete" })).toEqual([["kind"]]);

    // Ids must be UUIDv7: a UUIDv4 or a free-form string fails on its own path.
    expect(issuePaths({ ...validCreate, rootId: UUID_V4 })).toEqual([["rootId"]]);
    expect(issuePaths({ ...validCreate, entityId: "abc" })).toEqual([["entityId"]]);
    expect(
      operationEnvelopeSchema.safeParse({
        ...validCreate,
        rootId: newLogicalId(),
        entityId: newLogicalId(),
      }).success,
    ).toBe(true);
  });

  it("OperationEnvelope types scopeKey as ScopeKey", () => {
    expectTypeOf<OperationEnvelope["scopeKey"]>().toEqualTypeOf<ScopeKey>();
    expectTypeOf<NonNullable<OperationEnvelope["fromScopeKey"]>>().toEqualTypeOf<ScopeKey>();
    expect(OPERATION_KINDS).toContain("exit");
    expect(OPERATION_SOURCES).toContain("system");
  });

  it("actorSchema accepts the four actors and rejects bad ones", () => {
    const memberId = "01900000-0000-7000-8000-000000000003";
    expect(actorSchema.safeParse({ kind: "member", id: memberId }).success).toBe(true);
    expect(actorSchema.safeParse({ kind: "agent", id: memberId }).success).toBe(true);
    expect(actorSchema.safeParse({ kind: "integration", id: "github" }).success).toBe(true);
    expect(actorSchema.safeParse({ kind: "system", id: "system" }).success).toBe(true);

    expect(actorSchema.safeParse({ kind: "integration", id: "gitlab" }).success).toBe(false);
    expect(actorSchema.safeParse({ kind: "system", id: "other" }).success).toBe(false);
    expect(actorSchema.safeParse({ kind: "member", id: "" }).success).toBe(false);
    expect(actorSchema.safeParse({ kind: "robot", id: "x" }).success).toBe(false);
  });
});
