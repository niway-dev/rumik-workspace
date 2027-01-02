import { describe, expect, it } from "vitest";
import {
  addDocsView,
  freeIssueDocSlots,
  newDocTitleFromSearch,
  rumikDocLink,
  type AddDocsInput,
} from "../add-docs";
import type { SpecDocCandidate } from "../explorer";
import { MAX_ISSUE_DOC_IDS } from "../issue-docs";

const doc = (
  number: number,
  title: string,
  extra: Partial<SpecDocCandidate> = {},
): SpecDocCandidate => ({
  id: `d${number}`,
  key: `DOC-${number}`,
  title,
  source: "team",
  teamId: "dev",
  folderPath: [],
  tags: [],
  ...extra,
});

const candidates: SpecDocCandidate[] = [
  doc(1, "Tiered sync", { folderPath: ["Specs"], tags: ["spec", "sync"] }),
  doc(2, "Why we left CRDTs", { folderPath: ["ADRs"], tags: ["adr"] }),
  doc(3, "Sincronización diaria", { folderPath: ["Specs", "Sync"], tags: ["sync"] }),
  doc(4, "Loose notes"),
  doc(12, "Handbook", { source: "workspace", teamId: undefined, folderPath: ["Handbook"] }),
  doc(20, "API limits", { source: "shared", teamId: "design" }),
];

const view = (input: Partial<AddDocsInput> = {}) =>
  addDocsView({
    candidates,
    linkedIds: [],
    selected: "all",
    search: "",
    teamNames: { dev: "Dev", design: "Design" },
    workspaceSlug: "acme",
    ...input,
  });

const counts = (input?: Partial<AddDocsInput>) => {
  const result = view(input);
  return Object.fromEntries(
    [...result.places, ...result.tags].map((entry) => [entry.id, entry.count]),
  );
};

const found = (search: string, input: Partial<AddDocsInput> = {}) =>
  view({ search, ...input })
    .groups.flatMap((group) => group.rows.map((row) => row.doc.id))
    .sort();

describe("addDocsView: the left column", () => {
  it("counts the documents under each entry, attached ones included", () => {
    expect(counts({ linkedIds: ["d1", "d12"] })).toEqual({
      all: 6,
      team: 4,
      workspace: 1,
      shared: 1,
      "tag:sync": 2,
      "tag:adr": 1,
      "tag:spec": 1,
    });
  });

  it("orders tags by total count, then name, and searching does not reorder them", () => {
    const order = ["tag:sync", "tag:adr", "tag:spec"];
    expect(view().tags.map((entry) => entry.id)).toEqual(order);
    expect(view({ search: "crdts" }).tags.map((entry) => entry.id)).toEqual(order);
  });

  it("counts matches while searching and keeps an entry at 0", () => {
    expect(counts({ search: "crdts" })).toEqual({
      all: 1,
      team: 1,
      workspace: 0,
      shared: 0,
      "tag:sync": 0,
      "tag:adr": 1,
      "tag:spec": 0,
    });
  });

  it("hides an entry that holds no document at all", () => {
    const result = view({ candidates: [doc(1, "Only mine")] });
    expect(result.places.map((entry) => entry.id)).toEqual(["all", "team"]);
    expect(result.tags).toEqual([]);
  });
});

describe("addDocsView: rows and groups", () => {
  it("groups All by the issue's team, then the workspace, then shared documents", () => {
    expect(view().groups.map((group) => group.kind)).toEqual(["team", "workspace", "shared"]);
  });

  it("groups a tag by where its documents live", () => {
    const result = view({ selected: "tag:sync" });
    expect(result.groups.map((group) => group.kind)).toEqual(["team"]);
    expect(result.groups[0]?.rows.map((row) => row.doc.id)).toEqual(["d1", "d3"]);
  });

  it("groups one team by folder, nested ones apart and documents outside a folder last", () => {
    expect(view({ selected: "team" }).groups.map((group) => group.folderPath)).toEqual([
      ["ADRs"],
      ["Specs"],
      ["Specs", "Sync"],
      [],
    ]);
  });

  it("marks the documents already on the issue", () => {
    const rows = view({ linkedIds: ["d2"] }).groups.flatMap((group) => group.rows);
    expect(rows.filter((row) => row.attached).map((row) => row.doc.id)).toEqual(["d2"]);
  });

  it("falls back to All when the selected entry is gone", () => {
    expect(view({ selected: "tag:gone" }).selected).toBe("all");
  });
});

describe("addDocsView: search", () => {
  it("ignores case and accents", () => {
    expect(found("SINCRONIZACION")).toEqual(["d3"]);
    expect(found("sincronización")).toEqual(["d3"]);
  });

  it("matches the document number with or without DOC", () => {
    expect(found("DOC-12")).toEqual(["d12"]);
    expect(found("12")).toEqual(["d12"]);
    expect(found("doc 12")).toEqual(["d12"]);
  });

  it("matches every word across title, number, folder and tag", () => {
    expect(found("sync specs")).toEqual(["d1", "d3"]);
    expect(found("sincro specs/sync #sync")).toEqual(["d3"]);
    expect(found("sync adrs")).toEqual([]);
  });

  it("matches a shared document by title, number and source team name", () => {
    expect(found("design limits")).toEqual(["d20"]);
    expect(found("20")).toEqual(["d20"]);
  });

  it("applies inside the selected entry and reports the matches in All", () => {
    const result = view({ selected: "workspace", search: "sync" });
    expect(result.empty).toBe("entry");
    expect(result.matchesInAll).toBe(2);
    expect(result.groups).toEqual([]);
  });

  it("says when there is nothing anywhere", () => {
    expect(view({ search: "nothing like this" }).empty).toBe("all");
    expect(view({ candidates: [] }).empty).toBe("all");
  });
});

describe("addDocsView: a pasted document link", () => {
  it("matches its document in every entry", () => {
    const search = "https://app.rumik.dev/w/acme/team/DEV/docs?doc=d2&tab=editor";
    const result = view({ search, selected: "workspace" });
    expect(result.selected).toBe("workspace");
    expect(result.groups.flatMap((group) => group.rows.map((row) => row.doc.id))).toEqual(["d2"]);
    expect(Object.values(counts({ search }))).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(result.unavailableLink).toBe(false);
  });

  it.each([
    ["an unknown document", "/w/acme/docs?doc=secret&tab=editor"],
    ["another workspace", "/w/other/docs?doc=d2&tab=editor"],
  ])("says no more than that it cannot be attached for %s", (_case, search) => {
    const result = view({ search });
    expect(result.unavailableLink).toBe(true);
    expect(result.groups).toEqual([]);
    expect(result.matchesInAll).toBe(0);
  });

  it("reads only Rumik document links", () => {
    expect(rumikDocLink("/w/acme/docs?doc=d2")).toEqual({ slug: "acme", docId: "d2" });
    expect(rumikDocLink("https://example.com/docs?doc=d2")).toBeNull();
    expect(rumikDocLink("sync")).toBeNull();
  });
});

describe("the title of a new document", () => {
  it("is the search text, unless it is a link or a document key", () => {
    expect(newDocTitleFromSearch("  Retry policy ")).toBe("Retry policy");
    expect(newDocTitleFromSearch("DOC-12")).toBe("");
    expect(newDocTitleFromSearch("https://example.com/x")).toBe("");
    expect(newDocTitleFromSearch("/w/acme/docs?doc=d2")).toBe("");
  });
});

describe("freeIssueDocSlots", () => {
  it("counts the spec of an issue with no document as one more place", () => {
    expect(freeIssueDocSlots({})).toBe(MAX_ISSUE_DOC_IDS + 1);
    expect(freeIssueDocSlots({ specDocId: "d1" })).toBe(MAX_ISSUE_DOC_IDS);
    expect(freeIssueDocSlots({ specDocId: null, docIds: ["d1"] })).toBe(MAX_ISSUE_DOC_IDS - 1);
  });
});
