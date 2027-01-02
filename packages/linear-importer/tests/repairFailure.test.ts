import { UnsupportedMarkdownError } from "@rumik/markdown";
import { describe, expect, it, vi } from "vitest";
import { KEPT_AS_CODE, toDocument } from "../src/convert";

const failure = vi.hoisted(() => ({ error: new Error() as Error }));

vi.mock("@rumik/markdown", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rumik/markdown")>()),
  mdastToProsemirrorBlocks: () => {
    throw failure.error;
  },
}));

const DESCRIPTION = "Ship the zanzibar release.";

describe("toDocument: the repair itself fails", () => {
  it.each([
    [new TypeError("Cannot read 'zanzibar' of undefined"), "TypeError"],
    [new UnsupportedMarkdownError("callout:zanzibar", 1), "UnsupportedMarkdownError: callout"],
  ])("keeps the text as code and says why without quoting it: %s", (error, reason) => {
    failure.error = error;
    const { content, repairs } = toDocument(DESCRIPTION);
    expect(repairs).toEqual([
      { line: 1, construct: "conversionError", action: KEPT_AS_CODE, reason },
    ]);
    expect(JSON.stringify(repairs)).not.toContain("zanzibar");
    expect(JSON.stringify(content)).toContain(DESCRIPTION);
  });
});
