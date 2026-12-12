import { describe, expect, it } from "vitest";
import { internalQuery, mutation, query } from "../convex/_generated/server";
import { PUBLIC_ALLOWLIST } from "../convex/lib/publicAllowlist";
import { idMutation, idQuery, wsMutation, wsQuery } from "./fixtures/guardedFns";

type RegisteredFunction = ((...args: never[]) => unknown) & {
  isPublic?: boolean;
  __rumikGuard?: "workspace" | "identity" | "agent";
};

/**
 * Only public registered functions matter here: Convex stamps `isPublic` on `query`, `mutation` and
 * `action`, and `isInternal` on their internal variants (ignored). `httpAction` stamps `isHttp`,
 * neither flag, so routes registered on `convex/http.ts` are NOT covered by this check.
 * Routes registered on convex/http.ts are checked by tests/agentRoutes.test.ts
 */
function isPublicFunction(value: unknown): value is RegisteredFunction {
  return typeof value === "function" && (value as RegisteredFunction).isPublic === true;
}

/** The extensions Convex deploys as entry points (`ENTRY_POINT_EXTENSIONS` in convex's bundler). */
const ENTRY_POINT_EXTENSION = /\.(?:js|mjs|cjs|ts|tsx|mts|cts|jsx)$/;

/** `../convex/lib/x.mjs` becomes `lib/x`: the module name the allowlist keys use. */
export function moduleNameOf(globKey: string): string {
  return globKey.replace(/^\.\.\/convex\//, "").replace(ENTRY_POINT_EXTENSION, "");
}

/**
 * `mods` is keyed by module name (`workspaces`, `lib/x`), `allow` by `module:export`. An export is
 * unguarded when it is public and neither marked `"workspace"` by the guard nor allowlisted (an
 * `"identity"` function must be allowlisted). A key is stale unless it names a public registered
 * function that is not `"workspace"`-guarded: renamed, deleted, internal, not a function, or
 * migrated to the guard. `blankReasons` lists allowlist keys whose reason is empty or whitespace.
 */
export function findOffenders(
  mods: Record<string, Record<string, unknown>>,
  allow: Record<string, string>,
): { unguarded: string[]; staleKeys: string[]; blankReasons: string[] } {
  const unguarded: string[] = [];
  const needsAllowlist = new Set<string>();
  for (const [moduleName, exports] of Object.entries(mods)) {
    for (const [name, value] of Object.entries(exports)) {
      if (!isPublicFunction(value) || value.__rumikGuard === "workspace") continue;
      const key = `${moduleName}:${name}`;
      needsAllowlist.add(key);
      if (!Object.hasOwn(allow, key)) unguarded.push(key);
    }
  }
  const staleKeys = Object.keys(allow).filter((key) => !needsAllowlist.has(key));
  const blankReasons = Object.keys(allow).filter((key) => allow[key].trim() === "");
  return { unguarded, staleKeys, blankReasons };
}

/** A synthetic registered function: a plain function carrying what Convex and the guard set on it. */
function registered(props: {
  isPublic?: boolean;
  isInternal?: boolean;
  __rumikGuard?: "workspace" | "identity" | "agent";
}): unknown {
  return Object.assign(() => undefined, props);
}

describe("guard coverage", () => {
  it("findOffenders classifies exports", () => {
    const mods = {
      workspaces: {
        guardedPublic: registered({ isPublic: true, __rumikGuard: "workspace" }),
        identityListed: registered({ isPublic: true, __rumikGuard: "identity" }),
        identityUnlisted: registered({ isPublic: true, __rumikGuard: "identity" }),
        rawPublic: registered({ isPublic: true }),
        rawPublicListed: registered({ isPublic: true }),
        internalRaw: registered({ isInternal: true }),
        internalMarked: registered({ isInternal: true, __rumikGuard: "workspace" }),
        SOME_CONSTANT: 42,
        aString: "query",
        anObject: { isPublic: true },
        plainHelper: () => undefined,
        notBoolean: Object.assign(() => undefined, { isPublic: "true" }),
      },
      "lib/x": {
        nestedRaw: registered({ isPublic: true }),
        nestedGuarded: registered({ isPublic: true, __rumikGuard: "workspace" }),
      },
      http: { default: { routes: [] } },
      other: { default: registered({ isPublic: true }) },
      otherGuarded: { default: registered({ isPublic: true, __rumikGuard: "workspace" }) },
      onlyConstants: { default: "not a function" },
    };
    const allow = {
      "workspaces:identityListed": "identity-only, returns nothing workspace scoped",
      "workspaces:rawPublicListed": "reviewed raw public function",
      "workspaces:renamedAway": "export was renamed",
      "lib/gone:name": "module was deleted",
      "workspaces:SOME_CONSTANT": "names a constant, not a function",
      "workspaces:internalRaw": "names an internal function, not a public one",
    };

    const { unguarded, staleKeys } = findOffenders(mods, allow);

    expect([...unguarded].sort()).toEqual([
      "lib/x:nestedRaw",
      "other:default",
      "workspaces:identityUnlisted",
      "workspaces:rawPublic",
    ]);
    // An allowlist key names a registered function only when that function is public: a constant,
    // an internal function or a missing export are all stale.
    expect([...staleKeys].sort()).toEqual([
      "lib/gone:name",
      "workspaces:SOME_CONSTANT",
      "workspaces:internalRaw",
      "workspaces:renamedAway",
    ]);
  });

  it("findOffenders returns empty lists for a clean tree", () => {
    const mods = { a: { f: registered({ isPublic: true, __rumikGuard: "workspace" }) } };
    expect(findOffenders(mods, {})).toEqual({ unguarded: [], staleKeys: [], blankReasons: [] });
  });

  it("findOffenders flags an allowlist key whose function is now guarded as stale", () => {
    const mods = {
      workspaces: { list: registered({ isPublic: true, __rumikGuard: "workspace" }) },
    };
    expect(findOffenders(mods, { "workspaces:list": "legacy" })).toEqual({
      unguarded: [],
      staleKeys: ["workspaces:list"],
      blankReasons: [],
    });
  });

  it("findOffenders reports an allowlist entry with an empty or whitespace-only reason", () => {
    const mods = {
      a: {
        empty: registered({ isPublic: true, __rumikGuard: "identity" }),
        blank: registered({ isPublic: true, __rumikGuard: "identity" }),
        reasoned: registered({ isPublic: true, __rumikGuard: "identity" }),
      },
    };
    const allow = {
      "a:empty": "",
      "a:blank": " \t\n",
      "a:reasoned": "returns the caller's own row",
    };
    expect(findOffenders(mods, allow)).toEqual({
      unguarded: [],
      staleKeys: [],
      blankReasons: ["a:empty", "a:blank"],
    });
  });

  it("findOffenders classifies functions registered through the real wrappers and builders", () => {
    const mods = {
      guardFixture: { wsQuery, wsMutation, idQuery, idMutation },
      raw: {
        rawQuery: query({ args: {}, handler: async () => 1 }),
        rawMutation: mutation({ args: {}, handler: async () => 1 }),
        hiddenQuery: internalQuery({ args: {}, handler: async () => 1 }),
        notAFunction: "query",
      },
    };
    // Guarded passes; the identity wrappers and the raw builders offend unless allowlisted;
    // an internal builder is ignored.
    expect(findOffenders(mods, {}).unguarded).toEqual([
      "guardFixture:idQuery",
      "guardFixture:idMutation",
      "raw:rawQuery",
      "raw:rawMutation",
    ]);
    const allow = {
      "guardFixture:idQuery": "identity-only fixture",
      "guardFixture:idMutation": "identity-only fixture",
      "raw:rawQuery": "reviewed raw query",
    };
    expect(findOffenders(mods, allow)).toEqual({
      unguarded: ["raw:rawMutation"],
      staleKeys: [],
      blankReasons: [],
    });
  });
});

describe("moduleNameOf", () => {
  it("strips the convex directory and any entry point extension", () => {
    expect(moduleNameOf("../convex/workspaces.ts")).toBe("workspaces");
    expect(moduleNameOf("../convex/lib/x.ts")).toBe("lib/x");
    for (const ext of ["js", "mjs", "cjs", "ts", "tsx", "mts", "cts", "jsx"]) {
      expect(moduleNameOf(`../convex/lib/leak.${ext}`)).toBe("lib/leak");
    }
  });
});

describe("guard coverage on the real tree", () => {
  // `convex.config.ts` declares the app and its components (`app.use(betterAuth)`); Convex's
  // bundler never registers functions from it (it skips every file with more than one dot), and
  // evaluating it outside the Convex runtime throws. It is the only module left out, on purpose.
  // The extensions are Convex's entry point extensions: a public function in `leak.mjs` deploys.
  const loaded = import.meta.glob(
    [
      "../convex/**/*.{js,mjs,cjs,ts,tsx,mts,cts,jsx}",
      "!../convex/_generated/**",
      "!../convex/convex.config.ts",
    ],
    { eager: true },
  ) as Record<string, Record<string, unknown>>;
  const everyFile = Object.keys(import.meta.glob("../convex/**/*.{js,mjs,cjs,ts,tsx,mts,cts,jsx}"));

  it("loads every convex module except _generated and convex.config.ts", () => {
    const loadedKeys = Object.keys(loaded);
    expect(loadedKeys.filter((key) => key.includes("_generated"))).toEqual([]);
    // A glob that loads nothing, or the wrong files, would pass every check below.
    const loadedModules = loadedKeys.map(moduleNameOf);
    expect(loadedModules).toContain("auth");
    expect(loadedModules).toContain("lib/guard");
    const notLoaded = everyFile.filter((key) => !loadedKeys.includes(key)).sort();
    const expected = everyFile
      .filter((key) => key.includes("/_generated/") || key === "../convex/convex.config.ts")
      .sort();
    expect(notLoaded).toEqual(expected);
    expect(notLoaded).toContain("../convex/convex.config.ts");
  });

  it("every public function is guarded or allowlisted", () => {
    const mods: Record<string, Record<string, unknown>> = {};
    for (const key of Object.keys(loaded)) mods[moduleNameOf(key)] = loaded[key];

    const { unguarded, staleKeys, blankReasons } = findOffenders(mods, PUBLIC_ALLOWLIST);
    expect(unguarded).toEqual([]);
    expect(staleKeys).toEqual([]);
    expect(blankReasons).toEqual([]);
  });
});
