import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateExportTargets, validatePackedManifest } from "./check-npm-pack";

describe("validatePackedManifest", () => {
  const valid = {
    name: "rumik-cli",
    version: "0.1.0",
    bin: { rumik: "./dist/bin.mjs" },
    dependencies: {},
    publishConfig: { access: "public" },
  };

  it("accepts a self-contained public package", () => {
    expect(
      validatePackedManifest(valid, { name: "rumik-cli", binName: "rumik", version: "0.1.0" }),
    ).toEqual([]);
  });

  it("rejects workspace: and catalog: runtime dependencies", () => {
    const problems = validatePackedManifest(
      {
        ...valid,
        dependencies: { "@rumik/agent-sdk": "workspace:*", zod: "catalog:" },
      },
      { name: "rumik-cli", binName: "rumik" },
    );
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("workspace:*");
    expect(problems[1]).toContain("catalog:");
  });

  it("rejects mismatched version, missing bin, and non-public access", () => {
    const problems = validatePackedManifest(
      {
        name: "rumik-mcp",
        version: "0.2.0",
        bin: {},
        publishConfig: { access: "restricted" },
      },
      { name: "rumik-mcp", binName: "rumik-mcp", version: "0.1.0" },
    );
    expect(problems).toHaveLength(3);
  });
});

describe("validateExportTargets", () => {
  const shipped = new Set(["./dist/index.mjs", "./dist/index.d.mts", "./package.json"]);
  const exists = (target: string) => shipped.has(target);

  it("accepts string and conditional targets that are in the tarball", () => {
    const exports = {
      ".": { types: "./dist/index.d.mts", default: "./dist/index.mjs" },
      "./package.json": "./package.json",
    };
    expect(validateExportTargets({ name: "rumik-cli", exports }, exists)).toEqual([]);
  });

  it("rejects source targets, even when the file is packed", () => {
    const problems = validateExportTargets(
      { name: "rumik-cli", exports: { ".": "./src/index.ts" } },
      () => true,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"./src/index.ts" points to source');
  });

  it("rejects targets missing from the tarball, including nested conditions", () => {
    const problems = validateExportTargets(
      { name: "rumik-mcp", exports: { "./bin": { default: "./dist/bin.mjs" } } },
      exists,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"./dist/bin.mjs" is missing');
  });

  it("rejects a manifest without exports", () => {
    expect(validateExportTargets({ name: "rumik-cli" }, exists)).toHaveLength(1);
  });
});

// `npm publish` ships `exports` as committed (it ignores `publishConfig.exports`), and `verify`
// builds before it tests, so this also fails if a build step rewrites them back to source.
describe("published package manifests", () => {
  it.each(["cli", "mcp"])("packages/%s does not export source files", (dir) => {
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "packages", dir, "package.json"), "utf8"),
    ) as { name: string; exports?: unknown };
    expect(validateExportTargets(manifest, () => true)).toEqual([]);
  });
});
