import { describe, expect, it } from "vitest";
import { fileEditOp, mirrorCodec } from "./mirror-ports";

const input = { docId: "d1", scopeKey: "ws", contentJson: "{}", fileHash: "h" };

describe("fileEditOp", () => {
  it("is based on the revision the file was exported from", () => {
    expect(fileEditOp({ ...input, baseRev: 3 })).toMatchObject({ baseRev: 3 });
  });

  it("uses an unknown base for a doc that had no body, never base revision 0", () => {
    const op = fileEditOp({ ...input, baseRev: 0 });
    expect(op).toMatchObject({ unknownBase: true });
    expect(op).not.toHaveProperty("baseRev");
  });
});

describe("mirrorCodec.parse", () => {
  it("keeps the raw frontmatter, unknown keys included, beside the body", () => {
    expect(mirrorCodec.parse("---\nid: a\nx: 1\n---\n\n* one\n")).toMatchObject({
      frontmatter: "id: a\nx: 1",
      content: { content: [{ type: "bulletList" }] },
    });
  });

  it("gives null for Markdown the importer does not support", () => {
    expect(mirrorCodec.parse("<div>raw</div>\n")).toBeNull();
  });
});
