import { describe, expect, it } from "vitest";
import { normalizeDocTags } from "@rumik/domain/docs";
import {
  folderNameLower,
  slugFromTitle,
  validateDocIcon,
  validateDocTags,
  validateDocTitle,
  validateFolderName,
} from "../convex/lib/docNames";

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code;
  }
  return undefined;
};

describe("validateFolderName", () => {
  it("returns the NFC form", () => {
    expect(validateFolderName("Café")).toBe("Café");
  });

  it("trims nothing silently: leading and trailing spaces are refused", () => {
    expect(code(() => validateFolderName(" a"))).toBe("VALIDATION");
    expect(code(() => validateFolderName("a "))).toBe("VALIDATION");
  });

  it.each([
    "",
    ".",
    "..",
    ".hidden",
    "trailing.",
    "a/b",
    "a\\b",
    "a\u0000b",
    "a\nb",
    "CON",
    "con",
    "Nul.txt",
    "nul .txt",
    "aux  .md",
    "COM1",
    "lpt9",
    "x".repeat(81),
  ])("refuses %j", (name) => {
    expect(code(() => validateFolderName(name))).toBe("VALIDATION");
  });

  it.each(["Specs", "Q3 plan", "日本語", "COM10", "console", "a.b", "v1.2"])(
    "accepts %j",
    (name) => {
      expect(validateFolderName(name)).toBe(name.normalize("NFC"));
    },
  );

  it("lowercases the NFC form for the sibling index", () => {
    expect(folderNameLower("Café")).toBe("café");
    expect(folderNameLower("Café")).toBe("café");
  });
});

describe("validateDocTitle and slugFromTitle", () => {
  it("accepts 1 to 200 characters after trimming", () => {
    expect(validateDocTitle("  Launch plan ")).toBe("Launch plan");
    expect(code(() => validateDocTitle("   "))).toBe("VALIDATION");
    expect(code(() => validateDocTitle("x".repeat(201)))).toBe("VALIDATION");
  });

  it("derives a kebab-case ASCII slug of at most 80 characters", () => {
    expect(slugFromTitle("Launch Plan: Q3 / 2027!")).toBe("launch-plan-q3-2027");
    expect(slugFromTitle("Café Crème")).toBe("cafe-creme");
    expect(slugFromTitle("日本語")).toBe("doc");
    expect(slugFromTitle("a".repeat(120)).length).toBe(80);
    expect(slugFromTitle("---x---")).toBe("x");
  });
});

describe("validateDocTags", () => {
  it("normalizes, deduplicates and keeps order", () => {
    expect(validateDocTags([" Design ", "api", "design"])).toEqual(["design", "api"]);
  });
  // The client shows a tag before the server answers, with its own copy of this normalization.
  it("stores a valid list exactly as the client's normalizeDocTags writes it", () => {
    const typed = [" HR ", "Onboarding", "hr", "Año_2", "a-b"];
    expect(validateDocTags(typed)).toEqual(normalizeDocTags(typed));
  });
  it("refuses more than 12 tags, empty tags and long tags", () => {
    expect(code(() => validateDocTags(Array.from({ length: 13 }, (_, i) => `t${i}`)))).toBe(
      "VALIDATION",
    );
    expect(code(() => validateDocTags([""]))).toBe("VALIDATION");
    expect(code(() => validateDocTags(["x".repeat(33)]))).toBe("VALIDATION");
    expect(code(() => validateDocTags(["has space"]))).toBe("VALIDATION");
  });
});

describe("validateDocIcon", () => {
  it.each(["file-text", "📘", "x".repeat(32)])("accepts %j", (icon) => {
    expect(validateDocIcon(icon)).toBe(icon);
  });
  it.each(["", "two words", "x".repeat(33), "📘📘", "Bad_Token"])("refuses %j", (icon) => {
    expect(code(() => validateDocIcon(icon))).toBe("VALIDATION");
  });
});
