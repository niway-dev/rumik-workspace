import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_SCOPE, issueRow, renderInSync, row, seedWarmTeam, team } from "./replicaFixtures";

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    return {
      data: name === "workspaces:getWorkspace" ? { me: { memberId: "m1" } } : undefined,
      error: null,
      isFetching: false,
      refetch: async () => ({ data: undefined, isError: false }),
    };
  },
}));
vi.mock("convex/react", () => {
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: vi.fn() };
  return { useConvex: () => client, useMutation: () => vi.fn() };
});

import { TeamIssues } from "../team-issues";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});

const USER_SCOPE = "user:m1";
const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  onSearchChange: vi.fn(),
  onLeave: vi.fn(),
};

type WriteCall = { fn: string; args: Record<string, unknown>; optimistic: { data: unknown } };
const writes = (engine: { write: { mock: { calls: unknown[][] } } }) =>
  engine.write.mock.calls.map(([call]) => call as WriteCall);

const seed = async (store: MemoryLocalStore, userScope?: string) => {
  await seedWarmTeam(
    store,
    [
      issueRow("i1", 1, { title: "Move me", sortKey: "a0" }),
      issueRow("i2", 2, { title: "Stay", sortKey: "a1" }),
    ],
    userScope,
  );
  await store.applyBatch({
    upserts: [
      row("statuses", "s2", TEAM_SCOPE, {
        teamId: team.teamId,
        name: "Done",
        category: "completed",
        position: 1,
      }),
    ],
    deletes: [],
    cursor: { scopeKey: TEAM_SCOPE, seq: 2 },
  });
};

/** Space lifts, → picks the next column, Space drops. */
const moveRight = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  const card = await screen.findByRole("group", { name });
  card.focus();
  await user.keyboard(" {ArrowRight} ");
};

describe("board drag and drop on the web", () => {
  it("sends one updateIssue patch with the status and a rank, through the outbox", async () => {
    const store = new MemoryLocalStore();
    await seed(store);
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();
    // The empty Done column is a strip that arrows skip; expand it so it is a drop target.
    await user.click(await screen.findByRole("button", { name: "Expand Done" }));
    await moveRight(user, /NIW-1/);

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const call = writes(engine)[0]!;
    expect(call.fn).toBe("issues:updateIssue");
    expect(call.args).toMatchObject({
      workspaceId: "w1",
      issueId: "i1",
      patch: { statusId: "s2" },
    });
    // The empty target column gives the first key; the patch carries it with the status.
    expect((call.args.patch as Record<string, unknown>).sortKey).toBe("a0");
    expect(call.optimistic.data).toMatchObject({ statusId: "s2", sortKey: "a0" });
  });

  it("stages the move as a private update op in Draft mode, and the card shows Edited", async () => {
    const store = new MemoryLocalStore();
    await seed(store, USER_SCOPE);
    await store.applyBatch({
      upserts: [
        row("changesets", "c1", USER_SCOPE, {
          status: "open",
          name: "Draft",
          ownerMemberId: "m1",
          opCount: 0,
          updatedAt: 10,
        }),
      ],
      deletes: [],
    });
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("switch", { name: "Draft mode" }));
    await user.click(await screen.findByRole("button", { name: "Expand Done" }));
    await moveRight(user, /NIW-1/);

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      args: {
        changesetId: "c1",
        op: {
          opType: "update",
          targetId: "i1",
          baseRev: 1,
          patch: { statusId: "s2", sortKey: "a0" },
        },
      },
    });
  });

  it("refuses a card created in the current draft and says why", async () => {
    const store = new MemoryLocalStore();
    await seed(store, USER_SCOPE);
    await store.applyBatch({
      upserts: [
        row("changesets", "c1", USER_SCOPE, {
          status: "open",
          name: "Draft",
          ownerMemberId: "m1",
          opCount: 1,
          updatedAt: 10,
        }),
        row("changesetOps", "o1", USER_SCOPE, {
          changesetId: "c1",
          seq: 1,
          opType: "create",
          targetKind: "issue",
          targetId: "d1",
          targetScopeKey: TEAM_SCOPE,
          patch: { issueId: "d1", teamId: team.teamId, title: "Only in draft", statusId: "s1" },
        }),
      ],
      deletes: [],
    });
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();
    const card = await screen.findByRole("group", { name: /Only in draft/ });
    card.focus();
    await user.keyboard(" ");

    expect(await screen.findByRole("status")).toHaveTextContent(/only in your private draft/i);
    await user.keyboard("{ArrowRight} ");
    expect(engine.write).not.toHaveBeenCalled();
    expect(within(card).getByText("Draft")).toBeInTheDocument();
  });
});
