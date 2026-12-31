import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TeamGitHubSettings, type TeamGitHubSettingsProps } from "./team-github-settings";

function github(props: Partial<TeamGitHubSettingsProps> = {}) {
  const all: TeamGitHubSettingsProps = {
    teamName: "Engineering",
    canRead: true,
    canManage: true,
    connected: true,
    links: [{ id: "rl1", repoExternalId: "100", repoFullName: "acme/web", defaultBranch: "main" }],
    availableRepos: [],
    statuses: [{ id: "s1", name: "In Progress", position: 0 }],
    rules: [
      {
        id: "r1",
        trigger: "any_open",
        repoLinkId: "rl1",
        targetBranchGlob: "release/*",
        allowBackward: false,
        action: { kind: "set_status", statusId: "s1" },
        enabled: true,
      },
    ],
    onLink: vi.fn(),
    onUnlink: vi.fn(),
    onRefresh: vi.fn(),
    onCreateRule: vi.fn(),
    onUpdateRule: vi.fn(),
    onToggleRule: vi.fn(),
    onArchiveRule: vi.fn(),
    onSeedRules: vi.fn(),
    ...props,
  };
  return render(<TeamGitHubSettings {...all} />);
}

describe("TeamGitHubSettings", () => {
  it("shows a member the repositories and rules with no control", () => {
    github({ canManage: false });

    expect(screen.getByText("acme/web")).toBeInTheDocument();
    expect(
      screen.getByText("Set status to In Progress · acme/web · base branch release/*"),
    ).toBeInTheDocument();
    expect(screen.getByText("Enabled")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("says when the App is not installed", () => {
    github({ connected: false });

    expect(screen.getByText(/GitHub is not connected/)).toBeInTheDocument();
    expect(screen.queryByText("acme/web")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says every connected repository counts until one is linked", () => {
    github({ links: [], rules: [] });
    expect(screen.getByText(/All connected repositories/)).toBeInTheDocument();
    expect(screen.queryByText(/Only pull requests from these/)).not.toBeInTheDocument();
  });

  it("says linked repositories limit the team", () => {
    github();
    expect(screen.getByText(/Only pull requests from these/)).toBeInTheDocument();
    expect(screen.queryByText(/All connected repositories/)).not.toBeInTheDocument();
  });

  it("does not offer default rules to a member", () => {
    github({ canManage: false, rules: [] });
    expect(screen.getByText(/No rules,/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("makes a rule of an unlinked repository choose again before it saves", async () => {
    const user = userEvent.setup();
    const onUpdateRule = vi.fn(async () => true);
    github({ links: [], onUpdateRule });

    await user.click(screen.getByRole("button", { name: /Actions for rule/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));

    expect(
      screen.getByRole("button", { name: "Repository: An unlinked repository" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("no longer linked");
    expect(screen.getByRole("button", { name: "Save rule" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /^Repository:/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Any repository" }));
    await user.click(screen.getByRole("button", { name: "Save rule" }));

    expect(onUpdateRule).toHaveBeenCalledWith("r1", {
      trigger: "any_open",
      repoLinkId: null,
      targetBranchGlob: "release/*",
      action: { kind: "set_status", statusId: "s1" },
    });
  });

  it("sends the backward switch when an edit turns it off", async () => {
    const user = userEvent.setup();
    const onUpdateRule = vi.fn(async () => true);
    github({
      rules: [
        {
          id: "r1",
          trigger: "any_open",
          repoLinkId: null,
          targetBranchGlob: null,
          allowBackward: true,
          action: { kind: "set_status", statusId: "s1" },
          enabled: true,
        },
      ],
      onUpdateRule,
    });

    await user.click(screen.getByRole("button", { name: /Actions for rule/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    await user.click(screen.getByRole("switch", { name: "Can move the issue back" }));
    await user.click(screen.getByRole("button", { name: "Save rule" }));

    expect(onUpdateRule).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ allowBackward: false }),
    );
  });

  it("names a trigger it does not know instead of showing a blank row", () => {
    github({
      rules: [
        {
          id: "r1",
          trigger: "from_a_newer_server" as never,
          repoLinkId: null,
          targetBranchGlob: null,
          action: { kind: "no_action" },
          enabled: true,
        },
      ],
    });

    expect(screen.getByText("from_a_newer_server")).toBeInTheDocument();
  });

  it("offers the new review triggers and the backward switch, off by default", async () => {
    const user = userEvent.setup();
    github({ rules: [] });

    await user.click(screen.getByRole("button", { name: "New rule" }));
    expect(screen.getByRole("switch", { name: "Can move the issue back" })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: /^When:/ }));
    expect(
      await screen.findByRole("menuitemradio", {
        name: "A pull request has changes requested",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitemradio", {
        name: "A pull request is open with no changes requested",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitemradio", { name: "A pull request is approved" }),
    ).toBeInTheDocument();
  });
});
