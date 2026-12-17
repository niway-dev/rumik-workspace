import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ROWS, renderShell, seedStore } from "@/features/issues/__tests__/harness";

const SCOPES = ["ws", "team:t1", "team:t2", "user:m1"];

const withoutIssues = ROWS.filter((r) => r.table !== "issues");

describe("the desktop Home", () => {
  it("shows a skeleton per block, and no empty state, while the scopes are not ready", async () => {
    // `user:m1` has no cursor yet, so the replica cannot say whether anything is assigned.
    const store = await seedStore({
      scopes: SCOPES,
      cursors: ["ws", "team:t1", "team:t2"],
      rows: withoutIssues,
    });
    await renderShell({ landing: "home", store });

    const assigned = await screen.findByLabelText("Assigned to me (loading)");
    expect(assigned).toHaveAttribute("aria-busy", "true");
    expect(screen.getByLabelText("Your teams (loading)")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText(/Nothing assigned to you/)).not.toBeInTheDocument();
    expect(screen.queryByText(/not in a team yet/i)).not.toBeInTheDocument();
  });

  it("shows an empty state per block once the scopes are ready and nothing is assigned", async () => {
    const store = await seedStore({ scopes: SCOPES, rows: withoutIssues });
    await renderShell({ landing: "home", store });

    expect(await screen.findByText(/Nothing assigned to you/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/\(loading\)/)).not.toBeInTheDocument();
  });

  it("lists what is assigned to the member and opens the issue in its team", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: SCOPES });
    const shell = await renderShell({ landing: "home", store });

    const main = await screen.findByRole("main");
    // The issue is also in "Recently updated", so the assigned block is the first match.
    const [issue] = await within(main).findAllByRole("button", { name: /Fix login redirect/ });
    expect(within(main).queryByText(/Nothing assigned to you/)).not.toBeInTheDocument();

    await user.click(issue!);
    await waitFor(() =>
      expect(shell.tabs().active?.location).toMatchObject({
        kind: "team-issues",
        teamId: "t1",
        peekIssueId: "i1",
      }),
    );
  });
});
