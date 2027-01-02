import { describe, expect, it } from "vitest";
import {
  buildExplorerSections,
  canCompactTree,
  compactTree,
  defaultNewDocSection,
  docKey,
  extractOutline,
  recentDocs,
  specDocCandidates,
  type DocFolderRow,
  type DocGrantRow,
  type DocRow,
  type TreeNode,
} from "../index";

const folder = (id: string, name: string, parent?: string, scopeKey = "ws"): DocFolderRow => ({
  id,
  scopeKey,
  name,
  sortKey: name.toLowerCase(),
  ...(parent === undefined ? {} : { parentFolderId: parent }),
});

const doc = (id: string, number: number, title: string, extra: Partial<DocRow> = {}): DocRow => ({
  id,
  number,
  scopeKey: "ws",
  title,
  status: "draft",
  ownerMemberId: "m1",
  tags: [],
  ...extra,
});

const names = (nodes: TreeNode[]): string[] =>
  nodes.map((node) => (node.kind === "folder" ? `${node.label}/` : node.label));

describe("docKey", () => {
  it("writes the immutable workspace-wide key", () => {
    expect(docKey(42)).toBe("DOC-42");
  });
});

describe("buildExplorerSections", () => {
  const folders = [
    folder("f-eng", "Engineering"),
    folder("f-adr", "ADR", "f-eng"),
    folder("f-design", "Design", undefined, "team:t1"),
  ];
  const docs = [
    doc("d-root", 1, "Welcome"),
    doc("d-adr", 2, "Use Convex", { folderId: "f-adr" }),
    doc("d-team", 3, "Team notes", { scopeKey: "team:t1", folderId: "f-design" }),
    doc("d-draft", 4, "My draft", { scopeKey: "user:m1" }),
    doc("d-old", 5, "Archived", { archivedAt: 9 }),
    doc("d-other-draft", 6, "Not mine", { scopeKey: "user:m2" }),
  ];
  const grants: DocGrantRow[] = [
    {
      id: "g1",
      docId: "d-x",
      scopeKey: "team:t1",
      sourceTeamId: "t2",
      granteeTeamId: "t1",
      role: "view",
      docNumber: 42,
      docTitle: "Shared spec",
      docStatus: "published",
    },
    {
      id: "g2",
      docId: "d-y",
      scopeKey: "team:t1",
      sourceTeamId: "t2",
      granteeTeamId: "t1",
      role: "edit",
      docNumber: 43,
      docTitle: "",
      docStatus: "revoked",
      archivedAt: 5,
    },
  ];
  const teams = [{ id: "t1", name: "Dev", key: "DEV" }];
  const sections = buildExplorerSections({
    folders: [...folders, { ...folder("f-arch", "Archived folder"), archivedAt: 1 }],
    docs,
    grants,
    teams,
    memberId: "m1",
    teamNames: { t2: "Design" },
  });

  it("returns the four sections in order: workspace, team, shared, my drafts", () => {
    expect(sections.map((section) => [section.kind, section.title])).toEqual([
      ["workspace", "WORKSPACE"],
      ["team", "DEV"],
      ["shared", "SHARED WITH DEV"],
      ["drafts", "PRIVATE"],
    ]);
  });

  it("nests docs in folders, folders before docs, and hides archived rows", () => {
    expect(names(sections[0]?.nodes ?? [])).toEqual(["Engineering/", "Welcome"]);
    const engineering = sections[0]?.nodes[0];
    expect(engineering?.kind === "folder" ? names(engineering.children) : []).toEqual(["ADR/"]);
  });

  it("keeps each scope to its own rows and a draft to its owner", () => {
    expect(names(sections[1]?.nodes ?? [])).toEqual(["Design/"]);
    expect(names(sections[3]?.nodes ?? [])).toEqual(["My draft"]);
  });

  it("lists active grants as minimal shell rows and drops revoked ones", () => {
    const shared = sections[2]?.nodes ?? [];
    expect(shared).toHaveLength(1);
    expect(shared[0]).toMatchObject({
      kind: "shared",
      id: "d-x",
      label: "Shared spec",
      sourceLabel: "Design (shared)",
      role: "view",
      number: 42,
    });
  });

  it("carries the key and status on a doc leaf", () => {
    const welcome = sections[0]?.nodes[1];
    expect(welcome).toMatchObject({ kind: "doc", id: "d-root", key: "DOC-1", status: "draft" });
  });

  it("orders sibling folders by fractional sort key code units, not locale", () => {
    const built = buildExplorerSections({
      folders: [
        { id: "f-aa", scopeKey: "ws", name: "aa", sortKey: "aa" },
        { id: "f-aZ", scopeKey: "ws", name: "aZ", sortKey: "aZ" },
      ],
      docs: [],
      grants: [],
      teams: [],
      memberId: "m1",
    });
    expect(names(built[0]?.nodes ?? [])).toEqual(["aZ/", "aa/"]);
  });
});

describe("compactTree (a/b)", () => {
  const nodes = (): TreeNode[] => [
    {
      kind: "folder",
      id: "a",
      label: "a",
      children: [
        {
          kind: "folder",
          id: "b",
          label: "b",
          children: [{ kind: "doc", id: "d1", label: "Leaf", key: "DOC-1", status: "draft" }],
        },
      ],
    },
    {
      kind: "folder",
      id: "c",
      label: "c",
      children: [
        { kind: "folder", id: "e", label: "e", children: [] },
        { kind: "doc", id: "d2", label: "Two", key: "DOC-2", status: "draft" },
      ],
    },
  ];

  it("merges a folder whose only child is a folder into `a/b`", () => {
    const compact = compactTree(nodes());
    expect(compact[0]).toMatchObject({ kind: "folder", id: "b", label: "a/b" });
    expect(compact[0]).toMatchObject({
      chain: [
        { id: "a", name: "a" },
        { id: "b", name: "b" },
      ],
    });
  });

  it("keeps a folder that holds a doc or several children as it is", () => {
    expect(compactTree(nodes())[1]).toMatchObject({ id: "c", label: "c" });
  });

  it("says whether there is a chain to join, at any depth", () => {
    expect(canCompactTree(nodes())).toBe(true);
    expect(canCompactTree(nodes().slice(1))).toBe(false);
    expect(canCompactTree([{ kind: "folder", id: "top", label: "top", children: nodes() }])).toBe(
      true,
    );
  });
});

describe("buildExplorerSections sort", () => {
  const folders = [folder("f-b", "Beta"), folder("f-a", "Alpha")];
  const docs = [
    doc("d-1", 1, "Apple", { updatedAt: 10 }),
    doc("d-2", 2, "Mango", { updatedAt: 30 }),
    doc("d-3", 3, "Zebra", { updatedAt: 20 }),
    doc("d-4", 4, "Cherry"),
    doc("d-5", 5, "Banana"),
    doc("d-6", 6, "Older inside", { folderId: "f-a", updatedAt: 1 }),
    doc("d-7", 7, "Newer inside", { folderId: "f-a", updatedAt: 2 }),
  ];
  const teams = [{ id: "t1", name: "Core", key: "core" }];
  const grant = (id: string, title: string): DocGrantRow => ({
    id,
    docId: id,
    scopeKey: "team:t1",
    sourceTeamId: "t2",
    granteeTeamId: "t1",
    role: "view",
    docNumber: 40,
    docTitle: title,
    docStatus: "published",
  });
  const build = (sort?: "name" | "updated") =>
    buildExplorerSections({
      folders,
      docs,
      grants: [grant("g-z", "Zulu"), grant("g-a", "Able")],
      teams,
      memberId: "m1",
      ...(sort === undefined ? {} : { sort }),
    });
  const workspace = (sort?: "name" | "updated") => build(sort)[0]?.nodes ?? [];

  it("orders docs by name when no sort is asked, as before", () => {
    expect(names(workspace())).toEqual([
      "Alpha/",
      "Beta/",
      "Apple",
      "Banana",
      "Cherry",
      "Mango",
      "Zebra",
    ]);
    expect(names(workspace("name"))).toEqual(names(workspace()));
  });

  it("orders docs by last edit, newest first, and keeps the folders first and by name", () => {
    const nodes = workspace("updated");
    expect(names(nodes)).toEqual([
      "Alpha/",
      "Beta/",
      "Mango",
      "Zebra",
      "Apple",
      "Banana",
      "Cherry",
    ]);
    const alpha = nodes[0];
    expect(alpha?.kind === "folder" ? names(alpha.children) : []).toEqual([
      "Newer inside",
      "Older inside",
    ]);
  });

  it("keeps shared docs by name: a grant carries no edit time", () => {
    const shared = build("updated").find((section) => section.kind === "shared");
    expect(names(shared?.nodes ?? [])).toEqual(["Able", "Zulu"]);
  });
});

describe("extractOutline", () => {
  it("lists headings with their level, in order, from a ProseMirror document", () => {
    const content = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Intro" }] },
        { type: "paragraph", content: [{ type: "text", text: "body" }] },
        {
          type: "heading",
          attrs: { level: 2 },
          content: [
            { type: "text", text: "Why " },
            { type: "text", text: "Convex", marks: [{ type: "bold" }] },
          ],
        },
        { type: "heading", attrs: { level: 3 }, content: [] },
      ],
    };
    expect(extractOutline(content)).toEqual([
      { level: 1, text: "Intro" },
      { level: 2, text: "Why Convex" },
    ]);
  });

  it("tolerates a missing or malformed body", () => {
    expect(extractOutline(null)).toEqual([]);
    expect(extractOutline("x")).toEqual([]);
    expect(extractOutline({ type: "doc" })).toEqual([]);
  });
});

describe("specDocCandidates", () => {
  const folders = [
    folder("f-root", "Specs", undefined, "team:t1"),
    folder("f-child", "Sync", "f-root", "team:t1"),
    folder("f-ws", "Handbook", undefined, "ws"),
  ];
  const docs = [
    doc("w", 1, "Workspace spec", {
      folderId: "f-ws",
      tags: ["Guide", "sync"],
      inlineTags: ["sync", "hot"],
    }),
    doc("t", 2, "Team spec", { scopeKey: "team:t1", folderId: "f-child" }),
    doc("o", 3, "Other team", { scopeKey: "team:t2" }),
    doc("u", 4, "Draft", { scopeKey: "user:m1" }),
    doc("a", 5, "Archived", { archivedAt: 1 }),
  ];
  const grants: DocGrantRow[] = [
    {
      id: "g",
      docId: "o2",
      scopeKey: "team:t1",
      sourceTeamId: "t2",
      granteeTeamId: "t1",
      role: "view",
      docNumber: 9,
      docTitle: "Granted",
      docStatus: "published",
    },
  ];

  it("offers only what the issue's whole team can read: ws, its team, its active grants", () => {
    const out = specDocCandidates({ docs, grants, folders, teamId: "t1" });
    expect(out.map((candidate) => [candidate.id, candidate.source])).toEqual([
      ["w", "workspace"],
      ["t", "team"],
      ["o2", "shared"],
    ]);
    expect(out[0]).toMatchObject({ key: "DOC-1", title: "Workspace spec" });
  });

  it("carries the team, the folder path and the combined tags", () => {
    const out = specDocCandidates({ docs, grants, folders, teamId: "t1" });
    expect(out[0]).toEqual({
      id: "w",
      key: "DOC-1",
      title: "Workspace spec",
      source: "workspace",
      folderPath: ["Handbook"],
      tags: ["guide", "sync", "hot"],
    });
    expect(out[1]).toMatchObject({
      id: "t",
      source: "team",
      teamId: "t1",
      folderPath: ["Specs", "Sync"],
      tags: [],
    });
    expect(out[2]).toMatchObject({
      id: "o2",
      source: "shared",
      teamId: "t2",
      folderPath: [],
      tags: [],
    });
  });
});

describe("defaultNewDocSection", () => {
  const section = (kind: "workspace" | "team" | "shared" | "drafts") => ({
    kind,
    title: kind,
    scopeKey: kind,
    nodes: [],
  });

  it("on a team's Docs prefers the team, then the member's drafts, then the workspace", () => {
    const all = [section("workspace"), section("team"), section("shared"), section("drafts")];
    const inTeam = { inTeam: true };
    expect(defaultNewDocSection(all, inTeam)?.kind).toBe("team");
    expect(
      defaultNewDocSection(
        all.filter((entry) => entry.kind !== "team"),
        inTeam,
      )?.kind,
    ).toBe("drafts");
    expect(defaultNewDocSection([section("workspace"), section("shared")], inTeam)?.kind).toBe(
      "workspace",
    );
  });

  it("on Workspace Docs files into the member's drafts even when teams are listed", () => {
    const all = [section("workspace"), section("team"), section("drafts")];
    expect(defaultNewDocSection(all, { inTeam: false })?.kind).toBe("drafts");
  });

  it("never picks a shared section", () => {
    expect(defaultNewDocSection([section("shared")], { inTeam: true })).toBeUndefined();
  });
});

describe("recentDocs", () => {
  const row = (number: number, updatedAt?: number, archivedAt?: number): DocRow => ({
    id: `d${number}`,
    number,
    scopeKey: "ws",
    title: `Doc ${number}`,
    status: "draft",
    ownerMemberId: "m1",
    tags: [],
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(archivedAt === undefined ? {} : { archivedAt }),
  });

  it("lists the latest updated docs first, without the archived ones", () => {
    const docs = [row(1, 10), row(2, 30), row(3, 20), row(4, 99, 100), row(5)];
    expect(recentDocs(docs).map((doc) => doc.number)).toEqual([2, 3, 1, 5]);
  });

  it("stops at eight", () => {
    const docs = Array.from({ length: 12 }, (_, i) => row(i + 1, i));
    expect(recentDocs(docs).map((doc) => doc.number)).toEqual([12, 11, 10, 9, 8, 7, 6, 5]);
  });
});
