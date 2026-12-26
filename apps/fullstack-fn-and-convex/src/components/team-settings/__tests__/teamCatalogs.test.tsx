import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** What each live query answers; `undefined` means "still loading". */
let live: Record<string, unknown> = {};
/** One stable mock per mutation name, so a test can read what the screen called. */
const mutations = vi.hoisted(() => new Map<string, ReturnType<typeof import("vitest").vi.fn>>());
const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: live[getFunctionName(options.queryKey[1] as never)],
    error: null,
  }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  const { vi: viMock } = await import("vitest");
  return {
    useMutation: (ref: never) => {
      const name = nameOf(ref);
      if (!mutations.has(name))
        mutations.set(
          name,
          viMock.fn(async () => undefined),
        );
      return mutations.get(name);
    },
  };
});

import { TeamLabels, TeamProjects, TeamStatuses } from "../team-catalogs";

const TEAM_ID = "0190a000-0000-7000-8000-000000000001";
const TEAM_SCOPE = `team:${TEAM_ID}`;
const base = {
  slug: "acme",
  workspaceId: "w1",
  team: { teamId: TEAM_ID, name: "Core", key: "CORE", timezone: null },
  canManage: true,
  canRead: true,
  isMember: true,
};

const calls = (name: string) => mutations.get(name)?.mock.calls ?? [];
const click = async (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(await screen.findByRole("button", { name }));
/** Opens a row's ⋯ menu and picks an entry. */
const pick = async (user: ReturnType<typeof userEvent.setup>, row: string, entry: string) => {
  await click(user, `Actions for ${row}`);
  await user.click(await screen.findByRole("menuitem", { name: entry }));
};
const rename = async (user: ReturnType<typeof userEvent.setup>, to: string) => {
  const input = await screen.findByLabelText("Name");
  await user.clear(input);
  await user.type(input, to);
  await click(user, "Save");
};

beforeEach(() => {
  mutations.clear();
  live = {
    "labels:listLabels": [
      { id: "l1", scopeKey: TEAM_SCOPE, name: "Bug", color: "#ff0000" },
      { id: "l2", scopeKey: "ws", name: "Workspace label", color: "#00ff00" },
    ],
    "projects:listProjects": [
      { id: "p1", scopeKey: TEAM_SCOPE, name: "Roadmap" },
      { id: "p2", scopeKey: "ws", name: "Workspace project" },
    ],
    "statuses:listStatuses": [
      { id: "s2", teamId: TEAM_ID, name: "Done", category: "completed", position: 1 },
      { id: "s1", teamId: TEAM_ID, name: "Todo", category: "unstarted", position: 0 },
    ],
  };
});
afterEach(() => vi.clearAllMocks());

describe("team labels page", () => {
  it("lists only the team labels", () => {
    render(<TeamLabels {...base} />);
    expect(screen.getByText("Bug")).toBeTruthy();
    expect(screen.queryByText("Workspace label")).toBeNull();
  });

  it("creates a label in the team scope with the chosen color", async () => {
    render(<TeamLabels {...base} />);
    const user = userEvent.setup();
    await click(user, "New label");
    await user.type(screen.getByLabelText("Name"), "Urgent");
    await user.clear(screen.getByLabelText("Hex code"));
    await user.type(screen.getByLabelText("Hex code"), "#112233");
    await click(user, "Add label");

    await waitFor(() => expect(calls("labels:createLabel")).toHaveLength(1));
    expect(calls("labels:createLabel")[0]![0]).toMatchObject({
      workspaceId: "w1",
      scopeKey: TEAM_SCOPE,
      name: "Urgent",
      color: "#112233",
    });
    expect(calls("labels:createLabel")[0]![0].operationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("renames a label through updateLabel, without resending its color", async () => {
    render(<TeamLabels {...base} />);
    const user = userEvent.setup();
    await pick(user, "Bug", "Edit");
    await rename(user, "Defect");

    await waitFor(() => expect(calls("labels:updateLabel")).toHaveLength(1));
    expect(calls("labels:updateLabel")[0]![0]).toMatchObject({
      workspaceId: "w1",
      labelId: "l1",
      name: "Defect",
    });
    expect(calls("labels:updateLabel")[0]![0]).not.toHaveProperty("color");
  });

  it("surfaces a failed create as a toast and keeps the dialog", async () => {
    render(<TeamLabels {...base} />);
    mutations.get("labels:createLabel")?.mockRejectedValueOnce(new Error("boom"));
    const user = userEvent.setup();
    await click(user, "New label");
    await user.type(screen.getByLabelText("Name"), "Urgent");
    await click(user, "Add label");
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(screen.getByLabelText("Name")).toHaveValue("Urgent");
  });
});

describe("team projects page", () => {
  it("lists only the team projects and creates one in the team scope", async () => {
    render(<TeamProjects {...base} />);
    expect(screen.getByText("Roadmap")).toBeTruthy();
    expect(screen.queryByText("Workspace project")).toBeNull();
    const user = userEvent.setup();
    await click(user, "New project");
    await user.type(screen.getByLabelText("Name"), "Launch");
    await click(user, "Add project");

    await waitFor(() => expect(calls("projects:createProject")).toHaveLength(1));
    expect(calls("projects:createProject")[0]![0]).toMatchObject({
      workspaceId: "w1",
      scopeKey: TEAM_SCOPE,
      name: "Launch",
      icon: "cube",
      color: expect.stringMatching(/^#[0-9a-f]{6}$/),
    });
  });

  it("renames a project through updateProject", async () => {
    render(<TeamProjects {...base} />);
    const user = userEvent.setup();
    await pick(user, "Roadmap", "Edit");
    await rename(user, "Plan");
    await waitFor(() => expect(calls("projects:updateProject")).toHaveLength(1));
    expect(calls("projects:updateProject")[0]![0]).toMatchObject({
      workspaceId: "w1",
      projectId: "p1",
      name: "Plan",
    });
  });

  it("offers no writes to an admin who is not in the team", () => {
    render(<TeamProjects {...base} isMember={false} />);
    expect(screen.getByText("Roadmap")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("team statuses page", () => {
  it("creates a status with its category", async () => {
    render(<TeamStatuses {...base} />);
    const user = userEvent.setup();
    await click(user, "New status");
    await user.type(screen.getByLabelText("Name"), "In review");
    await click(user, "Category: Unstarted");
    await user.click(await screen.findByRole("menuitemradio", { name: "Review" }));
    await click(user, "Add status");

    await waitFor(() => expect(calls("statuses:createStatus")).toHaveLength(1));
    expect(calls("statuses:createStatus")[0]![0]).toMatchObject({
      workspaceId: "w1",
      teamId: TEAM_ID,
      name: "In review",
      category: "review",
    });
  });

  it("renames a status through updateStatus", async () => {
    render(<TeamStatuses {...base} />);
    const user = userEvent.setup();
    await pick(user, "Todo", "Rename");
    await rename(user, "Ready");
    await waitFor(() => expect(calls("statuses:updateStatus")).toHaveLength(1));
    expect(calls("statuses:updateStatus")[0]![0]).toMatchObject({
      workspaceId: "w1",
      statusId: "s1",
      name: "Ready",
    });
  });

  it("moves a status down with one call that never duplicates a position", async () => {
    render(<TeamStatuses {...base} />);
    const user = userEvent.setup();
    await click(user, "Move Todo down");
    await waitFor(() => expect(calls("statuses:updateStatus")).toHaveLength(1));
    // Todo (0) moves past Done (1): it lands after it, on a position Done does not hold.
    expect(calls("statuses:updateStatus")[0]![0]).toMatchObject({ statusId: "s1", position: 2 });
  });
});

describe("read-only view", () => {
  it("shows a member the rows without any field or action", () => {
    render(
      <>
        <TeamLabels {...base} canManage={false} />
        <TeamProjects {...base} canManage={false} />
        <TeamStatuses {...base} canManage={false} />
      </>,
    );
    expect(screen.getByText("Bug")).toBeTruthy();
    expect(screen.getByText("Roadmap")).toBeTruthy();
    expect(screen.getByText("Todo")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
