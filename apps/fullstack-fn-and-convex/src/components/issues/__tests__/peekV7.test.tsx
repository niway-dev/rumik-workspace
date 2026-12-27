import { useState } from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_SCOPE, issueRow, renderInSync, row, seedWarmTeam, team } from "./replicaFixtures";

const online = vi.hoisted(() => ({ reachable: true }));
vi.mock("@/hooks/use-online", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-online")>()),
  useCanReachServer: () => online.reachable,
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data:
      getFunctionName(options.queryKey[1] as never) === "workspaces:getWorkspace"
        ? { me: { memberId: "m1" }, branchNameTemplate: null }
        : undefined,
    error: null,
    isFetching: false,
    refetch: async () => ({ data: undefined, isError: false }),
  }),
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
let onSearchChange = vi.fn();
const props = () => ({
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  onSearchChange,
  onLeave: vi.fn(),
});
beforeEach(() => {
  onSearchChange = vi.fn();
});

type WriteCall = { fn: string; args: { patch: Record<string, unknown> } };
const writes = (engine: { write: { mock: { calls: unknown[][] } } }) =>
  engine.write.mock.calls.map(([call]) => call as WriteCall);

/** A warm team with two keyed issues, in the order the board shows them. */
async function twoIssues(extra: Record<string, unknown> = {}) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [
    issueRow("i1", 1, { sortKey: "a", ...extra }),
    issueRow("i2", 2, { sortKey: "b" }),
  ]);
  return store;
}

const pressOn = (target: Element, key: string) => fireEvent.keyDown(target, { key });

describe("stepping through the peek with J and K", () => {
  it("shows the position and steps to the next and previous issue", async () => {
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, await twoIssues());
    expect(await screen.findByLabelText("Position in the list")).toHaveTextContent("1 / 2");

    pressOn(document.body, "j");
    expect(onSearchChange).toHaveBeenLastCalledWith({ peek: "NIW-2" });
  });

  it("steps back with K from the second issue and stops at the ends", async () => {
    renderInSync(<TeamIssues {...props()} peek="NIW-2" />, await twoIssues());
    expect(await screen.findByLabelText("Position in the list")).toHaveTextContent("2 / 2");
    expect(screen.getByRole("button", { name: "Next issue" })).toBeDisabled();

    pressOn(document.body, "j");
    expect(onSearchChange).not.toHaveBeenCalled();
    pressOn(document.body, "k");
    expect(onSearchChange).toHaveBeenLastCalledWith({ peek: "NIW-1" });
  });

  it("ignores J while the date picker is open", async () => {
    renderInSync(
      <TeamIssues {...props()} peek="NIW-1" />,
      await twoIssues({ dueDate: "2026-12-20" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Due date" }));
    const day = await screen.findByRole("button", { name: /December 22nd, 2026/ });

    pressOn(day, "j");
    pressOn(day, "k");
    pressOn(day, "c");

    expect(onSearchChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: /new issue/i })).toBeNull();
  });
});

describe("Escape in the peek", () => {
  it("closes the peek when nothing else is open", async () => {
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, await twoIssues());
    // No date is set, so the peek offers Add dates instead of a Dates row: it is open once that shows.
    await screen.findByRole("button", { name: "Add dates" });

    pressOn(document.body, "Escape");

    expect(onSearchChange).toHaveBeenLastCalledWith({ peek: undefined });
  });

  it("leaves the peek open when a picker owns the Escape", async () => {
    renderInSync(
      <TeamIssues {...props()} peek="NIW-1" />,
      await twoIssues({ dueDate: "2026-12-20" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Due date" }));
    const day = await screen.findByRole("button", { name: /December 22nd, 2026/ });

    pressOn(day, "Escape");

    expect(onSearchChange).not.toHaveBeenCalled();
  });

  it("leaves the peek open when a property picker owns the Escape", async () => {
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, await twoIssues());
    const user = userEvent.setup();
    await user.click(await screen.findByRole("combobox", { name: /^Priority:/ }));
    await screen.findByRole("option", { name: "High" });

    pressOn(screen.getByRole("option", { name: "High" }), "Escape");

    expect(onSearchChange).not.toHaveBeenCalled();
  });
});

describe("focus after the peek closes", () => {
  /** The page's `?peek=` as local state, so a close really closes. */
  function Page({ layout }: { layout: "board" | "list" }) {
    const [peek, setPeek] = useState<string | undefined>("NIW-1");
    return (
      <TeamIssues
        {...props()}
        layout={layout}
        peek={peek}
        onSearchChange={(next) => {
          if ("peek" in next) setPeek(next.peek);
        }}
      />
    );
  }

  it.each([
    ["board", () => screen.getByRole("group", { name: /^NIW-1/ })],
    ["list", () => screen.getByRole("button", { name: "Issue i1" })],
  ] as const)("returns it to the issue on the %s", async (layout, holder) => {
    renderInSync(<Page layout={layout} />, await twoIssues());
    const close = await screen.findByRole("button", { name: "Close peek" });
    await screen.findByRole("button", { name: "Add dates" });
    close.focus();

    pressOn(close, "Escape");

    await waitFor(() => expect(holder()).toHaveFocus());
  });
});

describe("copying from the peek", () => {
  it("copies the link from the header and the key from the menu", async () => {
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, await twoIssues());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Copy link" }));
    expect(await navigator.clipboard.readText()).toBe(window.location.href);

    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    const copy = await screen.findByRole("menuitem", { name: "Copy" });
    copy.focus();
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByRole("menuitem", { name: "Copy ID" }));
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe("NIW-1"));
  });

  it("turns Copy ID and Copy branch name off for an issue without a number", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", null, { title: "Unsynced" })]);
    renderInSync(<TeamIssues {...props()} peek="i1" />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Issue actions" }));
    const copy = await screen.findByRole("menuitem", { name: "Copy" });
    copy.focus();
    await user.keyboard("{ArrowRight}");

    expect(await screen.findByRole("menuitem", { name: "Copy ID" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("menuitem", { name: "Copy branch name" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});

describe("the Estimate picker", () => {
  it("sets a point value and clears it", async () => {
    const { engine } = renderInSync(
      <TeamIssues {...props()} peek="NIW-1" />,
      await twoIssues({ estimate: 5 }),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: "Estimate: 5 pt" }));
    await user.click(await screen.findByRole("option", { name: "3 pt" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(writes(engine)[0]!.fn).toBe("issues:updateIssue");
    expect(writes(engine)[0]!.args.patch).toEqual({ estimate: 3 });

    await user.click(screen.getByRole("combobox", { name: /^Estimate:/ }));
    await user.click(await screen.findByRole("option", { name: "No estimate" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    expect(writes(engine)[1]!.args.patch).toEqual({ estimate: null });
  });

  it("offers no 'null pt' option once a draft cleared the estimate", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { estimate: 5 })], USER_SCOPE);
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
          targetKind: "issue",
          opType: "update",
          targetId: "i1",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { estimate: null },
        }),
      ],
      deletes: [],
    });
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: "Estimate: No estimate" }));

    const options = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(options).toEqual(["No estimate", "1 pt", "2 pt", "3 pt", "5 pt", "8 pt"]);
  });
});

describe("property chips with a value the lists no longer hold", () => {
  afterEach(() => {
    online.reachable = true;
  });

  it("offers no create row for a label while the server cannot be reached", async () => {
    online.reachable = false;
    const user = userEvent.setup();
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, await twoIssues());

    const labels = await screen.findByRole("combobox", { name: /^Labels:/ });
    await user.click(labels);
    await user.type(await screen.findByRole("combobox", { name: /^Search / }), "Fresh");

    expect(screen.queryByRole("option", { name: /Create "Fresh"/ })).not.toBeInTheDocument();
  });

  it("names an archived project and a former member instead of a blank chip", async () => {
    renderInSync(
      <TeamIssues {...props()} peek="NIW-1" />,
      await twoIssues({ projectId: "gone-project", assigneeMemberId: "gone-member" }),
    );

    expect(
      await screen.findByRole("combobox", { name: "Project: Archived project" }),
    ).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Assignee: Former member" })).toBeVisible();
  });
});

describe("sub-issues", () => {
  it("lists the children by parentIssueId, with a private draft laid over them, and opens one", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(
      store,
      [
        issueRow("i1", 1, { title: "Parent", sortKey: "a" }),
        issueRow("i2", 2, { title: "Child live title", sortKey: "b", parentIssueId: "i1" }),
        issueRow("i3", 3, { title: "Not a child", sortKey: "c" }),
      ],
      USER_SCOPE,
    );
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
          targetKind: "issue",
          opType: "update",
          targetId: "i2",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { title: "Child drafted title" },
        }),
      ],
      deletes: [],
    });
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);

    const section = await screen.findByRole("region", { name: "Sub-issues" });
    expect(within(section).getByText("Sub-issues · 0 of 1")).toBeVisible();
    expect(within(section).queryByText("Child live title")).toBeNull();
    expect(within(section).queryByText("Not a child")).toBeNull();

    fireEvent.click(within(section).getByRole("button", { name: /Child drafted title/ }));
    expect(onSearchChange).toHaveBeenLastCalledWith({ peek: "NIW-2" });
  });

  it("applies a drafted reparent and sortKey before filtering and ordering the children", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(
      store,
      [
        issueRow("i1", 1, { title: "Parent", sortKey: "a" }),
        issueRow("i2", 2, { title: "Leaving child", sortKey: "b", parentIssueId: "i1" }),
        issueRow("i3", 3, { title: "Joining child", sortKey: "z" }),
        issueRow("i4", 4, { title: "Staying child", sortKey: "c", parentIssueId: "i1" }),
      ],
      USER_SCOPE,
    );
    await store.applyBatch({
      upserts: [
        row("changesets", "c1", USER_SCOPE, {
          status: "open",
          name: "Draft",
          ownerMemberId: "m1",
          opCount: 2,
          updatedAt: 10,
        }),
        row("changesetOps", "o1", USER_SCOPE, {
          changesetId: "c1",
          seq: 1,
          targetKind: "issue",
          opType: "update",
          targetId: "i2",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { parentIssueId: "i3" },
        }),
        row("changesetOps", "o2", USER_SCOPE, {
          changesetId: "c1",
          seq: 2,
          targetKind: "issue",
          opType: "update",
          targetId: "i3",
          targetScopeKey: TEAM_SCOPE,
          baseRev: 1,
          patch: { parentIssueId: "i1", sortKey: "a0" },
        }),
      ],
      deletes: [],
    });
    renderInSync(<TeamIssues {...props()} peek="NIW-1" />, store);

    const section = await screen.findByRole("region", { name: "Sub-issues" });
    expect(within(section).getByText("Sub-issues · 0 of 2")).toBeVisible();
    const rows = within(section)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(rows).toEqual(["Joining child", "Staying child"]);
  });
});
