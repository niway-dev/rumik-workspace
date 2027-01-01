import { getFunctionName } from "convex/server";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { addDays, civilDateInZone } from "@rumik/domain/views";
import { ROWS, panelOf, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

// Real sprint lengths around today: the calendar draws every week of an open sprint.
const today = civilDateInZone(Date.now(), "UTC");

const SCOPES = ["ws", "team:t1", "team:t2", "user:m1"];

/**
 * Engineering (t1) with a running sprint, and Operations (t2) with none. `role` is the viewer's
 * role in Engineering; the second sprint starts after the first, so the first has a next sprint.
 */
const seed = (role: "lead" | "member") =>
  seedStore({
    scopes: SCOPES,
    rows: [
      ...ROWS.map((entry) =>
        entry.table === "issues" && entry.id === "i2"
          ? { ...entry, data: { ...entry.data, sprintId: "sp1" } }
          : entry,
      ),
      row("teamMembers", "tm1", "ws", { teamId: "t1", memberId: "m1", role }),
      row("sprints", "sp1", "team:t1", {
        teamId: "t1",
        number: 1,
        startsOn: addDays(today, -7),
        endsOn: addDays(today, 6),
      }),
      row("sprints", "sp2", "team:t1", {
        teamId: "t1",
        number: 2,
        startsOn: addDays(today, 7),
        endsOn: addDays(today, 20),
      }),
    ],
  });

const CALENDAR = { location: { kind: "calendar" } } as const;

describe("The Calendar on the desktop", () => {
  it("draws one lane per team, with a team that has no sprint saying so", async () => {
    await renderShell({ store: await seed("lead"), landing: CALENDAR });

    const lanes = await screen.findByRole("group", { name: "Sprints by team" });
    const engineering = await within(lanes).findByRole("group", { name: "Engineering" });
    expect(within(engineering).getByRole("button", { name: /^Sprint 1,/ })).toBeInTheDocument();
    expect(within(engineering).getByRole("button", { name: /^Sprint 2,/ })).toBeInTheDocument();
    const operations = within(lanes).getByRole("group", { name: "Operations" });
    expect(within(operations).getByText("No sprints planned")).toBeInTheDocument();
  });

  it("lists the sprints in the panel, and a row opens that sprint's detail", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seed("lead"), landing: CALENDAR });

    const panel = await panelOf("calendar");
    await user.click(await within(panel).findByRole("button", { name: "Sprint 2" }));

    const detail = await screen.findByRole("region", { name: "Sprint detail" });
    expect(within(detail).getByText("Engineering: Sprint 2")).toBeInTheDocument();
  });

  it("closes the picked sprint online after the dialog", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    await renderShell({ store: await seed("lead"), landing: CALENDAR, mutation });

    await user.click(await screen.findByRole("button", { name: /^Sprint 1,/ }));
    await user.click(await screen.findByRole("button", { name: "Close sprint" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(mutation).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Close sprint" }));

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const call = mutation.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(getFunctionName(call[0] as never)).toBe(getFunctionName(api.sprints.closeSprint));
    expect(call[1]).toMatchObject({ workspaceId: "w1", sprintId: "sp1", carryTo: "next" });
  });

  it("still draws the lanes offline, and says a close needs a connection", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    await renderShell({
      store: await seed("lead"),
      landing: CALENDAR,
      mutation,
      status: { state: "offline" },
    });

    await user.click(await screen.findByRole("button", { name: /^Sprint 1,/ }));
    await user.click(await screen.findByRole("button", { name: "Close sprint" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Close sprint" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Sprints are written online. Reconnect to change them.",
    );
    expect(mutation).not.toHaveBeenCalled();
  });

  it("is read-only for a member who is not a lead", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seed("member"), landing: CALENDAR });

    await user.click(await screen.findByRole("button", { name: /^Sprint 1,/ }));
    expect(
      screen.getByText("Only team leads and admins close and start sprints."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close sprint" })).toBeNull();
  });
});
