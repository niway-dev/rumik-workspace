import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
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
import { STEP_COPY, importAgentPrompt, importLinearCommands } from "@rumik/web-ui";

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

const INVITE_TOKEN = "A".repeat(43);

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
      .mockResolvedValue({ invitationId: "i1", token: INVITE_TOKEN });
    mutations["memberPrefs:updateMemberPrefs"] = vi.fn().mockResolvedValue(null);
    navigate.mockReset();
    toastError.mockReset();
  });

  it("has no axe violations", async () => {
    render(<OnboardingFlow sessionName="Ada" />);
    await expectNoAxeViolations(document.body);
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
    expect(screen.getByText(/Rumik may also email it/)).toBeInTheDocument();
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

  it("uses key-only login for Rumik Cloud imports", () => {
    const prompt = importAgentPrompt({
      siteUrl: "https://adamant-lion-638.convex.site/",
      teamKey: "CORE",
      workspaceSlug: "demo",
    });
    expect(prompt).toContain("rumik auth login --key <key>");
    expect(prompt).not.toContain("--url");
  });

  it("generates the AI import prompt with workspace values and no secrets", () => {
    const prompt = importAgentPrompt({
      siteUrl: "https://x.convex.site",
      teamKey: "CORE",
      workspaceSlug: "cristian-tech",
    });
    expect(prompt).toContain("https://x.convex.site");
    expect(prompt).toContain("Target team: CORE");
    expect(prompt).toContain("/w/cristian-tech/settings/agents");
    expect(prompt).toContain("bun add -g rumik-cli");
    expect(prompt).toContain("npx rumik-cli");
    expect(prompt).toContain("rumik skill install");
    expect(prompt).toContain("rumik guide");
    expect(prompt).toContain("rumik doctor");
    expect(prompt).toContain("rumik whoami --json");
    expect(prompt).toContain("workspace slug is `cristian-tech`");
    expect(prompt).toContain("`publish` scope");
    expect(prompt).toContain("rumik auth login --url https://x.convex.site --key <key>");
    expect(prompt).toContain("RUMIK_URL=https://x.convex.site RUMIK_API_KEY=<key>");
    expect(prompt).toContain("RUMIK_API_KEY");
    expect(prompt).toContain("rumik context --json");
    expect(prompt).toContain("--from-team <SOURCE_TEAM> --team CORE --dry-run");
    expect(prompt).toContain("--team CORE");
    expect(prompt).toContain("rumik import linear");
    expect(prompt).toContain("rumik issues create --team CORE");
    expect(prompt).toContain("--body-file");
    expect(prompt).toContain("--comments-file");
    expect(prompt).toContain("rumik docs create --team CORE");
    expect(prompt).toContain("rumik docs checkout <dir> --team CORE");
    expect(prompt).toContain("rumik docs push <dir> --team CORE --dry-run");
    expect(prompt).toContain("rumik docs push <dir> --team CORE");
    expect(prompt).toMatch(/never print, echo, log, or commit any API key/i);
    expect(prompt).toContain("publish scope");
    expect(prompt).not.toMatch(/rmk_[A-Za-z0-9]{8,}/);
    expect(prompt).not.toMatch(/lin_api_[A-Za-z0-9]{8,}/);
  });

  it("orders the Linear import commands with the dry run first", () => {
    const commands = importLinearCommands("CORE");
    expect(commands).toContain(
      "LINEAR_API_KEY=lin_api_... rumik import linear --from-team ENG --team CORE --dry-run",
    );
    expect(commands).toContain(
      "LINEAR_API_KEY=lin_api_... rumik import linear --from-team ENG --team CORE",
    );
    expect(commands.indexOf("--dry-run")).toBeLessThan(
      commands.lastIndexOf("rumik import linear --from-team ENG --team CORE"),
    );
  });

  it("offers the copyable AI prompt, full terminal setup and Settings link on Step 5", async () => {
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
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(<OnboardingFlow sessionName="Cristian" workspaceSlug="cristian-tech" step="work" />);

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(STEP_TITLE.work);
    expect(screen.getByRole("radio", { name: /Import with your AI agent/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // The long prompt stays out of the form: only a peek shows until the dialog is opened.
    expect(screen.queryByLabelText("Full prompt text")).toBeNull();
    await user.click(screen.getByRole("button", { name: "View prompt" }));
    const prompt = await screen.findByLabelText("Full prompt text");
    expect(prompt).toHaveTextContent("https://x.convex.site");
    expect(prompt).toHaveTextContent("Target team: CORE");
    expect(prompt).toHaveTextContent("/w/cristian-tech/settings/agents");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByLabelText("Full prompt text")).toBeNull());
    const preview = screen.getByRole("region", { name: /Live preview/ });
    expect(
      within(preview).getByText(
        "No secrets in the prompt: your agent asks for a publish-scoped key.",
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Copy prompt" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        importAgentPrompt({
          siteUrl: "https://x.convex.site",
          teamKey: "CORE",
          workspaceSlug: "cristian-tech",
        }),
      ),
    );
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    // The buttons are not submit buttons: copying must not advance the step, and the label resets.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(STEP_TITLE.work);
    expect(
      await screen.findByRole("button", { name: "Copy prompt" }, { timeout: 3000 }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /Import from Linear in the terminal/ }));
    expect(screen.queryByLabelText("Full prompt text")).toBeNull();
    const commands = screen.getByLabelText("Linear import commands");
    const text = commands.textContent ?? "";
    const lines = text.split("\n");
    const lineOf = (part: string) => lines.findIndex((line) => line.includes(part));
    const ordered = [
      "bun add -g rumik-cli",
      "rumik auth login --url https://x.convex.site --key rmk_...",
      "rumik skill install",
      "rumik doctor",
      "--from-team ENG --team CORE --dry-run",
    ];
    for (const command of ordered) expect(text).toContain(command);
    const positions = ordered.map(lineOf);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    const liveImportLine = lines.findIndex(
      (line) =>
        line.includes("rumik import linear --from-team ENG --team CORE") &&
        !line.includes("--dry-run"),
    );
    expect(liveImportLine).toBeGreaterThan(lineOf("--from-team ENG --team CORE --dry-run"));
    expect(text).not.toMatch(/rmk_[A-Za-z0-9]{8,}/);

    const link = screen.getByRole("link", { name: /Settings → Agents/ });
    expect(link).toHaveAttribute("href", "/w/cristian-tech/settings/agents");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
    expect(screen.getByText(/mint a key with the/i)).toHaveTextContent(
      /publish.*required for the live import and comments.*without it, issues stage as private drafts and comments are skipped/i,
    );
    expect(within(preview).getByText("Import from Linear")).toBeInTheDocument();

    writeText.mockClear();
    await user.click(screen.getByRole("button", { name: "Copy commands" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining("rumik import linear --from-team ENG --team CORE"),
      ),
    );

    await user.click(screen.getByRole("radio", { name: /Start empty/ }));
    expect(screen.queryByLabelText("Linear import commands")).toBeNull();
    expect(screen.queryByLabelText("Full prompt text")).toBeNull();
    expect(within(preview).getByText("Empty")).toBeInTheDocument();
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

  it("explains Step 6 truthfully and walks the My drafts preview", async () => {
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
    render(<OnboardingFlow sessionName="Cristian" workspaceSlug="cristian-tech" step="drafts" />);

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "Draft privately when you want to",
    );
    const lead = screen.getByText(/Normal issue edits save live/);
    expect(lead).toHaveTextContent(/My drafts/);
    expect(lead).toHaveTextContent(/agent changes without publish/i);
    expect(lead).toHaveTextContent(/Docs can start private/);
    expect(lead).not.toHaveTextContent(/Every edit you make/);
    expect(screen.getByText("Turn on My drafts — or let an agent propose")).toBeInTheDocument();

    const preview = screen.getByRole("region", { name: /Live preview: Board with My drafts on/ });
    const toggle = within(preview).getByLabelText("My drafts");
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(within(preview).getByText(/Off · edits go live/)).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(within(preview).getByText("Private draft · 1 change")).toBeInTheDocument();
    expect(within(preview).getByText("Draft")).toBeInTheDocument();
    expect(within(preview).getByText(/On · changes stay private/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Review the change" }));
    expect(within(preview).getByText("Review changes")).toBeInTheDocument();
    expect(within(preview).getByText(/Nothing is live until you publish/)).toBeInTheDocument();

    const publish = within(preview)
      .getByText("Publish 1 change")
      .closest("button") as HTMLButtonElement;
    await user.click(publish);
    expect(await within(preview).findByText(/Published to Core/)).toBeInTheDocument();
    expect(within(preview).getByText("updated")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-checked", "false");

    await user.click(screen.getByRole("button", { name: "Try it again" }));
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(within(preview).getByText("unchanged")).toBeInTheDocument();
  });

  describe("GitHub Step 9", () => {
    const workspace = {
      workspaceId: "ws1",
      name: "Cristian Tech",
      slug: "cristian-tech",
      issuePrefix: "CT",
      timezone: "America/Lima",
      branchNameTemplate: "",
      me: { memberId: "m1", role: "owner", accessVersion: 1, displayName: "Cristian" },
    };

    async function renderGithubStep(setup: Record<string, unknown>) {
      queries["workspaces:listMyWorkspaces"] = [
        { workspaceId: "ws1", name: "Cristian Tech", slug: "cristian-tech", role: "owner" },
      ];
      queries["workspaces:getWorkspace"] = workspace;
      queries["teams:listTeams"] = TEAMS;
      queries["github:getSetupStatus"] = setup;
      render(<OnboardingFlow sessionName="Cristian" workspaceSlug="cristian-tech" step="github" />);
      expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
        STEP_COPY.github.title,
      );
    }

    it("keeps the primary Connect CTA when the App is configured", async () => {
      await renderGithubStep({ configured: true, manifestSetupAllowed: false });

      const connect = screen.getByRole("link", { name: /Connect the GitHub App/ });
      expect(connect).toHaveAttribute(
        "href",
        `${window.location.origin}/w/cristian-tech/settings/integrations`,
      );
      expect(screen.queryByText(/not set up on this deployment/)).toBeNull();
      expect(screen.getByLabelText("Branch name template")).toBeInTheDocument();
    });

    it("keeps the primary Connect CTA when this member may run the Manifest Flow", async () => {
      await renderGithubStep({ configured: false, manifestSetupAllowed: true });

      expect(screen.getByRole("link", { name: /Connect the GitHub App/ })).toHaveAttribute(
        "href",
        `${window.location.origin}/w/cristian-tech/settings/integrations`,
      );
      expect(screen.queryByText(/not set up on this deployment/)).toBeNull();
    });

    it("demotes the link and says so when the deployment has no GitHub App", async () => {
      await renderGithubStep({ configured: false, manifestSetupAllowed: false });

      expect(screen.queryByRole("link", { name: /Connect the GitHub App/ })).toBeNull();
      expect(
        screen.getByText(/GitHub App is not set up on this deployment yet/),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: /View setup instructions in Settings → Integrations/ }),
      ).toHaveAttribute("href", `${window.location.origin}/w/cristian-tech/settings/integrations`);
      expect(screen.getByLabelText("Branch name template")).toBeInTheDocument();
    });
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
