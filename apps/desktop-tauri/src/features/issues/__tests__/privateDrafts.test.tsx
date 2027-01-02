import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { ROWS, WORKSPACE_ID, headerNewIssueButton, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const USER_SCOPE = "user:m1";
const SCOPES = ["ws", "team:t1", "team:t2", USER_SCOPE];

type WriteCall = {
  fn: string;
  args: Record<string, unknown>;
  scopeKey: string;
  operationId: string;
  optimistic: { table: string; id: string; scopeKey: string; data: Record<string, unknown> };
};
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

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

/** A store that holds the member's `user:` scope, as the server grants it. */
const seed = (extra: ReturnType<typeof row>[] = []) =>
  seedStore({ scopes: SCOPES, rows: [...ROWS, ...extra] });

const draftSwitch = () => screen.findByRole("switch", { name: "My drafts" });

const openRowMenu = async (title: string) => {
  fireEvent.contextMenu(await screen.findByText(title));
  return screen.findByRole("menu");
};

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("button", { name: "Fix login redirect" });
  await user.click(headerNewIssueButton());
  return screen.findByRole("dialog", { name: /New issue/ });
}

/** A draft typed offline whose `createChangeset` and `appendChangesetOp` were both refused. */
async function rejectedDraftStore() {
  const store = await seed([
    changeset("c1", { pendingOperationId: "op-create" }),
    op("op-append", "c1", 1, {
      opType: "create",
      targetId: "d1",
      targetScopeKey: "team:t1",
      patch: { issueId: "d1", teamId: "t1", title: "Typed offline" },
      pendingOperationId: "op-append",
    }),
  ]);
  const create = {
    operationId: "op-create",
    fn: "changesets:createChangeset",
    args: { workspaceId: WORKSPACE_ID, changesetId: "c1", operationId: "op-create" },
    scopeKey: USER_SCOPE,
    createdAt: 1,
    attempts: 0,
  };
  const append = {
    operationId: "op-append",
    fn: "changesets:appendChangesetOp",
    args: { workspaceId: WORKSPACE_ID, changesetId: "c1", operationId: "op-append" },
    scopeKey: USER_SCOPE,
    createdAt: 2,
    attempts: 0,
  };
  await store.enqueue(create);
  await store.enqueue(append);
  await store.reject(create, "VALIDATION", "bad name", 5);
  await store.reject(append, "NOT_FOUND", "No such changeset", 6);
  return store;
}

describe("private drafts on the desktop: reading the replica", () => {
  it("shows draft creates above the live cards and edited issues as Edited, with the summary", async () => {
    await renderShell({
      store: await seed([
        changeset("c1"),
        op("o1", "c1", 1, {
          opType: "create",
          targetId: "d1",
          targetScopeKey: "team:t1",
          patch: { issueId: "d1", teamId: "t1", title: "Plan the migration", statusId: "s-todo" },
        }),
        op("o2", "c1", 2, {
          opType: "update",
          targetId: "i2",
          targetScopeKey: "team:t1",
          baseRev: 1,
          patch: { statusId: "s-done" },
        }),
      ]),
    });

    const group = await screen.findByRole("group", { name: "Private draft" });
    expect(group).toHaveTextContent("2 changes (1 new, 1 edited)");

    // The draft create sits above the live card of its column, and cannot be opened.
    const draftCard = screen.getByRole("button", { name: "Plan the migration" });
    expect(draftCard).toBeDisabled();
    expect(draftCard.closest("div")).toHaveTextContent("DRAFT");
    const todoGroup = draftCard.closest("div")!.parentElement!.parentElement!;
    expect(
      within(todoGroup)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toContain("Plan the migration");

    // The edited issue shows its drafted status (Done), flagged Edited. Done starts collapsed.
    const doneHeader = await screen.findByRole("button", { name: /^Done\b/ });
    if (doneHeader.getAttribute("aria-expanded") === "false") await userEvent.click(doneHeader);
    const edited = screen.getByRole("button", { name: "Write the docs" });
    expect(edited.parentElement).toHaveTextContent("Edited");
  });

  it("keeps draft creates in the order they were drafted, not by their ids", async () => {
    await renderShell({
      store: await seed([
        changeset("c1"),
        op("o1", "c1", 1, {
          opType: "create",
          targetId: "zzz",
          targetScopeKey: "team:t1",
          patch: { issueId: "zzz", teamId: "t1", title: "Drafted first", statusId: "s-todo" },
        }),
        op("o2", "c1", 2, {
          opType: "create",
          targetId: "aaa",
          targetScopeKey: "team:t1",
          patch: { issueId: "aaa", teamId: "t1", title: "Drafted second", statusId: "s-todo" },
        }),
      ]),
    });
    await screen.findByRole("group", { name: "Private draft" });
    const titles = screen.getAllByRole("button").map((button) => button.textContent);
    expect(titles.indexOf("Drafted first")).toBeGreaterThan(-1);
    expect(titles.indexOf("Drafted first")).toBeLessThan(titles.indexOf("Drafted second"));
    expect(titles.indexOf("Drafted second")).toBeLessThan(titles.indexOf("Write the docs"));
  });

  it("does not open or select a draft row when it is clicked", async () => {
    const user = userEvent.setup();
    await renderShell({
      store: await seed([
        changeset("c1"),
        op("o1", "c1", 1, {
          opType: "create",
          targetId: "d1",
          targetScopeKey: "team:t1",
          patch: { issueId: "d1", teamId: "t1", title: "Plan the migration", statusId: "s-todo" },
        }),
      ]),
    });
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    await screen.findByRole("complementary", { name: "Issue peek" });
    const row = screen.getByRole("button", { name: "Plan the migration" }).closest("div")!;
    await user.click(row);
    // The peek of the live issue stays open.
    expect(
      within(screen.getByRole("complementary", { name: "Issue peek" })).getByRole("textbox", {
        name: "Title",
      }),
    ).toHaveValue("Fix login redirect");
  });

  it("ignores a changeset that is not open", async () => {
    await renderShell({
      store: await seed([
        changeset("c1", { status: "published" }),
        op("o1", "c1", 1, {
          opType: "create",
          targetId: "d1",
          targetScopeKey: "team:t1",
          patch: { issueId: "d1", teamId: "t1", title: "Already published" },
        }),
      ]),
    });
    await draftSwitch();
    expect(screen.queryByRole("button", { name: "Already published" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Private draft" })).not.toBeInTheDocument();
  });

  it("drops a draft whose queued createChangeset was rejected", async () => {
    await renderShell({ store: await rejectedDraftStore() });

    await draftSwitch();
    expect(screen.queryByRole("button", { name: "Typed offline" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Private draft" })).not.toBeInTheDocument();
  });

  it("keeps the rejected draft gone once its rejections are dismissed, and starts a new changeset", async () => {
    const user = userEvent.setup();
    const store = await rejectedDraftStore();
    const { engine } = await renderShell({ store, status: { rejected: 2 } });

    await user.click(await screen.findByRole("button", { name: /2 changes need attention/ }));
    const drawer = await screen.findByRole("dialog");
    for (let left = 2; left > 0; left--) {
      await user.click(within(drawer).getAllByRole("button", { name: "Dismiss" })[0]!);
      await waitFor(() =>
        expect(within(drawer).queryAllByRole("button", { name: "Dismiss" })).toHaveLength(left - 1),
      );
    }
    await user.keyboard("{Escape}");

    // The phantom changeset and its op are not back.
    expect(await store.listRows("changesets", { scopeKey: USER_SCOPE })).toEqual([]);
    expect(await store.listRows("changesetOps", { scopeKey: USER_SCOPE })).toEqual([]);
    expect(screen.queryByRole("group", { name: "Private draft" })).not.toBeInTheDocument();

    // A new draft op opens a changeset of its own instead of appending to the refused one.
    await user.click(await draftSwitch());
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText("Title"), "Fresh start");
    await user.click(within(dialog).getByRole("button", { name: "Add to draft" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    const [create, append] = writes(engine) as [WriteCall, WriteCall];
    expect(create.fn).toBe("changesets:createChangeset");
    expect(create.args.changesetId).not.toBe("c1");
    expect(append.args.changesetId).toBe(create.args.changesetId);
  });

  it("offers no draft controls when the server granted no user scope", async () => {
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    expect(screen.queryByRole("switch", { name: "My drafts" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Publish/ })).not.toBeInTheDocument();
  });
});

describe("private drafts on the desktop: writing through the outbox", () => {
  it("queues createChangeset, then the append, with optimistic rows, while offline", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({
      store: await seed(),
      status: { state: "offline" },
    });
    await user.click(await draftSwitch());
    const dialog = await openDialog(user);

    // Draft mode starts the dialog on its private-draft switch.
    expect(within(dialog).getByRole("switch", { name: "Save to private draft" })).toBeChecked();
    await user.type(within(dialog).getByLabelText("Title"), "Sketch the offline sync");
    await user.click(within(dialog).getByRole("button", { name: "Add to draft" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const calls = writes(engine);
    expect(calls.map((call) => call.fn)).toEqual([
      "changesets:createChangeset",
      "changesets:appendChangesetOp",
    ]);
    const [create, append] = calls as [WriteCall, WriteCall];
    expect(create).toMatchObject({
      scopeKey: USER_SCOPE,
      args: { workspaceId: WORKSPACE_ID },
      optimistic: { table: "changesets", scopeKey: USER_SCOPE, data: { status: "open" } },
    });
    expect(append).toMatchObject({
      scopeKey: USER_SCOPE,
      args: {
        workspaceId: WORKSPACE_ID,
        changesetId: create.args.changesetId,
        op: {
          opType: "create",
          targetKind: "issue",
          targetScopeKey: "team:t1",
          patch: { teamId: "t1", title: "Sketch the offline sync", priority: 0 },
        },
      },
      optimistic: {
        table: "changesetOps",
        data: { seq: 1, changesetId: create.args.changesetId, opType: "create" },
      },
    });
    // The op row is named after its operation, so the server's row replaces it.
    expect(append.optimistic.id).toBe(append.operationId);

    // Offline, the draft already shows the card as DRAFT and counts the change.
    const card = await screen.findByRole("button", { name: "Sketch the offline sync" });
    expect(card.closest("div")).toHaveTextContent("DRAFT");
    expect(screen.getByRole("group", { name: "Private draft" })).toHaveTextContent(
      "1 change (1 new, 0 edited)",
    );
  });

  it("reuses the open changeset for the next op and numbers it", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seed() });
    await user.click(await draftSwitch());
    for (const title of ["First idea", "Second idea"]) {
      const dialog = await openDialog(user);
      await user.type(within(dialog).getByLabelText("Title"), title);
      await user.click(within(dialog).getByRole("button", { name: "Add to draft" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    }

    const calls = writes(engine);
    expect(calls.map((call) => call.fn)).toEqual([
      "changesets:createChangeset",
      "changesets:appendChangesetOp",
      "changesets:appendChangesetOp",
    ]);
    expect(calls[2]!.args.changesetId).toBe(calls[0]!.args.changesetId);
    expect(calls[2]!.optimistic.data.seq).toBe(2);
  });

  it("sends a peek edit in draft mode as an update op, not a live write", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seed([changeset("c1")]) });
    await user.click(await draftSwitch());
    await user.click(await screen.findByRole("button", { name: "Write the docs" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByText("Edits go to your private draft.")).toBeInTheDocument();

    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "High" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      scopeKey: USER_SCOPE,
      args: {
        changesetId: "c1",
        op: {
          opType: "update",
          targetKind: "issue",
          targetId: "i2",
          targetScopeKey: "team:t1",
          baseRev: 1,
          patch: { priority: 2 },
        },
      },
    });
    // The peek shows the drafted value and flags the issue.
    await within(peek).findByRole("combobox", { name: "Priority: High" });
    expect(within(peek).getByText("Edited")).toBeInTheDocument();
  });

  it("shows drafted documents in the peek and sends a document change to the private draft", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({
      store: await seed([
        changeset("c1"),
        op("o1", "c1", 1, {
          opType: "update",
          targetId: "i1",
          targetScopeKey: "team:t1",
          baseRev: 1,
          patch: { specDocId: "doc-2", docIds: ["doc-1"] },
        }),
        row("docs", "doc-1", "team:t1", {
          number: 1,
          title: "Alpha",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docs", "doc-2", "team:t1", {
          number: 2,
          title: "Beta",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
      ]),
    });
    await user.click(await draftSwitch());
    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const section = await within(peek).findByRole("region", { name: "Documents" });
    await waitFor(() => expect(within(section).getByText("Beta")).toBeInTheDocument());
    expect(within(section).getByText("Alpha")).toBeInTheDocument();
    expect(within(section).getByText("Beta").closest("button")?.textContent).toContain("Spec");

    await user.click(within(section).getByRole("button", { name: "Actions for Alpha" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove from issue" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      scopeKey: USER_SCOPE,
      args: {
        changesetId: "c1",
        op: {
          opType: "update",
          targetKind: "issue",
          targetId: "i1",
          targetScopeKey: "team:t1",
          baseRev: 1,
          patch: { docIds: [] },
        },
      },
    });
  });

  it("sends a row menu property change in draft mode as an update op", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seed([changeset("c1")]) });
    await user.click(await draftSwitch());
    await openRowMenu("Write the docs");
    const trigger = await screen.findByRole("menuitem", { name: "Priority" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByRole("menuitemradio", { name: "High" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      scopeKey: USER_SCOPE,
      args: {
        changesetId: "c1",
        op: {
          opType: "update",
          targetKind: "issue",
          targetId: "i2",
          targetScopeKey: "team:t1",
          baseRev: 1,
          patch: { priority: 2 },
        },
      },
    });
  });

  it("still writes live when Draft mode is off", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seed() });
    await user.click(await screen.findByRole("button", { name: "Write the docs" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "High" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]!.fn).toBe("issues:updateIssue");
  });
});

describe("private drafts on the desktop: Publish and Discard", () => {
  const draftWithOps = () =>
    seed([
      changeset("c1"),
      op("o1", "c1", 1, {
        opType: "update",
        targetId: "i2",
        targetScopeKey: "team:t1",
        baseRev: 1,
        patch: { priority: 2 },
      }),
    ]);

  it("publishes live with the changeset id and reports it", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ published: [] }));
    await renderShell({ store: await draftWithOps(), mutation });

    await user.click(await screen.findByRole("button", { name: /^Publish/ }));

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [never, Record<string, unknown>];
    expect(getFunctionName(ref)).toBe(getFunctionName(api.changesets.publishChangeset));
    expect(args).toMatchObject({ workspaceId: WORKSPACE_ID, changesetId: "c1" });
    expect(await screen.findByText("Draft published")).toBeInTheDocument();
  });

  it("discards live", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (..._call: unknown[]) => null);
    await renderShell({ store: await draftWithOps(), mutation });
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    expect(getFunctionName(mutation.mock.calls[0]![0] as never)).toBe(
      getFunctionName(api.changesets.discardChangeset),
    );
    expect(await screen.findByText("Draft discarded")).toBeInTheDocument();
  });

  it("disables both offline, with the reason", async () => {
    const mutation = vi.fn(async () => null);
    await renderShell({
      store: await draftWithOps(),
      status: { state: "offline" },
      mutation,
    });
    for (const name of [/^Publish/, "Discard"]) {
      const button = await screen.findByRole("button", { name });
      expect(button).toBeDisabled();
      expect(button.parentElement).toHaveAttribute("title", expect.stringContaining("offline"));
    }
    expect(mutation).not.toHaveBeenCalled();
  });

  it("refuses to send Publish while the socket is down, even when the status has not caught up", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ published: [] }));
    await renderShell({ store: await draftWithOps(), mutation, connected: false });
    await user.click(await screen.findByRole("button", { name: /^Publish/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You're offline.");
    expect(mutation).not.toHaveBeenCalled();
  });

  it("disables both while writes are still waiting to sync", async () => {
    await renderShell({ store: await draftWithOps(), status: { state: "syncing", pending: 2 } });
    const publish = await screen.findByRole("button", { name: /^Publish/ });
    expect(publish).toBeDisabled();
    expect(publish.parentElement).toHaveAttribute(
      "title",
      expect.stringContaining("still syncing"),
    );
  });

  it("shows a CONFLICT with the failing change number", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw new ConvexError({
        code: "CONFLICT",
        message: "x",
        reason: "stale",
        opSeq: 1,
      });
    });
    await renderShell({ store: await draftWithOps(), mutation });
    await user.click(await screen.findByRole("button", { name: /^Publish/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This issue changed after you drafted the change. Change 1",
    );
  });

  it("shows ACCESS_LOST with the failing change number", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw new ConvexError({ code: "ACCESS_LOST", message: "x", opSeq: 2 });
    });
    await renderShell({ store: await draftWithOps(), mutation });
    await user.click(await screen.findByRole("button", { name: /^Publish/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You lost access to this team. Change 2",
    );
  });
});
