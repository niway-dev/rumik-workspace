import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { SyncEngine, SyncStatus } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider } from "@rumik/sync-react";
import { IssueList } from "../issue-list";

const row = (table: string, id: string, scopeKey: string, data: Record<string, unknown>) =>
  ({ table, id, scopeKey, rev: 1, data: { id, ...data } }) satisfies LocalRow;

/** A fake engine with the two things the hooks read: a stable status and a change event. */
function fakeEngine(status: Partial<SyncStatus> = {}) {
  const full: SyncStatus = {
    state: "idle",
    pending: 0,
    rejected: 0,
    skippedOps: 0,
    lastSyncedAt: null,
    ...status,
  };
  const listeners = new Set<() => void>();
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => full,
  } as unknown as SyncEngine;
  return { engine, emit: () => listeners.forEach((listener) => listener()) };
}

async function seed() {
  const store = new MemoryLocalStore();
  await store.applyBatch({
    upserts: [
      row("workspaces", "ws-1", "ws", { issuePrefix: "RUM" }),
      row("teams", "t-a", "ws", { name: "Alpha" }),
      row("teams", "t-b", "ws", { name: "Beta" }),
      row("statuses", "s-1", "team:t-a", { name: "In Progress" }),
      row("issues", "i-1", "team:t-a", {
        teamId: "t-a",
        title: "Fix the login bug",
        number: 7,
        statusId: "s-1",
      }),
      // No number yet: created offline and not accepted by the server.
      row("issues", "i-2", "team:t-b", {
        teamId: "t-b",
        title: "Draft login copy",
        statusId: "s-1",
      }),
      row("issues", "i-3", "team:t-b", {
        teamId: "t-b",
        title: "Archived login",
        number: 9,
        archivedAt: 5,
      }),
    ],
    deletes: [],
  });
  return store;
}

async function renderList(status?: Partial<SyncStatus>) {
  const store = await seed();
  const { engine, emit } = fakeEngine(status);
  render(
    <SyncContextProvider engine={engine} store={store}>
      <IssueList />
    </SyncContextProvider>,
  );
  return { store, emit };
}

describe("issue list", () => {
  it("groups live issues by team name with key or DRAFT, title and status", async () => {
    await renderList();

    expect(await screen.findByRole("heading", { name: "Alpha" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Beta" })).toBeInTheDocument();
    expect(screen.getByText("RUM-7")).toBeInTheDocument();
    expect(screen.getByText("Fix the login bug")).toBeInTheDocument();
    expect(screen.getAllByText("In Progress")).toHaveLength(2);
    expect(screen.getByText("DRAFT")).toBeInTheDocument();
    expect(screen.queryByText("Archived login")).not.toBeInTheDocument();
  });

  it("searches the replica and shows an empty message for no match", async () => {
    const user = userEvent.setup();
    await renderList();
    await screen.findByText("Fix the login bug");

    await user.type(screen.getByLabelText("Search issues"), "draft");
    await waitFor(() => expect(screen.queryByText("Fix the login bug")).not.toBeInTheDocument());
    expect(screen.getByText("Draft login copy")).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Search issues"));
    await user.type(screen.getByLabelText("Search issues"), "zzz");
    expect(await screen.findByText("No matches.")).toBeInTheDocument();
  });

  it("shows every issue again when the search is cleared", async () => {
    const user = userEvent.setup();
    await renderList();
    await user.type(await screen.findByLabelText("Search issues"), "draft");
    await waitFor(() => expect(screen.queryByText("Fix the login bug")).not.toBeInTheDocument());

    await user.clear(screen.getByLabelText("Search issues"));

    expect(await screen.findByText("Fix the login bug")).toBeInTheDocument();
    expect(screen.getByText("Draft login copy")).toBeInTheDocument();
  });

  it("ignores a slow search that finishes after a newer one", async () => {
    const user = userEvent.setup();
    const { store } = await renderList();
    await screen.findByText("Fix the login bug");
    const real = store.searchIssues.bind(store);
    let releaseSlow: (rows: LocalRow[]) => void = () => {};
    vi.spyOn(store, "searchIssues")
      .mockImplementationOnce(() => new Promise<LocalRow[]>((resolve) => (releaseSlow = resolve)))
      .mockImplementation(real);

    const field = screen.getByLabelText("Search issues");
    await user.type(field, "x"); // the slow search, answered last
    await user.clear(field);
    await user.type(field, "draft");
    await screen.findByText("Draft login copy");
    expect(screen.queryByText("Fix the login bug")).not.toBeInTheDocument();

    await act(async () => releaseSlow(await real("fix")));

    expect(screen.queryByText("Fix the login bug")).not.toBeInTheDocument();
    expect(screen.getByText("Draft login copy")).toBeInTheDocument();
  });

  it("drops a purged team from the list and from the search results", async () => {
    const user = userEvent.setup();
    const { store, emit } = await renderList();
    await user.type(await screen.findByLabelText("Search issues"), "login");
    await screen.findByText("Draft login copy");

    await store.purgeScope("team:t-b", 1);
    act(() => emit());

    await waitFor(() => expect(screen.queryByText("Draft login copy")).not.toBeInTheDocument());
    expect(screen.getByText("Fix the login bug")).toBeInTheDocument();
  });

  it("says how the sync is doing, with the pending count", async () => {
    await renderList({ state: "offline", pending: 2 });
    expect(await screen.findByText("Offline · 2 pending")).toBeInTheDocument();
  });
});
