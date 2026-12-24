import { getFunctionName } from "convex/server";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { ROWS, renderShell, row, seedStore } from "./harness";

vi.mock("@/features/settings/settings-page", () => ({
  SettingsPage: () => <p>device settings</p>,
}));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const SCOPES = ["ws", "team:t1", "team:t2", "user:m1"];

/**
 * A lead of Engineering with one open sprint and one issue in it. The sprint starts in 2099
 * (upcoming) unless `started` is set, which dates it from 2000 so it is running.
 */
const seed = (role: "lead" | "member", started = false) =>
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
        startsOn: started ? "2000-01-01" : "2099-01-01",
        endsOn: "2099-01-14",
      }),
    ],
  });

async function openSprints(user: ReturnType<typeof userEvent.setup>) {
  const team = await screen.findByRole("button", { name: /Engineering/ });
  if (team.getAttribute("aria-expanded") === "false") await user.click(team);
  await user.click(
    within(team.parentElement as HTMLElement).getByRole("button", { name: /^Sprints/ }),
  );
}

describe("Sprints on the desktop", () => {
  it("has no axe violations", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seed("lead") });
    await openSprints(user);
    await screen.findByText("Sprint 1");
    await expectNoAxeViolations(document.body);
  });

  it("lists the team's sprints from the replica, with its issue count", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seed("lead") });

    await openSprints(user);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Engineering sprints" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("Sprint 1")).toBeInTheDocument();
    expect(screen.getByText("1 issue")).toBeInTheDocument();
  });

  it("asks before closing, then closes online through the mutation", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    await renderShell({ store: await seed("lead", true), mutation });
    await openSprints(user);

    await user.click(await screen.findByRole("button", { name: "Close sprint" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Close Sprint 1?")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("1 unfinished issue leaves Sprint 1");
    expect(mutation).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Close sprint" }));

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const call = mutation.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(getFunctionName(call[0] as never)).toBe(getFunctionName(api.sprints.closeSprint));
    expect(call[1]).toMatchObject({ workspaceId: "w1", sprintId: "sp1", carryTo: "none" });
  });

  it("refuses to close a sprint that has not started", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    await renderShell({ store: await seed("lead"), mutation });
    await openSprints(user);

    const close = await screen.findByRole("button", { name: "Close sprint" });
    expect(close).toHaveAttribute("aria-disabled", "true");
    await user.click(close);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mutation).not.toHaveBeenCalled();
  });

  it("is read-only for a member who is not a lead", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seed("member") });
    await openSprints(user);

    expect(await screen.findByText("Sprint 1")).toBeInTheDocument();
    expect(screen.getByText("Only team leads and admins manage sprints.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close sprint" })).toBeNull();
  });
});
