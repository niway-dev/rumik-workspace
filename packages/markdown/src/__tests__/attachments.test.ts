import { describe, expect, it } from "vitest";
import { attachmentIdOf, attachmentSrc, containsAttachmentImage } from "../attachments";

const doc = (...srcs: string[]) => ({
  type: "doc",
  content: srcs.map((src) => ({ type: "paragraph", content: [{ type: "image", attrs: { src } }] })),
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
    expect(containsAttachmentImage(doc("https://example.com/a.png"))).toBe(false);
    expect(containsAttachmentImage(doc("https://example.com/a.png", "attachment:x"))).toBe(true);
    expect(
      containsAttachmentImage({
        type: "doc",
        content: [
          {
            type: "bulletList",
            content: [{ type: "listItem", content: doc("attachment:y").content }],
          },
        ],
      }),
    ).toBe(true);
    expect(containsAttachmentImage(null)).toBe(false);
  });
});
