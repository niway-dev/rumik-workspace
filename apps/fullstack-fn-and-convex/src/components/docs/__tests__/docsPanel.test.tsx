import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import userEvent from "@testing-library/user-event";
import {
  CommandRegistryProvider,
  consumeNewDocFocus,
  currentOs,
  shortcutKeysLabel,
  useCommandHandler,
  useCommandRegistry,
  type CommandRegistry,
} from "@rumik/web-ui";
import {
  TEAM_ID,
  TEAM_SCOPE,
  renderInSync,
  row,
  seedWarmTeam,
  team,
} from "../../issues/__tests__/replicaFixtures";

const navigate = vi.fn();
const createDoc = vi.fn(async (_args?: unknown) => ({}));
let search: Record<string, unknown> = {};
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useSearch: () => search,
}));
const mutation = vi.fn(async (_ref: unknown, _args: unknown) => ({}));
vi.mock("convex/react", () => ({
  useMutation: () => createDoc,
  useConvex: () => ({ mutation, query: async () => [] }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, error: null }),
}));
vi.mock("@/hooks/use-workspace", () => ({
  useTeamByKey: () => ({ status: "ready", ...team, isMember: true, myRole: null }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { DocsPanel } from "../docs-panel";

const doc = (id: string, number: number, scopeKey: string, title: string, extra = {}) =>
  row("docs", id, scopeKey, {
    number,
    title,
    status: "published",
    ownerMemberId: "m1",
    tags: [],
    ...extra,
  });

async function seeded() {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [], "user:m1");
  await store.applyBatch({
    upserts: [
      row("teams", TEAM_ID, "ws", { key: team.key, name: team.name }),
      row("docFolders", "f1", "ws", { name: "Handbook", sortKey: "a" }),
      doc("d1", 1, "ws", "Onboarding", { folderId: "f1" }),
      doc("d2", 2, TEAM_SCOPE, "Team runbook", { status: "in_review" }),
      doc("d3", 3, "user:m1", "Private notes", { status: "draft" }),
      row("docGrants", "g1", TEAM_SCOPE, {
        docId: "d9",
        sourceTeamId: "other",
        granteeTeamId: TEAM_ID,
        role: "view",
        docNumber: 9,
        docTitle: "Ops policy",
        docStatus: "published",
      }),
    ],
    deletes: [],
  });
  return store;
}

const props = { slug: "acme", workspaceId: "w1" };

// The explorer's order and view choices live on the device: no test leaves one to the next.
beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe("Docs Explorer panel (AC9, AC4)", () => {
  it("shows one Docs header, Search docs, the Inbox badge and the four scopes, and no back link", async () => {
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    expect(await screen.findByRole("region", { name: "Workspace" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: team.name })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Shared with me" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Private · only you" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Workspace" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: "Docs" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Search docs" })).toHaveTextContent(
      shortcutKeysLabel("commandMenu", "web", currentOs()) ?? "",
    );
    // One doc is waiting in review.
    expect(screen.getByRole("button", { name: "Inbox, 1 unread" })).toBeInTheDocument();
    const shared = screen.getByRole("region", { name: "Shared with me" });
    expect(within(shared).getByText("Ops policy")).toBeInTheDocument();
  });

  it("goes to the Docs home from the title and to the table, keeping the open doc", async () => {
    navigate.mockClear();
    search = { doc: "d2" };
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    fireEvent.click(await screen.findByRole("button", { name: "Docs" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: { tab: "editor" } }),
    );
    // The Editor tab must lead back to the doc that was open.
    fireEvent.click(screen.getByRole("button", { name: "All docs as a table" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: { doc: "d2", tab: "table" } }),
    );
    navigate.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Inbox, 1 unread" }));
    expect(navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: { doc: "d2", tab: "table" } }),
    );
    search = {};
  });

  it("orders the docs by last edit when asked, and keeps the choice on the device", async () => {
    const store = await seeded();
    await store.applyBatch({
      upserts: [
        doc("d4", 4, "ws", "Alpha", { updatedAt: 1 }),
        doc("d5", 5, "ws", "Zulu", { updatedAt: 2 }),
      ],
      deletes: [],
    });
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, store);
    const titles = () =>
      within(screen.getByRole("region", { name: "Workspace" }))
        .getAllByRole("button", { name: /^DOC-\d+ ?(Alpha|Zulu)/ })
        .map((button) => (button.textContent?.includes("Alpha") ? "Alpha" : "Zulu"));
    await screen.findByRole("button", { name: /^DOC-5/ });
    expect(titles()).toEqual(["Alpha", "Zulu"]);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sort and view options" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Last edited" }));
    expect(titles()).toEqual(["Zulu", "Alpha"]);
    expect(localStorage.getItem("rumik.docs.sort")).toBe("updated");
  });

  it("opens the Workspace page at Where things live from a section's (?) (AC13)", async () => {
    navigate.mockClear();
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    const workspace = await screen.findByRole("region", { name: "Workspace" });
    fireEvent.click(within(workspace).getByRole("button", { name: /^What is /i }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/workspace",
      params: { slug: "acme" },
      hash: "where-things-live",
    });
    // Every section header carries one.
    expect(screen.getAllByRole("button", { name: /^What is /i }).length).toBeGreaterThanOrEqual(4);
  });

  it("opens a doc through the URL and creates a doc in a section", async () => {
    navigate.mockClear();
    const { engine } = renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    fireEvent.click(await screen.findByRole("button", { name: /^DOC-2/ }));
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/w/$slug/team/$teamKey/docs",
        search: { doc: "d2", tab: "editor" },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "New doc in Private" }));
    await waitFor(() => expect(createDoc).toHaveBeenCalledTimes(1));
    const [args] = createDoc.mock.calls[0] as unknown as [Record<string, unknown>];
    // The doc has no title (the editor shows a placeholder), and the replica is asked to pull so
    // the explorer lists it at once.
    expect(args).toMatchObject({
      workspaceId: "w1",
      scopeKey: "user:m1",
      title: "",
      untitled: true,
    });
    await waitFor(() => expect(engine.syncOnce).toHaveBeenCalled());
  });

  it("names a new folder in an in-app dialog, never with window.prompt", async () => {
    createDoc.mockClear();
    const prompt = vi.spyOn(window, "prompt");
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    fireEvent.click(await screen.findByRole("button", { name: "New folder in Private" }));
    const name = screen.getByLabelText("Folder name");
    // Esc cancels: nothing is created.
    fireEvent.keyDown(name, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("Folder name")).not.toBeInTheDocument());
    expect(createDoc).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "New folder in Private" }));
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: " Specs " } });
    fireEvent.keyDown(screen.getByLabelText("Folder name"), { key: "Enter" });
    await waitFor(() => expect(createDoc).toHaveBeenCalledTimes(1));
    expect(createDoc.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "w1",
      scopeKey: "user:m1",
      name: "Specs",
    });
    expect(prompt).not.toHaveBeenCalled();
    prompt.mockRestore();
  });

  it("creates a doc in the team's section when the new-doc command arrives on a team's docs", async () => {
    createDoc.mockClear();
    navigate.mockClear();
    const seen: { registry: CommandRegistry | null } = { registry: null };
    function Grab() {
      seen.registry = useCommandRegistry();
      return null;
    }
    renderInSync(
      <CommandRegistryProvider>
        <Grab />
        <DocsPanel {...props} teamKey="CORE" />
      </CommandRegistryProvider>,
      await seeded(),
    );
    await screen.findByRole("region", { name: team.name });
    expect(seen.registry?.request("new-doc", { wait: false })).toBe(true);
    await waitFor(() => expect(createDoc).toHaveBeenCalledTimes(1));
    const [args] = createDoc.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(args).toMatchObject({ scopeKey: TEAM_SCOPE, untitled: true });
    // The editor opens it.
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        expect.objectContaining({ search: expect.objectContaining({ tab: "editor" }) }),
      ),
    );
    const docId = (args as { docId: string }).docId;
    expect(consumeNewDocFocus(docId)).toBe(true);
  });

  it("creates one doc for two new-doc requests made while the first is in flight", async () => {
    createDoc.mockClear();
    navigate.mockClear();
    const seen: { registry: CommandRegistry | null } = { registry: null };
    function Grab() {
      seen.registry = useCommandRegistry();
      return null;
    }
    renderInSync(
      <CommandRegistryProvider>
        <Grab />
        <DocsPanel {...props} teamKey="CORE" />
      </CommandRegistryProvider>,
      await seeded(),
    );
    await screen.findByRole("region", { name: team.name });

    seen.registry?.request("new-doc", { wait: false });
    seen.registry?.request("new-doc", { wait: false });
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(createDoc).toHaveBeenCalledTimes(1);
  });

  it("asks for the command menu from Search docs", async () => {
    const asked = vi.fn();
    function Menu() {
      useCommandHandler("open-command-menu", asked);
      return null;
    }
    renderInSync(
      <CommandRegistryProvider>
        <Menu />
        <DocsPanel {...props} teamKey="CORE" />
      </CommandRegistryProvider>,
      await seeded(),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Search docs" }));
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("names where New → Doc files: the team on its docs, a private draft in Workspace Docs", async () => {
    const user = userEvent.setup();
    const inTeam = renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());
    await screen.findByRole("region", { name: team.name });
    await user.click(screen.getByRole("button", { name: "New" }));
    expect(await screen.findByRole("menuitem", { name: `Doc ${team.name}` })).toBeInTheDocument();
    inTeam.unmount();

    createDoc.mockClear();
    renderInSync(<DocsPanel {...props} />, await seeded());
    await screen.findByRole("region", { name: "Private · only you" });
    await user.click(screen.getByRole("button", { name: "New" }));
    await user.click(await screen.findByRole("menuitem", { name: "Doc private draft" }));
    await waitFor(() => expect(createDoc).toHaveBeenCalledTimes(1));
    expect(createDoc.mock.calls[0]?.[0]).toMatchObject({ scopeKey: "user:m1" });
  });

  it("imports a .md file as a private draft with its body in one call", async () => {
    createDoc.mockClear();
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    const user = userEvent.setup();
    await screen.findByRole("region", { name: team.name });
    await user.click(screen.getByRole("button", { name: "New" }));
    await user.click(await screen.findByRole("menuitem", { name: "Import Markdown…" }));
    const input = await screen.findByLabelText("Choose Markdown files");
    const file = new File(["---\ntitle: Imported spec\n---\n\nHello"], "spec.md");
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole("button", { name: "Import 1 to drafts" }));
    await waitFor(() => expect(createDoc).toHaveBeenCalledTimes(1));
    const [args] = createDoc.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(args).toMatchObject({
      workspaceId: "w1",
      scopeKey: "user:m1",
      title: "Imported spec",
      content: { type: "doc" },
    });
    expect(typeof args.bodyOperationId).toBe("string");
    expect(args.bodyOperationId).not.toBe(args.operationId);
  });
});

describe("Docs Explorer panel: the landing view's commands", () => {
  it("opens the Markdown import dialog on import-doc", async () => {
    const seen: { registry: CommandRegistry | null } = { registry: null };
    function Grab() {
      seen.registry = useCommandRegistry();
      return null;
    }
    renderInSync(
      <CommandRegistryProvider>
        <Grab />
        <DocsPanel {...props} teamKey="CORE" />
      </CommandRegistryProvider>,
      await seeded(),
    );
    await screen.findByRole("region", { name: team.name });
    act(() => void seen.registry?.request("import-doc", { wait: false }));
    expect(await screen.findByLabelText("Choose Markdown files")).toBeInTheDocument();
  });
});

describe("Docs Explorer panel row menus", () => {
  it("renames a doc in place with a live write", async () => {
    const user = userEvent.setup();
    mutation.mockClear();
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    fireEvent.contextMenu(await screen.findByRole("button", { name: /^DOC-2/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: "New name for Team runbook" });
    await waitFor(() => expect(field).toHaveFocus());
    await user.keyboard("Runbook{Enter}");

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    expect(mutation.mock.calls[0]![1]).toMatchObject({
      docId: "d2",
      patch: { title: "Runbook" },
    });
  });

  it("deletes a doc from its row and leaves the open doc on screen", async () => {
    const user = userEvent.setup();
    mutation.mockClear();
    navigate.mockClear();
    search = { doc: "d2" };
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    fireEvent.contextMenu(await screen.findByRole("button", { name: /^DOC-1/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    expect(mutation.mock.calls[0]![1]).toMatchObject({ docId: "d1" });
    expect(navigate).not.toHaveBeenCalled();
    search = {};
  });
});
