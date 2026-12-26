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

  it("does not offer default rules to a member", () => {
    github({ canManage: false, rules: [] });
    expect(screen.getByText(/No rules\./)).toBeInTheDocument();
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
    await user.click(await screen.findByRole("menuitemradio", { name: "Any linked repository" }));
    await user.click(screen.getByRole("button", { name: "Save rule" }));

    expect(onUpdateRule).toHaveBeenCalledWith("r1", {
      trigger: "any_open",
      repoLinkId: null,
      targetBranchGlob: "release/*",
      action: { kind: "set_status", statusId: "s1" },
    });
  });
});
