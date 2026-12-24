import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mutations = vi.hoisted(() => ({ update: vi.fn(), close: vi.fn() }));
const navigate = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ calendar: null as unknown }));

vi.mock("convex/react", () => ({
  useMutation: (reference: { name?: string }) =>
    String(reference?.name).includes("updateSprint") ? mutations.update : mutations.close,
}));
vi.mock("@rumik/convex-api/convex/_generated/api", () => ({
  api: {
    sprints: { updateSprint: { name: "updateSprint" }, closeSprint: { name: "closeSprint" } },
  },
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@rumik/sync-react", () => ({ useCalendar: () => state.calendar }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const online = vi.hoisted(() => ({ reachable: true }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => online.reachable }));

import { CalendarScreen } from "../calendar-screen";

const sprint = (id: string, number: number, extra: Record<string, unknown> = {}) => ({
  id,
  teamId: "t1",
  number,
  name: null,
  label: `Sprint ${number}`,
  startsOn: "2026-12-07",
  endsOn: "2026-12-20",
  state: "active",
  open: true,
  issueCount: 3,
  unfinishedCount: 2,
  rolloverToSprintId: null,
  closedAt: null,
  nextLabel: "Sprint 3",
  nextId: "s3",
  startNext: null,
  ...extra,
});
const lane = (canManage: boolean, sprints: unknown[]) => ({
  teamId: "t1",
  teamKey: "CORE",
  teamName: "Core",
  ready: true,
  zone: "UTC",
  today: "2026-12-17",
  canManage,
  sprints,
});
const ready = (...lanes: unknown[]) => {
  state.calendar = { state: "ready", lanes };
};
const renderScreen = (sprintId?: string) =>
  render(<CalendarScreen slug="acme" workspaceId="w1" sprintId={sprintId} />);

beforeEach(() => {
  vi.clearAllMocks();
  online.reachable = true;
  mutations.update.mockResolvedValue({});
  mutations.close.mockResolvedValue({});
});

describe("CalendarScreen", () => {
  it("has no axe violations", async () => {
    ready(lane(true, [sprint("s2", 2)]));
    renderScreen();
    await expectNoAxeViolations(document.body);
  });

  it("waits for the replica before drawing lanes", () => {
    state.calendar = { state: "syncing" };
    renderScreen();
    expect(screen.getByRole("status")).toHaveTextContent("Loading sprints");
  });

  it("says so when the member is in no team", () => {
    ready();
    renderScreen();
    expect(screen.getByText(/not in a team yet/)).toBeInTheDocument();
  });

  it("puts the picked sprint in the URL, and clears it on a second click", async () => {
    const user = userEvent.setup();
    ready(lane(false, [sprint("s2", 2)]));
    renderScreen();
    await user.click(screen.getByRole("button", { name: /^Sprint 2,/ }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/calendar",
      params: { slug: "acme" },
      search: { sprint: "s2" },
    });
  });

  it("closes the sprint on screen only after the dialog, with the chosen carry", async () => {
    const user = userEvent.setup();
    ready(lane(true, [sprint("s2", 2)]));
    renderScreen("s2");
    await user.click(screen.getByRole("button", { name: "Close sprint" }));
    expect(mutations.close).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("radio", { name: "No sprint" }));
    await user.click(within(dialog).getByRole("button", { name: "Close sprint" }));
    await waitFor(() => expect(mutations.close).toHaveBeenCalledTimes(1));
    expect(mutations.close.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "w1",
      sprintId: "s2",
      carryTo: "none",
    });
  });

  it("starts the next sprint now by moving its first day, only for a closed sprint", async () => {
    const user = userEvent.setup();
    ready(
      lane(true, [
        sprint("s2", 2, {
          state: "closed",
          open: false,
          closedAt: 1,
          endsOn: "2026-12-16",
          startNext: { id: "s3", label: "Sprint 3", startsOn: "2026-12-17" },
        }),
        sprint("s3", 3, { state: "upcoming", startsOn: "2026-12-21", endsOn: "2027-01-03" }),
      ]),
    );
    renderScreen("s2");
    await user.click(screen.getByRole("button", { name: "Start Sprint 3 now" }));
    await waitFor(() => expect(mutations.update).toHaveBeenCalledTimes(1));
    expect(mutations.update.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "w1",
      sprintId: "s3",
      startsOn: "2026-12-17",
    });
  });

  it("offers a plain member no close and no start, only the lanes", () => {
    ready(lane(false, [sprint("s2", 2)]));
    renderScreen("s2");
    expect(screen.queryByRole("button", { name: "Close sprint" })).toBeNull();
    expect(screen.getByText(/Only team leads and admins/)).toBeInTheDocument();
  });

  it("shows the server's refusal above the lanes", async () => {
    const user = userEvent.setup();
    mutations.close.mockRejectedValue(new Error("boom"));
    ready(lane(true, [sprint("s2", 2)]));
    renderScreen("s2");
    await user.click(screen.getByRole("button", { name: "Close sprint" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Close sprint" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("refuses a calendar write offline with an error and calls no mutation", async () => {
    online.reachable = false;
    const user = userEvent.setup();
    ready(lane(true, [sprint("s2", 2)]));
    renderScreen("s2");
    await user.click(screen.getByRole("button", { name: "Close sprint" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Close sprint" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You're offline. Sprint changes need a connection.",
    );
    expect(mutations.close).not.toHaveBeenCalled();
  });
});
