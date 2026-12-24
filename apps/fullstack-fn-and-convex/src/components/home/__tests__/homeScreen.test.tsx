import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { renderInSync, row } from "../../issues/__tests__/replicaFixtures";

const navigate = vi.fn();
const openNewIssue = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: ReactNode }) => <a href="#link">{children}</a>,
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { name: "Rumik Core" } }),
}));
const convexClient = vi.hoisted(() => ({
  connectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  query: vi.fn(async (): Promise<unknown> => null),
  mutation: vi.fn(async (): Promise<unknown> => ({ rev: 1 })),
}));
vi.mock("convex/react", () => ({ useConvex: () => convexClient }));
vi.mock("@/components/command-menu/workspace-commands", () => ({
  useOpenNewIssue: () => openNewIssue,
}));

import { HomeScreen, greetingFor, summaryOf } from "../home-screen";

// Wednesday 2026-12-16 09:00 UTC. Only `Date` is faked so the replica reads keep real timers.
const NOW = Date.UTC(2026, 11, 16, 9, 0, 0);
const SCOPES = ["ws", "user:M", "team:T"];

async function seed(
  store: MemoryLocalStore,
  options: { ready?: string[]; extra?: LocalRow[] } = {},
) {
  const upserts: LocalRow[] = [
    row("workspaces", "W", "ws", { issuePrefix: "RMK", timezone: "UTC" }),
    row("teams", "T", "ws", { key: "WEB", name: "Web" }),
    row("members", "M", "ws", { displayName: "Cris Sot", status: "active" }),
    row("statuses", "s-doing", "team:T", { name: "In Progress", category: "started", position: 1 }),
    ...(options.extra ?? []),
    ...SCOPES.map((scope) =>
      row("syncSchema", scope, scope, { tables: ["issues", "issueLeases", "docs", "sprints"] }),
    ),
  ];
  await store.setAccessState({ accessVersion: 1, scopes: SCOPES });
  await store.applyBatch({ upserts, deletes: [] });
  for (const scope of options.ready ?? SCOPES) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
  }
}

const issue = (id: string, number: number, data: Record<string, unknown> = {}) =>
  row("issues", id, "team:T", {
    teamId: "T",
    number,
    statusId: "s-doing",
    priority: 2,
    labelIds: [],
    title: `Issue ${id}`,
    assigneeMemberId: "M",
    updatedAt: NOW - 6 * 60_000,
    ...data,
  });

beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Home", () => {
  it("has no axe violations", async () => {
    const store = new MemoryLocalStore();
    await seed(store);
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    await screen.findAllByRole("heading");
    await expectNoAxeViolations(document.body);
  });

  it("shows skeletons, never empty states, before the scopes are ready", async () => {
    const store = new MemoryLocalStore();
    await seed(store, { ready: ["ws"] });
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    expect(
      await screen.findByLabelText("My issues in current sprints (loading)"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/None of your issues/)).toBeNull();
  });

  it("explains the empty list and Private, and hides the sprint card", async () => {
    const store = new MemoryLocalStore();
    await seed(store);
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    expect(await screen.findByText(/None of your issues is in a running sprint/)).toBeVisible();
    expect(screen.getByText(/No private drafts or notes yet/)).toBeInTheDocument();
    expect(screen.queryByText("Current sprint")).toBeNull();
    // The removed blocks never come back: no recent feed, leases block or teams grid.
    expect(screen.queryByRole("region", { name: "Agent leases" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Your teams" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Recent docs" })).toBeNull();
  });

  it("lists my issues in running sprints by default and opens one in the peek", async () => {
    const store = new MemoryLocalStore();
    await seed(store, {
      extra: [
        row("sprints", "sp1", "team:T", {
          teamId: "T",
          number: 4,
          startsOn: "2026-12-14",
          endsOn: "2026-12-27",
        }),
        issue("a", 1, { sprintId: "sp1" }),
        issue("b", 2, { title: "Not in a sprint" }),
        issue("c", 3, { assigneeMemberId: "someone-else", sprintId: "sp1", title: "Not mine" }),
        row("docs", "d1", "user:M", {
          number: 11,
          title: "Tiered local-first sync",
          status: "draft",
          ownerMemberId: "M",
          tags: [],
          updatedAt: NOW - 1000,
        }),
      ],
    });
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Good morning, Cris" }),
    ).toBeVisible();
    expect(await screen.findByRole("button", { name: "Issue a" })).toBeVisible();
    expect(screen.queryByText("Not in a sprint")).toBeNull();
    expect(screen.queryByText("Not mine")).toBeNull();
    // The running sprint of the team shows as a card.
    expect(screen.getByText("Current sprint")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Issue a" }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug: "acme", teamKey: "WEB" },
      search: { layout: "board", peek: "RMK-1" },
    });
  });

  it("switches the list with the panel's filter", async () => {
    const store = new MemoryLocalStore();
    await seed(store, {
      extra: [
        issue("a", 1, { title: "Mine, assigned" }),
        issue("b", 2, {
          title: "Made by me",
          assigneeMemberId: "other",
          createdBy: { kind: "member", id: "M" },
        }),
      ],
    });
    const first = renderInSync(
      <HomeScreen slug="acme" workspaceId="w1" filter="assigned" />,
      store,
    );
    expect(await screen.findByText("Mine, assigned")).toBeVisible();
    expect(screen.getByText("Assigned to me")).toBeVisible();
    expect(screen.queryByText("Made by me")).toBeNull();
    first.unmount();
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" filter="created" />, store);
    expect(await screen.findByText("Made by me")).toBeVisible();
    expect(screen.getByText("Created by me")).toBeVisible();
    expect(screen.queryByText("Mine, assigned")).toBeNull();
  });

  it("offers Search only: C creates an issue directly", async () => {
    const store = new MemoryLocalStore();
    await seed(store, { extra: [issue("a", 1)] });
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    const actions = await screen.findByRole("group", { name: "Quick actions" });
    expect(
      within(actions)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([expect.stringMatching(/^Search/)]);

    const pressed: KeyboardEvent[] = [];
    window.addEventListener("keydown", (event) => pressed.push(event), { once: true });
    fireEvent.click(screen.getByRole("button", { name: /^Search/ }));
    expect(pressed[0]).toMatchObject({ key: "k", ctrlKey: true });
  });

  it("lists the 5 newest private notes and opens one on the Notes screen", async () => {
    const store = new MemoryLocalStore();
    const notes = Array.from({ length: 6 }, (_, index) =>
      row("notes", `n${index + 1}`, "user:M", {
        title: `Note ${index + 1}`,
        mode: "quick",
        tags: [],
        updatedAt: NOW - (index + 1) * 1000,
        createdAt: NOW - (index + 1) * 1000,
      }),
    );
    await seed(store, { extra: notes });
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    expect(await screen.findByText("Note 1")).toBeVisible();
    expect(screen.getByText("Note 5")).toBeVisible();
    expect(screen.queryByText("Note 6")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Note 1/ }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/notes",
      params: { slug: "acme" },
      search: { note: "n1" },
    });
  });

  it("shows the Quick note card and creates a private note from it", async () => {
    const store = new MemoryLocalStore();
    await seed(store);
    const view = renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    const card = await screen.findByRole("region", { name: "Quick note" });
    expect(within(card).getByText(/Capture a thought/)).toBeVisible();
    fireEvent.click(within(card).getByRole("button", { name: "New note" }));
    await waitFor(() =>
      expect(view.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({ fn: "notes:createNote" }),
      ),
    );
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: "/w/$slug/notes",
        params: { slug: "acme" },
        search: { note: expect.any(String) },
      }),
    );
  });

  it("shows unread Waiting on you and Subscribed blocks and opens the issue or Inbox", async () => {
    const store = new MemoryLocalStore();
    await seed(store, {
      extra: [
        row("notifications", "n1", "user:M", {
          recipientMemberId: "M",
          actorMemberId: "B",
          kind: "assigned",
          bucket: "waiting",
          issueId: "issue-1",
          teamId: "T",
          issueKey: "RMK-7",
          issueTitle: "Fix login",
          createdAt: NOW - 60_000,
          updatedAt: NOW - 60_000,
        }),
        row("notifications", "n2", "user:M", {
          recipientMemberId: "M",
          actorMemberId: "B",
          kind: "commented",
          bucket: "subscribed",
          issueId: "issue-2",
          teamId: "T",
          issueKey: "RMK-8",
          issueTitle: "Write docs",
          preview: "Looks good",
          createdAt: NOW - 120_000,
          updatedAt: NOW - 120_000,
        }),
      ],
    });
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    expect(await screen.findByText("Fix login")).toBeVisible();
    expect(screen.getByRole("region", { name: "Waiting on you" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Subscribed" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Fix login/ }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug: "acme", teamKey: "WEB" },
      search: { layout: "board", peek: "RMK-7" },
    });
  });
});

describe("Home copy", () => {
  it("greets by the hour in the member's zone", () => {
    expect(greetingFor(Date.UTC(2026, 11, 16, 9), "UTC")).toBe("Good morning");
    expect(greetingFor(Date.UTC(2026, 11, 16, 15), "UTC")).toBe("Good afternoon");
    expect(greetingFor(Date.UTC(2026, 11, 16, 21), "UTC")).toBe("Good evening");
    expect(greetingFor(Date.UTC(2026, 11, 16, 9), "America/Lima")).toBe("Good morning");
    expect(greetingFor(Date.UTC(2026, 11, 16, 2), "America/Lima")).toBe("Good evening");
  });

  it("summarises the plate in one sentence", () => {
    expect(summaryOf(0, 0)).toBe("No issues assigned to you.");
    expect(summaryOf(5, 1)).toBe("5 issues assigned to you, 1 agent lease running.");
    expect(summaryOf(1, 2)).toBe("1 issue assigned to you, 2 agent leases running.");
  });
});
