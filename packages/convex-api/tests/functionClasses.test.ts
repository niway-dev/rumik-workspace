import { describe, expect, it } from "vitest";
import { FUNCTION_CLASSES } from "../convex/lib/functionClasses";
import { buildGuardedCtx } from "../convex/lib/guard";
import { requireMemberActor } from "../convex/model/access";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { moduleNameOf } from "./guardCoverage.test";
import { newTest, seedWorkspace } from "./helpers";

type RegisteredFunction = ((...args: never[]) => unknown) & { isPublic?: boolean };
type Class = "governance" | "content";

const isFunction = (value: unknown): value is RegisteredFunction => typeof value === "function";
const isPublicFunction = (value: unknown): boolean => isFunction(value) && value.isPublic === true;

/** `module:export` of every public registered function and every function exported by `model/*`. */
export function classifiable(mods: Record<string, Record<string, unknown>>): string[] {
  const keys: string[] = [];
  for (const [moduleName, exports] of Object.entries(mods)) {
    const isModel = moduleName.startsWith("model/");
    for (const [name, value] of Object.entries(exports)) {
      if (isModel ? isFunction(value) : isPublicFunction(value)) keys.push(`${moduleName}:${name}`);
    }
  }
  return keys;
}

/** `missing` has no entry; `stale` names no export (or a non-function, or an internal function). */
export function findUnclassified(
  mods: Record<string, Record<string, unknown>>,
  classes: Record<string, Class>,
): { missing: string[]; stale: string[] } {
  const keys = classifiable(mods);
  return {
    missing: keys.filter((key) => !Object.hasOwn(classes, key)),
    stale: Object.keys(classes).filter((key) => !keys.includes(key)),
  };
}

const registered = (props: { isPublic?: boolean; isInternal?: boolean }) =>
  Object.assign(() => undefined, props);

describe("findUnclassified", () => {
  it("reports unclassified exports and stale keys", () => {
    const mods = {
      members: {
        listMembers: registered({ isPublic: true }),
        internalOnly: registered({ isInternal: true }),
        SOME_CONSTANT: 42,
      },
      "model/members": { suspendMember: () => undefined, LIMIT: 3, loadMember: () => undefined },
      "lib/guard": { helper: () => undefined },
    };
    const classes: Record<string, Class> = {
      "members:listMembers": "governance",
      "members:internalOnly": "content",
      "members:SOME_CONSTANT": "content",
      "model/members:suspendMember": "governance",
      "model/members:gone": "content",
      "lib/guard:helper": "content",
    };
    expect(findUnclassified(mods, classes)).toEqual({
      missing: ["model/members:loadMember"],
      stale: [
        "members:internalOnly",
        "members:SOME_CONSTANT",
        "model/members:gone",
        "lib/guard:helper",
      ],
    });
  });

  it("returns empty lists for a fully classified tree", () => {
    const mods = { a: { f: registered({ isPublic: true }) }, "model/a": { g: () => undefined } };
    expect(findUnclassified(mods, { "a:f": "content", "model/a:g": "governance" })).toEqual({
      missing: [],
      stale: [],
    });
  });
});

describe("function classes on the real tree", () => {
  const loaded = import.meta.glob(
    [
      "../convex/**/*.{js,mjs,cjs,ts,tsx,mts,cts,jsx}",
      "!../convex/_generated/**",
      "!../convex/convex.config.ts",
    ],
    { eager: true },
  ) as Record<string, Record<string, unknown>>;
  const mods: Record<string, Record<string, unknown>> = {};
  for (const key of Object.keys(loaded)) mods[moduleNameOf(key)] = loaded[key];

  it("classifies every public function and every model operation, with no stale key", () => {
    const { missing, stale } = findUnclassified(mods, FUNCTION_CLASSES);
    expect({ missing, stale }).toEqual({ missing: [], stale: [] });
  });

  it("only uses the two classes", () => {
    expect(
      Object.entries(FUNCTION_CLASSES)
        .filter(([, value]) => value !== "governance" && value !== "content")
        .map(([key]) => key),
    ).toEqual([]);
  });

  const governanceModel = Object.entries(FUNCTION_CLASSES)
    .filter(([key, value]) => value === "governance" && key.startsWith("model/"))
    .map(([key]) => key)
    .sort();

  type Operation = (ctx: unknown, access: unknown, input: unknown) => Promise<unknown>;
  const operationOf = (key: string): Operation => {
    const [moduleName, name] = key.split(":");
    return (mods[moduleName] as Record<string, Operation>)[name];
  };

  it("lists governance model operations", () => {
    expect(governanceModel.length).toBeGreaterThan(20);
  });

  it("refuses every governance model operation to an agent first, whatever the input", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    // Carol is an admin: only the actor kind can be what refuses the agent.
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.carol.memberId,
      scopes: ["workflow:write"],
    });
    const outcomes: Record<string, unknown> = {};
    for (const key of governanceModel) {
      const fn = operationOf(key);
      outcomes[key] = await runAsAgent(t, keyHash, async (ctx) => {
        try {
          await fn(ctx, ctx.access, {});
          return "did not throw";
        } catch (error) {
          return dataOf(error);
        }
      });
    }
    const refused = (data: unknown) =>
      typeof data === "object" &&
      data !== null &&
      (data as { code?: string }).code === "FORBIDDEN" &&
      (data as { reason?: string }).reason === "agent";
    const offenders = Object.entries(outcomes)
      .filter(([, data]) => !refused(data))
      .map(([key, data]) => `${key}: ${JSON.stringify(data)}`);
    expect(offenders).toEqual([]);
  });

  it("does not refuse a member actor with reason agent", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const identity = {
      tokenIdentifier: s.olivia.identity.tokenIdentifier,
      email: s.olivia.identity.email,
      name: null,
    };
    const agentReasons: string[] = [];
    await t.run(async (ctx) => {
      const guarded = await buildGuardedCtx(ctx, identity, s.workspaceId);
      expect(guarded.access.actor.kind).toBe("member");
    });
    for (const key of governanceModel) {
      const fn = operationOf(key);
      await t
        .run(async (ctx) => {
          const guarded = await buildGuardedCtx(ctx, identity, s.workspaceId);
          await fn(guarded, guarded.access, {});
        })
        .catch((error: unknown) => {
          const data = dataOf(error) as { reason?: string } | undefined;
          if (data?.reason === "agent") agentReasons.push(key);
        });
    }
    expect(agentReasons).toEqual([]);
  });
});

describe("requireMemberActor", () => {
  it("passes a member and throws FORBIDDEN with reason agent for an agent", () => {
    const base = { workspaceId: "w" };
    expect(() =>
      requireMemberActor({ ...base, actor: { kind: "member", id: "m" } } as never),
    ).not.toThrow();
    let data: unknown;
    try {
      requireMemberActor({ ...base, actor: { kind: "agent", id: "a" } } as never);
    } catch (error) {
      data = dataOf(error);
    }
    expect(data).toMatchObject({ code: "FORBIDDEN", reason: "agent" });
  });
});

function dataOf(error: unknown): unknown {
  return (error as { data?: unknown }).data;
}
