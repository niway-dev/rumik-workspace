import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mutations, queries, navigate, toastError } = vi.hoisted(() => ({
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  queries: {} as Record<string, unknown>,
  navigate: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useMutation: (ref: never) => mutations[getFunctionName(ref)],
  useQuery: (ref: never, args: unknown) =>
    args === "skip" ? undefined : queries[getFunctionName(ref)],
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("@/env/client", () => ({
  env: { VITE_CONVEX_URL: "https://x.convex.cloud", VITE_CONVEX_SITE_URL: "https://x.convex.site" },
}));

import { appError } from "@rumik/convex-api/convex/lib/errors";

import { STEP_COPY } from "../flow-model";
import { OnboardingFlow } from "../onboarding-flow";

const STEP_TITLE = {
  workspace: STEP_COPY.workspace.title,
  invite: STEP_COPY.invite.title,
  work: STEP_COPY.work.title,
  drafts: STEP_COPY.drafts.title,
};

const TEAMS = [
  { teamId: "t1", name: "Core", key: "CORE", defaultStatusId: "s", isMember: true, myRole: "lead" },
];

function cta(name: RegExp) {
  return screen.getByRole("button", { name });
}

async function reachTeams(user: ReturnType<typeof userEvent.setup>) {
  await user.click(cta(/^Get started/));
  await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
  await user.click(cta(/^Continue/));
}

describe("OnboardingFlow", () => {
  beforeEach(() => {
    for (const key of Object.keys(queries)) delete queries[key];
    mutations["workspaces:createWorkspace"] = vi
      .fn()
      .mockResolvedValue({ workspaceId: "ws1", slug: "cristian-tech" });
    mutations["teams:createTeam"] = vi.fn().mockResolvedValue({ teamId: "t2" });
    mutations["invitations:createInvitation"] = vi
      .fn()
      .mockResolvedValue({ invitationId: "i1", token: "tok" });
    mutations["memberPrefs:updateMemberPrefs"] = vi.fn().mockResolvedValue(null);
    navigate.mockReset();
    toastError.mockReset();
  });

  it("derives the URL, the prefix and the first team from the names", async () => {
    const user = userEvent.setup();
    render(<OnboardingFlow sessionName="Cristian Sotomayor" />);

    expect(screen.getByLabelText("Your name")).toHaveValue("Cristian Sotomayor");
    await user.click(cta(/^Get started/));
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    expect(screen.getByLabelText("URL")).toHaveValue("cristian-tech");
    expect(screen.getByLabelText("Issue prefix")).toHaveValue("CT");
    await user.click(cta(/^Continue/));

    expect(screen.getByLabelText("First team name")).toHaveValue("Core");
    expect(screen.getByLabelText("Team key")).toHaveValue("CORE");
  });

  it("advances with Enter and blocks an empty workspace name", async () => {
    const user = userEvent.setup();
    render(<OnboardingFlow sessionName="Cristian" />);

    await user.type(screen.getByLabelText("Your name"), "{Enter}");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(STEP_TITLE.workspace);
    expect(cta(/^Continue/)).toBeDisabled();
  });

  it("creates the workspace with every team and seeds Getting started", async () => {
    const user = userEvent.setup();
    render(<OnboardingFlow sessionName="Cristian" />);
    await reachTeams(user);
    await user.click(screen.getByRole("button", { name: /^Design/ }));
    await user.click(cta(/^Create workspace/));

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: "/onboarding",
        search: { workspace: "cristian-tech", step: "invite" },
        replace: true,
      }),
    );
    expect(mutations["workspaces:createWorkspace"]).toHaveBeenCalledWith({
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      displayName: "Cristian",
      firstTeam: { name: "Core", key: "CORE" },
    });
    expect(mutations["teams:createTeam"]).toHaveBeenCalledWith({
      workspaceId: "ws1",
      name: "Design",
      key: "DSN",
    });
    expect(mutations["memberPrefs:updateMemberPrefs"]).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws1",
        gettingStarted: { done: ["workspace", "teams"] },
      }),
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(STEP_TITLE.invite);
  });

  it("jumps back to the Workspace step when the server rejects the URL", async () => {
    mutations["workspaces:createWorkspace"]!.mockRejectedValue(
      appError("CONFLICT", "That URL is taken", { field: "slug" }),
    );
    const user = userEvent.setup();
    render(<OnboardingFlow sessionName="Cristian" />);
    await reachTeams(user);
    await user.click(cta(/^Create workspace/));

    expect(await screen.findByRole("alert")).toHaveTextContent("This URL is already in use.");
    expect(screen.getByLabelText("URL")).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("creates invitation links on the created workspace and records the skips", async () => {
    queries["workspaces:listMyWorkspaces"] = [
      { workspaceId: "ws1", name: "Cristian Tech", slug: "cristian-tech", role: "owner" },
    ];
    queries["workspaces:getWorkspace"] = {
      workspaceId: "ws1",
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: "America/Lima",
      branchNameTemplate: "",
      me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
    };
    queries["teams:listTeams"] = TEAMS;
    const user = userEvent.setup();
    render(<OnboardingFlow sessionName="Cristian" workspaceSlug="cristian-tech" step="invite" />);

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(STEP_TITLE.invite);
    await user.type(screen.getByLabelText("Email 1"), "ana@example.com");
    // Creating the link stays on the step, so it can be copied before moving on.
    await user.click(cta(/^Create link/));

    await waitFor(() =>
      expect(mutations["invitations:createInvitation"]).toHaveBeenCalledWith({
        workspaceId: "ws1",
        email: "ana@example.com",
        role: "member",
        teamIds: ["t1"],
      }),
    );
    expect(mutations["memberPrefs:updateMemberPrefs"]).toHaveBeenCalledWith(
      expect.objectContaining({ gettingStarted: { done: ["invite"] } }),
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(STEP_TITLE.invite);
    await user.click(await screen.findByRole("button", { name: /^Continue/ }));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(STEP_TITLE.work);

    await user.click(cta(/^Skip for now/));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(STEP_TITLE.drafts);
    await user.click(cta(/^Skip for now/));
    await user.click(cta(/^Skip for now/));
    expect(mutations["memberPrefs:updateMemberPrefs"]).toHaveBeenCalledWith(
      expect.objectContaining({ gettingStarted: { skipped: ["agent"] } }),
    );
  });

  it("keeps the server's teams when listTeams answers before getWorkspace", async () => {
    queries["workspaces:listMyWorkspaces"] = [
      { workspaceId: "ws1", name: "Cristian Tech", slug: "cristian-tech", role: "owner" },
    ];
    queries["teams:listTeams"] = [
      {
        teamId: "t9",
        name: "Platform",
        key: "PLAT",
        defaultStatusId: "s",
        isMember: true,
        myRole: "lead",
      },
    ];
    const user = userEvent.setup();
    const props = {
      sessionName: "Cristian",
      workspaceSlug: "cristian-tech",
      step: "invite",
    } as const;
    const { rerender } = render(<OnboardingFlow {...props} />);
    // The teams are in; the workspace is not yet.
    queries["workspaces:getWorkspace"] = {
      workspaceId: "ws1",
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: "America/Lima",
      branchNameTemplate: "",
      me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
    };
    rerender(<OnboardingFlow {...props} />);

    await user.type(await screen.findByLabelText("Email 1"), "ana@example.com");
    await user.click(cta(/^Create link/));
    await waitFor(() =>
      expect(mutations["invitations:createInvitation"]).toHaveBeenCalledWith(
        expect.objectContaining({ teamIds: ["t9"] }),
      ),
    );
  });

  it("refuses two invitation rows for the same email", async () => {
    queries["workspaces:listMyWorkspaces"] = [
      { workspaceId: "ws1", name: "Cristian Tech", slug: "cristian-tech", role: "owner" },
    ];
    queries["workspaces:getWorkspace"] = {
      workspaceId: "ws1",
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: "America/Lima",
      branchNameTemplate: "",
      me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
    };
    queries["teams:listTeams"] = TEAMS;
    const user = userEvent.setup();
    render(<OnboardingFlow sessionName="Cristian" workspaceSlug="cristian-tech" step="invite" />);

    await user.type(await screen.findByLabelText("Email 1"), "a@x.com");
    await user.click(screen.getByRole("button", { name: /Add another/ }));
    await user.type(screen.getByLabelText("Email 2"), "A@x.com");

    expect(screen.getByText("Already listed above")).toBeTruthy();
    await user.click(cta(/invitation links?$/));
    expect(mutations["invitations:createInvitation"]).not.toHaveBeenCalled();
  });

  it("does not claim every step is done after a reload mid-flow", async () => {
    queries["workspaces:listMyWorkspaces"] = [
      { workspaceId: "ws1", name: "Cristian Tech", slug: "cristian-tech", role: "owner" },
    ];
    queries["workspaces:getWorkspace"] = {
      workspaceId: "ws1",
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: "America/Lima",
      branchNameTemplate: "",
      me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
    };
    queries["teams:listTeams"] = TEAMS;
    const user = userEvent.setup();
    render(<OnboardingFlow sessionName="Cristian" workspaceSlug="cristian-tech" step="keys" />);

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Learn four keys");
    expect((await screen.findAllByText("Create a new issue")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Open the New menu")).toBeNull();
    await user.click(cta(/^Finish setup/));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your workspace is ready");
    expect(screen.queryByText(/Every step is done/)).toBeNull();
  });

  it("says so when signing out fails", async () => {
    const user = userEvent.setup();
    const onSignOut = vi.fn().mockRejectedValue(new Error("offline"));
    render(<OnboardingFlow sessionName="Cristian" email="c@example.com" onSignOut={onSignOut} />);

    expect(screen.getByText("c@example.com")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Could not sign out. Check your connection and try again.",
      ),
    );
  });
});
