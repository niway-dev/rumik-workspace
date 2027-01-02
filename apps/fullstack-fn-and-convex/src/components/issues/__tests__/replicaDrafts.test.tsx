import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  TEAM_ID,
  TEAM_SCOPE,
  issueRow,
  renderInSync,
  row,
  seedWarmTeam,
  team,
} from "./replicaFixtures";

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));

/** Every live query the screen subscribed to: `"skip"` arguments are not subscriptions. */
const subscribed: string[] = [];
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    if (options.queryKey[2] !== "skip") subscribed.push(name);
    return {
      data: name === "workspaces:getWorkspace" ? { me: { memberId: "m1" } } : undefined,
      error: null,
      isFetching: false,
      refetch: async () => ({ data: undefined, isError: false }),
    };
  },
}));
const convex = vi.hoisted(() => ({
  online: true,
  mutation: vi.fn(async (_ref: unknown, _args: unknown) => ({ ok: true })),
}));
vi.mock("convex/react", () => {
  const client = {
    connectionState: () => ({ isWebSocketConnected: convex.online }),
    mutation: convex.mutation,
  };
  return { useConvex: () => client, useMutation: () => vi.fn() };
});

import { TeamIssues } from "../team-issues";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => toastError.mockReset());

const USER_SCOPE = "user:m1";
const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  onSearchChange: vi.fn(),
  onLeave: vi.fn(),
};

const changeset = (id: string, data: Record<string, unknown> = {}) =>
  row("changesets", id, USER_SCOPE, {
    status: "open",
    name: "Draft 2026-12-11",
    ownerMemberId: "m1",
    opCount: 0,
    updatedAt: 10,
    ...data,
  });
const op = (id: string, changesetId: string, seq: number, data: Record<string, unknown>) =>
  row("changesetOps", id, USER_SCOPE, { changesetId, seq, targetKind: "issue", ...data });

type WriteCall = {
  fn: string;
  args: Record<string, unknown>;
  scopeKey: string;
  optimistic: { table: string; data: Record<string, unknown> };
};
const writes = (engine: { write: { mock: { calls: unknown[][] } } }) =>
  engine.write.mock.calls.map(([call]) => call as WriteCall);

describe("web private drafts through the replica (AC16)", () => {
  it("paints the draft from the replica and subscribes to no changeset query", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Live issue" })], USER_SCOPE);
    await store.applyBatch({
      upserts: [
        changeset("c1"),
        op("o1", "c1", 1, {
          opType: "create",
          targetId: "d1",
          targetScopeKey: TEAM_SCOPE,
          patch: { issueId: "d1", teamId: TEAM_ID, title: "Plan the migration", statusId: "s1" },
        }),
        op("o2", "c1", 2, {
          opType: "update",
          targetId: "i1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { title: "Renamed in draft" },
        }),
      ],
      deletes: [],
    });
    subscribed.length = 0;

    renderInSync(<TeamIssues {...props} peek={undefined} />, store);

    expect(await screen.findByRole("group", { name: "Private draft" })).toHaveTextContent(
      "2 changes (1 new, 1 edited)",
    );
    expect(screen.getByText("Plan the migration")).toBeInTheDocument();
    expect(screen.getByText("Renamed in draft")).toBeInTheDocument();
    expect(subscribed).not.toContain("changesets:listMyChangesets");
    expect(subscribed).not.toContain("changesets:getChangeset");
  });

  it("ignores a draft whose queued createChangeset the server refused", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1)], USER_SCOPE);
    const create = {
      operationId: "op-create",
      fn: "changesets:createChangeset",
      args: {},
      scopeKey: USER_SCOPE,
      createdAt: 1,
      attempts: 0,
    };
    await store.applyBatch({
      upserts: [changeset("c1", { pendingOperationId: "op-create" })],
      deletes: [],
    });
    await store.enqueue(create);
    await store.reject(create, "VALIDATION", "bad name", 5);

    renderInSync(<TeamIssues {...props} peek={undefined} />, store);

    await screen.findByRole("switch", { name: "My drafts" });
    expect(screen.queryByRole("group", { name: "Private draft" })).not.toBeInTheDocument();
  });

  it("carries the description in the create op patch", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1)], USER_SCOPE);
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Title"), "Sketch notes");
    await user.click(within(dialog).getByRole("textbox", { name: "Description" }));
    await user.keyboard("Draft body");
    await user.click(within(dialog).getByRole("button", { name: "Add to draft" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    const append = (writes(engine) as WriteCall[])[1]!;
    const patch = (append.args.op as { patch: Record<string, unknown> }).patch;
    expect(patch).toMatchObject({ teamId: TEAM_ID, title: "Sketch notes" });
    expect(JSON.parse(patch.descriptionJson as string).content[0].content[0].text).toBe(
      "Draft body",
    );
  });

  it("queues createChangeset, then the append, through the outbox with optimistic rows", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1)], USER_SCOPE);
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Title"), "Sketch offline");
    await user.click(within(dialog).getByRole("button", { name: "Add to draft" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    const [create, append] = writes(engine) as [WriteCall, WriteCall];
    expect(create).toMatchObject({
      fn: "changesets:createChangeset",
      scopeKey: USER_SCOPE,
      args: { workspaceId: "w1" },
      optimistic: { table: "changesets", data: { status: "open" } },
    });
    expect(append).toMatchObject({
      fn: "changesets:appendChangesetOp",
      scopeKey: USER_SCOPE,
      args: {
        workspaceId: "w1",
        changesetId: create.args.changesetId,
        op: {
          opType: "create",
          targetKind: "issue",
          targetScopeKey: TEAM_SCOPE,
          patch: { teamId: TEAM_ID, title: "Sketch offline" },
        },
      },
      optimistic: { table: "changesetOps", data: { seq: 1, opType: "create" } },
    });
  });

  it("sends a peek edit in draft mode as an update op with the row's revision", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Before" })], USER_SCOPE);
    await store.applyBatch({ upserts: [changeset("c1")], deletes: [] });
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    const input = await screen.findByLabelText("Title");
    await user.clear(input);
    await user.type(input, "After");
    await user.tab();

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      scopeKey: USER_SCOPE,
      args: {
        changesetId: "c1",
        op: { opType: "update", targetId: "i1", baseRev: 1, patch: { title: "After" } },
      },
    });
  });

  it("shows drafted documents in the peek and sends a document change to the private draft", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(
      store,
      [issueRow("i1", 1, { title: "Before", specDocId: "d1" })],
      USER_SCOPE,
    );
    await store.applyBatch({
      upserts: [
        changeset("c1"),
        op("o1", "c1", 1, {
          opType: "update",
          targetId: "i1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { specDocId: "d2", docIds: ["d1"] },
        }),
        row("teams", TEAM_ID, "ws", { key: team.key, name: team.name }),
        row("docs", "d1", TEAM_SCOPE, {
          number: 1,
          title: "Alpha",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docs", "d2", TEAM_SCOPE, {
          number: 2,
          title: "Beta",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
      ],
      deletes: [],
    });
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" slug="acme" />, store);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    const section = await screen.findByRole("region", { name: "Documents" });
    await waitFor(() => expect(within(section).getByText("Beta")).toBeInTheDocument());
    expect(within(section).getByText("Alpha")).toBeInTheDocument();
    expect(within(section).getByText("Beta").closest("a")?.textContent).toContain("Spec");

    await user.click(within(section).getByRole("button", { name: "Actions for Alpha" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove from issue" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      scopeKey: USER_SCOPE,
      args: {
        changesetId: "c1",
        op: {
          opType: "update",
          targetId: "i1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { docIds: [] },
        },
      },
    });
  });

  it("disables the properties of a draft-created card with the draft reason", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Live issue" })], USER_SCOPE);
    await store.applyBatch({
      upserts: [
        changeset("c1"),
        op("o1", "c1", 1, {
          opType: "create",
          targetId: "d1",
          targetScopeKey: TEAM_SCOPE,
          patch: {
            issueId: "d1",
            teamId: TEAM_ID,
            title: "Plan the migration",
            statusId: "s1",
          },
        }),
      ],
      deletes: [],
    });
    renderInSync(<TeamIssues {...props} peek={undefined} />, store);

    fireEvent.contextMenu(await screen.findByText("Plan the migration"));
    for (const name of [
      "Status",
      "Priority",
      "Assignee",
      "Labels",
      "Project",
      "Due date",
      "Create sub-issue",
    ]) {
      const item = await screen.findByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription(
        "This card is only in your private draft. Publish the draft to edit it.",
      );
    }
  });

  it("sends a row menu property edit in Draft mode as an update op", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Before" })], USER_SCOPE);
    await store.applyBatch({ upserts: [changeset("c1")], deletes: [] });
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    fireEvent.contextMenu(await screen.findByText("Before"));
    const trigger = await screen.findByRole("menuitem", { name: "Priority" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByRole("menuitemradio", { name: "High" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      scopeKey: USER_SCOPE,
      args: {
        changesetId: "c1",
        op: {
          opType: "update",
          targetId: "i1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { priority: 2 },
        },
      },
    });
  });

  it("edits an unsynced issue live while Draft mode is off", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", null, { title: "Still syncing" })]);
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();
    fireEvent.contextMenu(await screen.findByText("Still syncing"));
    const trigger = await screen.findByRole("menuitem", { name: "Priority" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByRole("menuitemradio", { name: "High" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i1", patch: { priority: 2 } },
    });
  });

  it("refuses property edits on an unsynced issue in Draft mode with the reason", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", null, { title: "Still syncing" })], USER_SCOPE);
    renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    fireEvent.contextMenu(await screen.findByText("Still syncing"));
    for (const name of [
      "Status",
      "Priority",
      "Assignee",
      "Labels",
      "Project",
      "Due date",
      "Create sub-issue",
    ]) {
      const item = await screen.findByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription("This issue is still syncing.");
    }
  });

  it("marks the drafted property value in the row menu", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Before", priority: 0 })], USER_SCOPE);
    await store.applyBatch({
      upserts: [
        changeset("c1"),
        op("o1", "c1", 1, {
          opType: "update",
          targetId: "i1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { priority: 2 },
        }),
      ],
      deletes: [],
    });
    renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();
    fireEvent.contextMenu(await screen.findByText("Before"));
    const trigger = await screen.findByRole("menuitem", { name: "Priority" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByRole("menuitemradio", { name: "High" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menuitemradio", { name: "No priority" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("marks drafted Project and Sprint and reads a drafted due date in the row menu", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Before" })], USER_SCOPE);
    await store.applyBatch({
      upserts: [
        row("projects", "p1", "ws", { name: "Launch" }),
        row("projects", "p2", "ws", { name: "Docs" }),
        row("sprints", "sp1", TEAM_SCOPE, {
          teamId: TEAM_ID,
          number: 14,
          startsOn: "2026-12-01",
          endsOn: "2026-12-31",
        }),
        row("sprints", "sp2", TEAM_SCOPE, {
          teamId: TEAM_ID,
          number: 15,
          startsOn: "2027-01-01",
          endsOn: "2027-01-15",
        }),
        changeset("c1"),
        op("o1", "c1", 1, {
          opType: "update",
          targetId: "i1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { projectId: "p2", sprintId: "sp2", dueDate: "2026-12-25" },
        }),
      ],
      deletes: [],
    });
    renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();
    fireEvent.contextMenu(await screen.findByText("Before"));

    const project = await screen.findByRole("menuitem", { name: "Project" });
    project.focus();
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByRole("menuitemradio", { name: "Docs" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.keyboard("{Escape}");
    await user.keyboard("{Escape}");

    fireEvent.contextMenu(await screen.findByText("Before"));
    const sprint = await screen.findByRole("menuitem", { name: "Sprint" });
    sprint.focus();
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByRole("menuitemradio", { name: "Sprint 15" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.keyboard("{Escape}");
    await user.keyboard("{Escape}");

    fireEvent.contextMenu(await screen.findByText("Before"));
    const due = await screen.findByRole("menuitem", { name: "Due date" });
    due.focus();
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByRole("menuitem", { name: "Remove due date" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("offers no comment box while the issue has not synced", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", null, { title: "Still syncing" })], USER_SCOPE);
    renderInSync(<TeamIssues {...props} peek="i1" />, store);

    expect(await screen.findByText("Description saves when the issue syncs.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Add a comment")).not.toBeInTheDocument();
  });

  it("refuses to edit an unsynced issue in Draft mode and reverts the title", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", null, { title: "Still syncing" })], USER_SCOPE);
    await store.applyBatch({ upserts: [changeset("c1")], deletes: [] });
    const { engine } = renderInSync(<TeamIssues {...props} peek="i1" />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    const input = await screen.findByLabelText("Title");
    await user.clear(input);
    await user.type(input, "Changed title");
    await user.tab();

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("This issue is still syncing. Try again shortly."),
    );
    expect(engine.write).not.toHaveBeenCalled();
    await waitFor(() => expect(input).toHaveValue("Still syncing"));
  });

  it("keeps Draft controls busy until the member's user scope is known", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1)]);
    await store.applyBatch({ upserts: [changeset("c1")], deletes: [] });

    renderInSync(<TeamIssues {...props} peek={undefined} />, store);

    await screen.findByRole("switch", { name: "My drafts" });
    expect(screen.queryByRole("group", { name: "Private draft" })).not.toBeInTheDocument();
  });

  it("publishes live only while the outbox of the draft is empty", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1)], USER_SCOPE);
    await store.applyBatch({
      upserts: [
        changeset("c1"),
        op("o1", "c1", 1, {
          opType: "create",
          targetId: "d1",
          targetScopeKey: TEAM_SCOPE,
          patch: { issueId: "d1", teamId: TEAM_ID, title: "Ready", statusId: "s1" },
        }),
      ],
      deletes: [],
    });
    convex.mutation.mockClear();
    renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /^Publish/ }));

    await waitFor(() => expect(convex.mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = convex.mutation.mock.calls[0]!;
    expect(getFunctionName(ref as never)).toBe("changesets:publishChangeset");
    expect(args).toMatchObject({ workspaceId: "w1", changesetId: "c1" });
  });
});
