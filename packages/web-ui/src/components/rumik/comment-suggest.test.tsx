import { describe, expect, it } from "vitest";
import { filterSuggestions, findTrigger, insertSuggestion } from "./comment-suggest";

describe("findTrigger", () => {
  it("finds an @ at the start or after a space", () => {
    expect(findTrigger("@An", 3)).toEqual({ kind: "person", start: 0, query: "An" });
    expect(findTrigger("hi @An", 6)).toEqual({ kind: "person", start: 3, query: "An" });
  });

  it("ignores an @ inside a word, such as an email address", () => {
    expect(findTrigger("ana@example", 11)).toBeNull();
  });

  it("finds [[ anywhere and takes the text after it as the query", () => {
    expect(findTrigger("see [[Spec", 10)).toEqual({ kind: "document", start: 4, query: "Spec" });
    expect(findTrigger("see [[Spec]] and", 16)).toBeNull();
  });

  it("finds a # followed by a letter, never a bare # or a hex colour start", () => {
    expect(findTrigger("tag #bu", 7)).toEqual({ kind: "tag", start: 4, query: "bu" });
    expect(findTrigger("tag #", 5)).toBeNull();
    expect(findTrigger("tag #1", 6)).toBeNull();
    expect(findTrigger("a#b", 3)).toBeNull();
  });

  it("takes accented and non-Latin letters in a tag", () => {
    expect(findTrigger("tag #Diseño", 11)).toEqual({ kind: "tag", start: 4, query: "Diseño" });
    expect(findTrigger("#Ñandú", 6)).toEqual({ kind: "tag", start: 0, query: "Ñandú" });
  });

  it("only looks before the caret", () => {
    expect(findTrigger("@An and more", 3)).toEqual({ kind: "person", start: 0, query: "An" });
  });
});

describe("filterSuggestions", () => {
  const items = [
    { id: "1", label: "Ana Ruiz" },
    { id: "2", label: "Bo Chan" },
    { id: "3", label: "Anya Lee" },
  ];
  it("keeps the labels that contain the query, case-insensitively, prefix matches first", () => {
    expect(filterSuggestions(items, "AN").map((i) => i.id)).toEqual(["1", "3", "2"]);
  });
  it("finds a person by username and by a name typed without its accents", () => {
    const people = [
      { id: "1", label: "José Núñez", username: "pepe" },
      { id: "2", label: "Ana Ruiz", username: "ana.ruiz" },
    ];
    expect(filterSuggestions(people, "pep").map((i) => i.id)).toEqual(["1"]);
    expect(filterSuggestions(people, "nunez").map((i) => i.id)).toEqual(["1"]);
    expect(filterSuggestions(people, "ana.r").map((i) => i.id)).toEqual(["2"]);
  });
  it("returns at most six", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ id: String(i), label: `Tag ${i}` }));
    expect(filterSuggestions(many, "tag")).toHaveLength(6);
  });
});

describe("insertSuggestion", () => {
  it("replaces the trigger text with a mention link and moves the caret after it", () => {
    const result = insertSuggestion(
      "hi @An",
      6,
      { kind: "person", start: 3, query: "An" },
      {
        id: "m1",
        label: "Ana Ruiz",
      },
    );
    expect(result.value).toBe("hi [@Ana Ruiz](rumik-member:m1) ");
    expect(result.caret).toBe(result.value.length);
  });

  it("inserts a wiki link for a document and a hash name for a tag", () => {
    expect(
      insertSuggestion(
        "[[Sp",
        4,
        { kind: "document", start: 0, query: "Sp" },
        {
          id: "d1",
          label: "Spec",
        },
      ).value,
    ).toBe("[[Spec]] ");
    expect(
      insertSuggestion(
        "#bu",
        3,
        { kind: "tag", start: 0, query: "bu" },
        {
          id: "t1",
          label: "Needs review",
        },
      ).value,
    ).toBe("#Needs-review ");
  });

  it("keeps the text after the caret", () => {
    const result = insertSuggestion(
      "@An tail",
      3,
      { kind: "person", start: 0, query: "An" },
      {
        id: "m1",
        label: "Ana",
      },
    );
    expect(result.value).toBe("[@Ana](rumik-member:m1)  tail");
  });
});
