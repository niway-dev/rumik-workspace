import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROWS, renderShell, row, seedStore } from "./harness";

// The menu primitive reads two pointer APIs jsdom lacks.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

/** A date a few days around today, so the band stays inside the visible month grid. */
function dayFromToday(offset: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

describe("sprint bands on the desktop month calendar", () => {
  it("shows the team's sprint band and opens that team's sprints tab on click", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: [
        ...ROWS,
        row("sprints", "sp1", "team:t1", {
          teamId: "t1",
          number: 1,
          name: "Hardening",
          startsOn: dayFromToday(-10),
          endsOn: dayFromToday(10),
        }),
      ],
    });
    const shell = await renderShell({
      store,
      landing: {
        location: { kind: "team-issues", teamId: "t1", layout: "calendar", peekIssueId: null },
      },
    });

    expect(await screen.findByText("Fix login redirect")).toBeInTheDocument();
    const labels = await screen.findAllByRole("button", { name: /^Sprint 1: Hardening,/ });
    expect(labels.length).toBeGreaterThan(0);
    await user.click(labels[0]!);
    expect(shell.tabs().active?.location).toEqual({ kind: "sprints", teamId: "t1" });
  });
});
