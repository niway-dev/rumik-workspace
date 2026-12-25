import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { renderInSync, row } from "../../issues/__tests__/replicaFixtures";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useLocation: ({ select }: { select: (location: unknown) => unknown }) =>
    select({ hash: "", state: {} }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { PreferencesScreen } from "../../preferences/preferences-screen";
import { MyDayScreen } from "../my-day-screen";

// Wednesday 2026-12-09 15:00 UTC. Only `Date` is faked so the replica reads keep real timers.
const NOW = Date.UTC(2026, 11, 9, 15, 0, 0);
const SCOPES = ["ws", "user:M", "team:T"];

async function seed(
  store: MemoryLocalStore,
  options: { ready?: string[]; issues?: LocalRow[] } = {},
) {
  const upserts: LocalRow[] = [
    row("workspaces", "W", "ws", { issuePrefix: "RMK", timezone: "UTC" }),
    row("teams", "T", "ws", { key: "WEB", name: "Web" }),
    row("statuses", "s-todo", "team:T", { name: "Todo", category: "unstarted", position: 1 }),
    row("memberPrefs", "M", "user:M", { memberId: "M" }),
    ...(options.issues ?? []),
    ...SCOPES.map((scope) =>
      row("syncSchema", scope, scope, { tables: ["issues", "memberPrefs", "issueLeases"] }),
    ),
  ];
  await store.setAccessState({ accessVersion: 1, scopes: SCOPES });
  await store.applyBatch({ upserts, deletes: [] });
  for (const scope of options.ready ?? SCOPES) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
  }
}

const issue = (id: string, number: number, data: Record<string, unknown>) =>
  row("issues", id, "team:T", {
    teamId: "T",
    number,
    statusId: "s-todo",
    priority: 2,
    labelIds: [],
    title: `Issue ${id}`,
    assigneeMemberId: "M",
    ...data,
  });

beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Today on the web", () => {
  it("has no axe violations", async () => {
    const store = new MemoryLocalStore();
    await seed(store);
    renderInSync(<MyDayScreen slug="acme" view="today" />, store);
    await screen.findByRole("heading", { level: 1 });
    await expectNoAxeViolations(document.body);
  });

  it("says it is syncing, never an empty list, before the scopes are ready (AC16)", async () => {
    const store = new MemoryLocalStore();
    await seed(store, { ready: ["ws"] });
    renderInSync(<MyDayScreen slug="acme" view="today" />, store);
    expect(await screen.findByText("Syncing your workspace")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing is due/)).toBeNull();
  });

  it("groups the viewer's issues and opens one in its team's peek (AC17)", async () => {
    const store = new MemoryLocalStore();
    await seed(store, {
      issues: [
        issue("a", 1, { dueDate: "2026-12-08" }),
        issue("b", 2, { dueDate: "2026-12-09" }),
        issue("c", 3, { dueDate: "2026-12-10" }),
        issue("d", 4, { dueDate: "2026-12-09", assigneeMemberId: "someone-else" }),
      ],
    });
    renderInSync(<MyDayScreen slug="acme" view="today" />, store);

    expect(await screen.findByRole("heading", { name: /Overdue/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: /^Today/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Tomorrow/ })).toBeInTheDocument();
    expect(screen.queryByText("Issue d")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Issue b" }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug: "acme", teamKey: "WEB" },
      search: { layout: "board", peek: "RMK-2" },
    });
  });

  it("shows an empty message when nothing is due", async () => {
    const store = new MemoryLocalStore();
    await seed(store);
    renderInSync(<MyDayScreen slug="acme" view="today" />, store);
    expect(await screen.findByText("Nothing is due today or tomorrow.")).toBeInTheDocument();
  });
});

describe("This week on the web", () => {
  it("puts a started issue due Thursday under Thursday (AC18)", async () => {
    const store = new MemoryLocalStore();
    await seed(store, { issues: [issue("a", 1, { dueDate: "2026-12-10" })] });
    renderInSync(<MyDayScreen slug="acme" view="this-week" />, store);
    expect(await screen.findByRole("heading", { name: /Thu, Dec 10/ })).toBeInTheDocument();
  });
});

describe("Preferences on the web (AC26)", () => {
  it("saves the zone and the week start to memberPrefs as each is picked", async () => {
    const user = userEvent.setup();
    const store = new MemoryLocalStore();
    await seed(store);
    const { engine } = renderInSync(<PreferencesScreen />, store);

    const timezone = await screen.findByRole("combobox", { name: "Time zone" });
    await user.clear(timezone);
    await user.type(timezone, "lima");
    await user.click(await screen.findByRole("option", { name: /Peru Standard Time/ }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const zone = engine.write.mock.calls[0]![0] as { fn: string; scopeKey: string; args: unknown };
    expect(zone).toMatchObject({
      fn: "memberPrefs:updateMemberPrefs",
      scopeKey: "user:M",
      args: { timezone: "America/Lima" },
    });

    await user.click(screen.getByRole("button", { name: /^Week starts on:/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Sunday" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    expect(engine.write.mock.calls[1]![0]).toMatchObject({ args: { weekStartsOn: 7 } });
  });

  it("shows the syncing notice before the user scope is ready", async () => {
    const store = new MemoryLocalStore();
    await seed(store, { ready: ["ws"] });
    renderInSync(<PreferencesScreen />, store);
    expect(await screen.findByText("Syncing your workspace")).toBeInTheDocument();
  });
});
