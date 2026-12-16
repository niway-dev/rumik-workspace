import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

  test.each([
    [
      "a comment before a dynamic import specifier",
      "packages/domain/src/a.ts",
      'await import(/* @vite-ignore */ "../../../ee/metering-worker/src/index");',
    ],
    [
      "require.resolve",
      "packages/domain/src/a.cjs",
      'const p = require.resolve("../../../ee/metering-worker/src/index");',
    ],
    [
      "import.meta.resolve",
      "packages/domain/src/a.ts",
      'const p = import.meta.resolve("../../../ee/metering-worker/src/index");',
    ],
    [
      "a triple-slash reference",
      "packages/domain/src/a.ts",
      '/// <reference path="../../../ee/metering-worker/src/index.ts" />',
    ],
    [
      "an import in an .astro file",
      "apps/docs/src/pages/a.astro",
      '---\nimport X from "../../../../ee/metering-worker/src/index";\n---\n',
    ],
    [
      "an import in an .mdx file",
      "apps/docs/src/a.mdx",
      'import X from "../../../ee/metering-worker/src/index";\n',
    ],
    [
      "a tsconfig path alias",
      "packages/domain/tsconfig.json",
      '{"compilerOptions":{"paths":{"@x/*":["../../ee/metering-worker/src/*"]}}}',
    ],
    [
      "a tsconfig project reference",
      "apps/web/tsconfig.json",
      '{"references":[{"path":"../../ee/metering-worker"}]}',
    ],
  ])("flags %s", (_name, path, content) => {
    write(path, content);
    expect(findBoundaryViolations(root)).toHaveLength(1);
  });

  test.each([
    "file:../../ee/metering-worker",
    "link:../../ee/metering-worker",
    "npm:@rumik/ee-metering-worker@1.0.0",
  ])("flags a dependency whose value is %s", (value) => {
    write("packages/domain/package.json", JSON.stringify({ dependencies: { metering: value } }));
    expect(findBoundaryViolations(root)).toHaveLength(1);
  });

  test("flags a symlink that resolves into ee/", () => {
    mkdirSync(join(root, "packages/domain"), { recursive: true });
    symlinkSync(join(root, "ee/metering-worker"), join(root, "packages/domain/ee-link"));
    expect(findBoundaryViolations(root)).toHaveLength(1);
  });

  test("ignores a symlink to MIT code and a dependency on a sibling package", () => {
    write("packages/other/src/a.ts", "export const a = 1;\n");
    symlinkSync(join(root, "packages/other"), join(root, "packages/domain-link"));
    write(
      "apps/web/package.json",
      JSON.stringify({ dependencies: { d: "file:../../packages/other" } }),
    );
    expect(findBoundaryViolations(root)).toEqual([]);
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
    write("apps/web/package.json", JSON.stringify({ name: "web" }));
    write("apps/web/dist/a.js", 'import "../../../ee/x";\n');
    expect(findBoundaryViolations(root)).toEqual([]);
  });

  test.each(["src/build", "src/out", "src/dist", "src/target", "convex/_generated"])(
    "still scans a source folder that merely shares a build-output name (%s)",
    (folder) => {
      write("apps/web/package.json", JSON.stringify({ name: "web" }));
      write(`apps/web/${folder}/a.ts`, 'import "../../../../ee/metering-worker/src/index";\n');
      expect(findBoundaryViolations(root)).toHaveLength(1);
    },
  );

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
