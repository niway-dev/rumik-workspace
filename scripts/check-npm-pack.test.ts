import { describe, expect, it } from "bun:test";
import { validatePackedManifest } from "./check-npm-pack";

describe("validatePackedManifest", () => {
  const valid = {
    name: "@rumik/cli",
    version: "0.1.0",
    bin: { rumik: "./dist/bin.mjs" },
    dependencies: {},
    publishConfig: { access: "public" },
  };

  it("accepts a self-contained public package", () => {
    expect(
      validatePackedManifest(valid, { name: "@rumik/cli", binName: "rumik", version: "0.1.0" }),
    ).toEqual([]);
  });

  it("rejects workspace: and catalog: runtime dependencies", () => {
    const problems = validatePackedManifest(
      {
        ...valid,
        dependencies: { "@rumik/agent-sdk": "workspace:*", zod: "catalog:" },
      },
      { name: "@rumik/cli", binName: "rumik" },
    );
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("workspace:*");
    expect(problems[1]).toContain("catalog:");
  });

  it("rejects mismatched version, missing bin, and non-public access", () => {
    const problems = validatePackedManifest(
      {
        name: "@rumik/mcp",
        version: "0.2.0",
        bin: {},
        publishConfig: { access: "restricted" },
      },
      { name: "@rumik/mcp", binName: "rumik-mcp", version: "0.1.0" },
    );
    expect(problems).toHaveLength(3);
  });
});
