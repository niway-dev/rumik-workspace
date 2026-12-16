import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let live: Record<string, unknown> = {};
const mutations = vi.hoisted(() => new Map<string, ReturnType<typeof import("vitest").vi.fn>>());
const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: live[getFunctionName(options.queryKey[1] as never)],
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
          viMock.fn(async () => ({ created: 5 })),
        );
      return mutations.get(name);
    },
  };
});

import { TeamGitHubSection } from "../team-github-section";

const base = { workspaceId: "w1", teamId: "t1", canManage: true, canRead: true };
const calls = (name: string) => mutations.get(name)?.mock.calls ?? [];

const connected = {
  configured: true,
  installation: {
    installationId: "9",
    accountLogin: "acme",
    accountType: "Organization",
    status: "active",
    statusMessage: null,
  },
};

beforeEach(() => {
  mutations.clear();
  live = {
    "github:getSetupStatus": connected,
    "github:listRepoLinks": [
      {
        id: "rl1",
        teamId: "t1",
        repoExternalId: "100",
        repoFullName: "acme/web",
        defaultBranch: "main",
      },
    ],
    "github:listAvailableRepos": [
      { repoExternalId: "100", repoFullName: "acme/web", defaultBranch: "main", isPrivate: false },
      { repoExternalId: "200", repoFullName: "acme/api", defaultBranch: "main", isPrivate: true },
    ],
    "github:listRules": [
      {
        id: "r1",
        teamId: "t1",
        trigger: "any_open",
        repoLinkId: null,
        targetBranchGlob: null,
        action: { kind: "set_status", statusId: "s-doing" },
        position: 20,
        enabled: true,
      },
      {
        id: "r2",
        teamId: "t1",
        trigger: "all_closing_merged",
        repoLinkId: "rl1",
        targetBranchGlob: "release/*",
        action: { kind: "no_action" },
        position: 40,
        enabled: false,
      },
    ],
    "statuses:listStatuses": [
      { id: "s-todo", teamId: "t1", name: "Todo", category: "unstarted", position: 1 },
      { id: "s-doing", teamId: "t1", name: "In Progress", category: "started", position: 2 },
      { id: "s-old", teamId: "t1", name: "Old", category: "started", position: 3, archivedAt: 5 },
    ],
  };
});
afterEach(() => vi.clearAllMocks());

describe("team GitHub settings (AC15)", () => {
  it("renders nothing without read access and a hint while GitHub is not connected", () => {
    const { container, rerender } = render(<TeamGitHubSection {...base} canRead={false} />);
    expect(container).toBeEmptyDOMElement();
    live["github:getSetupStatus"] = { configured: true, installation: null };
    rerender(<TeamGitHubSection {...base} />);
    expect(screen.getByText(/GitHub is not connected/)).toBeInTheDocument();
    expect(screen.queryByText("GitHub repositories")).toBeNull();
  });

  it("lists linked repos and offers only the repos not yet linked", () => {
    render(<TeamGitHubSection {...base} />);
    expect(screen.getByText("acme/web", { selector: "div" })).toBeInTheDocument();
    const select = screen.getByLabelText("Repository to link");
    expect(within(select).queryByRole("option", { name: "acme/web" })).toBeNull();
    expect(within(select).getByRole("option", { name: "acme/api (private)" })).toBeInTheDocument();
  });

  it("links a repository, unlinks one and refreshes the list", async () => {
    const user = userEvent.setup();
    render(<TeamGitHubSection {...base} />);
    await user.selectOptions(screen.getByLabelText("Repository to link"), "200");
    await user.click(screen.getByRole("button", { name: "Link repository" }));
    await waitFor(() =>
      expect(calls("github:linkRepo")[0]).toEqual([
        { workspaceId: "w1", teamId: "t1", repoExternalId: "200" },
      ]),
    );
    await user.click(screen.getByRole("button", { name: "Unlink acme/web" }));
    await waitFor(() =>
      expect(calls("github:unlinkRepo")[0]).toEqual([{ workspaceId: "w1", repoLinkId: "rl1" }]),
    );
    await user.click(screen.getByRole("button", { name: "Refresh repos" }));
    await waitFor(() =>
      expect(calls("github:refreshInstallationRepos")[0]).toEqual([{ workspaceId: "w1" }]),
    );
  });

  it("shows a reader the repos and rules with no controls", () => {
    render(<TeamGitHubSection {...base} canManage={false} />);
    expect(screen.getByText("Set status: In Progress")).toBeInTheDocument();
    expect(screen.getByText("Disabled")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByLabelText("Repository to link")).toBeNull();
  });

  it("names each rule's trigger, repo filter, branch glob and action", () => {
    render(<TeamGitHubSection {...base} />);
    // The trigger labels also fill the add-rule select, so read the rule rows by their own text.
    expect(screen.getAllByText("A pull request is open")).toHaveLength(2);
    expect(screen.getAllByText("Every closing pull request is merged")).toHaveLength(2);
    expect(screen.getByText("acme/web · base branch release/*")).toBeInTheDocument();
    expect(screen.getByText("No action", { selector: "span" })).toBeInTheDocument();
  });

  it("toggles and archives a rule", async () => {
    const user = userEvent.setup();
    render(<TeamGitHubSection {...base} />);
    await user.click(screen.getByLabelText("Enable Every closing pull request is merged"));
    await waitFor(() =>
      expect(calls("github:updateRule")[0]).toEqual([
        { workspaceId: "w1", ruleId: "r2", patch: { enabled: true } },
      ]),
    );
    await user.click(screen.getByRole("button", { name: "Archive rule A pull request is open" }));
    await waitFor(() =>
      expect(calls("github:archiveRule")[0]).toEqual([{ workspaceId: "w1", ruleId: "r1" }]),
    );
  });

  it("edits a rule in place, validates its glob, and lets you clear filters or cancel", async () => {
    const user = userEvent.setup();
    render(<TeamGitHubSection {...base} />);

    await user.click(
      screen.getByRole("button", { name: "Edit rule Every closing pull request is merged" }),
    );
    const globInput = screen.getByLabelText("Edit base branch (optional)");
    expect(globInput).toHaveValue("release/*");
    await user.clear(globInput);
    await user.type(globInput, "bad glob");
    expect(screen.getByText(/cannot hold whitespace/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save rule" })).toBeDisabled();

    await user.clear(globInput);
    await user.selectOptions(screen.getByLabelText("Edit when"), "any_in_review");
    await user.selectOptions(screen.getByLabelText("Edit repository"), "");
    await user.selectOptions(screen.getByLabelText("Edit then"), "set_status");
    await user.selectOptions(screen.getByLabelText("Edit status"), "s-doing");
    await user.click(screen.getByRole("button", { name: "Save rule" }));

    await waitFor(() =>
      expect(calls("github:updateRule")[0]).toEqual([
        {
          workspaceId: "w1",
          ruleId: "r2",
          patch: {
            trigger: "any_in_review",
            repoLinkId: null,
            targetBranchGlob: null,
            action: { kind: "set_status", statusId: "s-doing" },
          },
        },
      ]),
    );

    await user.click(screen.getByRole("button", { name: "Edit rule A pull request is open" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(calls("github:updateRule")).toHaveLength(1);
  });

  it("adds a rule with a repo filter, a valid glob and an active status", async () => {
    const user = userEvent.setup();
    render(<TeamGitHubSection {...base} />);
    const add = screen.getByRole("button", { name: "Add rule" });
    expect(add).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("When"), "any_in_review");
    await user.selectOptions(screen.getByLabelText("Repository"), "rl1");
    await user.type(screen.getByLabelText(/Base branch/), "main");
    const status = screen.getByLabelText("Status");
    expect(within(status).queryByRole("option", { name: "Old" })).toBeNull();
    await user.selectOptions(status, "s-doing");
    await user.click(add);
    await waitFor(() =>
      expect(calls("github:createRule")[0]).toEqual([
        {
          workspaceId: "w1",
          teamId: "t1",
          trigger: "any_in_review",
          action: { kind: "set_status", statusId: "s-doing" },
          enabled: true,
          repoLinkId: "rl1",
          targetBranchGlob: "main",
        },
      ]),
    );
  });

  it("refuses an invalid branch glob before calling the server, and adds a no-action rule", async () => {
    const user = userEvent.setup();
    render(<TeamGitHubSection {...base} />);
    await user.selectOptions(screen.getByLabelText("Then"), "no_action");
    await user.type(screen.getByLabelText(/Base branch/), "has space");
    expect(screen.getByText(/cannot hold whitespace/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add rule" })).toBeDisabled();
    await user.clear(screen.getByLabelText(/Base branch/));
    await user.click(screen.getByRole("button", { name: "Add rule" }));
    await waitFor(() =>
      expect(calls("github:createRule")[0]![0]).toMatchObject({
        action: { kind: "no_action" },
        trigger: "any_open",
      }),
    );
    expect(calls("github:createRule")[0]![0]).not.toHaveProperty("targetBranchGlob");
  });

  it("offers the defaults only when the team has no rules", async () => {
    live["github:listRules"] = [];
    const user = userEvent.setup();
    render(<TeamGitHubSection {...base} />);
    await user.click(screen.getByRole("button", { name: "Add default rules" }));
    await waitFor(() =>
      expect(calls("github:seedDefaultRules")[0]).toEqual([{ workspaceId: "w1", teamId: "t1" }]),
    );
  });

  it("toasts a server refusal", async () => {
    mutations.set(
      "github:linkRepo",
      vi.fn(async () => {
        throw new Error("nope");
      }),
    );
    const user = userEvent.setup();
    render(<TeamGitHubSection {...base} />);
    await user.selectOptions(screen.getByLabelText("Repository to link"), "200");
    await user.click(screen.getByRole("button", { name: "Link repository" }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });
});
