import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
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

import { DocsSidebar } from "../docs-sidebar";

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

describe("Docs Explorer sidebar (AC9)", () => {
  it("shows ← Workspace, Search docs, the Inbox badge and the four trees", async () => {
    renderInSync(<DocsSidebar {...props} teamKey="CORE" />, await seeded());

    expect(await screen.findByRole("region", { name: "WORKSPACE" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "CORE" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "SHARED WITH CORE" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "MY DRAFTS" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "← Workspace" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search docs" })).toBeInTheDocument();
    // One doc is waiting in review.
    expect(screen.getByRole("button", { name: "Inbox, 1 unread" })).toBeInTheDocument();
    const shared = screen.getByRole("region", { name: "SHARED WITH CORE" });
    expect(within(shared).getByText("Ops policy")).toBeInTheDocument();
  });

  it("opens a doc through the URL and creates a doc in a section", async () => {
    navigate.mockClear();
    renderInSync(<DocsSidebar {...props} teamKey="CORE" />, await seeded());

    fireEvent.click(await screen.findByRole("button", { name: /Team runbook/ }));
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/w/$slug/team/$teamKey/docs",
        search: { doc: "d2", tab: "editor" },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "New doc in MY DRAFTS" }));
    await waitFor(() => expect(createDoc).toHaveBeenCalledTimes(1));
    const [args] = createDoc.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(args).toMatchObject({ workspaceId: "w1", scopeKey: "user:m1", title: "Untitled" });
  });

  it("filters the trees by title and key", async () => {
    renderInSync(<DocsSidebar {...props} teamKey="CORE" />, await seeded());

    fireEvent.change(await screen.findByLabelText("Filter docs"), { target: { value: "onboard" } });
    expect(await screen.findByRole("button", { name: /Onboarding/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Team runbook/ })).not.toBeInTheDocument();
  });

  it("imports a .md file as a private draft with its body in one call", async () => {
    createDoc.mockClear();
    renderInSync(<DocsSidebar {...props} teamKey="CORE" />, await seeded());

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
