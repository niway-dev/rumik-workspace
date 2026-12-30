import { fireEvent, render, screen, within } from "@testing-library/react";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { OnboardingFlowView } from "./onboarding-flow-view";
import { onboardingShortcuts, shortcutOf, STEP_IDS, type StepId } from "./flow-model";
import type { FlowDraft } from "./flow-state";
import { StepPreview } from "./step-previews";

const draft: FlowDraft = {
  displayName: "Cristian",
  role: "engineering",
  name: "Rumik Core",
  slug: "rumik-core",
  slugEdited: true,
  issuePrefix: "RMK",
  prefixEdited: true,
  timezone: "America/Lima",
  teams: [{ id: "team-1", name: "Engineering", key: "ENG", keyEdited: true }],
  invites: [{ id: "invite-1", email: "ana@example.com", role: "member", link: "https://x/i" }],
  source: "empty",
  draftStage: "live",
  scopes: ["read", "drafts:write", "lease"],
  snippet: "mcp",
  learned: [],
  lastShortcut: null,
};

function preview(step: StepId, app: "web" | "desktop" = "web") {
  return render(
    <StepPreview
      step={step}
      draft={draft}
      created={null}
      records={{}}
      host="app.rumik.dev"
      app={app}
      onDraftAction={() => undefined}
      replayKey={0}
      onReplay={() => undefined}
    />,
  );
}

const ACTIVE_AREA: Partial<Record<StepId, string>> = {
  workspace: "home",
  teams: "issues",
  invite: "settings",
  work: "issues",
  drafts: "issues",
  agents: "issues",
  docs: "docs",
  github: "issues",
  keys: "issues",
  done: "home",
};

describe("onboarding live previews", () => {
  it.each(STEP_IDS.filter((step) => step !== "welcome"))(
    "%s draws the Rail + Area Panel chrome without the old sidebar",
    (step) => {
      const { container } = preview(step);
      expect(container.querySelector("[data-preview-window]")).not.toBeNull();
      expect(screen.queryByText("Inbox")).toBeNull();
      expect(screen.queryByText("My issues")).toBeNull();
      for (const area of ["home", "issues", "docs", "notes", "calendar", "settings"]) {
        expect(container.querySelector(`[data-preview-area="${area}"]`)).not.toBeNull();
      }
      expect(container.querySelector('[data-preview-area="new"]')).not.toBeNull();
      expect(container.querySelector('[data-preview-area="search"]')).not.toBeNull();
      expect(container.querySelector(`[data-active-area="${ACTIVE_AREA[step]}"]`)).not.toBeNull();
      const active = container.querySelector(
        `[data-preview-rail] [data-preview-area="${ACTIVE_AREA[step]}"][data-active="true"]`,
      );
      expect(active).not.toBeNull();
      expect(container.querySelector("[data-preview-panel]")).not.toBeNull();
    },
  );

  it("shows the Issues Area Panel with the workspace and team rows", () => {
    const { container } = preview("work");
    const panel = container.querySelector('[data-preview-panel="issues"]')!;
    expect(panel).toHaveTextContent("Workspace");
    expect(panel).toHaveTextContent("Agents");
    expect(panel).toHaveTextContent("Teams");
    expect(panel).toHaveTextContent("Engineering");
    expect(panel).toHaveTextContent("Issues");
    expect(panel).toHaveTextContent("Sprints");
    expect(panel).toHaveTextContent("Views");
  });

  it("shows the Docs explorer tree in the Docs panel", () => {
    const { container } = preview("docs");
    const panel = container.querySelector('[data-preview-panel="docs"]')!;
    expect(panel).toHaveTextContent("Specs");
    expect(panel).toHaveTextContent("Tiered sync");
    expect(panel).toHaveTextContent("Playbooks");
    expect(panel).toHaveTextContent("Engineering");
  });

  it("shows Settings → Members on the Invite step and Home on Done", () => {
    const invite = preview("invite");
    const settings = invite.container.querySelector('[data-preview-panel="settings"]')!;
    expect(settings).toHaveTextContent("Members");
    expect(invite.container.querySelector('[data-active-area="settings"]')).not.toBeNull();
    invite.unmount();

    const desktopInvite = preview("invite", "desktop");
    const desktopSettings = desktopInvite.container.querySelector(
      '[data-preview-panel="settings"]',
    )!;
    expect(desktopSettings).toHaveTextContent("Workspace");
    expect(within(desktopSettings as HTMLElement).queryByText("Members")).toBeNull();
    desktopInvite.unmount();

    const done = preview("done");
    const home = done.container.querySelector('[data-preview-panel="home"]')!;
    expect(within(home as HTMLElement).getByText("Today")).toBeInTheDocument();
    expect(within(home as HTMLElement).getByText("Assigned to me")).toBeInTheDocument();
    expect(done.container.querySelector("[data-preview-rail]")).not.toBeNull();
    expect(done.container.querySelector('[data-active-area="home"]')).not.toBeNull();
    expect(screen.getByRole("button", { name: "Settle again" })).toBeInTheDocument();
  });

  it("shows the workspace switcher name in the panel header", () => {
    const { container } = preview("workspace");
    const panel = container.querySelector('[data-preview-panel="home"]')!;
    expect(panel).toHaveTextContent("Rumik Core");
  });

  it("keeps the desktop rail with Notes and desktop keyboard keys", () => {
    const { container } = preview("keys", "desktop");
    expect(container.querySelector('[data-preview-area="notes"]')).not.toBeNull();
    expect(container.querySelector('[data-preview-area="inbox"]')).not.toBeNull();
    expect(container.querySelector('[data-active-area="issues"]')).not.toBeNull();
    const caps = [...container.querySelectorAll("kbd")].map((key) => key.textContent);
    expect(caps).toEqual(expect.arrayContaining(["C", "⌘", "K", "G", "H", "I"]));
    expect(caps).not.toContain("N");
  });
});

describe("onboarding shortcuts per app", () => {
  it("uses desktop keys (Create issue C, Command ⌘K, Go to Home G H, Go to Issues G I)", () => {
    const desktop = onboardingShortcuts("desktop");
    expect(desktop.map((shortcut) => shortcut.label)).toEqual([
      "Create a new issue",
      "Open the command menu",
      "Go to Home",
      "Go to Issues",
    ]);
    expect(desktop[0]!.keys).toEqual(["C"]);
    expect(shortcutOf({ key: "c", metaKey: false, ctrlKey: false }, null, "desktop")).toBe(
      "create",
    );
    expect(shortcutOf({ key: "h", metaKey: false, ctrlKey: false }, "g", "desktop")).toBe("home");
    expect(shortcutOf({ key: "i", metaKey: false, ctrlKey: false }, "g", "web")).toBe("issues");
  });

  it("keeps the four web keys from the registry", () => {
    const web = onboardingShortcuts("web");
    expect(web.map((shortcut) => shortcut.label)).toEqual([
      "Create a new issue",
      "Open the command menu",
      "Search everything, locally",
      "Go to Issues",
    ]);
    expect(shortcutOf({ key: "c", metaKey: false, ctrlKey: false }, null, "web")).toBe("create");
    expect(shortcutOf({ key: "/", metaKey: false, ctrlKey: false }, null, "web")).toBe("search");
  });

  it("renders the shared flow from props alone", () => {
    // The shared view renders on its own with only props; no provider is needed.
    const { container } = render(
      <OnboardingFlowView
        sessionName="Cristian"
        host="app.rumik.dev"
        webUrl="https://app.rumik.dev"
        siteUrl="https://x.convex.site"
        inviteLinkForToken={(token) => `https://rumik.dev/join#x/${token}`}
        actions={{
          createWorkspace: async () => ({ workspaceId: "ws", slug: "rumik-core" }),
          createTeam: async () => null,
          createInvitation: async () => ({ token: "tok" }),
          updateGettingStarted: async () => null,
        }}
        onNotify={() => undefined}
        onNavigateStep={() => undefined}
        onComplete={() => undefined}
      />,
    );
    expect(container).toHaveTextContent("Welcome to Rumik");
  });

  it("opens each step at the top of its fields", () => {
    const { container } = render(
      <OnboardingFlowView
        sessionName="Cristian"
        host="app.rumik.dev"
        webUrl="https://app.rumik.dev"
        siteUrl="https://x.convex.site"
        inviteLinkForToken={(token) => `https://rumik.dev/join#x/${token}`}
        actions={{
          createWorkspace: async () => ({ workspaceId: "ws", slug: "rumik-core" }),
          createTeam: async () => null,
          createInvitation: async () => ({ token: "tok" }),
          updateGettingStarted: async () => null,
        }}
        onNotify={() => undefined}
        onNavigateStep={() => undefined}
        onComplete={() => undefined}
      />,
    );
    const fields = container.querySelector<HTMLElement>("[data-flow-fields]")!;
    fields.scrollTop = 120;
    fireEvent.submit(container.querySelector("form")!);
    expect(screen.getByRole("heading", { name: "Create your workspace" })).toBeInTheDocument();
    expect(fields.scrollTop).toBe(0);
  });

  it.each([
    ["docs", true],
    ["done", true],
    ["github", false],
  ] as const)("%s: the fields are a tab stop only when nothing in them is", (step, stop) => {
    const { container } = render(
      <OnboardingFlowView
        sessionName="Cristian"
        step={step}
        host="app.rumik.dev"
        webUrl="https://app.rumik.dev"
        siteUrl="https://x.convex.site"
        inviteLinkForToken={(token) => `https://rumik.dev/join#x/${token}`}
        resumeWorkspace={{
          workspaceId: "ws",
          slug: "rumik-core",
          name: "Rumik Core",
          issuePrefix: "RMK",
          timezone: "America/Lima",
          me: { displayName: "Cristian" },
        }}
        teams={[{ teamId: "t1", name: "Engineering", key: "ENG" }]}
        actions={{
          createWorkspace: async () => ({ workspaceId: "ws", slug: "rumik-core" }),
          createTeam: async () => null,
          createInvitation: async () => ({ token: "tok" }),
          updateGettingStarted: async () => null,
        }}
        onNotify={() => undefined}
        onNavigateStep={() => undefined}
        onComplete={() => undefined}
      />,
    );
    const fields = container.querySelector<HTMLElement>("[data-flow-fields]")!;
    const inside = fields.querySelectorAll("button, input, select, textarea, a[href], [tabindex]");
    expect(fields.tabIndex === 0).toBe(stop);
    expect(inside.length === 0).toBe(stop);
  });

  it("keeps the shared onboarding modules free of Convex and TanStack Router imports", () => {
    const candidates = [
      join(process.cwd(), "src/components/rumik/onboarding"),
      join(process.cwd(), "packages/web-ui/src/components/rumik/onboarding"),
    ];
    const dir = candidates.find((candidate) => existsSync(candidate));
    expect(dir).toBeTruthy();
    const sources = readdirSync(dir!).filter(
      (name) => /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name),
    );
    expect(sources).toContain("onboarding-flow-view.tsx");
    for (const name of sources) {
      const text = readFileSync(join(dir!, name), "utf8");
      expect(text, name).not.toMatch(
        /from\s+["'](?:convex(?:\/[^"']*)?|@tanstack\/react-router(?:\/[^"']*)?)["']/,
      );
      expect(text, name).not.toMatch(/import\(\s*["'](?:convex|@tanstack\/react-router)/);
    }
  });
});
