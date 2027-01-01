import * as stylex from "@stylexjs/stylex";
import { lazy, Suspense, type ReactNode } from "react";
import { useTranslations } from "@rumik/i18n";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Button,
  findSettingsPage,
  isTeamSettingsPageId,
  SettingsGroup,
  SettingsNote,
  SettingsPage as SettingsLayout,
  SettingsRow,
  type SettingsPageId,
  type VisibleSettings,
  type VisibleSettingsPage,
  type VisibleSettingsTeam,
} from "@rumik/web-ui";
import { DesktopMembersSettings } from "@/features/directory/desktop-members-settings";
import { MirrorSettingsCard } from "@/features/mirror/mirror-settings-card";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { accountsUrlOf } from "./agents-url";
import { AdeSettingsCard } from "./ade-settings-card";
import { AiProvidersCard } from "./ai-providers-card";
import { DictationSettingsCard } from "./dictation-settings-card";
import { AccountsSettings } from "./pages/accounts";
import { DesktopAgentsPage } from "./pages/agents-page";
import { DesktopIssuesSettings } from "./pages/issues";
import { PreferencesSettings } from "./pages/preferences";
import { ShortcutsSettings } from "./pages/shortcuts";
import { DesktopTeamLabels, DesktopTeamProjects, DesktopTeamStatuses } from "./pages/team-catalogs";
import type { TeamPageProps } from "./pages/team-frame";
import { DesktopTeamGeneral } from "./pages/team-general";
import { DesktopTeamGitHub } from "./pages/team-github";
import { DesktopTeamMembers } from "./pages/team-members";
import { useTeamSettingsCopy } from "./pages/team-settings-copy";
import { DesktopTeamSprints } from "./pages/team-sprints";
import { DesktopTeamsPage } from "./pages/teams";
import { WebManagedSettings } from "./pages/web-managed";
import { DesktopWorkspaceGeneral } from "./pages/workspace-general";
import { useSettingsCopy } from "./settings-copy";
import type { SettingsShell } from "./settings-shell";

/** Pages that live on this computer: they work before the replica is here. */
const DEVICE_PAGES: readonly SettingsPageId[] = [
  "preferences",
  "shortcuts",
  "notes",
  "ai",
  "docs",
  "developer",
];

const DeveloperSettingsPage = import.meta.env.DEV
  ? lazy(() => import("@/features/dev/developer-settings-page"))
  : null;

const styles = stylex.create({
  notice: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontSize: typeScale.label,
    margin: 0,
    padding: "10px 16px",
  },
});

export type SettingsHighlight = {
  page: SettingsPageId;
  teamId?: string;
  settingId: string;
  /** Grows on every jump, so choosing the same result again lights the row again. */
  seq: number;
};

/**
 * One Settings page: the one `location` names. A page of a team that was archived, or that the
 * viewer lost, says so with a way back; any other page they cannot open (one for admins) is
 * Preferences with a notice.
 */
export function SettingsPage({
  visible,
  location,
  highlight = null,
  shell,
}: {
  visible: VisibleSettings;
  location: { page?: SettingsPageId; teamId?: string };
  highlight?: SettingsHighlight | null;
  /** Absent signed out. */
  shell?: SettingsShell;
}) {
  const t = useTranslations();
  const copy = useSettingsCopy();
  const requested = location.page ?? "preferences";
  const found = findSettingsPage(visible, {
    page: requested,
    ...(location.teamId === undefined ? {} : { teamId: location.teamId }),
  });
  // The role and the teams are unknown until the replica arrives, so a workspace page waits rather
  // than saying it is not available.
  const waiting = shell?.syncing === true && !DEVICE_PAGES.includes(requested);
  if (waiting) {
    return (
      <SettingsLayout title={found?.page.title ?? t("settingsPanel.title")} copy={copy.page}>
        <p role="status" {...stylex.props(styles.notice)}>
          {t("settingsDesktop.syncing")}
        </p>
      </SettingsLayout>
    );
  }
  if (
    shell !== undefined &&
    isTeamSettingsPageId(requested) &&
    !visible.teams.some((candidate) => candidate.id === location.teamId)
  ) {
    return <LostTeam visible={visible} shell={shell} />;
  }
  const page = found?.page ?? findSettingsPage(visible, { page: "preferences" })?.page;
  if (page === undefined) return null;
  const team = found?.team ?? null;
  const lit =
    highlight !== null && highlight.page === page.id && highlight.teamId === location.teamId;
  // The shared Members screen is a whole settings page, with its title and Invite: a second layout
  // around it would say the title twice.
  if (page.id === "members" && shell !== undefined && shell.workspaceId !== null) {
    return (
      <DesktopMembersSettings
        workspaceId={shell.workspaceId}
        siteUrl={shell.siteUrl}
        {...(lit ? { target: highlight.settingId, targetKey: highlight.seq } : {})}
      />
    );
  }
  // Teams has "New team" beside its title.
  if (page.id === "teams" && shell !== undefined && shell.workspaceId !== null) {
    return (
      <DesktopTeamsPage
        key={shell.workspaceId}
        workspaceId={shell.workspaceId}
        title={page.title}
        description={page.description}
        pageCopy={copy.page}
        open={shell.open}
        {...(lit ? { target: highlight.settingId, targetKey: highlight.seq } : {})}
      />
    );
  }
  // Agents are a whole page too: it has "New agent" beside its title.
  if (page.id === "agents" && shell !== undefined && shell.workspaceId !== null) {
    return (
      <DesktopAgentsPage
        key={shell.workspaceId}
        workspaceId={shell.workspaceId}
        siteUrl={shell.siteUrl}
        title={page.title}
        description={page.description ?? ""}
        pageCopy={copy.page}
        {...(lit ? { target: highlight.settingId, targetKey: highlight.seq } : {})}
      />
    );
  }
  return (
    <SettingsLayout
      key={`${page.id}:${team?.id ?? ""}`}
      title={page.title}
      description={page.description}
      copy={copy.page}
      {...(team === null
        ? {}
        : { crumb: [t("settingsRegistry.groups.team"), team.name], teamName: team.name })}
      {...(lit ? { target: highlight.settingId, targetKey: highlight.seq } : {})}
    >
      {found === null ? (
        <p role="status" {...stylex.props(styles.notice)}>
          {t("settingsDesktop.unavailable")}
        </p>
      ) : null}
      <PageBody page={page} team={team} visible={visible} shell={shell} />
    </SettingsLayout>
  );
}

function PageBody({
  page,
  team,
  visible,
  shell,
}: {
  page: VisibleSettingsPage;
  team: VisibleSettingsTeam | null;
  visible: VisibleSettings;
  shell: SettingsShell | undefined;
}): ReactNode {
  const t = useTranslations("settingsDesktop");
  const copy = useTeamSettingsCopy();
  // The device pages, which also render signed out.
  if (page.id === "preferences") return <PreferencesSettings page={page} />;
  if (page.id === "shortcuts") return <ShortcutsSettings page={page} />;
  if (page.id === "notes") return <DictationSettingsCard />;
  if (page.id === "ai") {
    return (
      <>
        <AiProvidersCard />
        <AdeSettingsCard />
      </>
    );
  }
  if (page.id === "developer") {
    if (DeveloperSettingsPage === null) return null;
    return (
      <Suspense fallback={null}>
        <DeveloperSettingsPage />
      </Suspense>
    );
  }
  if (shell === undefined) return null;
  if (page.id === "docs") return <MirrorSettingsCard />;

  const { workspace, workspaceId, webUrl, isAdmin } = shell;
  const overview = (label: string, hint: string, location: DesktopLocation) => (
    <SettingsRow label={label} hint={hint}>
      <Button
        variant="outline"
        size="sm"
        aria-label={t("openHere", { name: label })}
        onClick={() => shell.open(location)}
      >
        {t("open")}
      </Button>
    </SettingsRow>
  );
  const slug = workspace.slug ?? null;
  const base = webUrl.replace(/\/+$/, "");
  const onWeb = (path: string): string | undefined =>
    base === "" ? undefined : slug === null ? base : `${base}/w/${slug}${path}`;

  switch (page.id) {
    case "accounts":
      return (
        <AccountsSettings
          page={page}
          workspaceId={workspaceId}
          url={base === "" ? undefined : accountsUrlOf(webUrl, slug)}
        />
      );
    case "integrations":
      return (
        <WebManagedSettings
          page={page}
          title={t("groups.github")}
          url={onWeb("/settings/integrations")}
        />
      );
    case "usage":
      return (
        <WebManagedSettings page={page} title={t("groups.usage")} url={onWeb("/settings/usage")} />
      );
  }
  if (workspaceId === null) return null;
  switch (page.id) {
    case "issues":
      return (
        <DesktopIssuesSettings
          workspaceId={workspaceId}
          page={page}
          teams={visible.teams}
          template={workspace.branchNameTemplate}
          prefix={workspace.issuePrefix}
          syncing={shell.syncing}
          canEdit={isAdmin}
          open={shell.open}
        />
      );
    case "general":
      return (
        <DesktopWorkspaceGeneral
          workspaceId={workspaceId}
          workspace={workspace}
          canEdit={isAdmin}
          overview={overview(t("workspaceOverview"), t("workspaceOverviewHint"), {
            kind: "workspace",
          })}
        />
      );
    default: {
      if (team === null) return null;
      const props: TeamPageProps = {
        workspaceId,
        team: { id: team.id, name: team.name, key: team.key },
        canManage: team.canManage,
        isMember: team.isMember,
      };
      switch (page.id) {
        case "team-general":
          return (
            <>
              <DesktopTeamGeneral {...props} workspaceTimezone={workspace.timezone ?? "UTC"} />
              <SettingsGroup title={copy.more} scope="team">
                {overview(t("teamOverview"), t("teamOverviewHint"), {
                  kind: "team",
                  teamId: team.id,
                })}
              </SettingsGroup>
            </>
          );
        case "team-members":
          return <DesktopTeamMembers {...props} />;
        case "team-statuses":
          return <DesktopTeamStatuses {...props} />;
        case "team-labels":
          return <DesktopTeamLabels {...props} />;
        case "team-projects":
          return <DesktopTeamProjects {...props} />;
        case "team-sprints":
          return <DesktopTeamSprints {...props} open={shell.open} />;
        case "team-github":
          return <DesktopTeamGitHub {...props} isAdmin={isAdmin} open={shell.open} />;
        default:
          return null;
      }
    }
  }
}

/** The page of a team that is archived, or that the viewer no longer has. */
function LostTeam({ visible, shell }: { visible: VisibleSettings; shell: SettingsShell }) {
  const t = useTranslations("settingsTeam.lost");
  const copy = useSettingsCopy();
  const teams = findSettingsPage(visible, { page: "teams" }) !== null;
  return (
    <SettingsLayout title={t("title")} copy={copy.page}>
      <div role="status">
        <SettingsNote>{t("body")}</SettingsNote>
      </div>
      <div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => shell.open({ kind: "settings", page: teams ? "teams" : "preferences" })}
        >
          {teams ? t("toTeams") : t("toPreferences")}
        </Button>
      </div>
    </SettingsLayout>
  );
}
