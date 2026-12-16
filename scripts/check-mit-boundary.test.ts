import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { findBoundaryViolations } from "./check-mit-boundary";

let root: string;

function write(path: string, content: string) {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mit-boundary-"));
  write("ee/metering-worker/package.json", JSON.stringify({ name: "@rumik/ee-metering-worker" }));
  write("ee/metering-worker/src/index.ts", "export const x = 1;\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("findBoundaryViolations", () => {
  test("passes when MIT code only imports MIT code", () => {
    write("packages/domain/src/a.ts", 'import { b } from "./b";\nimport zod from "zod";\n');
    write("apps/web/src/main.tsx", 'import { a } from "@rumik/domain";\n');
    expect(findBoundaryViolations(root)).toEqual([]);
  });

  test.each([
    [
      "a relative import into ee/",
      "packages/domain/src/a.ts",
      'import { x } from "../../../ee/metering-worker/src/index";',
    ],
    [
      "a deep relative import",
      "apps/web/src/deep/dir/a.tsx",
      'import x from "../../../../../ee/metering-worker/src/index";',
    ],
    [
      "an export-from",
      "packages/domain/src/a.ts",
      'export * from "../../../ee/metering-worker/src/index";',
    ],
    [
      "a dynamic import",
      "packages/domain/src/a.ts",
      'const m = await import("../../../ee/metering-worker/src/index");',
    ],
    [
      "a require",
      "packages/domain/src/a.cjs",
      'const m = require("../../../ee/metering-worker/src/index");',
    ],
    [
      "a side-effect import",
      "packages/domain/src/a.ts",
      'import "../../../ee/metering-worker/src/index";',
    ],
    ["a bare ee/ specifier", "apps/web/src/a.ts", 'import x from "ee/metering-worker/src/index";'],
    ["the ee package name", "apps/web/src/a.ts", 'import x from "@rumik/ee-metering-worker";'],
    [
      "a subpath of the ee package",
      "apps/web/src/a.ts",
      'import x from "@rumik/ee-metering-worker/src/app";',
    ],
  ])("flags %s", (_name, file, source) => {
    write(file, `${source}\n`);
    const violations = findBoundaryViolations(root);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(file);
  });

  test("flags a package.json that depends on an ee package", () => {
    write(
      "packages/domain/package.json",
      JSON.stringify({
        name: "@rumik/domain",
        dependencies: { "@rumik/ee-metering-worker": "workspace:*" },
      }),
    );
    const violations = findBoundaryViolations(root);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("packages/domain/package.json");
  });

  test("ignores a sibling folder that merely starts with ee", () => {
    write(
      "packages/domain/src/a.ts",
      'import x from "../eel/thing";\nimport y from "./ee-utils";\n',
    );
    expect(findBoundaryViolations(root)).toEqual([]);
  });

  test("ignores node_modules and build output", () => {
    write("packages/domain/node_modules/dep/index.js", 'require("../../../../ee/x");\n');
    write("apps/web/dist/a.js", 'import "../../../ee/x";\n');
    expect(findBoundaryViolations(root)).toEqual([]);
  });

  test("lets ee code import MIT code (the allowed direction)", () => {
    write(
      "ee/metering-worker/src/uses.ts",
      'import { a } from "../../../packages/domain/src/a";\n',
    );
    expect(findBoundaryViolations(root)).toEqual([]);
  });

  test("the real repository is clean", () => {
    expect(findBoundaryViolations(join(import.meta.dir, ".."))).toEqual([]);
  });
});
