import { describe, expect, it } from "vitest";
import {
  USERNAME_MAX,
  commentMentions,
  isUsername,
  normalizeUsername,
  numberedUsername,
  suggestUsername,
} from "../index";

describe("suggestUsername", () => {
  it.each([
    ["Cristian Sotomayor", "cristian.sotomayor"],
    ["  José  Núñez-Ruiz ", "jose.nunez.ruiz"],
    ["ana_maria", "ana.maria"],
    ["李明", "member"],
    ["", "member"],
  ])("turns %j into %j", (name, handle) => {
    expect(suggestUsername(name)).toBe(handle);
    expect(isUsername(handle)).toBe(true);
  });

  it("stays valid when a long name is cut, even at a separator", () => {
    for (let length = 28; length <= 36; length += 1) {
      expect(isUsername(suggestUsername(`.${"a".repeat(length)} bcd`))).toBe(true);
    }
  });
});

describe("isUsername", () => {
  it.each(["a", "ana.maria", "x-1_2", "a".repeat(USERNAME_MAX)])("accepts %j", (value) => {
    expect(isUsername(value)).toBe(true);
  });
  it.each(["", ".ana", "ana.", "Ana", "ana maria", "josé", "a".repeat(USERNAME_MAX + 1)])(
    "refuses %j",
    (value) => {
      expect(isUsername(value)).toBe(false);
    },
  );
});

it("reads a typed handle with or without the @", () => {
  expect(normalizeUsername(" @Ana.Maria ")).toBe("ana.maria");
});

it("numbers a taken handle without passing the length limit", () => {
  expect([1, 2, 10].map((attempt) => numberedUsername("ana", attempt))).toEqual([
    "ana",
    "ana2",
    "ana10",
  ]);
  expect(numberedUsername("a".repeat(USERNAME_MAX), 12)).toHaveLength(USERNAME_MAX);
});

describe("commentMentions", () => {
  const typed = (body: string) => commentMentions(body).usernames;

  it("reads picked members by id and never their link text", () => {
    expect(commentMentions("Hi [@ana](rumik-member:m1) and @bob.")).toMatchObject({
      memberIds: ["m1"],
      usernames: ["bob"],
    });
  });

  it("reads typed handles once, in any case, without the sentence's punctuation", () => {
    expect(typed("@Ana.Maria, see @ana.maria. (@bob) **@carol**")).toEqual([
      "ana.maria",
      "bob",
      "carol",
    ]);
  });

  it.each([
    "mail ana@example.com",
    "https://medium.com/@ana/post",
    "install @types/node",
    "`@ana`",
    "```\n@ana\n```",
    "@@ana",
    "@josé",
  ])("finds nobody in %j", (body) => {
    expect(typed(body)).toEqual([]);
  });
});
