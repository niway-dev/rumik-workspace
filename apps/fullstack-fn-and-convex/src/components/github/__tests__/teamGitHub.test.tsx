import { render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let live: Record<string, unknown> = {};
const mutations = vi.hoisted(() => new Map<string, ReturnType<typeof import("vitest").vi.fn>>());
const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data:
      options.queryKey[2] === "skip"
        ? undefined
        : live[getFunctionName(options.queryKey[1] as never)],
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

import { TeamGitHub } from "../team-github";

const base = {
  slug: "acme",
  workspaceId: "w1",
  team: { teamId: "t1", name: "Core", key: "CORE", timezone: null },
  canManage: true,
  canRead: true,
  isMember: true,
};
const calls = (name: string) => mutations.get(name)?.mock.calls ?? [];
const click = async (user: UserEvent, name: string) =>
  user.click(await screen.findByRole("button", { name }));
/** Opens the choice menu named `label` and picks `option`. */
const choose = async (user: UserEvent, label: RegExp, option: string) => {
  await user.click(screen.getByRole("button", { name: label }));
  await user.click(await screen.findByRole("menuitemradio", { name: option }));
};
const ruleMenu = async (user: UserEvent, trigger: string, entry: string) => {
  await click(user, `Actions for rule ${trigger}`);
  await user.click(await screen.findByRole("menuitem", { name: entry }));
};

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
        allowBackward: false,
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
        allowBackward: false,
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

describe("team GitHub page (AC15)", () => {
  it("asks a reader outside the team to join, and says when the App is not installed", () => {
    const { rerender } = render(<TeamGitHub {...base} canRead={false} canManage={false} />);
    expect(screen.getByText("Join Core to see its repositories.")).toBeInTheDocument();
    live["github:getSetupStatus"] = { configured: true, installation: null };
    rerender(<TeamGitHub {...base} />);
    expect(screen.getByText(/GitHub is not connected/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Rules" })).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("links a repository, unlinks one and refreshes the list", async () => {
    const user = userEvent.setup();
    render(<TeamGitHub {...base} />);
    await click(user, "Link repository");
    await click(user, "Refresh repos");
    await waitFor(() =>
      expect(calls("github:refreshInstallationRepos")[0]).toEqual([{ workspaceId: "w1" }]),
    );
    await choose(user, /^Repository:/, "acme/api (private)");
    await click(user, "Link");
    await waitFor(() =>
      expect(calls("github:linkRepo")[0]).toEqual([
        { workspaceId: "w1", teamId: "t1", repoExternalId: "200" },
      ]),
    );
    await click(user, "Unlink acme/web");
    await waitFor(() =>
      expect(calls("github:unlinkRepo")[0]).toEqual([{ workspaceId: "w1", repoLinkId: "rl1" }]),
    );
  });

  it("offers only the repositories that are not linked yet", async () => {
    const user = userEvent.setup();
    render(<TeamGitHub {...base} />);
    await click(user, "Link repository");
    await user.click(screen.getByRole("button", { name: /^Repository:/ }));
    expect(await screen.findByRole("menuitemradio", { name: "acme/api (private)" })).toBeTruthy();
    expect(screen.queryByRole("menuitemradio", { name: "acme/web" })).toBeNull();
  });

  it("names each rule's trigger, filters and action", () => {
    render(<TeamGitHub {...base} />);
    expect(screen.getByText("A pull request is open")).toBeInTheDocument();
    expect(screen.getByText("Set status to In Progress")).toBeInTheDocument();
    expect(screen.getByText("Every closing pull request is merged")).toBeInTheDocument();
    expect(screen.getByText("No action · acme/web · base branch release/*")).toBeInTheDocument();
  });

  it("refuses an invalid branch glob, and cancels without saving", async () => {
    const user = userEvent.setup();
    render(<TeamGitHub {...base} />);
    await ruleMenu(user, "Every closing pull request is merged", "Edit");
    const glob = screen.getByLabelText("Base branch (optional)");
    expect(glob).toHaveValue("release/*");
    await user.clear(glob);
    await user.type(glob, "bad glob");
    expect(screen.getByText(/cannot hold whitespace/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save rule" })).toBeDisabled();
    await click(user, "Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls("github:updateRule")).toHaveLength(0);
  });

  it("toggles and archives a rule", async () => {
    const user = userEvent.setup();
    render(<TeamGitHub {...base} />);
    await user.click(
      screen.getByRole("switch", { name: "Enable Every closing pull request is merged" }),
    );
    await waitFor(() =>
      expect(calls("github:updateRule")[0]).toEqual([
        { workspaceId: "w1", ruleId: "r2", patch: { enabled: true } },
      ]),
    );
    await ruleMenu(user, "A pull request is open", "Archive");
    await waitFor(() =>
      expect(calls("github:archiveRule")[0]).toEqual([{ workspaceId: "w1", ruleId: "r1" }]),
    );
  });

  it("sends an edit with cleared filters as null, and keeps `enabled` out of it", async () => {
    const user = userEvent.setup();
    render(<TeamGitHub {...base} />);
    await ruleMenu(user, "Every closing pull request is merged", "Edit");
    await user.clear(screen.getByLabelText("Base branch (optional)"));
    await choose(user, /^When:/, "A pull request is in review");
    await choose(user, /^Repository:/, "Any repository");
    await choose(user, /^Then:/, "Set status");
    await choose(user, /^Status:/, "In Progress");
    await click(user, "Save rule");
    await waitFor(() =>
      expect(calls("github:updateRule")[0]).toEqual([
        {
          workspaceId: "w1",
          ruleId: "r2",
          patch: {
            trigger: "any_in_review",
            repoLinkId: null,
            targetBranchGlob: null,
            allowBackward: false,
            action: { kind: "set_status", statusId: "s-doing" },
          },
        },
      ]),
    );
  });

  it("adds a rule with its filters, and leaves unused filters out", async () => {
    const user = userEvent.setup();
    render(<TeamGitHub {...base} />);
    await click(user, "New rule");
    await choose(user, /^When:/, "A pull request is in review");
    await choose(user, /^Repository:/, "acme/web");
    await user.type(screen.getByLabelText("Base branch (optional)"), "main");
    await choose(user, /^Status:/, "In Progress");
    await click(user, "Add rule");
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

    await click(user, "New rule");
    await choose(user, /^Then:/, "No action");
    await click(user, "Add rule");
    await waitFor(() => expect(calls("github:createRule")).toHaveLength(2));
    expect(calls("github:createRule")[1]![0]).toMatchObject({
      action: { kind: "no_action" },
      trigger: "any_open",
    });
    expect(calls("github:createRule")[1]![0]).not.toHaveProperty("targetBranchGlob");
    expect(calls("github:createRule")[1]![0]).not.toHaveProperty("repoLinkId");
    expect(calls("github:createRule")[1]![0]).not.toHaveProperty("allowBackward");
  });

  it("sends allowBackward on create only when the switch is on, and forwards it on edit", async () => {
    const user = userEvent.setup();
    render(<TeamGitHub {...base} />);
    await click(user, "New rule");
    await user.click(screen.getByRole("switch", { name: "Can move the issue back" }));
    await choose(user, /^When:/, "A pull request has changes requested");
    await choose(user, /^Status:/, "In Progress");
    await click(user, "Add rule");
    await waitFor(() =>
      expect(calls("github:createRule")[0]).toEqual([
        {
          workspaceId: "w1",
          teamId: "t1",
          trigger: "any_changes_requested",
          action: { kind: "set_status", statusId: "s-doing" },
          allowBackward: true,
          enabled: true,
        },
      ]),
    );

    await ruleMenu(user, "Every closing pull request is merged", "Edit");
    await user.click(screen.getByRole("switch", { name: "Can move the issue back" }));
    await click(user, "Save rule");
    await waitFor(() =>
      expect(calls("github:updateRule")[0]![0]).toMatchObject({
        ruleId: "r2",
        patch: { allowBackward: true },
      }),
    );
  });

  it("adds the default rules, offered only when the team has none", async () => {
    const { unmount } = render(<TeamGitHub {...base} />);
    expect(screen.queryByRole("button", { name: "Add default rules" })).toBeNull();
    unmount();
    live["github:listRules"] = [];
    const user = userEvent.setup();
    render(<TeamGitHub {...base} />);
    await click(user, "Add default rules");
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
    render(<TeamGitHub {...base} />);
    await click(user, "Link repository");
    await choose(user, /^Repository:/, "acme/api (private)");
    await click(user, "Link");
    await waitFor(() => expect(toastError).toHaveBeenCalled());
  });
});
