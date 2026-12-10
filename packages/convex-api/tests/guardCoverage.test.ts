import { describe, expect, it } from "vitest";
import { PUBLIC_ALLOWLIST } from "../convex/lib/publicAllowlist";

type RegisteredFunction = ((...args: never[]) => unknown) & {
  isPublic?: boolean;
  isInternal?: boolean;
  __rumikGuard?: "workspace" | "identity";
};

/** Convex stamps `isPublic` or `isInternal` on every registered function; nothing else carries them. */
function isRegisteredFunction(value: unknown): value is RegisteredFunction {
  if (typeof value !== "function") return false;
  const fn = value as RegisteredFunction;
  return typeof fn.isPublic === "boolean" || typeof fn.isInternal === "boolean";
}

/**
 * `mods` is keyed by module name (`workspaces`, `lib/x`), `allow` by `module:export`. An export is
 * unguarded when it is public and neither marked `"workspace"` by the guard nor allowlisted (an
 * `"identity"` function must be allowlisted). A key is stale when it names no public registered
 * function: renamed, deleted, internal or not a function at all.
 */
export function findOffenders(
  mods: Record<string, Record<string, unknown>>,
  allow: Record<string, string>,
): { unguarded: string[]; staleKeys: string[] } {
  const unguarded: string[] = [];
  const publicKeys = new Set<string>();
  for (const [moduleName, exports] of Object.entries(mods)) {
    for (const [name, value] of Object.entries(exports)) {
      if (!isRegisteredFunction(value) || value.isPublic !== true) continue;
      const key = `${moduleName}:${name}`;
      publicKeys.add(key);
      if (value.__rumikGuard === "workspace" || Object.hasOwn(allow, key)) continue;
      unguarded.push(key);
    }
  }
  const staleKeys = Object.keys(allow).filter((key) => !publicKeys.has(key));
  return { unguarded, staleKeys };
}

/** A synthetic registered function: a plain function carrying what Convex and the guard set on it. */
function registered(props: {
  isPublic?: boolean;
  isInternal?: boolean;
  __rumikGuard?: "workspace" | "identity";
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
    expect(findOffenders(mods, {})).toEqual({ unguarded: [], staleKeys: [] });
  });
});

describe("guard coverage on the real tree", () => {
  // `convex.config.ts` declares the app and its components (`app.use(betterAuth)`); Convex's
  // bundler never registers functions from it (it skips every file with more than one dot), and
  // evaluating it outside the Convex runtime throws. It is the only module left out, on purpose.
  const loaded = import.meta.glob(
    ["../convex/**/*.ts", "!../convex/_generated/**", "!../convex/convex.config.ts"],
    { eager: true },
  ) as Record<string, Record<string, unknown>>;
  const everyFile = Object.keys(import.meta.glob("../convex/**/*.ts"));

  it("loads every convex module except _generated and convex.config.ts", () => {
    const loadedKeys = Object.keys(loaded);
    expect(loadedKeys.filter((key) => key.includes("_generated"))).toEqual([]);
    const notLoaded = everyFile.filter((key) => !loadedKeys.includes(key)).sort();
    const expected = everyFile
      .filter((key) => key.includes("/_generated/") || key === "../convex/convex.config.ts")
      .sort();
    expect(notLoaded).toEqual(expected);
    expect(notLoaded).toContain("../convex/convex.config.ts");
  });

  it("every public function is guarded or allowlisted", () => {
    const mods: Record<string, Record<string, unknown>> = {};
    for (const key of Object.keys(loaded)) {
      const moduleName = key.replace(/^\.\.\/convex\//, "").replace(/\.ts$/, "");
      mods[moduleName] = loaded[key];
    }

    const { unguarded, staleKeys } = findOffenders(mods, PUBLIC_ALLOWLIST);
    expect(unguarded).toEqual([]);
    expect(staleKeys).toEqual([]);
  });
});
