import { describe, expect, it } from "vitest";
import type { DocGrantRow, DocRow } from "@rumik/domain/docs";
import { buildKnowledgeBankRows, type KnowledgeBankExplorerInput } from "./knowledge-bank-rows";

const doc = (overrides: Partial<DocRow> & { id: string; number: number }): DocRow => ({
  scopeKey: "ws",
  title: `Doc ${overrides.number}`,
  status: "draft",
  ownerMemberId: "m1",
  tags: [],
  rev: 1,
  ...overrides,
});

const grant = (overrides: Partial<DocGrantRow> & { id: string; docId: string }): DocGrantRow => ({
  scopeKey: "team:t1",
  sourceTeamId: "t2",
  granteeTeamId: "t1",
  role: "view",
  docNumber: 9,
  docTitle: "Shared doc",
  docStatus: "published",
  ...overrides,
});

const members = [
  { id: "m1", data: { displayName: "Ada Lovelace" } },
  { id: "m2", data: { displayName: "Grace Hopper" } },
];

const readyExplorer = (
  overrides: Partial<Extract<KnowledgeBankExplorerInput, { state: "ready" }>> = {},
): Extract<KnowledgeBankExplorerInput, { state: "ready" }> => ({
  state: "ready",
  sections: [{ scopeKey: "ws" }, { scopeKey: "team:t1" }, { scopeKey: "user:m1" }],
  teams: [{ id: "t1", name: "Core" }],
  teamNames: { t1: "Core", t2: "Design" },
  docs: [
    doc({
      id: "d1",
      number: 1,
      scopeKey: "ws",
      title: "Architecture",
      status: "published",
      ownerMemberId: "m1",
      tags: ["platform"],
      inlineTags: ["launch", "platform"],
      updatedAt: 200,
    }),
    doc({
      id: "d2",
      number: 2,
      scopeKey: "team:t1",
      title: "Team guide",
      status: "in_review",
      ownerMemberId: "m2",
      tags: [],
      updatedAt: 300,
    }),
    doc({
      id: "d3",
      number: 3,
      scopeKey: "user:m1",
      title: "Private notes",
      status: "draft",
      ownerMemberId: "m1",
      tags: [],
      updatedAt: 100,
    }),
    doc({
      id: "d-out",
      number: 4,
      scopeKey: "team:other",
      title: "Outside shown sections",
      status: "published",
      ownerMemberId: "m1",
      updatedAt: 400,
    }),
  ],
  grants: [
    grant({ id: "g1", docId: "d-shared", docNumber: 12, docTitle: "Design tokens" }),
    grant({
      id: "g-dup",
      docId: "d-shared",
      granteeTeamId: "t1",
      docNumber: 12,
      docTitle: "Design tokens",
    }),
    grant({
      id: "g-own",
      docId: "d2",
      docNumber: 2,
      docTitle: "Team guide",
    }),
    grant({
      id: "g-archived",
      docId: "d-old",
      docNumber: 13,
      docTitle: "Revoked",
      archivedAt: 1,
    }),
    grant({
      id: "g-hidden-team",
      docId: "d-hidden",
      granteeTeamId: "t3",
      docNumber: 14,
      docTitle: "Other team grant",
    }),
  ],
  ...overrides,
});

describe("buildKnowledgeBankRows", () => {
  it("returns an empty list while the explorer is syncing", () => {
    expect(
      buildKnowledgeBankRows({
        explorer: { state: "syncing" },
        members,
        hits: undefined,
        query: "",
        status: "",
        tagFilter: null,
      }),
    ).toEqual([]);
  });

  it("maps own and shared rows, deduplicates grants, formats inline tags, and sorts newest first", () => {
    const rows = buildKnowledgeBankRows({
      explorer: readyExplorer(),
      members,
      hits: undefined,
      query: "",
      status: "",
      tagFilter: null,
    });
    expect(rows).toEqual([
      {
        id: "d2",
        key: "DOC-2",
        title: "Team guide",
        status: "in_review",
        scopeLabel: "Core",
        ownerName: "Grace Hopper",
        tags: [],
        updatedAt: 300,
      },
      {
        id: "d1",
        key: "DOC-1",
        title: "Architecture",
        status: "published",
        scopeLabel: "Workspace",
        ownerName: "Ada Lovelace",
        tags: ["platform", "#launch"],
        updatedAt: 200,
      },
      {
        id: "d3",
        key: "DOC-3",
        title: "Private notes",
        status: "draft",
        scopeLabel: "Private",
        ownerName: "Ada Lovelace",
        tags: [],
        updatedAt: 100,
      },
      {
        id: "d-shared",
        key: "DOC-12",
        title: "Design tokens",
        status: "published",
        scopeLabel: "Core",
        ownerName: "",
        tags: [],
        sharedFrom: "Design",
      },
    ]);
  });

  it("filters by search hits for own docs and by title or hit id for shared docs", () => {
    const byHit = buildKnowledgeBankRows({
      explorer: readyExplorer(),
      members,
      hits: [{ id: "d1" }, { id: "d-shared" }],
      query: "DOC-12",
      status: "",
      tagFilter: null,
    });
    expect(byHit.map((row) => row.id)).toEqual(["d1", "d-shared"]);

    const bySharedTitle = buildKnowledgeBankRows({
      explorer: readyExplorer(),
      members,
      hits: [],
      query: "tokens",
      status: "",
      tagFilter: null,
    });
    expect(bySharedTitle.map((row) => row.id)).toEqual(["d-shared"]);
  });

  it("does not narrow own docs before search hits arrive", () => {
    const rows = buildKnowledgeBankRows({
      explorer: readyExplorer(),
      members,
      hits: undefined,
      query: "arch",
      status: "",
      tagFilter: null,
    });
    expect(rows.map((row) => row.id)).toEqual(["d2", "d1", "d3"]);
  });

  it("filters by status", () => {
    const rows = buildKnowledgeBankRows({
      explorer: readyExplorer(),
      members,
      hits: undefined,
      query: "",
      status: "published",
      tagFilter: null,
    });
    expect(rows.map((row) => row.id)).toEqual(["d1", "d-shared"]);
  });

  it("filters by tag on own docs and keeps the clicked shared doc with its tag label", () => {
    const ownTag = buildKnowledgeBankRows({
      explorer: readyExplorer(),
      members,
      hits: undefined,
      query: "",
      status: "",
      tagFilter: { tag: "launch", docId: "d1" },
    });
    expect(ownTag.map((row) => row.id)).toEqual(["d1"]);

    const sharedTag = buildKnowledgeBankRows({
      explorer: readyExplorer(),
      members,
      hits: undefined,
      query: "",
      status: "",
      tagFilter: { tag: "tokens", docId: "d-shared" },
    });
    expect(sharedTag.map((row) => ({ id: row.id, tags: row.tags }))).toEqual([
      { id: "d-shared", tags: ["#tokens"] },
    ]);
  });
});
