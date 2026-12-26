import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_ID, TEAM_SCOPE, issueRow, renderInSync, seedWarmTeam, team } from "./replicaFixtures";

let me: { data: unknown } = { data: { me: { memberId: "m1" } } };
/** Every live query the screen subscribed to: `"skip"` arguments are not subscriptions. */
const subscribed: string[] = [];
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    if (options.queryKey[2] !== "skip") subscribed.push(name);
    return {
      data: name === "workspaces:getWorkspace" ? me.data : undefined,
      error: null,
      isFetching: false,
      refetch: async () => ({ data: undefined, isError: false }),
    };
  },
}));
const convexClient = vi.hoisted(() => ({
  online: true,
  mutation: vi.fn(async (_ref: unknown, _args: unknown) => ({ ok: true })),
}));
vi.mock("convex/react", () => {
  const client = {
    connectionState: () => ({ isWebSocketConnected: convexClient.online }),
    mutation: convexClient.mutation,
  };
  return { useConvex: () => client, useMutation: () => vi.fn() };
});

import { TeamIssues } from "../team-issues";

const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  onSearchChange: vi.fn(),
  onOpenIssue: () => {},
  onLeave: vi.fn(),
};

beforeAll(() => {
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

describe("replica writes", () => {
  it("sends the description in the outbox args, not in the optimistic row", async () => {
    me = { data: { me: { memberId: "m1" } } };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { sortKey: "a0" })]);
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    await user.type(await screen.findByLabelText("Title"), "With notes");
    await user.click(screen.getByRole("textbox", { name: "Description" }));
    await user.keyboard("Steps to reproduce");
    await user.click(screen.getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      args: Record<string, unknown>;
      optimistic: { data: Record<string, unknown> };
    };
    expect(JSON.parse(item.args.descriptionJson as string)).toMatchObject({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Steps to reproduce" }] }],
    });
    expect(item.optimistic.data).not.toHaveProperty("descriptionJson");
  });

  it("creates an issue through the outbox with the optimistic row and the same sort key", async () => {
    me = { data: { me: { memberId: "m1" } } };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { sortKey: "a0" })]);
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    await user.type(await screen.findByLabelText("Title"), "  Offline thing  ");
    await user.click(screen.getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      fn: string;
      scopeKey: string;
      args: Record<string, unknown>;
      optimistic: { id: string; rev: number; scopeKey: string; data: Record<string, unknown> };
    };
    expect(item.fn).toBe("issues:createIssue");
    expect(item.scopeKey).toBe(TEAM_SCOPE);
    expect(item.args).toMatchObject({ workspaceId: "w1", teamId: TEAM_ID, title: "Offline thing" });
    expect(item.args.issueId).toBe(item.optimistic.id);
    // The server row keeps the position the member saw.
    expect(item.args.sortKey).toBe(item.optimistic.data.sortKey);
    expect(String(item.args.sortKey) > "a0").toBe(true);
    expect(item.optimistic).toMatchObject({ rev: 0, scopeKey: TEAM_SCOPE });
    expect(item.optimistic.data).toMatchObject({
      number: null,
      title: "Offline thing",
      createdBy: { kind: "member", id: "m1" },
    });
  });

  it("does not queue a create before the member id is known", async () => {
    me = { data: undefined };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, []);
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    await user.type(await screen.findByLabelText("Title"), "Too early");
    await user.click(screen.getByRole("button", { name: "Create issue" }));

    // The dialog stays open for a retry and nothing was queued.
    await screen.findByRole("button", { name: "Create issue" });
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("edits the title in the peek through the outbox, keeping the row's revision", async () => {
    me = { data: { me: { memberId: "m1" } } };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Before" })]);
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    const user = userEvent.setup();

    const input = await screen.findByLabelText("Title");
    await user.clear(input);
    await user.type(input, "After");
    await user.tab();

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      fn: string;
      args: Record<string, unknown>;
      optimistic: { rev: number; data: Record<string, unknown> };
    };
    expect(item.fn).toBe("issues:updateIssue");
    expect(item.args).toEqual({ workspaceId: "w1", issueId: "i1", patch: { title: "After" } });
    expect(item.optimistic.rev).toBe(1);
    expect(item.optimistic.data.title).toBe("After");
  });

  it("builds an edit on the stored row, not on the last render", async () => {
    me = { data: { me: { memberId: "m1" } } };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Before" })]);
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    const user = userEvent.setup();
    await screen.findByLabelText("Title");
    // A write landed in the store that the screen has not re-read yet.
    const stored = (await store.getRow("issues", "i1"))!;
    await store.applyBatch({
      upserts: [{ ...stored, data: { ...stored.data, description: "from the store" } }],
      deletes: [],
    });

    const input = screen.getByLabelText("Title");
    await user.clear(input);
    await user.type(input, "After");
    await user.tab();

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      optimistic: { data: Record<string, unknown> };
    };
    expect(item.optimistic.data.description).toBe("from the store");
  });

  it("says in the peek that an issue the server has not numbered is not synced yet", async () => {
    me = { data: { me: { memberId: "m1" } } };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i9", null, { title: "Offline one" })]);
    subscribed.length = 0;
    renderInSync(<TeamIssues {...props} peek="i9" />, store);
    expect(await screen.findByLabelText("Title")).toHaveValue("Offline one");
    expect(screen.getAllByText("Not synced yet").length).toBeGreaterThan(0);
    expect(screen.queryByText("i9")).toBeNull();
    // The server has no such issue yet: its activity must not be requested.
    expect(subscribed).not.toContain("issues:listIssueActivity");
  });

  it("keeps New issue disabled until the replica has loaded", async () => {
    me = { data: { me: { memberId: "m1" } } };
    // Warm, but no cursor yet: the statuses are not there.
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", TEAM_SCOPE] });
    renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    expect(await screen.findByRole("button", { name: /new issue/i })).toBeDisabled();
    // The `C` shortcut must not open the dialog either.
    await userEvent.setup().keyboard("c");
    expect(screen.queryByLabelText("Title")).toBeNull();
  });

  it("opens the peek of the issue it created and moves focus to it", async () => {
    me = { data: { me: { memberId: "m1" } } };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { sortKey: "a0" })]);
    const user = userEvent.setup();
    const Screen = () => {
      const [peek, setPeek] = useState<string | undefined>(undefined);
      return (
        <TeamIssues
          {...props}
          peek={peek}
          onSearchChange={(next) => {
            if ("peek" in next) setPeek(next.peek);
          }}
        />
      );
    };
    const { engine, emit } = renderInSync(<Screen />, store);
    // The real engine puts the optimistic row in the replica before the server answers.
    engine.write.mockImplementation(async ({ optimistic }: { optimistic: LocalRow }) => {
      await store.applyBatch({ upserts: [optimistic], deletes: [] });
      emit();
    });
    const button = await screen.findByRole("button", { name: "New issue" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await user.type(await screen.findByLabelText("Title"), "Fresh one");
    await user.keyboard("{Meta>}{Enter}{/Meta}");

    await waitFor(() => expect(screen.queryByRole("dialog", { name: /New issue/ })).toBeNull());
    expect(await screen.findByLabelText("Title")).toHaveValue("Fresh one");
    await waitFor(() =>
      expect(
        document.activeElement?.closest("[data-board-card], [data-issue-row]"),
      ).toHaveTextContent("Fresh one"),
    );
  });

  it("moves the URL from the id to the key once the server numbers the issue", async () => {
    me = { data: { me: { memberId: "m1" } } };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i9", null)]);
    const onSearchChange = vi.fn();
    const { emit } = renderInSync(
      <TeamIssues {...props} onSearchChange={onSearchChange} peek="i9" />,
      store,
    );
    await screen.findByLabelText("Title");
    expect(onSearchChange).not.toHaveBeenCalled();

    // The server's row replaces the optimistic one, with a number.
    await store.applyBatch({ upserts: [issueRow("i9", 5)], deletes: [] });
    emit();
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({ peek: "NIW-5" }));
  });
});
