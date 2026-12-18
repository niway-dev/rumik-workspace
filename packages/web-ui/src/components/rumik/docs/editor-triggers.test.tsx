import { describe, expect, it } from "vitest";
import { filterCommands, normalizeSearch, type EditorCommandItem } from "./editor-commands";
import { computePopupPlacement } from "./editor-popup-position";
import {
  ATOM_CHAR,
  defaultTriggers,
  detectTrigger,
  isEligibleTag,
  isEscapedAt,
  isSafeHref,
  isSafeImageSrc,
} from "./editor-triggers";

const triggers = defaultTriggers();
const open = (text: string) => {
  const match = detectTrigger(text, triggers);
  return match ? { id: match.definition.id, query: match.query, offset: match.offset } : null;
};

describe("detectTrigger", () => {
  it("opens / only at the start of a block", () => {
    expect(open("/")).toEqual({ id: "command", query: "", offset: 0 });
    expect(open("/head")).toEqual({ id: "command", query: "head", offset: 0 });
    expect(open("/heading 1")).toEqual({ id: "command", query: "heading 1", offset: 0 });
    expect(open("a /")).toBeNull();
    expect(open("and/or")).toBeNull();
    expect(open(" /")).toBeNull();
  });

  it("opens @ at the start or after whitespace, with multiword queries", () => {
    expect(open("@")).toEqual({ id: "mention", query: "", offset: 0 });
    expect(open("see @Run")).toEqual({ id: "mention", query: "Run", offset: 4 });
    expect(open("see @Release plan")).toEqual({ id: "mention", query: "Release plan", offset: 4 });
    expect(open("see\n@Ana")).toEqual({ id: "mention", query: "Ana", offset: 4 });
  });

  it("keeps accents, punctuation and non-Latin text in a query", () => {
    expect(open("@Ñandú v2.1")?.query).toBe("Ñandú v2.1");
    expect(open("@日本語")?.query).toBe("日本語");
    expect(open("#número_1")?.query).toBe("número_1");
    expect(open("#año-nuevo")?.query).toBe("año-nuevo");
  });

  it("keeps an email literal", () => {
    expect(open("write a@b.co")).toBeNull();
    expect(open("write me@")).toBeNull();
    expect(open("name@example.com and")).toBeNull();
  });

  it("keeps URLs literal", () => {
    expect(open("https://x.com/#section")).toBeNull();
    expect(open("see https://x.com/@user")).toBeNull();
    expect(open("go to example.com/#top")).toBeNull();
  });

  it("keeps escaped triggers literal", () => {
    expect(open("\\@Ana")).toBeNull();
    expect(open("a \\#tag")).toBeNull();
    expect(open("\\/")).toBeNull();
    expect(open("a \\\\@Ana")).toBeNull();
  });

  it("opens # only after a first letter or digit, and never for several hashes", () => {
    expect(open("#")).toBeNull();
    expect(open("# ")).toBeNull();
    expect(open("#l")).toEqual({ id: "tag", query: "l", offset: 0 });
    expect(open("a #launch")).toEqual({ id: "tag", query: "launch", offset: 2 });
    expect(open("##l")).toBeNull();
    expect(open("##")).toBeNull();
    expect(open("#######x")).toBeNull();
    expect(open("#-x")).toBeNull();
    expect(open("#a b")).toBeNull();
  });

  it("does not offer colors or numeric-only tags unless asked", () => {
    expect(open("#ff00aa")).toBeNull();
    expect(open("#FF00AA80")).toBeNull();
    expect(open("#123")).toBeNull();
    expect(open("#facade")?.query).toBe("facade");
    expect(open("#abc")?.query).toBe("abc");
    expect(open("#v2")?.query).toBe("v2");
    expect(detectTrigger("#2026", defaultTriggers({ allowNumericTags: true }))?.query).toBe("2026");
  });

  it("opens [[ for the document picker", () => {
    expect(open("[[")).toEqual({ id: "wiki", query: "", offset: 0 });
    expect(open("see [[Run book")).toEqual({ id: "wiki", query: "Run book", offset: 4 });
    expect(open("see [[Run]] ")).toBeNull();
  });

  it("closes on a leading or doubled space, on too long a query, and next to an atom", () => {
    expect(open("@ Ana")).toBeNull();
    expect(open("@Ana  Bell")).toBeNull();
    expect(open(`@${"a".repeat(61)}`)).toBeNull();
    expect(open(`@${ATOM_CHAR}x`)).toBeNull();
    expect(open(`${ATOM_CHAR}@x`)).toBeNull();
  });

  it("lets the trigger nearest the caret win", () => {
    expect(open("#tag @Ana")?.id).toBe("mention");
    expect(open("@Ana #launch")?.id).toBe("tag");
  });

  it("serves a host-defined trigger", () => {
    const custom = [{ id: "issue", char: "!", minQuery: 1 }];
    expect(detectTrigger("fix !12", custom)?.query).toBe("12");
    expect(detectTrigger("fix !", custom)).toBeNull();
  });
});

describe("isEscapedAt", () => {
  it("counts backslashes", () => {
    expect(isEscapedAt("\\@", 1)).toBe(true);
    expect(isEscapedAt("\\\\@", 2)).toBe(false);
    expect(isEscapedAt("\\\\\\@", 3)).toBe(true);
    expect(isEscapedAt("@", 0)).toBe(false);
  });
});

describe("isEligibleTag", () => {
  it("applies the tag grammar", () => {
    expect(isEligibleTag("launch")).toBe(true);
    expect(isEligibleTag("q4-plan_b")).toBe(true);
    expect(isEligibleTag("")).toBe(false);
    expect(isEligibleTag("-x")).toBe(false);
    expect(isEligibleTag("a.b")).toBe(false);
    expect(isEligibleTag("a b")).toBe(false);
    expect(isEligibleTag("42")).toBe(false);
    expect(isEligibleTag("42", { allowNumericOnly: true })).toBe(true);
  });
});

describe("isSafeHref and isSafeImageSrc", () => {
  it("accepts http, https and mailto links only", () => {
    expect(isSafeHref("https://example.com/a?b=1#c")).toBe(true);
    expect(isSafeHref("http://example.com")).toBe(true);
    expect(isSafeHref("mailto:ana@example.com")).toBe(true);
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:1",
      "data:text/html,x",
      "vbscript:x",
      "file:///etc/passwd",
      "example.com",
      "/path",
      "",
      "https://a b",
      'https://x/"y',
    ]) {
      expect(isSafeHref(bad), bad).toBe(false);
    }
  });

  it("accepts http and https images only", () => {
    expect(isSafeImageSrc("https://example.com/a.png")).toBe(true);
    expect(isSafeImageSrc("mailto:a@b.co")).toBe(false);
    expect(isSafeImageSrc("data:image/png;base64,AAAA")).toBe(false);
  });
});

const item = (
  id: string,
  label: string,
  aliases: string[] = [],
  syntax?: string,
): EditorCommandItem => ({
  id: id as EditorCommandItem["id"],
  group: "text",
  label,
  description: "",
  aliases,
  syntax,
  kind: "block",
});

describe("filterCommands", () => {
  const items = [
    item("text", "Text", ["paragraph"]),
    item("heading-1", "Heading 1", ["h1", "title"], "# "),
    item("heading-2", "Heading 2", ["h2"], "## "),
    item("todo-list", "To-do list", ["checkbox", "task"], "- [ ] "),
    item("code-block", "Code block", ["snippet"], "```"),
    item("link-document", "Título del documento", ["wiki"]),
  ];

  it("keeps catalog order for an empty query", () => {
    expect(filterCommands(items, "").map((entry) => entry.id)).toEqual(
      items.map((entry) => entry.id),
    );
    expect(filterCommands(items, "   ")).toHaveLength(items.length);
  });

  it("matches name, alias and typed syntax", () => {
    expect(filterCommands(items, "head").map((entry) => entry.id)).toEqual([
      "heading-1",
      "heading-2",
    ]);
    expect(filterCommands(items, "h2").map((entry) => entry.id)).toEqual(["heading-2"]);
    expect(filterCommands(items, "checkbox").map((entry) => entry.id)).toEqual(["todo-list"]);
    expect(filterCommands(items, "```").map((entry) => entry.id)).toEqual(["code-block"]);
    expect(filterCommands(items, "##").map((entry) => entry.id)).toEqual(
      ["heading-1", "heading-2"].slice(1),
    );
  });

  it("requires every word and ignores case and accents", () => {
    expect(filterCommands(items, "heading 2").map((entry) => entry.id)).toEqual(["heading-2"]);
    expect(filterCommands(items, "HEADING 3")).toEqual([]);
    expect(filterCommands(items, "titulo").map((entry) => entry.id)).toEqual(["link-document"]);
    expect(normalizeSearch("  Título ")).toBe("titulo");
  });

  it("ranks a name that starts with the query above an alias", () => {
    const ranked = filterCommands(
      [item("a", "Add task", ["x"]), item("b", "Todo", ["task"])],
      "task",
    );
    expect(ranked.map((entry) => entry.id)).toEqual(["a", "b"]);
  });
});

describe("computePopupPlacement", () => {
  const viewport = { width: 1000, height: 800 };
  const size = { width: 320, height: 300 };

  it("opens below the caret when it fits", () => {
    const placement = computePopupPlacement({ left: 100, top: 100, bottom: 120 }, size, viewport);
    expect(placement).toMatchObject({ side: "below", left: 100, top: 126 });
  });

  it("flips above near the bottom edge", () => {
    const placement = computePopupPlacement({ left: 100, top: 700, bottom: 720 }, size, viewport);
    expect(placement.side).toBe("above");
    expect(placement.top).toBe(700 - 6 - 300);
    expect(placement.top + size.height).toBeLessThanOrEqual(700);
  });

  it("clamps horizontally near the right and left edges", () => {
    const right = computePopupPlacement({ left: 990, top: 100, bottom: 120 }, size, viewport);
    expect(right.left).toBe(1000 - 320 - 8);
    const left = computePopupPlacement({ left: -50, top: 100, bottom: 120 }, size, viewport);
    expect(left.left).toBe(8);
  });

  it("uses the bigger side and limits the height when neither fits", () => {
    const tall = { width: 320, height: 600 };
    const placement = computePopupPlacement({ left: 10, top: 380, bottom: 400 }, tall, {
      width: 1000,
      height: 500,
    });
    expect(placement.side).toBe("above");
    expect(placement.maxHeight).toBe(380 - 6 - 8);
    expect(placement.top).toBeGreaterThanOrEqual(8);
  });

  it("never leaves the popup past the top or bottom margin", () => {
    for (const top of [0, 8, 50, 400, 750, 790]) {
      for (const height of [40, 300, 900]) {
        const placement = computePopupPlacement(
          { left: 5, top, bottom: top + 20 },
          { width: 320, height },
          viewport,
        );
        const shown = Math.min(height, placement.maxHeight);
        expect(placement.top).toBeGreaterThanOrEqual(0);
        expect(placement.top + shown).toBeLessThanOrEqual(viewport.height);
      }
    }
  });

  it("fits a viewport narrower than the popup", () => {
    const placement = computePopupPlacement({ left: 200, top: 10, bottom: 30 }, size, {
      width: 200,
      height: 800,
    });
    expect(placement.left).toBe(8);
  });
});
