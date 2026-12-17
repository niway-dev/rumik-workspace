import { describe, expect, it } from "vitest";
import {
  attachmentIdOf,
  attachmentSrc,
  collectAttachmentReferences,
  containsAttachment,
} from "../attachments";

const doc = (...srcs: string[]) => ({
  type: "doc",
  content: srcs.map((src) => ({ type: "paragraph", content: [{ type: "image", attrs: { src } }] })),
});
const fileBlock = (src: string, name = "demo.mp4") => ({
  type: "fileBlock",
  attrs: { src, name },
});

describe("attachment sources", () => {
  it("reads the id of an attachment: source and nothing else", () => {
    expect(attachmentIdOf("attachment:abc")).toBe("abc");
    expect(attachmentIdOf("  ATTACHMENT:abc ")).toBe("abc");
    expect(attachmentIdOf("attachment:")).toBeNull();
    expect(attachmentIdOf("https://example.com/a.png")).toBeNull();
    expect(attachmentIdOf("data:image/png;base64,AAAA")).toBeNull();
  });

  it("builds the source it reads", () => {
    expect(attachmentIdOf(attachmentSrc("id-1"))).toBe("id-1");
  });

  it("finds an uploaded image anywhere in a document", () => {
    expect(containsAttachment(doc("https://example.com/a.png"))).toBe(false);
    expect(containsAttachment(doc("https://example.com/a.png", "attachment:x"))).toBe(true);
    expect(
      containsAttachment({
        type: "doc",
        content: [
          {
            type: "bulletList",
            content: [{ type: "listItem", content: doc("attachment:y").content }],
          },
        ],
      }),
    ).toBe(true);
    expect(containsAttachment(null)).toBe(false);
  });
});

describe("one reference extractor for images and file blocks", () => {
  it("returns both kinds, trimmed, wherever they sit", () => {
    const body = {
      type: "doc",
      content: [
        fileBlock(" attachment:v "),
        ...doc("attachment:i", "https://example.com/a.png").content,
        {
          type: "blockquote",
          content: [fileBlock("attachment:q", "report.pdf")],
        },
        { type: "paragraph", content: [{ type: "image" }] },
        fileBlock("javascript:alert(1)"),
      ],
    };
    const refs = collectAttachmentReferences(body);
    const sorted = [...refs].sort((a, b) => a.src.localeCompare(b.src));
    expect(sorted).toEqual(
      [
        { kind: "image", src: "" },
        { kind: "fileBlock", src: "attachment:q" },
        { kind: "fileBlock", src: "attachment:v" },
        { kind: "image", src: "attachment:i" },
        { kind: "image", src: "https://example.com/a.png" },
        { kind: "fileBlock", src: "javascript:alert(1)" },
      ].sort((a, b) => a.src.localeCompare(b.src)),
    );
  });

  it("counts a file block as an attachment, with or without an image", () => {
    expect(containsAttachment({ type: "doc", content: [fileBlock("attachment:v")] })).toBe(true);
    expect(containsAttachment({ type: "doc", content: [fileBlock("https://x.test/a.pdf")] })).toBe(
      false,
    );
  });

  it("reads a very large flat body without overflowing the stack", () => {
    const content = Array.from({ length: 200_000 }, () => ({ type: "paragraph" }));
    expect(collectAttachmentReferences({ type: "doc", content })).toEqual([]);
  });

  it("ignores anything that is not a node", () => {
    expect(collectAttachmentReferences(undefined)).toEqual([]);
    expect(collectAttachmentReferences({ type: "doc", content: "x" })).toEqual([]);
  });
});
