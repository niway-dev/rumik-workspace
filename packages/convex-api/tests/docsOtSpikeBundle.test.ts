// @vitest-environment node
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";

// Layer 7.0, check 1: the Convex entry points that use the shared editor schema bundle the way
// `convex dev` bundles them (esbuild, browser platform, `convex` + `module` conditions) with no
// remark/unified code and no DOM polyfill, and the result stays far under Convex's 8 MiB module limit.

const require = createRequire(import.meta.url);
const convexDir = dirname(require.resolve("convex/package.json"));
const esbuild = createRequire(`${convexDir}/`)("esbuild") as typeof import("esbuild");

const CONVEX_MODULE_LIMIT_BYTES = 8 * 1024 * 1024;

async function bundle(entry: string) {
  const result = await esbuild.build({
    entryPoints: [new URL(`../convex/${entry}`, import.meta.url).pathname],
    bundle: true,
    write: false,
    metafile: true,
    platform: "browser",
    format: "esm",
    target: "esnext",
    conditions: ["convex", "module"],
    mainFields: ["browser", "module", "main"],
    external: ["convex", "convex/*", "./_generated/*", "../_generated/*"],
    logLevel: "silent",
  });
  const inputs = Object.keys(result.metafile.inputs);
  return {
    bytes: result.outputFiles[0]!.contents.byteLength,
    inputs,
    text: result.outputFiles[0]!.text,
  };
}

describe.each(["docsCollab.ts", "docsOtSpike.ts"])("bundle of convex/%s", (entry) => {
  it("pulls in the editor schema but no Markdown pipeline and no DOM polyfill", async () => {
    const { bytes, inputs, text } = await bundle(entry);
    expect(
      inputs.some((file) =>
        /@rumik\/markdown\/src\/schema\.ts|markdown\/src\/schema\.ts/.test(file),
      ),
    ).toBe(true);
    const forbidden =
      /node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?(remark[^/]*|unified|mdast[^/]*|micromark[^/]*|jsdom|happy-dom|linkedom|domino)\//;
    expect(inputs.filter((file) => forbidden.test(file))).toEqual([]);
    expect(inputs.some((file) => /markdown\/src\/(from|to)-markdown/.test(file))).toBe(false);
    // Editor code does mention `window`/`document` (Tiptap's HTML helpers), but only inside functions
    // the server never calls: `docsOtSpike.test.ts` runs the same modules in a DOM-less isolate.
    expect(text).not.toMatch(/^(?:window|document|self)\.\w+\s*=/m);
    expect(bytes).toBeLessThan(CONVEX_MODULE_LIMIT_BYTES);
    console.info(
      `[spike] ${entry}: ${(bytes / 1024).toFixed(0)} KiB bundled, ${inputs.length} inputs`,
    );
  });
});
