import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { useTranslations } from "@rumik/i18n";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Button,
  findSettingsPage,
  SettingsPage as SettingsLayout,
  SettingsRow,
  type SettingsPageId,
  type VisibleSettings,
  type VisibleSettingsPage,
  type VisibleSettingsTeam,
} from "@rumik/web-ui";
import { DesktopMembersSettings } from "@/features/directory/desktop-members-settings";
import { MirrorSettingsCard } from "@/features/mirror/mirror-settings-card";
import { accountsUrlOf, teamSettingsUrlOf } from "./agents-url";
import { AdeSettingsCard } from "./ade-settings-card";
import { AiProvidersCard } from "./ai-providers-card";
import { DictationSettingsCard } from "./dictation-settings-card";
import { AccountsSettings } from "./pages/accounts";
import { DesktopAgentsPage } from "./pages/agents-page";
import { IssuesSettings } from "./pages/issues";
import { PreferencesSettings } from "./pages/preferences";
import { ShortcutsSettings } from "./pages/shortcuts";
import { WebManagedSettings } from "./pages/web-managed";
import { useSettingsCopy } from "./settings-copy";
import type { SettingsShell } from "./settings-shell";

/** Pages that live on this computer: they work before the replica is here. */
const DEVICE_PAGES: readonly SettingsPageId[] = ["preferences", "shortcuts", "notes", "ai", "docs"];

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
 * One Settings page: the one `location` names, or Preferences with a notice when the viewer cannot
 * open it (a team they left, a page for admins).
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
  if (shell === undefined) return null;
  if (page.id === "docs") return <MirrorSettingsCard />;

  const { workspace, webUrl } = shell;
  const overview = (
    <SettingsRow label={t("workspaceOverview")} hint={t("workspaceOverviewHint")}>
      <Button
        variant="outline"
        size="sm"
        aria-label={t("openHere", { name: t("workspaceOverview") })}
        onClick={() => shell.open({ kind: "workspace" })}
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
        <AccountsSettings page={page} url={base === "" ? undefined : accountsUrlOf(webUrl, slug)} />
      );
    case "issues":
      return (
        <IssuesSettings
          page={page}
          teams={visible.teams}
          template={workspace.branchNameTemplate}
          prefix={workspace.issuePrefix}
          syncing={shell.syncing}
          open={shell.open}
        />
      );
    case "general":
      return (
        <WebManagedSettings
          page={page}
          title={t("groups.workspace")}
          url={onWeb("/settings/general")}
          values={{
            "workspace-name": workspace.name,
            "workspace-url": slug === null ? undefined : `/w/${slug}`,
            "workspace-time-zone": workspace.timezone,
          }}
          extra={overview}
        />
      );
    case "teams":
      return (
        <WebManagedSettings
          page={page}
          title={t("groups.teams")}
          url={onWeb("/teams")}
          values={{ "team-list": t("teamCount", { count: shell.teams.length }) }}
          extra={overview}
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
    default: {
      if (team === null) return null;
      const details = shell.teams.find((candidate) => candidate.id === team.id);
      return (
        <WebManagedSettings
          page={page}
          title={page.id === "team-github" ? t("groups.github") : t("groups.team")}
          url={
            base === ""
              ? undefined
              : slug === null
                ? base
                : teamSettingsUrlOf(webUrl, slug, team.key)
          }
          values={{
            "team-name": team.name,
            "team-key": team.key,
            "team-description":
              details === undefined ? undefined : (details.description ?? t("noDescription")),
            "team-people": details?.memberCount,
          }}
          actions={{
            // Sprints are already a desktop screen.
            "sprint-list": (
              <Button
                variant="outline"
                size="sm"
                onClick={() => shell.open({ kind: "sprints", teamId: team.id })}
              >
                {t("openSprints")}
              </Button>
            ),
          }}
          extra={
            page.id === "team-general" ? (
              <SettingsRow label={t("teamOverview")} hint={t("teamOverviewHint")}>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={t("openHere", { name: t("teamOverview") })}
                  onClick={() => shell.open({ kind: "team", teamId: team.id })}
                >
                  {t("open")}
                </Button>
              </SettingsRow>
            ) : null
          }
        />
      );
    }
  }
}
