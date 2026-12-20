import { act, fireEvent, screen, within } from "@testing-library/react";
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
      row("syncSchema", scope, scope, { tables: ["issues", "issueLeases", "docs"] }),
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
  it("shows skeletons, never empty states, before the scopes are ready", async () => {
    const store = new MemoryLocalStore();
    await seed(store, { ready: ["ws"] });
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    expect(await screen.findByLabelText("Assigned to me (loading)")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing assigned/)).toBeNull();
  });

  it("moves the relative times every minute, with no replica change", async () => {
    // Timers are faked too, so the minute tick can be advanced without waiting a real minute.
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval"] });
    const store = new MemoryLocalStore();
    await seed(store, { extra: [issue("a", 1)] });
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    for (let round = 0; round < 5; round += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    }
    expect(screen.getAllByText("6m").length).toBeGreaterThan(0);
    for (let minute = 0; minute < 3; minute += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
    }
    expect(screen.getAllByText("9m").length).toBeGreaterThan(0);
  });

  it("explains every empty block and hides the leases and docs blocks", async () => {
    const store = new MemoryLocalStore();
    await seed(store);
    renderInSync(<HomeScreen slug="acme" workspaceId="w1" />, store);
    expect(await screen.findByText(/Nothing assigned to you/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing has changed in your teams yet/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Agent leases" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Recent docs" })).toBeNull();
    expect(screen.getByRole("region", { name: "Your teams" })).toBeInTheDocument();
  });

  it("greets the member, opens an assigned issue in the peek and runs the quick actions", async () => {
    const store = new MemoryLocalStore();
    await seed(store, {
      extra: [
        issue("a", 1),
        issue("b", 2, { assigneeMemberId: "someone-else", title: "Not mine" }),
        row("issueLeases", "lease-a", "team:T", {
          issueId: "a",
          holder: { agentName: "Claude", expiresAt: NOW + 14 * 60_000, onBehalfOfMemberId: "M" },
        }),
        row("docs", "d1", "ws", {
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
    expect(screen.getByText("1 issue assigned to you, 1 agent lease running.")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Agent leases" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Recent docs" })).toBeInTheDocument();
    // Both blocks that list issue "a" (assigned, recent) and the lease row open its peek.
    expect(screen.getAllByText("Not mine")).toHaveLength(1);

    fireEvent.click(screen.getAllByRole("button", { name: "Issue a" })[0]!);
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug: "acme", teamKey: "WEB" },
      search: { layout: "board", peek: "RMK-1" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Tiered local-first sync/ }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/docs",
      params: { slug: "acme" },
      search: { doc: "d1", tab: "editor" },
    });

    // Creating is the rail's New menu: the quick actions hold Search only.
    const actions = screen.getByRole("group", { name: "Quick actions" });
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
