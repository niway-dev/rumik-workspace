import { describe, expect, it } from "vitest";
import { docsHome, type DocRow } from "../index";

const doc = (number: number, extra: Partial<DocRow> = {}): DocRow => ({
  id: `d${number}`,
  number,
  scopeKey: "ws",
  title: `Doc ${number}`,
  status: "draft",
  ownerMemberId: "me",
  tags: [],
  ...extra,
});

const sections = [{ scopeKey: "ws" }, { scopeKey: "team:t" }, { scopeKey: "user:me" }];
const home = (docs: DocRow[]) => docsHome({ docs, sections, memberId: "me" });
const ids = (rows: DocRow[]) => rows.map((row) => row.id);

const theirs = (number: number, publishedAt: number, extra: Partial<DocRow> = {}) =>
  doc(number, { ownerMemberId: "other", publishedAt, updatedAt: 0, ...extra });

describe("docsHome", () => {
  it("takes the three latest updated docs the explorer shows", () => {
    const docs = [
      doc(1, { updatedAt: 10 }),
      doc(2, { updatedAt: 40, scopeKey: "user:me" }),
      doc(3, { updatedAt: 30, scopeKey: "team:t" }),
      doc(4, { updatedAt: 20 }),
      doc(5, { updatedAt: 90, scopeKey: "team:elsewhere" }),
      doc(6, { updatedAt: 80, archivedAt: 1 }),
    ];
    expect(ids(home(docs).recent)).toEqual(["d2", "d3", "d4"]);
  });

  it("lists up to four docs others published, newest first", () => {
    const docs = [
      // The member's own latest docs take the three cards, so none of theirs is one.
      ...[1, 2, 3].map((n) => doc(n, { updatedAt: 100 + n })),
      theirs(11, 1),
      theirs(12, 5, { scopeKey: "team:t" }),
      theirs(13, 3),
      theirs(14, 4),
      theirs(15, 2),
    ];
    expect(ids(home(docs).fromTeam)).toEqual(["d12", "d14", "d13", "d15"]);
  });

  it("leaves out own, unpublished, private, archived and unshown docs", () => {
    const docs = [
      ...[1, 2, 3].map((n) => doc(n, { updatedAt: 100 + n })),
      doc(4, { publishedAt: 9 }),
      doc(5, { ownerMemberId: "other" }),
      theirs(6, 9, { scopeKey: "user:me" }),
      theirs(7, 9, { archivedAt: 1 }),
      theirs(8, 9, { scopeKey: "team:elsewhere" }),
    ];
    expect(home(docs).fromTeam).toEqual([]);
  });

  it("does not repeat a doc that is already a card", () => {
    const docs = [
      theirs(1, 9, { updatedAt: 50 }),
      theirs(2, 8),
      doc(3, { updatedAt: 40 }),
      doc(4, { updatedAt: 30 }),
    ];
    const { recent, fromTeam } = home(docs);
    expect(ids(recent)).toEqual(["d1", "d3", "d4"]);
    expect(ids(fromTeam)).toEqual(["d2"]);
  });
});

describe("docsHome, asked twice", () => {
  it("answers the same value for the same input, so the screen and the names share one pass", () => {
    const input = { docs: [doc(1, { updatedAt: 1 })], sections, memberId: "me" };
    expect(docsHome(input)).toBe(docsHome(input));
    expect(docsHome({ ...input })).not.toBe(docsHome(input));
  });
});
