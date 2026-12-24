import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { ROWS, panelOf, renderShell, row, seedStore } from "@/features/issues/__tests__/harness";

const SCOPES = ["ws", "team:t1", "team:t2", "user:m1"];

const withoutIssues = ROWS.filter((r) => r.table !== "issues");

// The tab state persists in localStorage: a test that moves the tab must not seed the next one.
beforeEach(() => localStorage.clear());

describe("the desktop Home", () => {
  it("has no axe violations", async () => {
    await renderShell({ landing: "home" });
    await screen.findAllByRole("heading");
    await expectNoAxeViolations(document.body);
  });

  it("shows a skeleton per block, and no empty state, while the scopes are not ready", async () => {
    // `user:m1` has no cursor yet, so the replica cannot say whether anything is assigned.
    const store = await seedStore({
      scopes: SCOPES,
      cursors: ["ws", "team:t1", "team:t2"],
      rows: withoutIssues,
    });
    await renderShell({ landing: "home", store });

    const list = await screen.findByLabelText("My issues in current sprints (loading)");
    expect(list).toHaveAttribute("aria-busy", "true");
    expect(screen.getByLabelText("Private (loading)")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText(/None of your issues/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No private drafts/)).not.toBeInTheDocument();
  });

  it("shows an empty state per block once the scopes are ready and nothing is in a sprint", async () => {
    const store = await seedStore({ scopes: SCOPES, rows: withoutIssues });
    await renderShell({ landing: "home", store });

    expect(
      await screen.findByText(/None of your issues is in a running sprint/),
    ).toBeInTheDocument();
    expect(screen.getByText(/No private drafts or notes yet/)).toBeInTheDocument();
    expect(screen.queryByText("Current sprint")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/\(loading\)/)).not.toBeInTheDocument();
  });

  it("filters the list from the panel and opens the issue in its team", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: SCOPES });
    const shell = await renderShell({ landing: "home", store });

    // Plain Home lists running sprints: the seeded issue is in none, so the list is empty.
    expect(
      await screen.findByText(/None of your issues is in a running sprint/),
    ).toBeInTheDocument();
    const panel = await panelOf("home");
    await user.click(within(panel).getByRole("button", { name: /^Assigned to me/ }));
    await waitFor(() =>
      expect(shell.tabs().active?.location).toEqual({ kind: "home", filter: "assigned" }),
    );

    const main = await screen.findByRole("main");
    const issue = await within(main).findByRole("button", { name: /Fix login redirect/ });
    expect(within(main).getByText("Assigned to me")).toBeInTheDocument();
    await user.click(issue);
    await waitFor(() =>
      expect(shell.tabs().active?.location).toMatchObject({
        kind: "team-issues",
        teamId: "t1",
        peekIssueId: "i1",
      }),
    );
  });

  it("lists drafts and notes under Private and opens a note", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...withoutIssues,
        row("notes", "n1", "user:m1", {
          title: "Standup thoughts",
          mode: "quick",
          tags: [],
          createdAt: 1_000,
          updatedAt: 2_000,
        }),
      ],
    });
    const shell = await renderShell({ landing: "home", store });

    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: /Standup thoughts/ }));
    await waitFor(() =>
      expect(shell.tabs().active?.location).toEqual({ kind: "notes", noteId: "n1" }),
    );
  });

  it("draws the quick-note card, which creates a note", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: SCOPES, rows: withoutIssues });
    const shell = await renderShell({ landing: "home", store });

    const main = await screen.findByRole("main");
    expect(await within(main).findByText("Quick note")).toBeInTheDocument();
    await user.click(within(main).getByRole("button", { name: "New note" }));
    await waitFor(() => expect(shell.tabs().active?.location).toMatchObject({ kind: "notes" }));
  });

  it("shows a running sprint as a card and opens that team's sprints", async () => {
    const user = userEvent.setup();
    // Active today: it began long ago and ends far ahead.
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        row("sprints", "sp1", "team:t1", {
          teamId: "t1",
          number: 4,
          startsOn: "2000-01-01",
          endsOn: "2099-12-31",
        }),
      ],
    });
    const shell = await renderShell({ landing: "home", store });

    const main = await screen.findByRole("main");
    expect(await within(main).findByText("Current sprint")).toBeInTheDocument();
    await user.click(await within(main).findByRole("button", { name: /Sprint 4/ }));
    await waitFor(() =>
      expect(shell.tabs().active?.location).toEqual({ kind: "sprints", teamId: "t1" }),
    );
  });

  it("shows Waiting on you and Subscribed from unread Inbox items and opens the issue or Inbox", async () => {
    const user = userEvent.setup();
    const notification = (id: string, data: Record<string, unknown>) =>
      row("notifications", id, "user:m1", {
        workspaceId: "w1",
        recipientMemberId: "m1",
        actorMemberId: "m2",
        issueId: "i1",
        teamId: "t1",
        issueKey: "RUM-7",
        issueTitle: "Fix login redirect",
        createdAt: 1_000,
        updatedAt: 1_000,
        ...data,
      });
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        notification("n1", {
          kind: "assigned",
          bucket: "waiting",
        }),
        notification("n2", {
          kind: "commented",
          bucket: "subscribed",
          preview: "Looks good",
          createdAt: 900,
        }),
      ],
    });
    const shell = await renderShell({ landing: "home", store });
    const main = await screen.findByRole("main");
    const waiting = await within(main).findByRole("region", { name: "Waiting on you" });
    expect(waiting).toBeVisible();
    expect(within(main).getByRole("region", { name: "Subscribed" })).toBeVisible();
    expect(within(main).getByText("Looks good")).toBeVisible();

    await user.click(within(waiting).getByRole("button", { name: /Fix login redirect/ }));
    await waitFor(() =>
      expect(shell.tabs().active?.location).toMatchObject({
        kind: "team-issues",
        teamId: "t1",
        peekIssueId: "i1",
      }),
    );
  });

  it("links from the Inbox blocks to the Inbox screen", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        row("notifications", "n1", "user:m1", {
          workspaceId: "w1",
          recipientMemberId: "m1",
          actorMemberId: "m2",
          kind: "assigned",
          bucket: "waiting",
          issueId: "i1",
          teamId: "t1",
          issueKey: "RUM-7",
          issueTitle: "Fix login redirect",
          createdAt: 1_000,
          updatedAt: 1_000,
        }),
      ],
    });
    const shell = await renderShell({ landing: "home", store });
    const main = await screen.findByRole("main");
    const inboxLinks = await within(main).findAllByRole("button", { name: "Inbox" });
    await user.click(inboxLinks[0]!);
    await waitFor(() => expect(shell.tabs().active?.location).toEqual({ kind: "inbox" }));
  });
});
