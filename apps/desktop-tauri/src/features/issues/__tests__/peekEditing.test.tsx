import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROWS, headerNewIssueButton, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const USER_SCOPE = "user:m1";

type WriteCall = {
  fn: string;
  args: Record<string, unknown>;
  scopeKey: string;
  optimistic: { table: string; id: string; scopeKey: string; data: Record<string, unknown> };
};
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

/** The shared rows plus a second label and projects in the workspace, the team and another team. */
const EXTRA = [
  row("labels", "l2", "ws", { name: "Docs", color: "#3e63dd" }),
  row("projects", "p1", "ws", { name: "Launch" }),
  row("projects", "p2", "team:t1", { name: "Roadmap" }),
  row("projects", "p3", "team:t2", { name: "Ops cleanup" }),
  row("projects", "p4", "ws", { name: "Old project", archivedAt: 3 }),
];
const seed = (extra: ReturnType<typeof row>[] = []) =>
  seedStore({
    scopes: ["ws", "team:t1", "team:t2", USER_SCOPE],
    rows: [...ROWS, ...EXTRA, ...extra],
  });

const openPeek = async (
  user: ReturnType<typeof userEvent.setup>,
  title: string,
  peekName = "Issue peek",
) => {
  await user.click(await screen.findByRole("button", { name: title }));
  return screen.findByRole("complementary", { name: peekName });
};

describe("the peek title", () => {
  it("saves a changed title on Enter as an updateIssue patch with an optimistic row", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seed() });
    const peek = await openPeek(user, "Write the docs");

    const input = within(peek).getByRole("textbox", { name: "Title" });
    expect(input).toHaveValue("Write the docs");
    await user.clear(input);
    await user.type(input, "  Write the user docs  {Enter}");

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      scopeKey: "team:t1",
      args: { workspaceId: "w1", issueId: "i2", patch: { title: "Write the user docs" } },
      optimistic: { table: "issues", id: "i2", data: { title: "Write the user docs" } },
    });
    await waitFor(() =>
      expect(within(peek).getByRole("textbox", { name: "Title" })).toHaveValue(
        "Write the user docs",
      ),
    );
  });

  it("saves on blur, and writes nothing for an empty or unchanged title", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seed() });
    const peek = await openPeek(user, "Write the docs");
    const input = within(peek).getByRole("textbox", { name: "Title" });

    await user.clear(input);
    await user.tab();
    expect(input).toHaveValue("Write the docs");
    await user.click(input);
    await user.tab();
    expect(writes(engine)).toHaveLength(0);

    await user.clear(input);
    await user.type(input, "Docs, rewritten");
    await user.tab();
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]!.args.patch).toEqual({ title: "Docs, rewritten" });
  });

  it("cancels an unsaved edit on the first Esc and closes the peek on the second", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seed() });
    const peek = await openPeek(user, "Write the docs");
    const input = within(peek).getByRole("textbox", { name: "Title" });

    await user.type(input, " more");
    await user.keyboard("{Escape}");
    expect(input).toHaveValue("Write the docs");
    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(writes(engine)).toHaveLength(0);
  });
});

describe("the peek assignee, labels and project", () => {
  it("assigns a member and unassigns, listing the active members only", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({
      store: await seed([
        row("members", "m3", "ws", { displayName: "Gone Gary", status: "removed" }),
      ]),
    });
    const peek = await openPeek(user, "Fix login redirect");

    await user.click(within(peek).getByRole("combobox", { name: "Assignee: Ada Lovelace" }));
    expect(screen.queryByRole("option", { name: "Gone Gary" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: "Grace Hopper" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i1", patch: { assigneeMemberId: "m2" } },
      optimistic: { data: { assigneeMemberId: "m2" } },
    });

    await user.click(await within(peek).findByRole("combobox", { name: "Assignee: Grace Hopper" }));
    await user.click(await screen.findByRole("option", { name: "Unassigned" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    expect(writes(engine)[1]!.args.patch).toEqual({ assigneeMemberId: null });
    await within(peek).findByRole("combobox", { name: "Assignee: Unassigned" });
  });

  it("toggles labels, sending the full set each time", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seed() });
    const peek = await openPeek(user, "Fix login redirect");

    await user.click(within(peek).getByRole("combobox", { name: /^Labels:/ }));
    await user.click(await screen.findByRole("option", { name: "Docs" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]!.args.patch).toEqual({ labelIds: ["l1", "l2"] });
    await within(peek).findByRole("combobox", { name: /^Labels: .*Docs/ });

    // The multi-select stays open after a pick, so the next pick is made in the same popup.
    await user.click(await screen.findByRole("option", { name: /Bug/ }));
    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    expect(writes(engine)[1]!.args.patch).toEqual({ labelIds: ["l2"] });
  });

  it("shows None when the issue has no labels", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seed() });
    const peek = await openPeek(user, "Write the docs");
    expect(within(peek).getByRole("combobox", { name: /^Labels: none$/i })).toBeInTheDocument();
  });

  it("sets and clears the project, offering the workspace and team projects that are live", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seed() });
    const peek = await openPeek(user, "Write the docs");

    await user.click(within(peek).getByRole("combobox", { name: "Project: No project" }));
    const names = (await screen.findAllByRole("option")).map((item) => item.textContent);
    expect(names).toEqual(["No project", "Launch", "Roadmap"]);
    await user.click(screen.getByRole("option", { name: "Roadmap" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i2", patch: { projectId: "p2" } },
      optimistic: { data: { projectId: "p2" } },
    });

    await user.click(await within(peek).findByRole("combobox", { name: "Project: Roadmap" }));
    await user.click(await screen.findByRole("option", { name: "No project" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    expect(writes(engine)[1]!.args.patch).toEqual({ projectId: null });
    await within(peek).findByRole("combobox", { name: "Project: No project" });
  });
});

describe("the peek edits in draft mode", () => {
  const op = (call: WriteCall) => (call.args as { op: Record<string, unknown> }).op;

  it("appends an update op for a title, an assignee and a project instead of a live write", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({
      store: await seed([
        row("changesets", "c1", USER_SCOPE, {
          status: "open",
          name: "Draft",
          ownerMemberId: "m1",
          opCount: 0,
          updatedAt: 10,
        }),
      ]),
    });
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    const peek = await openPeek(user, "Write the docs");

    const input = within(peek).getByRole("textbox", { name: "Title" });
    await user.clear(input);
    await user.type(input, "Docs v2{Enter}");
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    await user.click(within(peek).getByRole("combobox", { name: "Assignee: Unassigned" }));
    await user.click(await screen.findByRole("option", { name: "Grace Hopper" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    await user.click(within(peek).getByRole("combobox", { name: "Project: No project" }));
    await user.click(await screen.findByRole("option", { name: "Launch" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(3));

    expect(writes(engine).map((call) => call.fn)).toEqual([
      "changesets:appendChangesetOp",
      "changesets:appendChangesetOp",
      "changesets:appendChangesetOp",
    ]);
    expect(writes(engine).map((call) => op(call).patch)).toEqual([
      { title: "Docs v2" },
      { assigneeMemberId: "m2" },
      { projectId: "p1" },
    ]);
    expect(op(writes(engine)[0]!)).toMatchObject({
      opType: "update",
      targetId: "i2",
      targetScopeKey: "team:t1",
      baseRev: 1,
    });
    // The peek shows the drafted values, flagged Edited, while the live row is untouched.
    expect(
      await within(peek).findByRole("combobox", { name: "Assignee: Grace Hopper" }),
    ).toBeVisible();
    expect(within(peek).getByRole("combobox", { name: "Project: Launch" })).toBeVisible();
    expect(within(peek).getByRole("textbox", { name: "Title" })).toHaveValue("Docs v2");
    expect(within(peek).getByText("Edited")).toBeInTheDocument();
  });
});

describe("the new issue dialog project", () => {
  const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.click(headerNewIssueButton());
    return screen.findByRole("dialog", { name: /New issue/ });
  };

  it("sends the chosen projectId with the create, and none when No project is chosen", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seed() });
    let dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText("Title"), "With a project");
    await user.click(within(dialog).getByRole("combobox", { name: /^Project:/ }));
    expect(await screen.findByRole("option", { name: "Roadmap" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Ops cleanup" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "Launch" }));
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:createIssue",
      args: { title: "With a project", projectId: "p1" },
      optimistic: { data: { projectId: "p1" } },
    });

    dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText("Title"), "Without");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    expect(writes(engine)[1]!.args).not.toHaveProperty("projectId");
  });

  it("puts the projectId in the draft create patch too", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({
      store: await seed([
        row("changesets", "c1", USER_SCOPE, {
          status: "open",
          name: "Draft",
          ownerMemberId: "m1",
          opCount: 0,
          updatedAt: 10,
        }),
      ]),
    });
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText("Title"), "Drafted with a project");
    await user.click(within(dialog).getByRole("combobox", { name: /^Project:/ }));
    await user.click(await screen.findByRole("option", { name: "Roadmap" }));
    await user.click(
      within(dialog).getByRole("button", { name: /Save to private draft|Add to draft/i }),
    );
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect((writes(engine)[0]!.args as { op: { patch: unknown } }).op.patch).toMatchObject({
      title: "Drafted with a project",
      projectId: "p2",
    });
  });
});

describe("the peek in Spanish", () => {
  it("shows the new controls translated", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seed(), locale: "es" });
    const peek = await openPeek(user, "Write the docs", "Panel de la incidencia");

    expect(within(peek).getByRole("textbox", { name: "Título" })).toHaveValue("Write the docs");
    expect(within(peek).getByText("Responsable")).toBeInTheDocument();
    expect(within(peek).getByRole("combobox", { name: "Responsable: Sin asignar" })).toBeVisible();
    expect(within(peek).getByText("Etiquetas")).toBeInTheDocument();
    expect(within(peek).getByText("Ninguna")).toBeInTheDocument();
    expect(within(peek).getByRole("combobox", { name: /^Etiquetas:/ })).toBeVisible();
    expect(within(peek).getByText("Proyecto")).toBeInTheDocument();
    expect(within(peek).getByRole("combobox", { name: "Proyecto: Sin proyecto" })).toBeVisible();
  });
});
