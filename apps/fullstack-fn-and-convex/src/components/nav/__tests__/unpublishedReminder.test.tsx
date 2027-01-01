import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { clearUnpublishedReview, consumeUnpublishedReview } from "@rumik/sync-react";
import { hideUnpublishedReminderForToday, readHiddenUnpublishedReminder } from "@rumik/web-ui";
import { TEAM_ID, renderInSync, row, seedWarmTeam } from "../../issues/__tests__/replicaFixtures";

const h = vi.hoisted(() => ({
  online: true,
  shellRenders: 0,
  liveBodies: {} as Record<string, { rev: number; content: unknown } | null>,
  saveBody: vi.fn(async (_args: unknown) => ({ rev: 2 })),
  discardChangeset: vi.fn(async (_args: unknown) => null),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    if (options.queryKey[0] === "usage-availability") {
      return { data: undefined, error: null };
    }
    const name = getFunctionName(options.queryKey[1] as never);
    const data: Record<string, unknown> = {
      "teams:listTeams": [{ teamId: TEAM_ID, key: "CORE", name: "Core", isMember: true }],
      "auth:getCurrentUser": { email: "ada@example.com", name: "Ada Lovelace" },
      "workspaces:listMyWorkspaces": [{ workspaceId: "w1", slug: "acme", name: "Acme" }],
      "workspaces:getWorkspace": { name: "Acme" },
    };
    return { data: data[name], error: null };
  },
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock("@/lib/usage/usage-fns", () => ({ getUsageAvailability: vi.fn() }));
vi.mock("@/hooks/use-session", () => ({ useSignOut: () => ({ mutateAsync: vi.fn() }) }));
vi.mock("@/components/sync/sync-footer", () => ({
  rejectedReasonOf: () => "",
  copyToClipboard: async () => {},
  SyncFooter: () => {
    h.shellRenders += 1;
    return <div>Sync footer</div>;
  },
}));
vi.mock("@/components/home/getting-started", () => ({
  useWebSetup: () => ({ dialog: null, listAbsent: false }),
}));
vi.mock("@/components/docs/docs-panel", () => ({ DocsPanel: () => <div>Docs panel</div> }));
vi.mock("@/lib/docs/use-online", () => ({ useOnline: () => h.online }));

const convexClient = vi.hoisted(() => ({
  connectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  query: async (ref: never, args: { rootId?: string }) => {
    const name = getFunctionName(ref);
    if (name === "bodies:getBody") return h.liveBodies[args.rootId ?? ""] ?? null;
    return null;
  },
  mutation: async (ref: never, args: unknown) => {
    const name = getFunctionName(ref);
    if (name === "bodies:saveBody") return h.saveBody(args);
    if (name === "changesets:discardChangeset") return h.discardChangeset(args);
    return null;
  },
}));
vi.mock("convex/react", () => ({
  useConvex: () => convexClient,
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useMutation: () => vi.fn(async () => ({})),
}));

import { HomeScreen } from "@/components/home/home-screen";
import { WorkspaceShell } from "../workspace-shell";

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const docBody = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });

const docsSearch = (search: Record<string, unknown>) => ({
  doc: typeof search.doc === "string" ? search.doc : undefined,
  tab: search.tab === "table" ? "table" : "editor",
});

async function mountWebShell(initialPath: string, extraRows: ReturnType<typeof row>[] = []) {
  const root = createRootRoute({
    component: () => (
      <WorkspaceShell slug="acme" workspaceId="w1" workspaceName="Acme" isAdmin={false}>
        <Outlet />
      </WorkspaceShell>
    ),
  });
  const routes = [
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug",
      component: () => <HomeScreen slug="acme" workspaceId="w1" />,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/team/$teamKey/issues",
      component: () => <p>Issues screen</p>,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/w/$slug/docs",
      validateSearch: docsSearch,
      component: () => <p>Docs screen</p>,
    }),
  ];
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [], "user:m1");
  await store.applyBatch({
    upserts: [
      row("workspaces", "w1", "ws", { issuePrefix: "RMK", timezone: "UTC" }),
      row("teams", TEAM_ID, "ws", { key: "CORE", name: "Core" }),
      row("members", "m1", "ws", { displayName: "Ada Lovelace", status: "active" }),
      row("memberPrefs", "m1", "user:m1", { memberId: "m1" }),
      ...["ws", `team:${TEAM_ID}`, "user:m1"].map((scope) =>
        row("syncSchema", scope, scope, { tables: ["issues", "issueLeases", "docs", "sprints"] }),
      ),
      ...extraRows,
    ],
    deletes: [],
  });
  const rendered = renderInSync(<RouterProvider router={router} />, store);
  await screen.findByRole("navigation", { name: "Areas" });
  return { router, store, emit: rendered.emit };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearUnpublishedReview();
  h.online = true;
  h.shellRenders = 0;
  h.liveBodies = {};
  window.localStorage.clear();
});

afterEach(() => {
  clearUnpublishedReview();
});

describe("Web unpublished reminder (badge, strip and shell render isolation)", () => {
  it("shows badge and strip on Issues, keeps it on Home, hides it in the sole doc, and hides for today while keeping badge", async () => {
    const user = userEvent.setup();
    const { router } = await mountWebShell("/w/acme/team/CORE/issues", [
      row("docs", "d1", "ws", {
        number: 1,
        title: "Plan Q1",
        status: "published",
        ownerMemberId: "m1",
        tags: [],
      }),
      row("changesets", "cs1", "user:m1", {
        status: "open",
        source: "file",
        name: "DOC-1 Plan Q1",
        updatedAt: Date.now() - 60_000,
      }),
      row("changesetOps", "op1", "user:m1", {
        changesetId: "cs1",
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: "ws",
        baseRev: 1,
        createdAt: Date.now() - 60_000,
        patch: {
          contentJson: JSON.stringify(docBody("Mine")),
          baseContentJson: JSON.stringify(docBody("Base")),
        },
      }),
    ]);

    expect(await screen.findByTestId("rail-docs-badge")).toHaveTextContent("1");
    expect(screen.getByTestId("rail-docs")).toHaveAttribute(
      "aria-label",
      "Docs (1 document with unpublished changes)",
    );
    const strip = await screen.findByRole("complementary", { name: "Unpublished changes" });
    expect(within(strip).getByText(/Plan Q1/)).toBeInTheDocument();
    expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent(/Plan Q1/);
    expect(within(strip).getByRole("button", { name: "Publish" })).toBeEnabled();

    await act(() =>
      router.navigate({ to: "/w/$slug" as never, params: { slug: "acme" } as never }),
    );
    await screen.findByRole("heading", { level: 1, name: /Good/ });
    expect(
      await screen.findByRole("complementary", { name: "Unpublished changes" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Don't forget to publish" })).toBeNull();

    await act(() =>
      router.navigate({
        to: "/w/$slug/docs" as never,
        params: { slug: "acme" } as never,
        search: { doc: "d1", tab: "editor" } as never,
      }),
    );
    await screen.findByText("Docs screen");
    expect(screen.queryByRole("complementary", { name: "Unpublished changes" })).toBeNull();

    await act(() =>
      router.navigate({
        to: "/w/$slug/team/$teamKey/issues" as never,
        params: { slug: "acme", teamKey: "CORE" } as never,
      }),
    );
    const backStrip = await screen.findByRole("complementary", { name: "Unpublished changes" });
    await user.click(within(backStrip).getByRole("button", { name: "Hide for today" }));
    expect(screen.queryByRole("complementary", { name: "Unpublished changes" })).toBeNull();
    expect(screen.getByTestId("rail-docs-badge")).toHaveTextContent("1");
  });

  it("publishes cleanly from the strip on Home and opens merge screen on conflict without saving", async () => {
    const user = userEvent.setup();
    h.liveBodies = {
      d1: { rev: 1, content: docBody("Base") },
      d2: { rev: 2, content: docBody("Teammate edit") },
    };
    const { router } = await mountWebShell("/w/acme", [
      row("docs", "d1", "ws", {
        number: 1,
        title: "Clean doc",
        status: "published",
        ownerMemberId: "m1",
        tags: [],
      }),
      row("docs", "d2", "ws", {
        number: 2,
        title: "Conflict doc",
        status: "published",
        ownerMemberId: "m1",
        tags: [],
      }),
      row("changesets", "cs1", "user:m1", {
        status: "open",
        source: "file",
        name: "DOC-1 Clean doc",
        updatedAt: Date.now() - 60_000,
      }),
      row("changesetOps", "op1", "user:m1", {
        changesetId: "cs1",
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: "ws",
        baseRev: 1,
        createdAt: Date.now() - 60_000,
        patch: {
          contentJson: JSON.stringify(docBody("My clean edit")),
          baseContentJson: JSON.stringify(docBody("Base")),
        },
      }),
      row("changesets", "cs2", "user:m1", {
        status: "open",
        source: "file",
        name: "DOC-2 Conflict doc",
        updatedAt: Date.now() - 120_000,
      }),
      row("changesetOps", "op2", "user:m1", {
        changesetId: "cs2",
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d2",
        targetScopeKey: "ws",
        baseRev: 1,
        createdAt: Date.now() - 120_000,
        patch: {
          contentJson: JSON.stringify(docBody("My conflicting edit")),
          baseContentJson: JSON.stringify(docBody("Base")),
        },
      }),
    ]);

    const strip = await screen.findByRole("complementary", { name: "Unpublished changes" });
    await user.click(within(strip).getByRole("button", { name: /^Review/ }));
    await user.click(within(strip).getAllByRole("button", { name: "Publish" })[0]!);
    await waitFor(() => expect(h.saveBody).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(h.discardChangeset).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(strip).getByText(/Conflict doc/)).toBeInTheDocument());

    h.saveBody.mockClear();
    h.discardChangeset.mockClear();
    await user.click(within(strip).getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/w/acme/docs"));
    expect(router.state.location.search).toMatchObject({ doc: "d2", tab: "editor" });
    expect(h.saveBody).not.toHaveBeenCalled();
    expect(h.discardChangeset).not.toHaveBeenCalled();
    expect(consumeUnpublishedReview("w1", "d2")).toMatchObject({
      workspaceId: "w1",
      docId: "d2",
      changesetId: "cs2",
      conflict: expect.objectContaining({ docId: "d2" }),
    });
  });

  it("does not re-render WorkspaceShell while typing offline into an already-drafted doc", async () => {
    const { store, emit } = await mountWebShell("/w/acme/team/CORE/issues", [
      row("docs", "d1", "ws", {
        number: 1,
        title: "Runbook",
        status: "published",
        ownerMemberId: "m1",
        tags: [],
      }),
    ]);
    await act(async () => {
      await store.putOfflineDraft({
        docId: "d1",
        scopeKey: "ws",
        baseBodyRev: 1,
        baseContent: docBody("Start"),
        draftContent: docBody("Draft 1"),
        updatedAt: 120_000,
      });
      emit();
    });
    expect(await screen.findByTestId("rail-docs-badge")).toHaveTextContent("1");
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
    const rendersBeforeTyping = h.shellRenders;

    for (let step = 2; step <= 5; step += 1) {
      await act(async () => {
        await store.putOfflineDraft({
          docId: "d1",
          scopeKey: "ws",
          baseBodyRev: 1,
          baseContent: docBody("Start"),
          draftContent: docBody(`Draft ${step}`),
          updatedAt: 120_000 + step * 500,
        });
        emit();
      });
    }
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));

    expect(h.shellRenders).toBe(rendersBeforeTyping);
  });

  it("preserves Hide for today across reload while replica loads, prunes published docs, and shows again if re-edited", async () => {
    hideUnpublishedReminderForToday(window.localStorage, "w1", ["d1", "d2"], new Date());

    const { store, emit } = await mountWebShell("/w/acme/team/CORE/issues", [
      row("docs", "d1", "ws", {
        number: 1,
        title: "Plan Q1",
        status: "published",
        ownerMemberId: "m1",
        tags: [],
      }),
      row("docs", "d2", "ws", {
        number: 2,
        title: "Spec Q2",
        status: "published",
        ownerMemberId: "m1",
        tags: [],
      }),
      row("changesets", "cs1", "user:m1", {
        status: "open",
        source: "file",
        name: "DOC-1 Plan Q1",
        updatedAt: Date.now() - 60_000,
      }),
      row("changesetOps", "op1", "user:m1", {
        changesetId: "cs1",
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: "ws",
        baseRev: 1,
        createdAt: Date.now() - 60_000,
        patch: {
          contentJson: JSON.stringify(docBody("Mine")),
          baseContentJson: JSON.stringify(docBody("Base")),
        },
      }),
    ]);

    expect(await screen.findByTestId("rail-docs-badge")).toHaveTextContent("1");
    expect(screen.queryByRole("complementary", { name: "Unpublished changes" })).toBeNull();
    await waitFor(() =>
      expect(readHiddenUnpublishedReminder(window.localStorage, "w1")?.docIds).toEqual(["d1"]),
    );

    await act(async () => {
      await store.putOfflineDraft({
        docId: "d2",
        scopeKey: "ws",
        baseBodyRev: 1,
        baseContent: docBody("Base"),
        draftContent: docBody("New offline edit"),
        updatedAt: Date.now(),
      });
      emit();
    });

    expect(await screen.findByTestId("rail-docs-badge")).toHaveTextContent("2");
    expect(
      await screen.findByRole("complementary", { name: "Unpublished changes" }),
    ).toBeInTheDocument();
  });
});
