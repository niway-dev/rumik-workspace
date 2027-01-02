import { ConvexQueryClient } from "@convex-dev/react-query";
import { QueryClientProvider, focusManager } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_ID, renderInSync, row } from "../../issues/__tests__/replicaFixtures";
import { createQueryClient } from "../../../lib/query-client";

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: "/w/acme/workspace", hash: "" }),
}));
vi.mock("convex/react", async (actual) => ({
  ...(await actual<typeof import("convex/react")>()),
  useMutation: () => vi.fn(async () => ({})),
}));
vi.mock("@/lib/docs/use-online", () => ({ useOnline: () => true }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => true }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));

import { TeamOverviewRoutePage } from "../team-overview-route-page";

const OTHER_TEAM = "0190a000-0000-7000-8000-0000000000aa";
const WHOLE = "docGrants:listSharedOut";
const BY_DOC = "docGrants:listDocGrants";
const NEEDS_CONNECTION = "What this team shares needs a connection.";

type Answer = () => unknown;

function fakeServer() {
  const answers = new Map<string, Answer>([
    ["agents:listWorkspaceAgents", () => []],
    ["joinRequests:listMyJoinRequests", () => []],
    [
      WHOLE,
      () => {
        throw new Error("Could not find public function");
      },
    ],
    [BY_DOC, () => [{ granteeTeamId: OTHER_TEAM, role: "view" }]],
  ]);
  const held = new Map<string, Promise<unknown>>();
  const updates = new Map<string, Set<() => void>>();
  const fetched: string[] = [];
  const read = (name: string) => answers.get(name)!();
  const client = {
    watchQuery: (reference: never) => {
      const name = getFunctionName(reference);
      return {
        onUpdate: (callback: () => void) => {
          const listeners = updates.get(name) ?? new Set();
          updates.set(name, listeners.add(callback));
          queueMicrotask(callback);
          return () => listeners.delete(callback);
        },
        localQueryResult: () => read(name),
      };
    },
    query: async (reference: never) => {
      const name = getFunctionName(reference);
      fetched.push(name);
      return (await held.get(name)) ?? read(name);
    },
  };
  return { client, answers, held, fetched };
}

async function seededWithDocs() {
  const scope = `team:${TEAM_ID}`;
  const store = new MemoryLocalStore();
  await store.setAccessState({ accessVersion: 1, scopes: ["ws", "user:m1", scope] });
  await store.applyBatch({
    upserts: [
      row("workspaces", "w1", "ws", { name: "Niway" }),
      row("members", "m1", "ws", { displayName: "Ada", role: "member", status: "active" }),
      row("teams", TEAM_ID, "ws", { key: "CORE", name: "Core" }),
      row("teams", OTHER_TEAM, "ws", { key: "OPS", name: "Ops" }),
      row("teamMembers", "tm1", "ws", { teamId: TEAM_ID, memberId: "m1", role: "lead" }),
    ],
    deletes: [],
    cursor: { scopeKey: "ws", seq: 1 },
  });
  await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "user:m1", seq: 0 } });
  await store.applyBatch({
    upserts: [row("docs", "d1", scope, { title: "Runbook", number: 1, tags: [] })],
    deletes: [],
    cursor: { scopeKey: scope, seq: 1 },
  });
  return store;
}

async function open(server: ReturnType<typeof fakeServer>) {
  const convex = new ConvexQueryClient(server.client as never);
  const queryClient = createQueryClient(convex);
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({ queries: { ...defaults.queries, retryDelay: 0 } });
  convex.connect(queryClient);
  renderInSync(
    <QueryClientProvider client={queryClient}>
      <TeamOverviewRoutePage slug="acme" workspaceId="w1" teamKey="CORE" />
    </QueryClientProvider>,
    await seededWithDocs(),
  );
  const settled = () => waitFor(() => expect(queryClient.isFetching()).toBe(0));
  return { queryClient, settled };
}

const focusWindow = () =>
  act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });

const wholeCalls = (server: ReturnType<typeof fakeServer>) =>
  server.fetched.filter((name) => name === WHOLE).length;

let warn: MockInstance<typeof console.warn>;
const fallbackWarnings = () =>
  warn.mock.calls.filter(([message]) => String(message).includes(WHOLE));

beforeEach(() => {
  toastError.mockReset();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  focusManager.setFocused(undefined);
});

describe("shared out against a server without listSharedOut", () => {
  it("falls back without a toast and logs the swallowed error once", async () => {
    const server = fakeServer();
    const page = await open(server);

    expect(await screen.findByText("Runbook")).toBeInTheDocument();
    await page.settled();
    expect(toastError).not.toHaveBeenCalled();
    expect(fallbackWarnings()).toHaveLength(1);
  });

  it("stays on the per-doc answers while the failed query is fetched again on focus", async () => {
    const server = fakeServer();
    const page = await open(server);
    expect(await screen.findByText("Runbook")).toBeInTheDocument();
    await page.settled();
    toastError.mockReset();

    let fail = (_error: Error) => {};
    server.held.set(
      WHOLE,
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const before = wholeCalls(server);
    await focusWindow();

    await waitFor(() => expect(wholeCalls(server)).toBe(before + 1));
    expect(screen.queryByText(NEEDS_CONNECTION)).not.toBeInTheDocument();
    expect(screen.getByText("Runbook")).toBeInTheDocument();

    await act(async () => fail(new Error("Could not find public function")));
    await page.settled();
    expect(screen.getByText("Runbook")).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
    expect(fallbackWarnings()).toHaveLength(1);
  });

  it("uses the whole answer once the server has the query", async () => {
    const server = fakeServer();
    const page = await open(server);
    expect(await screen.findByText("Runbook")).toBeInTheDocument();
    await page.settled();

    server.answers.set(WHOLE, () => []);
    await focusWindow();

    expect(await screen.findByText("This team shares no doc.")).toBeInTheDocument();
  });

  it("keeps the toast when the per-doc fallback fails too", async () => {
    const server = fakeServer();
    server.answers.set(BY_DOC, () => {
      throw new Error("boom");
    });
    await open(server);

    expect(await screen.findByText("This team shares no doc.")).toBeInTheDocument();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Error: boom", expect.anything()));
  });
});
