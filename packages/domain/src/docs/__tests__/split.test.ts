import { describe, expect, it } from "vitest";
import { cutSections, splitSections, splitTitle } from "../split";

const text = (value: string) => ({ type: "text", text: value });
const h = (level: number, value: string) => ({
  type: "heading",
  attrs: { level },
  content: value === "" ? [] : [text(value)],
});
const p = (value: string) => ({ type: "paragraph", content: [text(value)] });
const doc = (...content: unknown[]) => ({ type: "doc", content });

describe("splitSections", () => {
  it("starts a section at each top-level heading of the highest level present", () => {
    const body = doc(p("intro"), h(1, "One"), p("a"), h(2, "Sub"), p("b"), h(1, "Two"), p("c"));
    expect(splitSections(body)).toEqual([
      { from: 1, to: 5, heading: "One" },
      { from: 5, to: 7, heading: "Two" },
    ]);
  });

  it("uses H2 when there is no H1, and takes the first block when there is no introduction", () => {
    const body = doc(h(2, "One"), h(3, "Sub"), h(2, "Two"));
    expect(splitSections(body)).toEqual([
      { from: 0, to: 2, heading: "One" },
      { from: 2, to: 3, heading: "Two" },
    ]);
  });

  it("never starts a section at H3", () => {
    expect(splitSections(doc(h(3, "One"), h(3, "Two")))).toEqual([]);
  });

  it("ignores a heading inside a list, a quote or a table", () => {
    const body = doc(
      { type: "bulletList", content: [{ type: "listItem", content: [h(1, "In a list")] }] },
      { type: "blockquote", content: [h(1, "In a quote")] },
      {
        type: "table",
        content: [{ type: "tableRow", content: [{ type: "tableCell", content: [h(1, "Cell")] }] }],
      },
      h(2, "One"),
      h(2, "Two"),
    );
    expect(splitSections(body).map((section) => section.heading)).toEqual(["One", "Two"]);
  });

  it("reads the text of a link, a mention and a line break", () => {
    const heading = {
      type: "heading",
      attrs: { level: 1 },
      content: [
        text("See "),
        { type: "wikiLink", attrs: { key: "DOC-3", label: "Plan" } },
        { type: "hardBreak" },
        { type: "wikiLink", attrs: { key: "DOC-4", label: null } },
      ],
    };
    expect(splitSections(doc(heading))[0]?.heading).toBe("See Plan DOC-4");
  });

  it("gives no sections for a body that is not a document", () => {
    expect(splitSections(null)).toEqual([]);
    expect(splitSections({ type: "doc" })).toEqual([]);
  });
});

describe("splitTitle", () => {
  it("names an empty heading by its position and cuts at 200 characters", () => {
    expect(splitTitle("   ", 3)).toBe("Untitled section 3");
    expect(splitTitle("x".repeat(250), 1)).toBe("x".repeat(200));
  });

  it("does not cut a character in half", () => {
    expect(splitTitle(`${"x".repeat(199)}😀`, 1)).toBe("x".repeat(199));
  });
});

describe("cutSections", () => {
  const list = { type: "bulletList", content: [{ type: "listItem", content: [p("nested")] }] };
  const code = { type: "codeBlock", content: [text("# not a heading")] };
  const image = { type: "image", attrs: { src: "attachment:abc" } };
  const body = doc(image, h(1, "One"), list, code, h(1, "Two"), p("b"), h(1, "Three"), p("c"));
  const sections = splitSections(body);

  it("gives back every block, in order", () => {
    const cut = cutSections(body, sections);
    expect([...(cut?.intro ?? []), ...(cut?.sections.flat() ?? []), ...(cut?.kept ?? [])]).toEqual(
      body.content,
    );
  });

  it("keeps the sections that were not chosen", () => {
    const cut = cutSections(body, [sections[0]!, sections[2]!]);
    expect(cut?.intro).toEqual([image]);
    expect(cut?.sections).toEqual([body.content.slice(1, 4), body.content.slice(6)]);
    expect(cut?.kept).toEqual(body.content.slice(4, 6));
  });

  it("refuses a range that is not a section, repeats or is out of order", () => {
    const [one, , three] = sections;
    expect(cutSections(body, [{ ...one!, from: 2 }])).toBeNull();
    expect(cutSections(body, [{ ...one!, to: 3 }])).toBeNull();
    expect(cutSections(body, [{ ...three!, to: 99 }])).toBeNull();
    expect(cutSections(body, [sections[0]!, sections[0]!])).toBeNull();
    expect(cutSections(body, [sections[1]!, sections[0]!])).toBeNull();
  });

  it("refuses a range that now holds a section with another heading", () => {
    expect(cutSections(body, [sections[0]!, { ...sections[1]!, heading: "Moved" }])).toBeNull();
  });
});
