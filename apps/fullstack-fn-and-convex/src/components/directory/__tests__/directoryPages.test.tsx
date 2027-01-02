import { fireEvent, screen, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_ID, renderInSync, row } from "../../issues/__tests__/replicaFixtures";

const { navigate, addTeamMember, requestToJoin, toastError, online, server } = vi.hoisted(() => ({
  navigate: vi.fn(),
  addTeamMember: vi.fn(async (_args: unknown) => ({})),
  requestToJoin: vi.fn(async (_args: unknown) => ({})),
  toastError: vi.fn(),
  online: { reachable: true },
  server: {
    connected: true,
    answers: {} as Record<string, unknown>,
    asked: [] as [string, unknown][],
  },
}));
const OTHER_TEAM = "0190a000-0000-7000-8000-0000000000aa";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: "/w/acme/workspace", hash: "" }),
}));
vi.mock("@tanstack/react-query", () => {
  const answer = ({ queryKey }: { queryKey: [string, never, unknown] }) => {
    const [, reference, args] = queryKey;
    const idle = { data: undefined, error: null, isError: false };
    if (args === "skip") return idle;
    const name = getFunctionName(reference);
    server.asked.push([name, args]);
    const data = server.answers[name];
    return data instanceof Error ? { ...idle, error: data, isError: true } : { ...idle, data };
  };
  return {
    useQuery: answer,
    useQueries: ({ queries }: { queries: Parameters<typeof answer>[0][] }) => queries.map(answer),
  };
});
vi.mock("convex/react", () => ({
  useMutation: (reference: never) => {
    const name = getFunctionName(reference);
    if (name === "teams:addTeamMember") return addTeamMember;
    if (name === "joinRequests:requestToJoinTeam") return requestToJoin;
    return vi.fn(async () => ({}));
  },
}));
vi.mock("@/lib/docs/use-online", () => ({ useOnline: () => server.connected }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => online.reachable }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));

import { TeamOverviewRoutePage } from "../team-overview-route-page";
import { WorkspaceDirectoryPage } from "../workspace-directory-page";

beforeEach(() => {
  online.reachable = true;
  server.connected = true;
  server.answers = {};
  server.asked = [];
  toastError.mockReset();
  requestToJoin.mockClear();
  addTeamMember.mockClear();
});

/** A warm `ws` scope: the viewer (an admin, or an ordinary member) in CORE, and a second team. */
async function seeded(viewerRole: "admin" | "member") {
  const store = new MemoryLocalStore();
  await store.setAccessState({ accessVersion: 1, scopes: ["ws", "user:m1"] });
  await store.applyBatch({
    upserts: [
      row("workspaces", "w1", "ws", { name: "Niway", description: "Where we ship." }),
      row("members", "m1", "ws", { displayName: "Ada", role: viewerRole, status: "active" }),
      row("members", "m2", "ws", { displayName: "Bo", role: "member", status: "active" }),
      row("teams", TEAM_ID, "ws", { key: "CORE", name: "Core" }),
      row("teams", OTHER_TEAM, "ws", { key: "OPS", name: "Ops", description: "Keeps it running." }),
      row("teamMembers", "tm1", "ws", { teamId: TEAM_ID, memberId: "m1", role: "lead" }),
      row("teamMembers", "tm2", "ws", { teamId: OTHER_TEAM, memberId: "m2", role: "lead" }),
    ],
    deletes: [],
    cursor: { scopeKey: "ws", seq: 1 },
  });
  await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "user:m1", seq: 0 } });
  return store;
}

async function seededWithDocs() {
  const store = await seeded("member");
  const scope = `team:${TEAM_ID}`;
  await store.setAccessState({ accessVersion: 1, scopes: ["ws", "user:m1", scope] });
  await store.applyBatch({
    upserts: [
      row("docs", "d1", scope, { title: "Runbook", number: 1, status: "published", tags: [] }),
      row("docs", "d2", scope, { title: "Handbook", number: 2, status: "published", tags: [] }),
    ],
    deletes: [],
    cursor: { scopeKey: scope, seq: 1 },
  });
  return store;
}

const sharingCalls = () => [
  ...new Set(
    server.asked
      .filter(([name]) => name.startsWith("docGrants:"))
      .map((call) => JSON.stringify(call)),
  ),
];

const corePage = <TeamOverviewRoutePage slug="acme" workspaceId="w1" teamKey="CORE" />;

describe("the Workspace page of the web app (AC12)", () => {
  it("renders the workspace and its teams from the replica and opens a team overview", async () => {
    navigate.mockClear();
    renderInSync(<WorkspaceDirectoryPage slug="acme" workspaceId="w1" />, await seeded("member"));

    expect(await screen.findByText("Where we ship.")).toBeInTheDocument();
    expect(screen.getAllByText("Ops").length).toBeGreaterThan(0);
    // An ordinary member has no Members settings entry; the server would refuse it anyway.
    expect(screen.queryByRole("button", { name: "Members settings" })).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: /Ops/ })[0]!);
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/team/$teamKey",
      params: { slug: "acme", teamKey: "OPS" },
    });
  });

  it("shows an admin the Members settings entry", async () => {
    navigate.mockClear();
    renderInSync(<WorkspaceDirectoryPage slug="acme" workspaceId="w1" />, await seeded("admin"));

    fireEvent.click(await screen.findByRole("button", { name: "Members settings" }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/settings/members",
      params: { slug: "acme" },
    });
  });
});

describe("a team overview of the web app (AC12)", () => {
  it("renders the team with its lead and members", async () => {
    renderInSync(
      <TeamOverviewRoutePage slug="acme" workspaceId="w1" teamKey="CORE" />,
      await seeded("member"),
    );
    expect((await screen.findAllByText("Core")).length).toBeGreaterThan(0);
    expect(screen.getByText(/Lead Ada/)).toBeInTheDocument();
    expect(screen.getByText("(you)", { exact: false })).toBeInTheDocument();
  });

  it("asks a non-member to request access, with the server call and the team id", async () => {
    requestToJoin.mockClear();
    renderInSync(
      <TeamOverviewRoutePage slug="acme" workspaceId="w1" teamKey="OPS" />,
      await seeded("member"),
    );
    const button = await screen.findByRole("button", { name: /Request to join/i });
    fireEvent.click(button);
    await waitFor(() =>
      expect(requestToJoin).toHaveBeenCalledWith({ workspaceId: "w1", teamId: OTHER_TEAM }),
    );
  });

  it("says so when the team does not exist", async () => {
    renderInSync(
      <TeamOverviewRoutePage slug="acme" workspaceId="w1" teamKey="NOPE" />,
      await seeded("member"),
    );
    expect(await screen.findByText("Team not found")).toBeInTheDocument();
  });

  it("refuses a live directory action offline with a toast and calls no mutation", async () => {
    online.reachable = false;
    renderInSync(
      <TeamOverviewRoutePage slug="acme" workspaceId="w1" teamKey="OPS" />,
      await seeded("member"),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Request to join/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("This needs a connection."));
    expect(requestToJoin).not.toHaveBeenCalled();
  });

  it("refuses a workspace join request offline without calling the mutation", async () => {
    online.reachable = false;
    renderInSync(<WorkspaceDirectoryPage slug="acme" workspaceId="w1" />, await seeded("member"));
    fireEvent.click(await screen.findByRole("button", { name: "Request to join" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("This needs a connection."));
    expect(requestToJoin).not.toHaveBeenCalled();
  });
});

describe("the docs a team shares, on the web app", () => {
  it("asks once for the whole team", async () => {
    server.answers = {
      "docGrants:listSharedOut": [{ docId: "d2", granteeTeamId: OTHER_TEAM, role: "view" }],
    };
    renderInSync(corePage, await seededWithDocs());

    expect(await screen.findByText("Handbook")).toBeInTheDocument();
    expect(sharingCalls()).toEqual([
      JSON.stringify(["docGrants:listSharedOut", { workspaceId: "w1", teamId: TEAM_ID }]),
    ]);
  });

  it("asks per doc when the server does not have listSharedOut yet", async () => {
    server.answers = {
      "docGrants:listSharedOut": new Error("Could not find public function"),
      "docGrants:listDocGrants": [{ granteeTeamId: OTHER_TEAM, role: "view" }],
    };
    renderInSync(corePage, await seededWithDocs());

    expect(await screen.findByText("Runbook")).toBeInTheDocument();
    expect(screen.getByText("Handbook")).toBeInTheDocument();
    expect(sharingCalls()).toHaveLength(3);
  });

  it("asks nothing offline and says it needs a connection", async () => {
    server.connected = false;
    renderInSync(corePage, await seededWithDocs());

    expect(
      await screen.findByText("What this team shares needs a connection."),
    ).toBeInTheDocument();
    expect(sharingCalls()).toEqual([]);
  });
});
