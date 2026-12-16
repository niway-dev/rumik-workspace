import { screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  TEAM_ID,
  TEAM_SCOPE,
  renderInSync,
  row,
  seedWarmTeam,
} from "../issues/__tests__/replicaFixtures";

/** Every live query the sidebar subscribed to. */
const subscribed: string[] = [];
/** When true, `listTeams` has not answered yet (`data` is `undefined`). */
let liveTeamsPending = false;
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    subscribed.push(name);
    const data: Record<string, unknown> = {
      "teams:listTeams": liveTeamsPending
        ? undefined
        : [{ teamId: TEAM_ID, key: "CORE", name: "Core", isMember: true }],
    };
    return { data: data[name], error: null };
  },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children?: ReactNode; to?: string }) => (
    <a href={to ?? "/x"}>{children}</a>
  ),
  useLocation: () => ({ pathname: "/w/acme" }),
  useNavigate: () => vi.fn(),
}));
vi.mock("@/hooks/use-session", () => ({ useSignOut: () => ({ mutateAsync: vi.fn() }) }));
vi.mock("@/components/sync/account-footer", () => ({ AccountFooter: () => null }));

import { WorkspaceSidebar } from "../workspace-sidebar";

const USER_SCOPE = "user:m1";
const props = { slug: "acme", workspaceId: "w1", workspaceName: "Acme", isAdmin: false };

async function seed(extra: ReturnType<typeof row>[]) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [], USER_SCOPE);
  await store.applyBatch({ upserts: extra, deletes: [] });
  return store;
}

const changeset = row("changesets", "c1", USER_SCOPE, {
  status: "open",
  name: "Draft 2026-12-11",
  opCount: 0,
  updatedAt: 10,
});
const op = (id: string, seq: number) =>
  row("changesetOps", id, USER_SCOPE, {
    changesetId: "c1",
    seq,
    opType: "create",
    targetKind: "issue",
    targetId: `d${seq}`,
    targetScopeKey: TEAM_SCOPE,
    patch: { title: `Idea ${seq}` },
  });

describe("workspace sidebar private drafts (AC16)", () => {
  it("lists the open draft from the replica, counted by its ops, with no changeset query", async () => {
    subscribed.length = 0;
    renderInSync(
      <WorkspaceSidebar {...props} />,
      await seed([changeset, op("o1", 1), op("o2", 2)]),
    );

    expect(await screen.findByText("Private drafts")).toBeInTheDocument();
    expect(screen.getByText("Draft 2026-12-11")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(subscribed).not.toContain("changesets:listMyChangesets");
  });

  it("lists the draft from the replica's teams while listTeams has not answered", async () => {
    liveTeamsPending = true;
    try {
      renderInSync(
        <WorkspaceSidebar {...props} />,
        await seed([
          row("teams", TEAM_ID, "ws", { key: "CORE", name: "Core" }),
          changeset,
          op("o1", 1),
        ]),
      );

      expect(await screen.findByText("Private drafts")).toBeInTheDocument();
      expect(screen.getByText("Draft 2026-12-11")).toBeInTheDocument();
    } finally {
      liveTeamsPending = false;
    }
  });

  it("shows no drafts section for a draft with no ops", async () => {
    renderInSync(<WorkspaceSidebar {...props} />, await seed([changeset]));

    await screen.findByText("Core");
    expect(screen.queryByText("Private drafts")).not.toBeInTheDocument();
  });
});

describe("workspace sidebar docs entries (AC9)", () => {
  it("adds Workspace Docs once and a flat Docs row under each team", async () => {
    renderInSync(<WorkspaceSidebar {...props} />, await seed([]));

    expect(await screen.findByText("Workspace Docs")).toBeInTheDocument();
    expect(screen.getAllByText("Docs")).toHaveLength(1);
    expect(screen.getAllByText("Workspace Docs")).toHaveLength(1);
  });
});

describe("workspace sidebar settings entries", () => {
  it("shows General and Members settings links for admins", async () => {
    renderInSync(<WorkspaceSidebar {...props} isAdmin />, await seed([]));

    const general = await screen.findByRole("link", { name: "General" });
    expect(general).toHaveAttribute("href", "/w/$slug/settings/general");
    const members = screen.getByRole("link", { name: "Members" });
    expect(members).toHaveAttribute("href", "/w/$slug/settings/members");
  });

  it("hides General and Members settings links for non-admin members", async () => {
    renderInSync(<WorkspaceSidebar {...props} isAdmin={false} />, await seed([]));

    await screen.findByText("Core");
    expect(screen.queryByRole("link", { name: "General" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Members" })).not.toBeInTheDocument();
  });
});
