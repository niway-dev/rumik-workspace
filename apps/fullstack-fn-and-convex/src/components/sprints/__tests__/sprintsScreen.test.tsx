import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mutations = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  close: vi.fn(),
}));
const sprintsState = vi.hoisted(() => ({ ready: true }));

vi.mock("convex/react", () => ({
  useMutation: (reference: { name?: string }) => {
    const name = String(reference?.name ?? "");
    if (name.includes("createSprint")) return mutations.create;
    if (name.includes("updateSprint")) return mutations.update;
    if (name.includes("archiveSprint")) return mutations.archive;
    return mutations.close;
  },
}));
vi.mock("@rumik/convex-api/convex/_generated/api", () => ({
  api: {
    sprints: {
      createSprint: { name: "createSprint" },
      updateSprint: { name: "updateSprint" },
      archiveSprint: { name: "archiveSprint" },
      closeSprint: { name: "closeSprint" },
    },
  },
}));
vi.mock("@rumik/sync-react", () => ({
  useTeamSprints: () => ({
    ready: sprintsState.ready,
    zone: "UTC",
    today: "2026-12-10",
    defaultDates: { startsOn: "2026-12-21", endsOn: "2027-01-03" },
    sprints: [
      {
        id: "s2",
        teamId: "t1",
        number: 2,
        name: null,
        label: "Sprint 2",
        startsOn: "2026-12-07",
        endsOn: "2026-12-20",
        state: "active",
        open: true,
        issueCount: 3,
        unfinishedCount: 2,
        rolloverToSprintId: null,
        closedAt: null,
        nextLabel: "Sprint 3",
      },
    ],
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const online = vi.hoisted(() => ({ reachable: true }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => online.reachable }));

import { SprintsScreen } from "../sprints-screen";

const renderScreen = (canManage = true) =>
  render(<SprintsScreen workspaceId="w1" teamId="t1" teamName="Core" canManage={canManage} />);

beforeEach(() => {
  vi.clearAllMocks();
  online.reachable = true;
  sprintsState.ready = true;
  for (const mutation of Object.values(mutations)) mutation.mockResolvedValue({});
});

describe("SprintsScreen", () => {
  it("has no axe violations", async () => {
    renderScreen();
    await screen.findByText("Sprint 2");
    await expectNoAxeViolations(document.body);
  });

  it("waits for the team's scope before listing", () => {
    sprintsState.ready = false;
    renderScreen();
    expect(screen.getByRole("status")).toHaveTextContent("Loading sprints");
    expect(screen.queryByText("Sprint 2")).toBeNull();
  });

  it("creates a sprint from the suggested dates", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(screen.getByRole("button", { name: "New sprint" }));
    await user.click(screen.getByRole("button", { name: "Create sprint" }));
    await waitFor(() => expect(mutations.create).toHaveBeenCalledTimes(1));
    expect(mutations.create.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "w1",
      teamId: "t1",
      startsOn: "2026-12-21",
      endsOn: "2027-01-03",
    });
  });

  it("closes a sprint only after the confirmation", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(screen.getByRole("button", { name: "Close sprint" }));
    expect(mutations.close).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Close sprint" }));
    await waitFor(() => expect(mutations.close).toHaveBeenCalledTimes(1));
    expect(mutations.close.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "w1",
      sprintId: "s2",
      carryTo: "next",
    });
  });

  it("closes with no sprint for the unfinished issues when the member picks it", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(screen.getByRole("button", { name: "Close sprint" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("2 unfinished issues leave Sprint 2");
    await user.click(within(dialog).getByRole("radio", { name: "No sprint" }));
    await user.click(within(dialog).getByRole("button", { name: "Close sprint" }));
    await waitFor(() => expect(mutations.close).toHaveBeenCalledTimes(1));
    expect(mutations.close.mock.calls[0]?.[0]).toMatchObject({ sprintId: "s2", carryTo: "none" });
  });

  it("shows the server's refusal above the list", async () => {
    const user = userEvent.setup();
    mutations.create.mockRejectedValueOnce(
      new ConvexError({
        code: "VALIDATION",
        message: "These dates overlap another sprint of the team",
        field: "startsOn",
      }),
    );
    renderScreen();
    await user.click(screen.getByRole("button", { name: "New sprint" }));
    await user.click(screen.getByRole("button", { name: "Create sprint" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/overlap/i);
  });

  it("is read-only for a member who does not lead the team", () => {
    renderScreen(false);
    expect(screen.queryByRole("button", { name: "New sprint" })).toBeNull();
    expect(screen.getByText("Only team leads and admins manage sprints.")).toBeInTheDocument();
  });

  it("refuses a sprint write offline with an error and calls no mutation", async () => {
    online.reachable = false;
    const user = userEvent.setup();
    renderScreen();
    await user.click(screen.getByRole("button", { name: "New sprint" }));
    await user.click(screen.getByRole("button", { name: "Create sprint" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You're offline. Sprint changes need a connection.",
    );
    expect(mutations.create).not.toHaveBeenCalled();
  });
});
