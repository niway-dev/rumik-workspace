import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  TEAM_ID,
  TEAM_SCOPE,
  issueRow,
  renderInSync,
  row,
  seedWarmTeam,
  team,
} from "./replicaFixtures";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));

/** What each live query answers; `undefined` means "still loading". */
let live: Record<string, unknown> = {};
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: live[getFunctionName(options.queryKey[1] as never)],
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

const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  onSearchChange: vi.fn(),
  onOpenIssue: () => {},
  onLeave: vi.fn(),
};

/** `userEvent.setup()` installs the clipboard stub these tests read from. */
const copied = () => navigator.clipboard.readText();

beforeEach(() => {
  localStorage.clear();
  live = { "workspaces:getWorkspace": { me: { memberId: "m1" }, branchNameTemplate: null } };
});
afterEach(() => vi.clearAllMocks());

/** A warm team with an unstarted `Todo` (the issue's status) and a started `Doing`. */
async function warmTeam(issues = [issueRow("i1", 1, { title: "Sign in on desktop" })]) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, issues);
  await store.applyBatch({
    upserts: [
      row("statuses", "s2", TEAM_SCOPE, {
        teamId: TEAM_ID,
        name: "Doing",
        category: "started",
        position: 1,
      }),
    ],
    deletes: [],
    cursor: { scopeKey: TEAM_SCOPE, seq: 2 },
  });
  return store;
}

/** Copy branch name is an item of the peek's "…" menu's Copy submenu. */
const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "Issue actions" }));
  const copy = await screen.findByRole("menuitem", { name: "Copy" });
  copy.focus();
  await user.keyboard("{ArrowRight}");
  return screen.findByRole("menuitem", { name: "Copy branch name" });
};
const copyFromMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await openMenu(user));
};

describe("copy branch name (web peek)", () => {
  it("copies the branch of the peeked issue and leaves its status alone by default", async () => {
    const store = await warmTeam();
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    const user = userEvent.setup();

    await copyFromMenu(user);

    await waitFor(async () => expect(await copied()).toBe("feat/niw-1-sign-in-on-desktop"));
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("uses the workspace's template and the issue's labels", async () => {
    const user = userEvent.setup();
    const store = await warmTeam([
      issueRow("i1", 1, { title: "Sign in on desktop", labelIds: ["l1"] }),
    ]);
    await store.applyBatch({
      upserts: [
        row("workspaces", "w1", "ws", {
          issuePrefix: "NIW",
          name: "Niway",
          branchNameTemplate: "{team}/{KEY}-{slug}",
        }),
        row("labels", "l1", "ws", { name: "Bug", color: "#f00" }),
      ],
      deletes: [],
      cursor: { scopeKey: "ws", seq: 2 },
    });
    renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);

    await copyFromMenu(user);

    await waitFor(async () => expect(await copied()).toBe("core/NIW-1-sign-in-on-desktop"));
  });

  it("with the toggle on, moves an unstarted issue to the first started status", async () => {
    const store = await warmTeam();
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByLabelText(/start the issue when i copy/i));
    expect(localStorage.getItem("rumik.autoStartOnBranchCopy")).toBe("true");
    await copyFromMenu(user);

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as { fn: string; args: Record<string, unknown> };
    expect(item.fn).toBe("issues:updateIssue");
    expect(item.args).toEqual({ workspaceId: "w1", issueId: "i1", patch: { statusId: "s2" } });
    expect(await copied()).toBe("feat/niw-1-sign-in-on-desktop");
  });

  it("reports that the issue could not be started when the write rejects", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rumik.autoStartOnBranchCopy", "true");
    const store = await warmTeam();
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    engine.write.mockRejectedValueOnce(new Error("disk full"));

    await copyFromMenu(user);

    await waitFor(async () => expect(await copied()).toBe("feat/niw-1-sign-in-on-desktop"));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Copied feat/niw-1-sign-in-on-desktop, but could not start the issue",
      ),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("with the toggle on, never moves an issue that is already started", async () => {
    const user = userEvent.setup();
    const store = await warmTeam([issueRow("i1", 1, { statusId: "s2" })]);
    localStorage.setItem("rumik.autoStartOnBranchCopy", "true");
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);

    await copyFromMenu(user);

    await waitFor(async () => expect(await copied()).not.toBe(""));
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("Ctrl+Shift+. and Cmd+Shift+. copy the peeked issue's branch", async () => {
    userEvent.setup();
    const store = await warmTeam();
    renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    await screen.findByRole("button", { name: "Issue actions" });

    fireEvent.keyDown(document, { key: ">", code: "Period", shiftKey: true, ctrlKey: true });
    await waitFor(async () => expect(await copied()).toBe("feat/niw-1-sign-in-on-desktop"));
    await navigator.clipboard.writeText("");
    fireEvent.keyDown(document, { key: ">", code: "Period", shiftKey: true, metaKey: true });
    await waitFor(async () => expect(await copied()).toBe("feat/niw-1-sign-in-on-desktop"));
  });

  it("the shortcut does nothing without a peeked issue", async () => {
    userEvent.setup();
    const store = await warmTeam();
    renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    await screen.findByRole("button", { name: /new issue/i });

    fireEvent.keyDown(document, { key: ">", code: "Period", shiftKey: true, ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await copied()).toBe("");
  });

  it("is disabled on an unsynced issue that has no number", async () => {
    const user = userEvent.setup();
    const store = await warmTeam([issueRow("i9", null, { title: "Offline thing" })]);
    renderInSync(<TeamIssues {...props} peek="i9" />, store);

    const item = await openMenu(user);
    expect(item).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    fireEvent.keyDown(document, { key: ">", code: "Period", shiftKey: true, ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await copied()).toBe("");
  });
});

describe("copy branch name (admin outside the team, read-only)", () => {
  it("copies the name and never writes, even with the toggle on", async () => {
    const user = userEvent.setup();
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    localStorage.setItem("rumik.autoStartOnBranchCopy", "true");
    const issue = {
      id: "i1",
      key: "NIW-1",
      teamId: TEAM_ID,
      title: "Sign in on desktop",
      statusId: "s1",
      priority: 0,
      labelIds: [],
      rev: 1,
      sortKey: "a0",
    };
    live = {
      "workspaces:getWorkspace": { me: { memberId: "m1" }, branchNameTemplate: null },
      "statuses:listStatuses": [
        { id: "s1", name: "Todo", category: "unstarted", position: 0 },
        { id: "s2", name: "Doing", category: "started", position: 1 },
      ],
      "issues:listTeamIssues": [issue],
      "issues:getIssueByKey": issue,
      "labels:listLabels": [],
      "members:listMembers": [],
      "projects:listProjects": [],
    };
    const { engine } = renderInSync(<TeamIssues {...props} isAdmin peek="NIW-1" />, store);

    await copyFromMenu(user);

    await waitFor(async () => expect(await copied()).toBe("feat/niw-1-sign-in-on-desktop"));
    expect(engine.write).not.toHaveBeenCalled();
  });
});
