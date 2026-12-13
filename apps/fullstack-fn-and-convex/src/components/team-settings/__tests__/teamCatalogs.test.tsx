import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

import { LabelsSection } from "../labels-section";
import { ProjectsSection } from "../projects-section";
import { StatusesSection } from "../statuses-section";

const TEAM_ID = "0190a000-0000-7000-8000-000000000001";
const TEAM_SCOPE = `team:${TEAM_ID}`;
const base = { workspaceId: "w1", teamId: TEAM_ID };

const calls = (name: string) => mutations.get(name)?.mock.calls ?? [];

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

describe("labels section", () => {
  it("lists only the team labels with a color dot", () => {
    render(<LabelsSection {...base} canManage canRead />);
    expect(screen.getByDisplayValue("Bug")).toBeTruthy();
    expect(screen.queryByDisplayValue("Workspace label")).toBeNull();
  });

  it("creates a label in the team scope with the chosen color", async () => {
    render(<LabelsSection {...base} canManage canRead />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("New label name"), "Urgent");
    fireEvent.change(screen.getByLabelText("New label color"), { target: { value: "#112233" } });
    await user.click(screen.getByRole("button", { name: "Add label" }));

    await waitFor(() => expect(calls("labels:createLabel")).toHaveLength(1));
    expect(calls("labels:createLabel")[0]![0]).toMatchObject({
      workspaceId: "w1",
      scopeKey: TEAM_SCOPE,
      name: "Urgent",
      color: "#112233",
    });
    expect(calls("labels:createLabel")[0]![0].operationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("renames a label through updateLabel", async () => {
    render(<LabelsSection {...base} canManage canRead />);
    const user = userEvent.setup();
    const input = screen.getByLabelText("Name of label Bug");
    await user.clear(input);
    await user.type(input, "Defect");
    await user.click(screen.getByRole("button", { name: "Save Bug" }));

    await waitFor(() => expect(calls("labels:updateLabel")).toHaveLength(1));
    expect(calls("labels:updateLabel")[0]![0]).toMatchObject({
      workspaceId: "w1",
      labelId: "l1",
      name: "Defect",
    });
  });

  it("surfaces a failed create as a toast", async () => {
    render(<LabelsSection {...base} canManage canRead />);
    mutations.get("labels:createLabel")?.mockRejectedValueOnce(new Error("boom"));
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("New label name"), "Urgent");
    await user.click(screen.getByRole("button", { name: "Add label" }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });
});

describe("projects section", () => {
  it("lists only the team projects and creates one in the team scope", async () => {
    render(<ProjectsSection {...base} canManage canRead />);
    expect(screen.getByDisplayValue("Roadmap")).toBeTruthy();
    expect(screen.queryByDisplayValue("Workspace project")).toBeNull();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("New project name"), "Launch");
    await user.click(screen.getByRole("button", { name: "Add project" }));

    await waitFor(() => expect(calls("projects:createProject")).toHaveLength(1));
    expect(calls("projects:createProject")[0]![0]).toMatchObject({
      workspaceId: "w1",
      scopeKey: TEAM_SCOPE,
      name: "Launch",
    });
  });

  it("renames a project through updateProject", async () => {
    render(<ProjectsSection {...base} canManage canRead />);
    const user = userEvent.setup();
    const input = screen.getByLabelText("Name of project Roadmap");
    await user.clear(input);
    await user.type(input, "Plan");
    await user.click(screen.getByRole("button", { name: "Save Roadmap" }));
    await waitFor(() => expect(calls("projects:updateProject")).toHaveLength(1));
    expect(calls("projects:updateProject")[0]![0]).toMatchObject({
      workspaceId: "w1",
      projectId: "p1",
      name: "Plan",
    });
  });
});

describe("statuses section", () => {
  it("lists statuses in position order", () => {
    render(<StatusesSection {...base} canManage canRead />);
    const names = screen
      .getAllByLabelText(/^Name of status /)
      .map((el) => (el as HTMLInputElement).value);
    expect(names).toEqual(["Todo", "Done"]);
  });

  it("creates a status with its category", async () => {
    render(<StatusesSection {...base} canManage canRead />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("New status name"), "In review");
    await user.selectOptions(screen.getByLabelText("New status category"), "review");
    await user.click(screen.getByRole("button", { name: "Add status" }));

    await waitFor(() => expect(calls("statuses:createStatus")).toHaveLength(1));
    expect(calls("statuses:createStatus")[0]![0]).toMatchObject({
      workspaceId: "w1",
      teamId: TEAM_ID,
      name: "In review",
      category: "review",
    });
  });

  it("renames a status through updateStatus", async () => {
    render(<StatusesSection {...base} canManage canRead />);
    const user = userEvent.setup();
    const input = screen.getByLabelText("Name of status Todo");
    await user.clear(input);
    await user.type(input, "Ready");
    await user.click(screen.getByRole("button", { name: "Save Todo" }));
    await waitFor(() => expect(calls("statuses:updateStatus")).toHaveLength(1));
    expect(calls("statuses:updateStatus")[0]![0]).toMatchObject({
      workspaceId: "w1",
      statusId: "s1",
      name: "Ready",
    });
  });

  it("moves a status down by swapping positions with its neighbour", async () => {
    render(<StatusesSection {...base} canManage canRead />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Move Todo down" }));
    await waitFor(() => expect(calls("statuses:updateStatus")).toHaveLength(2));
    const sent = calls("statuses:updateStatus").map(([args]) => [args.statusId, args.position]);
    expect(sent).toEqual(
      expect.arrayContaining([
        ["s1", 1],
        ["s2", 0],
      ]),
    );
    expect(screen.getByRole("button", { name: "Move Todo up" }).hasAttribute("disabled")).toBe(
      true,
    );
  });
});

describe("read-only view", () => {
  it("shows the rows without any form or action", () => {
    render(
      <>
        <LabelsSection {...base} canManage={false} canRead />
        <ProjectsSection {...base} canManage={false} canRead />
        <StatusesSection {...base} canManage={false} canRead />
      </>,
    );
    expect(screen.getByText("Bug")).toBeTruthy();
    expect(screen.getByText("Roadmap")).toBeTruthy();
    expect(screen.getByText("Todo")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(within(document.body).queryByLabelText("New label color")).toBeNull();
  });
});
