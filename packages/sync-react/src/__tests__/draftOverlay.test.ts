import { projectAppearance } from "@rumik/domain/constants";
import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import { digest, makeFixture } from "../../scripts/bench-board-overlay";
import {
  buildBoard,
  draftSummary,
  isSelected,
  mergeOps,
  openChangesetOf,
  openTokenOf,
  toProjectRow,
  publishFailureCopy,
  type BoardColumn,
  type BoardInput,
  type DraftOp,
} from "../draft-overlay";

const TEAM = "team-1";
const SCOPE = `team:${TEAM}`;

const statuses = [
  { id: "s-backlog", name: "Backlog", category: "backlog", position: 1 },
  { id: "s-todo", name: "Todo", category: "unstarted", position: 2 },
  { id: "s-spec", name: "Spec Review", category: "unstarted", position: 3 },
  { id: "s-prog", name: "In Progress", category: "started", position: 4 },
  { id: "s-done", name: "Done", category: "completed", position: 5 },
] as const;

const view = (over: Record<string, unknown>) => ({
  id: "i-1",
  key: "RMK-1",
  teamId: TEAM,
  title: "Live issue",
  statusId: "s-todo",
  priority: 3,
  labelIds: ["l-1"],
  rev: 4,
  sortKey: "a0",
  ...over,
});

const base = (over: Partial<BoardInput> = {}): BoardInput => ({
  teamId: TEAM,
  defaultStatusId: "s-backlog",
  statuses: [...statuses],
  issues: [view({}), view({ id: "i-2", key: "RMK-2", title: "Second", sortKey: "a1" })] as never,
  labels: [{ id: "l-1", name: "auth", color: "#fff" }],
  members: [{ memberId: "m-1", displayName: "Cris Sotomayor", status: "active" }],
  projects: [],
  ops: [],
  ...over,
});

const op = (seq: number, over: Partial<DraftOp>): DraftOp => ({
  seq,
  opType: "update",
  targetKind: "issue",
  targetId: "i-1",
  targetScopeKey: SCOPE,
  baseRev: 4,
  patch: {},
  ...over,
});

describe("buildBoard", () => {
  it("shows one column per status, empty ones included, with live cards by sortKey", () => {
    const board = buildBoard(base());
    expect(board.map((column) => column.status.name)).toEqual([
      "Backlog",
      "Todo",
      "Spec Review",
      "In Progress",
      "Done",
    ]);
    expect(board[1]!.items.map((item) => item.issueKey)).toEqual(["RMK-1", "RMK-2"]);
    expect(board[0]!.items).toEqual([]);
  });

  it("names an assignee who is gone with the word the screen gives", () => {
    const ops = [op(1, { patch: { assigneeMemberId: "m-gone" } })];
    const assignee = (input: BoardInput) =>
      buildBoard(input)
        .flatMap((column) => column.items)
        .find((item) => item.id === "i-1")?.assigneeName;
    expect(assignee(base({ ops }))).toBe("Former member");
    expect(assignee(base({ ops, formerMember: "Exintegrante" }))).toBe("Exintegrante");
  });

  it("renders a draft create above the live cards, in the default column when the status is unknown", () => {
    const board = buildBoard(
      base({
        ops: [
          op(1, {
            opType: "create",
            targetId: "i-new",
            baseRev: undefined,
            patch: { issueId: "i-new", teamId: TEAM, title: "Drafted", statusId: "s-nope" },
          }),
          op(2, {
            opType: "create",
            targetId: "i-new2",
            baseRev: undefined,
            patch: { issueId: "i-new2", teamId: TEAM, title: "Drafted 2", statusId: "s-todo" },
          }),
        ],
      }),
    );
    const backlog = board[0]!.items;
    expect(backlog).toHaveLength(1);
    expect(backlog[0]).toMatchObject({
      issueKey: null,
      draft: true,
      title: "Drafted",
      priority: 0,
    });
    const todo = board[1]!.items;
    expect(todo.map((item) => item.title)).toEqual(["Drafted 2", "Live issue", "Second"]);
    expect(todo[0]).toMatchObject({ draft: true, edited: false, clickable: false });
  });

  it("keeps draft creates in seq order whatever order the ops arrive in", () => {
    const create = (seq: number, id: string) =>
      op(seq, {
        opType: "create",
        targetId: id,
        baseRev: undefined,
        patch: { issueId: id, teamId: TEAM, title: id, statusId: "s-todo" },
      });
    const board = buildBoard(base({ ops: [create(2, "second"), create(1, "first")] }));
    expect(board[1]!.items.slice(0, 2).map((item) => item.title)).toEqual(["first", "second"]);
  });

  it("applies an update op over the live row and flags it edited", () => {
    const board = buildBoard(
      base({ ops: [op(1, { patch: { priority: 1 } }), op(2, { patch: { title: "Renamed" } })] }),
    );
    const card = board[1]!.items.find((item) => item.id === "i-1")!;
    expect(card).toMatchObject({ edited: true, draft: false, priority: 1, title: "Renamed" });
    expect(board[1]!.items.find((item) => item.id === "i-2")!.edited).toBe(false);
  });

  it("moves an edited card to the column of its drafted status", () => {
    const board = buildBoard(base({ ops: [op(1, { patch: { statusId: "s-prog" } })] }));
    expect(board[1]!.items.map((item) => item.id)).toEqual(["i-2"]);
    expect(board[3]!.items.map((item) => item.id)).toEqual(["i-1"]);
    expect(board[3]!.items[0]!.statusName).toBe("In Progress");
  });

  it("reorders an edited card by its drafted sortKey, inside the target column", () => {
    const board = buildBoard(
      base({
        issues: [
          view({ id: "i-1", key: "RMK-1", statusId: "s-backlog", sortKey: "a0" }),
          view({ id: "i-2", key: "RMK-2", sortKey: "a1" }),
          view({ id: "i-3", key: "RMK-3", sortKey: "a3" }),
        ] as never,
        ops: [op(1, { patch: { statusId: "s-todo", sortKey: "a2" } })],
      }),
    );
    expect(board[0]!.items).toEqual([]);
    expect(board[1]!.items.map((item) => item.id)).toEqual(["i-2", "i-1", "i-3"]);
    expect(board[1]!.items[1]).toMatchObject({ edited: true, sortKey: "a2" });
  });

  it("lets a later sortKey patch win and keeps the id tie-break for equal keys", () => {
    const board = buildBoard(
      base({
        issues: [
          view({ id: "i-1", sortKey: "a5" }),
          view({ id: "i-2", key: "RMK-2", sortKey: "a1" }),
        ] as never,
        ops: [op(1, { patch: { sortKey: "a9" } }), op(2, { patch: { sortKey: "a1" } })],
      }),
    );
    // i-1 now ties with i-2 on "a1": the id breaks the tie.
    expect(board[1]!.items.map((item) => item.id)).toEqual(["i-1", "i-2"]);
  });

  it("ignores ops of another team and updates of an issue that is not on the board", () => {
    const board = buildBoard(
      base({
        ops: [
          op(1, { targetScopeKey: "team:other", patch: { title: "Elsewhere" } }),
          op(2, { targetId: "i-missing", patch: { title: "Ghost" } }),
        ],
      }),
    );
    expect(board.flatMap((column) => column.items).map((item) => item.title)).toEqual([
      "Live issue",
      "Second",
    ]);
  });

  it("resolves labels, assignee and an unknown assignee", () => {
    const board = buildBoard(
      base({
        issues: [
          view({ assigneeMemberId: "m-1" }),
          view({ id: "i-2", key: "RMK-2", assigneeMemberId: "m-gone", labelIds: ["l-1", "l-x"] }),
        ] as never,
      }),
    );
    const [first, second] = board[1]!.items;
    expect(first).toMatchObject({
      assigneeName: "Cris Sotomayor",
      labels: [{ name: "auth", color: "#fff" }],
    });
    expect(second).toMatchObject({
      assigneeName: "Former member",
      labels: [{ name: "auth", color: "#fff" }],
    });
  });

  it("sets specReview only for a status named Spec Review, and a null patch unassigns", () => {
    const board = buildBoard(
      base({
        issues: [view({ statusId: "s-spec", assigneeMemberId: "m-1" })] as never,
        ops: [op(1, { patch: { assigneeMemberId: null } })],
      }),
    );
    expect(board[2]!.items[0]).toMatchObject({ specReview: true, assigneeName: null });
    expect(board[1]!.items).toEqual([]);
  });
});

describe("mergeOps", () => {
  it("lets a later op win key by key", () => {
    const merged = mergeOps(
      [op(2, { patch: { title: "B" } }), op(1, { patch: { title: "A", priority: 2 } })],
      "i-1",
    );
    expect(merged).toEqual({ title: "B", priority: 2 });
  });
});

describe("draftSummary", () => {
  it("counts the create and update ops", () => {
    expect(
      draftSummary([
        op(1, { opType: "create" }),
        op(2, { opType: "update" }),
        op(3, { opType: "update" }),
      ]),
    ).toEqual({ total: 3, created: 1, edited: 2, text: "3 changes (1 new, 2 edited)" });
    expect(draftSummary([op(1, { opType: "create" })]).text).toBe("1 change (1 new, 0 edited)");
  });
});

describe("openTokenOf and isSelected", () => {
  const keyed = { id: "i1", issueKey: "NIW-1", unsynced: false };
  const unsynced = { id: "i2", issueKey: null, unsynced: true };
  const draftCreate = { id: "i3", issueKey: null, unsynced: false };

  it("opens a keyed item by its key, an unsynced one by its id, a draft create by nothing", () => {
    expect(openTokenOf(keyed)).toBe("NIW-1");
    expect(openTokenOf(unsynced)).toBe("i2");
    expect(openTokenOf(draftCreate)).toBeNull();
  });

  it("selects by the same token", () => {
    expect(isSelected(keyed, "NIW-1")).toBe(true);
    expect(isSelected(keyed, "i1")).toBe(false);
    expect(isSelected(unsynced, "i2")).toBe(true);
    expect(isSelected(draftCreate, undefined)).toBe(false);
  });
});

describe("publishFailureCopy", () => {
  const conflict = (reason: string, opSeq?: number) => ({
    code: "CONFLICT",
    reason,
    ...(opSeq ? { opSeq } : {}),
  });

  it("uses the reason copy and names the change", () => {
    expect(publishFailureCopy(conflict("stale", 2), "generic")).toBe(
      "This issue changed after you drafted the change. Change 2",
    );
    expect(publishFailureCopy(conflict("exists"), "generic")).toBe("This issue already exists.");
    expect(publishFailureCopy(conflict("empty"), "generic")).toBe("This draft has no changes.");
    expect(publishFailureCopy(conflict("discarded"), "generic")).toBe("This draft was discarded.");
    expect(publishFailureCopy(conflict("published"), "generic")).toBe(
      "This draft was already published.",
    );
    expect(publishFailureCopy(conflict("unknownBase", 5), "generic")).toBe(
      "This issue changed after you drafted the change. Change 5",
    );
  });

  it("falls back to the caller's copy for any other error", () => {
    expect(publishFailureCopy({ code: "FORBIDDEN" }, "No permission.")).toBe("No permission.");
    expect(publishFailureCopy({ code: "ACCESS_LOST", opSeq: 3 }, "Lost access.")).toBe(
      "Lost access. Change 3",
    );
    expect(publishFailureCopy({ code: "CONFLICT", reason: "taken" }, "Name taken.")).toBe(
      "Name taken.",
    );
    expect(publishFailureCopy(null, "Something went wrong.")).toBe("Something went wrong.");
  });
});

describe("openChangesetOf", () => {
  const changeset = (id: string, data: Record<string, unknown> = {}): LocalRow => ({
    table: "changesets",
    id,
    scopeKey: "user:m1",
    rev: 1,
    data: { id, status: "open", name: `Draft ${id}`, updatedAt: 10, ...data },
  });
  const opRow = (id: string, changesetId: string, seq: number, data = {}): LocalRow => ({
    table: "changesetOps",
    id,
    scopeKey: "user:m1",
    rev: 0,
    data: {
      id,
      changesetId,
      seq,
      opType: "update",
      targetKind: "issue",
      targetId: "i1",
      targetScopeKey: SCOPE,
      patch: { priority: seq },
      ...data,
    },
  });

  it("is the open changeset with the greatest updatedAt, with its ops in seq order", () => {
    const open = openChangesetOf(
      [
        changeset("old", { updatedAt: 1 }),
        changeset("new", { updatedAt: 20 }),
        changeset("done", { status: "published", updatedAt: 99 }),
        changeset("gone", { archivedAt: 5, updatedAt: 98 }),
      ],
      [opRow("b", "new", 2), opRow("a", "new", 1, { baseRev: 4 }), opRow("x", "old", 1)],
    );
    expect(open).toMatchObject({ changesetId: "new", name: "Draft new" });
    expect(open!.ops.map((op) => op.seq)).toEqual([1, 2]);
    expect(open!.ops[0]).toMatchObject({
      baseRev: 4,
      targetScopeKey: SCOPE,
      patch: { priority: 1 },
    });
  });

  it("is null when the member has no open changeset", () => {
    expect(openChangesetOf([], [])).toBeNull();
    expect(openChangesetOf([changeset("c", { status: "discarded" })], [])).toBeNull();
  });

  it("drops a draft whose createChangeset was rejected, and its ops with it", () => {
    const rows = [changeset("c", { pendingOperationId: "op-create" })];
    const ops = [opRow("op-append", "c", 1, { pendingOperationId: "op-append" })];
    expect(openChangesetOf(rows, ops)).not.toBeNull();
    expect(openChangesetOf(rows, ops, new Set(["op-create"]))).toBeNull();
  });

  it("drops a rejected op but keeps the draft and its other ops", () => {
    const open = openChangesetOf(
      [changeset("c")],
      [
        opRow("ok", "c", 1),
        opRow("bad", "c", 2, { pendingOperationId: "bad" }),
        opRow("later", "c", 3, { pendingOperationId: "later" }),
      ],
      new Set(["bad"]),
    );
    expect(open!.ops.map((op) => op.seq)).toEqual([1, 3]);
  });

  it("keeps issue drafts and per-doc file changesets apart, and never reuses a mixed changeset", () => {
    const docOp = (id: string, changesetId: string, targetId: string, seq = 1) =>
      opRow(id, changesetId, seq, { targetKind: "doc", targetId, patch: { contentJson: "{}" } });
    const rows = [
      changeset("issue-cs", { source: "app", updatedAt: 10 }),
      changeset("doc1-cs", { source: "file", updatedAt: 20 }),
      changeset("doc2-cs", { source: "file", updatedAt: 30 }),
      changeset("mixed-cs", { source: "file", updatedAt: 40 }),
      changeset("app-doc-cs", { source: "app", updatedAt: 50 }),
      changeset("cli-cs", { source: "cli", updatedAt: 60 }),
    ];
    const ops = [
      opRow("o-issue", "issue-cs", 1),
      docOp("o-d1", "doc1-cs", "d1"),
      docOp("o-d2", "doc2-cs", "d2"),
      docOp("o-mix-1", "mixed-cs", "d1", 1),
      docOp("o-mix-2", "mixed-cs", "d2", 2),
      docOp("o-app-doc", "app-doc-cs", "d1"),
      docOp("o-cli", "cli-cs", "d1"),
    ];

    expect(openChangesetOf(rows, ops, new Set(), "app")?.changesetId).toBe("issue-cs");
    expect(openChangesetOf(rows, ops, new Set(), "file", "d1")?.changesetId).toBe("doc1-cs");
    expect(openChangesetOf(rows, ops, new Set(), "file", "d2")?.changesetId).toBe("doc2-cs");
    expect(openChangesetOf(rows, ops, new Set(), "file", "d3")).toBeNull();
  });

  it("keeps an issue-only cli changeset as the open app draft and ignores rejected doc ops", () => {
    const rows = [
      changeset("cli-issue-cs", { source: "cli", updatedAt: 20 }),
      changeset("app-rejected-doc-cs", { source: "app", updatedAt: 10 }),
    ];
    const ops = [
      opRow("o-cli-issue", "cli-issue-cs", 1, { targetKind: "issue", targetId: "i1" }),
      opRow("o-app-issue", "app-rejected-doc-cs", 1, { targetKind: "issue", targetId: "i2" }),
      opRow("o-app-doc-bad", "app-rejected-doc-cs", 2, {
        targetKind: "doc",
        targetId: "d1",
        pendingOperationId: "bad-doc-op",
        patch: { contentJson: "{}" },
      }),
    ];

    expect(openChangesetOf(rows, ops, new Set(), "app")?.changesetId).toBe("cli-issue-cs");
    expect(openChangesetOf([rows[1]!], ops, new Set(["bad-doc-op"]), "app")?.changesetId).toBe(
      "app-rejected-doc-cs",
    );
  });
});

describe("buildBoard relations", () => {
  const projects = [{ id: "p-core", name: "Core Sync" }];
  const withRelations = (rows: Record<string, unknown>[], ops: DraftOp[] = []) =>
    buildBoard(
      base({
        projects,
        issues: rows.map((over) => view({ key: `RMK-${String(over.id)}`, ...over })) as never,
        ops,
      }),
    );
  const find = (board: BoardColumn[], id: string) =>
    board.flatMap((column) => column.items).find((item) => item.id === id)!;

  it("reads the icon and color of a replica row, and leaves out the ones it does not have", () => {
    const row = (data: Record<string, unknown>) =>
      toProjectRow({ id: "p-1", data } as Parameters<typeof toProjectRow>[0]);
    expect(row({ name: "Core", icon: "rocket", color: "#ef4444" })).toEqual({
      id: "p-1",
      name: "Core",
      icon: "rocket",
      color: "#ef4444",
    });
    expect(row({ name: "Core" })).toEqual({ id: "p-1", name: "Core" });
  });

  it("gives a card its project's chosen icon and color", () => {
    const board = buildBoard(
      base({
        projects: [{ id: "p-core", name: "Core Sync", icon: "rocket", color: "#ef4444" }],
        issues: [view({ id: "i-1", key: "RMK-1", projectId: "p-core" })] as never,
      }),
    );
    expect(find(board, "i-1").project).toEqual({
      name: "Core Sync",
      icon: "rocket",
      color: "#ef4444",
    });
  });

  it("gives a card of a project with no icon or color the default ones", () => {
    const board = withRelations([
      { id: "i-1", projectId: "p-core" },
      { id: "i-2", projectId: "p-archived" },
      { id: "i-3" },
    ]);
    expect(find(board, "i-1").project).toEqual({
      name: "Core Sync",
      ...projectAppearance({ id: "p-core" }),
    });
    expect(find(board, "i-2").project).toBeNull();
    expect(find(board, "i-3").project).toBeNull();
  });

  it("names the parent when it is on the board, and omits the name when it is not readable", () => {
    const board = withRelations([
      { id: "i-1", title: "Sync v2" },
      { id: "i-2", parentIssueId: "i-1" },
      { id: "i-3", parentIssueId: "i-missing" },
    ]);
    expect(find(board, "i-2").parentName).toBe("Sync v2");
    expect(find(board, "i-3").parentName).toBeNull();
    expect(find(board, "i-1").parentName).toBeNull();
  });

  it("counts the done sub-issues of each parent, with a drafted status change applied", () => {
    const board = withRelations(
      [
        { id: "i-1" },
        { id: "i-2", parentIssueId: "i-1", statusId: "s-done" },
        { id: "i-3", parentIssueId: "i-1", statusId: "s-prog" },
        { id: "i-4", parentIssueId: "i-1", statusId: "s-todo" },
      ],
      [op(1, { targetId: "i-3", patch: { statusId: "s-done" } })],
    );
    expect(find(board, "i-1").subIssues).toEqual({ done: 2, total: 3 });
    expect(find(board, "i-2").subIssues).toBeNull();
  });

  it("drops a drafted parent change into the parent name at once", () => {
    const board = withRelations(
      [{ id: "i-1", title: "Old epic" }, { id: "i-2", parentIssueId: "i-1" }, { id: "i-3" }],
      [op(1, { targetId: "i-2", patch: { parentIssueId: "i-3" } })],
    );
    expect(find(board, "i-2").parentName).toBe("Live issue");
  });

  it("names a draft create's parent from the overlaid parent without counting it as a child", () => {
    const board = withRelations(
      [
        { id: "i-1", title: "Old epic" },
        { id: "i-2", parentIssueId: "i-1" },
      ],
      [
        op(1, { targetId: "i-1", patch: { title: "New epic" } }),
        op(2, {
          opType: "create",
          targetId: "d-1",
          baseRev: undefined,
          patch: {
            issueId: "d-1",
            teamId: TEAM,
            title: "Draft child",
            statusId: "s-todo",
            parentIssueId: "i-1",
          },
        }),
      ],
    );
    expect(find(board, "d-1").parentName).toBe("New epic");
    expect(find(board, "d-1").draft).toBe(true);
    expect(find(board, "i-1").subIssues).toEqual({ done: 0, total: 1 });
  });
});

describe("buildBoard large fixture parity", () => {
  it("keeps the exact board output for 1,000 and 5,000 issues with 500 draft ops", () => {
    for (const [issueCount, expected] of [
      [1_000, "3e1470d7"],
      [5_000, "9dbf9dca"],
    ] as const) {
      const board = buildBoard(makeFixture(issueCount));
      expect(board.flatMap((column) => column.items)).toHaveLength(issueCount + 100);
      expect(digest(JSON.stringify(board))).toBe(expected);
    }
  });
});
