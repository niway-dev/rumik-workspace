import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  check,
  type Inputs,
  lockVersions,
  parseBunLock,
  readInputs,
} from "./check-dependency-singletons";

const REPO = join(import.meta.dir, "..");

/** A healthy repository: every singleton pinned once, peers overridden. */
function healthy(): Inputs {
  const catalog = {
    react: "19.2.3",
    "react-dom": "19.2.3",
    "@types/react": "19.2.7",
    "@types/react-dom": "19.2.3",
    convex: "1.51.0",
    zod: "4.6.7",
    typescript: "5.9.3",
  };
  return {
    root: {
      packageManager: "bun@1.4.5",
      workspaces: { packages: ["apps/*"], catalog },
      overrides: {
        react: "19.2.3",
        "react-dom": "19.2.3",
        "@types/react": "19.2.7",
        "@types/react-dom": "19.2.3",
      },
    },
    workspaces: [
      {
        dir: "apps/fullstack-fn-and-convex",
        pkg: { dependencies: { react: "catalog:", convex: "catalog:", zod: "catalog:" } },
      },
    ],
    lock: {
      packages: {
        react: ["react@19.2.3", "", {}, "sha512-a"],
        convex: ["convex@1.51.0", "", {}, "sha512-b"],
        zod: ["zod@4.6.7", "", {}, "sha512-c"],
        "legacy-tool/zod": ["zod@3.25.76", "", {}, "sha512-d"],
        "@rumik/domain": ["@rumik/domain@workspace:packages/domain"],
      },
    },
    workflows: {
      "ci.yml":
        "steps:\n  - uses: oven-sh/setup-bun@v2\n    with:\n      bun-version-file: package.json\n",
    },
  };
}

describe("parseBunLock", () => {
  test("accepts trailing commas but keeps commas inside strings", () => {
    const lock = parseBunLock('{ "packages": { "a": ["a@1.0.0", ",}", {},], }, }');
    expect(lock.packages.a).toEqual(["a@1.0.0", ",}", {}]);
  });
});

describe("lockVersions", () => {
  test("collects scoped names and skips workspace links", () => {
    const versions = lockVersions(healthy().lock);
    expect([...(versions.get("zod") ?? [])].sort()).toEqual(["3.25.76", "4.6.7"]);
    expect(versions.has("@rumik/domain")).toBe(false);
  });
});

describe("check", () => {
  test("a healthy repository passes", () => {
    expect(check(healthy())).toEqual([]);
  });

  test("two React versions in bun.lock fail (the v0.1.0 regression)", () => {
    const inputs = healthy();
    inputs.lock.packages["apps/desktop-tauri/react"] = ["react@19.2.4", "", {}, "sha512-e"];
    expect(check(inputs)).toContain("bun.lock: react resolves to 19.2.3, 19.2.4");
  });

  test("a second minor of a major-scoped package fails, another major passes", () => {
    const inputs = healthy();
    inputs.lock.packages["better-auth/zod"] = ["zod@4.3.6", "", {}, "sha512-f"];
    expect(check(inputs)).toEqual(["bun.lock: zod@4 resolves to 4.3.6, 4.6.7"]);
  });

  test("a workspace that pins a singleton itself fails", () => {
    const inputs = healthy();
    inputs.workspaces[0]!.pkg.devDependencies = { "@types/react": "^19" };
    expect(check(inputs)).toContain(
      'apps/fullstack-fn-and-convex/package.json: devDependencies.@types/react is "^19", use "catalog:"',
    );
  });

  test("a missing or drifted override fails", () => {
    const inputs = healthy();
    delete inputs.root.overrides!["react"];
    inputs.root.overrides!["react-dom"] = "19.2.4";
    expect(check(inputs)).toEqual([
      "overrides: react must equal the catalog (19.2.3), found nothing",
      "overrides: react-dom must equal the catalog (19.2.3), found 19.2.4",
    ]);
  });

  test("a range in the catalog fails", () => {
    const inputs = healthy();
    inputs.root.workspaces!.catalog!.convex = "^1.51.0";
    expect(check(inputs)).toContain('catalog: convex must be an exact version, found "^1.51.0"');
  });

  test("a workspace that declares its own packageManager fails", () => {
    const inputs = healthy();
    inputs.workspaces[0]!.pkg.packageManager = "bun@1.3.4";
    expect(check(inputs)).toEqual([
      'apps/fullstack-fn-and-convex/package.json: remove packageManager ("bun@1.3.4"); the Bun version lives only in the root package.json',
    ]);
  });

  test("a workflow with a fixed bun-version fails", () => {
    const inputs = healthy();
    inputs.workflows["release.yml"] = "      with:\n        bun-version: 1.3.4\n";
    expect(check(inputs)).toEqual([
      '.github/workflows/release.yml: set up Bun with "bun-version-file: package.json", not a fixed bun-version',
    ]);
  });
});

describe("readInputs", () => {
  test("skips a package that a negated workspace pattern excludes", () => {
    const root = mkdtempSync(join(tmpdir(), "singletons-"));
    try {
      const write = (path: string, value: unknown) =>
        writeFileSync(join(root, path), JSON.stringify(value));
      write("package.json", { workspaces: { packages: ["packages/*", "!packages/frozen"] } });
      write("bun.lock", { workspaces: {}, packages: {} });
      for (const name of ["live", "frozen"]) {
        mkdirSync(join(root, "packages", name), { recursive: true });
        write(`packages/${name}/package.json`, { name });
      }
      expect(readInputs(root).workspaces.map((w) => w.dir)).toEqual([".", "packages/live"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("this repository", () => {
  test("has one version of every singleton and takes them from the catalog", () => {
    expect(check(readInputs(REPO))).toEqual([]);
  });
});
