import { describe, expect, it, vi } from "vitest";
import { CLEAN, fakeLinear } from "./fixtures/linear";
import { BASE, KEY, makeEnv } from "./harness";

vi.mock("@rumik/markdown", async (importOriginal) => {
  const markdown = await importOriginal<typeof import("@rumik/markdown")>();
  return {
    ...markdown,
    mdastToProsemirrorBlocks: (...args: Parameters<typeof markdown.mdastToProsemirrorBlocks>) => {
      if (JSON.stringify(args[0]).includes("zanzibar")) throw new TypeError("broken");
      return markdown.mdastToProsemirrorBlocks(...args);
    },
  };
});

describe("rumik import linear: the repair itself fails", () => {
  it("says the whole description was kept as code, and why", async () => {
    const env = makeEnv({
      env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY, LINEAR_API_KEY: "lin_api_test_key" },
    });
    const linear = fakeLinear({ issues: [{ ...CLEAN, description: "Ship the zanzibar." }] });
    const run = (extra: string[]) =>
      env.rumik(["import", "linear", "ENG-5", "--team", "CORE", "--dry-run", ...extra], {
        linearFetch: linear.fetch,
      });
    const json = await run(["--json"]);
    expect(json.json.issues[0].repairs).toEqual([
      {
        line: 1,
        construct: "conversionError",
        action: "kept as a code block",
        reason: "TypeError",
      },
    ]);
    expect(json.json.issues[0].warnings).toMatchObject([
      {
        code: "description_as_code",
        message: expect.stringContaining("The whole description"),
      },
    ]);
    expect(json.json.issues[0].warnings[0].message).toContain("(TypeError)");
    const text = await run([]);
    expect(text.out).toContain(
      "repair at line 1, conversionError: kept as a code block (TypeError)",
    );
  });
});
