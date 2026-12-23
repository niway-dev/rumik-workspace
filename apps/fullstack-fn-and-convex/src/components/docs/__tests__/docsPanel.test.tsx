import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  CommandRegistryProvider,
  consumeNewDocFocus,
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
vi.mock("convex/react", () => ({ useMutation: () => createDoc }));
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

describe("Docs Explorer panel (AC9, AC4)", () => {
  it("shows Search docs, the Inbox badge and the four trees, and no back link (the rail is the way out)", async () => {
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    expect(await screen.findByRole("region", { name: "WORKSPACE" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "CORE" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "SHARED WITH CORE" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "PRIVATE" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Workspace" })).not.toBeInTheDocument();
    // The panel's own title says "Docs"; the explorer keeps only the scope and the count.
    expect(screen.queryByText(/^Docs$/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search docs" })).toBeInTheDocument();
    // One doc is waiting in review.
    expect(screen.getByRole("button", { name: "Inbox, 1 unread" })).toBeInTheDocument();
    const shared = screen.getByRole("region", { name: "SHARED WITH CORE" });
    expect(within(shared).getByText("Ops policy")).toBeInTheDocument();
  });

  it("opens the Workspace page at Where things live from a section's (?) (AC13)", async () => {
    navigate.mockClear();
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    const workspace = await screen.findByRole("region", { name: "WORKSPACE" });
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

    fireEvent.click(await screen.findByRole("button", { name: /Team runbook/ }));
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/w/$slug/team/$teamKey/docs",
        search: { doc: "d2", tab: "editor" },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "New doc in PRIVATE" }));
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

    fireEvent.click(await screen.findByRole("button", { name: "New folder in PRIVATE" }));
    const name = screen.getByLabelText("Folder name");
    // Esc cancels: nothing is created.
    fireEvent.keyDown(name, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("Folder name")).not.toBeInTheDocument());
    expect(createDoc).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "New folder in PRIVATE" }));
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
    await screen.findByRole("region", { name: "CORE" });
    // The explorer must have loaded before the request can pick a section.
    fireEvent.change(screen.getByLabelText("Filter docs"), { target: { value: "runbook" } });

    expect(seen.registry?.request("new-doc", { wait: false })).toBe(true);
    await waitFor(() => expect(createDoc).toHaveBeenCalledTimes(1));
    const [args] = createDoc.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(args).toMatchObject({ scopeKey: TEAM_SCOPE, untitled: true });
    // The filter is cleared so the new doc is not hidden by it, and the editor opens it.
    await waitFor(() => expect(screen.getByLabelText("Filter docs")).toHaveValue(""));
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
    await screen.findByRole("region", { name: "CORE" });

    seen.registry?.request("new-doc", { wait: false });
    seen.registry?.request("new-doc", { wait: false });
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(createDoc).toHaveBeenCalledTimes(1);
  });

  it("lists the recent docs in the search dialog before anything is typed, and opens one", async () => {
    navigate.mockClear();
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    fireEvent.click(await screen.findByRole("button", { name: "Search docs" }));
    const recent = await screen.findByRole("group", { name: "Recent" });
    expect(within(recent).getAllByRole("option")).toHaveLength(3);
    fireEvent.click(within(recent).getByRole("option", { name: /Team runbook/ }));
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: { doc: "d2", tab: "editor" } }),
    );
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
  });

  it("filters the trees by title and key", async () => {
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    fireEvent.change(await screen.findByLabelText("Filter docs"), { target: { value: "onboard" } });
    expect(await screen.findByRole("button", { name: /Onboarding/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Team runbook/ })).not.toBeInTheDocument();
  });

  it("imports a .md file as a private draft with its body in one call", async () => {
    createDoc.mockClear();
    renderInSync(<DocsPanel {...props} teamKey="CORE" />, await seeded());

    fireEvent.click(await screen.findByRole("button", { name: "Import" }));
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
    await screen.findByRole("region", { name: "CORE" });
    act(() => void seen.registry?.request("import-doc", { wait: false }));
    expect(await screen.findByLabelText("Choose Markdown files")).toBeInTheDocument();
  });
});
