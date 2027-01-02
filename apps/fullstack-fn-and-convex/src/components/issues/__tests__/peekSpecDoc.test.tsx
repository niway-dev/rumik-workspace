import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useNavigate,
} from "@tanstack/react-router";
import { TEAM_SCOPE, issueRow, renderInSync, row, seedWarmTeam, team } from "./replicaFixtures";

const activityRows = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    return {
      data:
        name === "workspaces:getWorkspace"
          ? { me: { memberId: "m1" } }
          : name === "issues:listIssueActivity"
            ? activityRows.rows
            : undefined,
      error: null,
      isFetching: false,
      refetch: async () => ({ data: undefined, isError: false }),
    };
  },
}));
const server = vi.hoisted(() => ({ reachable: true, createDoc: vi.fn() }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => server.reachable }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: vi.fn() };
  const other = vi.fn();
  return {
    useConvex: () => client,
    useMutation: (ref: never) =>
      getFunctionName(ref) === "docs:createDoc" ? server.createDoc : other,
  };
});

import { TeamIssues } from "../team-issues";

afterEach(() => {
  activityRows.rows = [];
});

const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  onSearchChange: vi.fn(),
  onLeave: vi.fn(),
};

const doc = (id: string, number: number, scopeKey: string, title: string, extra = {}) =>
  row("docs", id, scopeKey, {
    number,
    title,
    status: "published",
    ownerMemberId: "m1",
    tags: [],
    ...extra,
  });

async function seeded(issueExtra: Record<string, unknown> = {}) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [issueRow("i1", 1, issueExtra)], "user:m1");
  await store.applyBatch({
    upserts: [
      row("teams", team.teamId, "ws", { key: team.key, name: team.name }),
      row("docFolders", "f-ws", "ws", { name: "Handbook", sortKey: "a" }),
      row("docFolders", "f-team", TEAM_SCOPE, { name: "Specs", sortKey: "a" }),
      doc("d-ws", 1, "ws", "Onboarding", { folderId: "f-ws" }),
      doc("d-team", 2, TEAM_SCOPE, "Team runbook", { folderId: "f-team" }),
      doc("d-other", 3, TEAM_SCOPE, "Conflict policy"),
      doc("d-draft", 4, "user:m1", "Private notes", { status: "draft" }),
      doc("d-other-team", 5, "team:other", "Other team doc"),
      doc("d-gone", 6, "ws", "Archived", { archivedAt: 5 }),
    ],
    deletes: [],
  });
  return store;
}

const writes = (engine: { write: { mock: { calls: unknown[][] } } }) =>
  engine.write.mock.calls.map(([call]) => call as { fn: string; args: Record<string, unknown> });

const openAddDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  const section = await screen.findByRole("region", { name: "Documents" });
  await user.click(await within(section).findByRole("button", { name: "Add document" }));
  await screen.findByRole("option", { name: /Onboarding/ });
  const search = screen.getByRole("combobox", { name: /^Title, DOC number/ });
  await waitFor(() => expect(search).toHaveFocus());
  return search;
};

const openRowMenu = async (
  user: ReturnType<typeof userEvent.setup>,
  title: string,
  item: string,
) => {
  await user.click(await screen.findByRole("button", { name: `Actions for ${title}` }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
};

describe("the Documents section in the web peek", () => {
  it("shows the spec first, then attachments with their locations", async () => {
    const onOpenDoc = vi.fn();
    renderInSync(
      <TeamIssues {...props} peek="NIW-1" slug="acme" onOpenDoc={onOpenDoc} />,
      await seeded({ specDocId: "d-team", docIds: ["d-ws"] }),
    );
    const section = await screen.findByRole("region", { name: "Documents" });
    await waitFor(() => expect(within(section).getByText("Team runbook")).toBeInTheDocument());
    const rows = within(section)
      .getAllByRole("link")
      .filter((link) => link.getAttribute("target") === null);
    expect(rows.map((link) => link.textContent)).toEqual([
      "Team runbookSpecCore / Specs",
      "OnboardingWorkspace / Handbook",
    ]);
    expect(within(section).getByText("Spec")).toBeInTheDocument();
  });

  it("shows loading rows and disables editing until the docs explorer is ready", async () => {
    const user = userEvent.setup();
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [
      issueRow("i1", 1, {
        title: "Loading docs",
        sortKey: "a0",
        specDocId: "d1",
        docIds: ["d2"],
      }),
    ]);
    await store.setAccessState({
      accessVersion: 2,
      scopes: ["ws", TEAM_SCOPE, "user:m1"],
    });
    const onOpenDoc = vi.fn();
    const { engine } = renderInSync(
      <TeamIssues {...props} peek="NIW-1" slug="acme" onOpenDoc={onOpenDoc} />,
      store,
    );
    const section = await screen.findByRole("region", { name: "Documents" });
    await waitFor(() => expect(within(section).getAllByText("Loading…")).toHaveLength(2));
    expect(section).toHaveAttribute("aria-busy", "true");
    expect(within(section).queryByText("A document you cannot read here")).toBeNull();
    expect(within(section).getByRole("button", { name: "Add document" })).toBeDisabled();

    await user.click(within(section).getAllByRole("button", { name: "Actions for Loading…" })[0]!);
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Remove from issue" })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    expect(screen.getByRole("menuitem", { name: "Stop using as spec" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("menuitem", { name: "Open" }));
    expect(onOpenDoc).toHaveBeenLastCalledWith({ docId: "d1" }, { newTab: false });
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("shows the empty line with no documents", async () => {
    renderInSync(<TeamIssues {...props} peek="NIW-1" slug="acme" />, await seeded());
    const section = await screen.findByRole("region", { name: "Documents" });
    expect(
      within(section).getByText(
        "Nothing attached yet. Add a spec so people and agents know what to build.",
      ),
    ).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Add document" })).toBeInTheDocument();
  });

  it("opens a linked id that is not among the candidates", async () => {
    const onOpenDoc = vi.fn();
    renderInSync(
      <TeamIssues {...props} peek="NIW-1" slug="acme" onOpenDoc={onOpenDoc} />,
      await seeded({ docIds: ["d-other-team"] }),
    );
    const section = await screen.findByRole("region", { name: "Documents" });
    const link = await within(section).findByRole("link", {
      name: /^A document you cannot read here/,
    });
    expect(link).toHaveAttribute("href", "/w/acme/docs?doc=d-other-team&tab=editor");
    fireEvent.click(link);
    expect(onOpenDoc).toHaveBeenCalledWith({ docId: "d-other-team" }, { newTab: false });
  });

  it("opens a document in the app on click, leaves modified and middle clicks to the browser, and the arrow opens a new tab", async () => {
    const onOpenDoc = vi.fn();
    renderInSync(
      <TeamIssues {...props} peek="NIW-1" slug="acme" onOpenDoc={onOpenDoc} />,
      await seeded({ specDocId: "d-team" }),
    );
    const section = await screen.findByRole("region", { name: "Documents" });
    const link = await within(section).findByRole("link", { name: /^Team runbook/ });
    expect(link).toHaveAttribute("href", "/w/acme/team/CORE/docs?doc=d-team&tab=editor");

    const plain = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(onOpenDoc).toHaveBeenLastCalledWith(
      { docId: "d-team", teamKey: "CORE" },
      { newTab: false },
    );

    const command = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      metaKey: true,
    });
    link.dispatchEvent(command);
    expect(command.defaultPrevented).toBe(false);
    expect(onOpenDoc).toHaveBeenCalledTimes(1);

    const middle = new MouseEvent("click", { bubbles: true, cancelable: true, button: 1 });
    link.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(false);
    expect(onOpenDoc).toHaveBeenCalledTimes(1);

    const arrow = within(section).getByRole("link", { name: "Open Team runbook in a new tab" });
    expect(arrow).toHaveAttribute("target", "_blank");
    expect(arrow).toHaveAttribute("rel", "noopener noreferrer");
    expect(arrow).toHaveAttribute("href", "/w/acme/team/CORE/docs?doc=d-team&tab=editor");
    expect(onOpenDoc).toHaveBeenCalledTimes(1);

    const user = userEvent.setup();
    await user.click(within(section).getByRole("button", { name: "Actions for Team runbook" }));
    await user.click(await screen.findByRole("menuitem", { name: "Open in a new tab" }));
    expect(onOpenDoc).toHaveBeenLastCalledWith(
      { docId: "d-team", teamKey: "CORE" },
      { newTab: true },
    );
  });

  it("adds a document through the dialog, appending to the ones already there", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(
      <TeamIssues {...props} peek="NIW-1" slug="acme" />,
      await seeded({ specDocId: "d-team" }),
    );
    await openAddDialog(user);
    const options = screen.getAllByRole("option").map((option) => option.textContent);
    expect(options.some((text) => text?.includes("Private notes"))).toBe(false);
    expect(options.some((text) => text?.includes("Other team doc"))).toBe(false);
    await user.click(screen.getByRole("option", { name: /Onboarding/ }));
    await user.click(screen.getByRole("button", { name: "Add 1 document" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { workspaceId: "w1", issueId: "i1", patch: { docIds: ["d-ws"] } },
    });
  });

  it("makes the first added document the spec when the issue has none", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(
      <TeamIssues {...props} peek="NIW-1" slug="acme" />,
      await seeded(),
    );
    await openAddDialog(user);
    await user.click(screen.getByRole("option", { name: /Onboarding/ }));
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { workspaceId: "w1", issueId: "i1", patch: { specDocId: "d-ws" } },
    });
  });

  it("closes only the dialog on Escape and leaves the peek open", async () => {
    const user = userEvent.setup();
    const onSearchChange = vi.fn();
    renderInSync(
      <TeamIssues {...props} onSearchChange={onSearchChange} peek="NIW-1" slug="acme" />,
      await seeded(),
    );
    await openAddDialog(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
    expect(onSearchChange).not.toHaveBeenCalled();
  });

  it("creates a document in the issue's team and attaches it after the server answers", async () => {
    server.createDoc.mockReset().mockResolvedValue({ key: "DOC-7" });
    const user = userEvent.setup();
    const { engine } = renderInSync(
      <TeamIssues {...props} peek="NIW-1" slug="acme" />,
      await seeded(),
    );
    const search = await openAddDialog(user);
    await user.type(search, "Retry policy");
    await user.click(screen.getByRole("button", { name: "New document in Core" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(server.createDoc).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1", scopeKey: TEAM_SCOPE, title: "Retry policy" }),
    );
    const { docId } = server.createDoc.mock.calls[0]![0] as { docId: string };
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i1", patch: { specDocId: docId } },
    });
    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
  });

  it("turns creating off offline and still attaches an existing document", async () => {
    server.reachable = false;
    try {
      const user = userEvent.setup();
      const { engine } = renderInSync(
        <TeamIssues {...props} peek="NIW-1" slug="acme" />,
        await seeded(),
      );
      await openAddDialog(user);
      const create = screen.getByRole("button", { name: "New document in Core" });
      expect(create).toBeDisabled();
      expect(create).toHaveAccessibleDescription(/offline/i);
      await user.click(screen.getByRole("option", { name: /Onboarding/ }));
      await user.click(screen.getByRole("button", { name: "Add 1 document" }));
      await waitFor(() => expect(writes(engine)).toHaveLength(1));
    } finally {
      server.reachable = true;
    }
  });

  it("turns creating off in Draft mode", async () => {
    const user = userEvent.setup();
    renderInSync(<TeamIssues {...props} peek="NIW-1" slug="acme" />, await seeded());
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    await openAddDialog(user);
    const create = screen.getByRole("button", { name: "New document in Core" });
    expect(create).toBeDisabled();
    expect(create).toHaveAccessibleDescription(/draft/i);
  });

  it("uses an attachment as spec in one patch and stops using the spec without removing it", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(
      <TeamIssues {...props} peek="NIW-1" slug="acme" />,
      await seeded({ specDocId: "d-team", docIds: ["d-ws"] }),
    );
    await waitFor(() => expect(screen.getByText("Onboarding")).toBeInTheDocument());
    await openRowMenu(user, "Onboarding", "Use as spec");
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: {
        patch: { specDocId: "d-ws", docIds: ["d-team"] },
      },
    });

    await openRowMenu(user, "Team runbook", "Stop using as spec");
    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    expect(writes(engine)[1]).toMatchObject({
      fn: "issues:updateIssue",
      args: {
        patch: { specDocId: null, docIds: ["d-team", "d-ws"] },
      },
    });
  });

  it("removes an attachment and clears the list when it was the last", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(
      <TeamIssues {...props} peek="NIW-1" slug="acme" />,
      await seeded({ specDocId: "d-team", docIds: ["d-ws"] }),
    );
    await waitFor(() => expect(screen.getByText("Onboarding")).toBeInTheDocument());
    await openRowMenu(user, "Onboarding", "Remove from issue");
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { patch: { docIds: [] } },
    });
  });
});

describe("the Activity reasons in the web peek", () => {
  it("says why a document left and reads old document changes without a reason", async () => {
    activityRows.rows = [
      {
        seq: 2,
        rev: 4,
        kind: "update",
        actor: { kind: "member", id: "m1", name: "Ada" },
        patch: { docIds: null },
        docRemoval: { title: "Runbook", reason: "unshared", teamName: "Design" },
        createdAt: 2,
      },
      {
        seq: 1,
        rev: 3,
        kind: "update",
        actor: { kind: "member", id: "m2", name: "Bob" },
        patch: { docIds: null },
        createdAt: 1,
      },
    ];
    renderInSync(<TeamIssues {...props} peek="NIW-1" slug="acme" />, await seeded());
    expect(
      await screen.findByText(
        'Design stopped sharing "Runbook" with Core, so it was removed from this issue.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Bob changed documents")).toBeInTheDocument();
  });
});

describe("Back from the web docs screen to an issue peek", () => {
  it("click opens the document in this tab and Back returns to the issue with its peek open", async () => {
    const issuesRoute = createRoute({
      getParentRoute: () => root,
      path: "/issues",
      validateSearch: (search: Record<string, unknown>): { peek?: string } =>
        typeof search.peek === "string" ? { peek: search.peek } : {},
    });
    const docsRoute = createRoute({
      getParentRoute: () => root,
      path: "/docs",
      validateSearch: (search: Record<string, unknown>): { doc?: string; tab: string } => ({
        ...(typeof search.doc === "string" ? { doc: search.doc } : {}),
        tab: search.tab === "table" ? "table" : "editor",
      }),
    });
    function IssuesPage() {
      const search = issuesRoute.useSearch() as { peek?: string };
      const navigate = useNavigate() as unknown as (options: Record<string, unknown>) => void;
      return (
        <TeamIssues
          {...props}
          peek={search.peek}
          slug="acme"
          onSearchChange={(next) => {
            if ("peek" in next) {
              navigate({
                to: "/issues",
                search: { peek: next.peek },
                replace: true,
              });
            }
          }}
          onOpenDoc={(target, options) => {
            if (options.newTab) {
              window.open(`/docs?doc=${target.docId}&tab=editor`, "_blank", "noopener");
              return;
            }
            navigate({ to: "/docs", search: { doc: target.docId, tab: "editor" } });
          }}
        />
      );
    }
    function DocsPage() {
      return <p>Docs screen</p>;
    }
    const root = createRootRoute({
      component: () => (
        <>
          <button type="button" data-testid="back" onClick={() => history.back()}>
            Back
          </button>
          <Outlet />
        </>
      ),
    });
    issuesRoute.options.component = IssuesPage;
    docsRoute.options.component = DocsPage;
    const history = createMemoryHistory({
      initialEntries: ["/issues?peek=NIW-1"],
    });
    const router = createRouter({
      routeTree: root.addChildren([issuesRoute, docsRoute]),
      history,
    });
    const store = await seeded({ specDocId: "d-team" });
    renderInSync(<RouterProvider router={router} />, store);
    const user = userEvent.setup();
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const section = await within(peek).findByRole("region", { name: "Documents" });
    await user.click(await within(section).findByRole("link", { name: /^Team runbook/ }));
    expect(await screen.findByText("Docs screen")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/docs");
    expect(router.state.location.search).toEqual({ doc: "d-team", tab: "editor" });

    act(() => history.back());
    expect(await screen.findByText("Team runbook")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/issues");
    expect(router.state.location.search).toEqual({ peek: "NIW-1" });
  });
});
