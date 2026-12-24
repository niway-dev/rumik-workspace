import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { renderInSync, row } from "../../issues/__tests__/replicaFixtures";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: React.ReactNode }) => <a href="#link">{children}</a>,
}));

import { InboxScreen } from "../inbox-screen";

const SCOPES = ["ws", "user:M", "team:T"];

const notification = (id: string, data: Record<string, unknown> = {}): LocalRow =>
  row("notifications", id, "user:M", {
    workspaceId: "w1",
    recipientMemberId: "M",
    actorMemberId: "B",
    kind: "assigned",
    bucket: "waiting",
    issueId: `issue-${id}`,
    teamId: "T",
    issueKey: "RMK-7",
    issueTitle: `Issue ${id}`,
    createdAt: 100,
    updatedAt: 100,
    ...data,
  });

async function seed(store: MemoryLocalStore, extra: LocalRow[] = []) {
  const upserts: LocalRow[] = [
    row("workspaces", "w1", "ws", { issuePrefix: "RMK", name: "Acme" }),
    row("members", "M", "ws", { displayName: "Me", status: "active" }),
    row("members", "B", "ws", { displayName: "Bob", status: "active" }),
    row("teams", "T", "ws", { key: "WEB", name: "Web" }),
    ...extra,
  ];
  await store.setAccessState({ accessVersion: 1, scopes: SCOPES });
  await store.applyBatch({ upserts, deletes: [] });
  for (const scope of SCOPES) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 16, 9, 0, 0), toFake: ["Date"] });
  navigate.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("InboxScreen", () => {
  it("has no axe violations", async () => {
    const store = new MemoryLocalStore();
    await seed(store, [notification("a", { preview: "Please look" })]);
    renderInSync(<InboxScreen slug="acme" />, store);
    await screen.findByText("Issue a");
    await expectNoAxeViolations(document.body);
  });

  it("shows notifications and opens the issue in its team's peek", async () => {
    const store = new MemoryLocalStore();
    await seed(store, [notification("a", { preview: "Please look" })]);
    renderInSync(<InboxScreen slug="acme" />, store);
    expect(await screen.findByText("Issue a")).toBeVisible();
    expect(screen.getByText("Please look")).toBeVisible();
    expect(screen.getByText("Bob")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Open Issue a" }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug: "acme", teamKey: "WEB" },
      search: { layout: "board", peek: "RMK-7" },
    });
  });

  it("writes markRead for a row and markAllRead for the unread ones", async () => {
    const store = new MemoryLocalStore();
    await seed(store, [notification("a"), notification("b", { createdAt: 200 })]);
    const { engine } = renderInSync(<InboxScreen slug="acme" />, store);
    expect(await screen.findByText("Issue a")).toBeVisible();

    fireEvent.click(screen.getAllByRole("button", { name: "Mark read" })[0]!);
    await waitFor(() =>
      expect(engine.write).toHaveBeenCalledWith(
        expect.objectContaining({
          fn: "notifications:markRead",
          args: expect.objectContaining({ workspaceId: "w1", notificationId: "b" }),
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    await waitFor(() =>
      expect(engine.write).toHaveBeenCalledWith(
        expect.objectContaining({
          fn: "notifications:markAllRead",
          args: expect.objectContaining({ workspaceId: "w1" }),
        }),
      ),
    );
    expect((await store.getRow("notifications", "a"))?.data.readAt).toEqual(expect.any(Number));
    expect((await store.getRow("notifications", "b"))?.data.readAt).toEqual(expect.any(Number));
  });
});
