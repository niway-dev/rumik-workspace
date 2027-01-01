import { useMemo } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useLocale } from "../provider";
import { errorData } from "@rumik/convex-api/convex/lib/errors";
import {
  DEFAULT_LABEL_COLOR_COPY,
  DEFAULT_PROJECT_ICON_COPY,
  type GitRuleCopy,
  type IssuesWorkspaceSettingsCopy,
  type LabelColorCopy,
  type ProjectIconCopy,
  type SettingsDialogCopy,
  type TeamGeneralSettingsCopy,
  type TeamGitHubSettingsCopy,
  type TeamLabelsSettingsCopy,
  type TeamMembersSettingsCopy,
  type TeamProjectsSettingsCopy,
  type TeamSprintsSettingsCopy,
  type TeamsSettingsCopy,
  type TeamStatusesSettingsCopy,
  type TimeZoneFieldCopy,
  type WorkspaceGeneralSettingsCopy,
} from "@rumik/web-ui";

const CODE_KEYS = {
  FORBIDDEN: "errors.forbidden",
  NOT_FOUND: "errors.notFound",
  UNAUTHENTICATED: "errors.unauthenticated",
  MEMBER_REVOKED: "errors.memberRevoked",
  ALREADY_MEMBER: "errors.alreadyMember",
  CONFLICT: "errors.conflict",
  RATE_LIMITED: "errors.rateLimited",
  TRIAL_LIMIT_REACHED: "errors.trial",
} as const;

/** The field the server refused, for the refusals that name one. */
const FIELD_KEYS = {
  name: "errors.name",
  key: "errors.key",
  description: "errors.description",
  branchNameTemplate: "errors.template",
  timezone: "errors.timezone",
  color: "errors.color",
  targetBranchGlob: "errors.branchPattern",
  action: "errors.ruleStatus",
  githubRepo: "errors.repo",
  username: "errors.username",
} as const;

const PRESETS = Object.keys(
  DEFAULT_LABEL_COLOR_COPY.presets,
) as (keyof LabelColorCopy["presets"])[];
const PROJECT_ICONS = Object.keys(
  DEFAULT_PROJECT_ICON_COPY.icons,
) as (keyof ProjectIconCopy["icons"])[];
const CATEGORIES = ["backlog", "unstarted", "started", "review", "completed", "canceled"] as const;
const TRIGGERS = [
  "all_draft",
  "any_open",
  "any_in_review",
  "all_closing_merged",
  "all_closed_unmerged",
  "any_changes_requested",
  "open_without_changes_requested",
  "any_approved",
] as const;

/**
 * Every word of the workspace and team settings views in the app's language, including the
 * refusals: the server's own messages are English, so they are named by their code and field.
 */
export function useTeamSettingsCopy() {
  const locale = useLocale();
  const t = useTranslations("settingsTeam");
  const format = useFormatter();

  return useMemo(() => {
    const errorText = (failure: unknown): string => {
      const data = errorData(failure);
      if (data === null) return t("errors.generic");
      if (data.code === "CONFLICT" && data.field === "key") return t("errors.keyTaken");
      if (data.code === "CONFLICT" && data.field === "githubRepo") return t("errors.repoLinked");
      if (data.code === "CONFLICT" && data.field === "username") return t("errors.usernameTaken");
      const fields: Partial<Record<string, (typeof FIELD_KEYS)[keyof typeof FIELD_KEYS]>> =
        FIELD_KEYS;
      const field = data.field === undefined ? undefined : fields[data.field];
      if (data.code === "VALIDATION" && field !== undefined) return t(field);
      const codes: Partial<Record<string, (typeof CODE_KEYS)[keyof typeof CODE_KEYS]>> = CODE_KEYS;
      return t(codes[data.code] ?? "errors.generic");
    };

    const save = t("save");
    const saving = t("saving");
    const dialog: SettingsDialogCopy = { cancel: t("cancel"), close: t("close"), saving };
    const zoneField: TimeZoneFieldCopy = {
      search: t("zone.search"),
      none: t("zone.none"),
      list: t("zone.list"),
      yourDevice: t("zone.yourDevice"),
    };

    const color: LabelColorCopy = {
      color: t("color.color"),
      hex: t("color.hex"),
      invalid: t("color.invalid"),
      presets: Object.fromEntries(
        PRESETS.map((id) => [id, t(`color.presets.${id}`)]),
      ) as LabelColorCopy["presets"],
    };

    const workspace: WorkspaceGeneralSettingsCopy = {
      group: t("workspace.group"),
      nameRequired: t("workspace.nameRequired"),
      nameTooLong: (max) => t("workspace.nameTooLong", { max }),
      save,
      saving,
      zoneField,
    };

    const issues: Partial<IssuesWorkspaceSettingsCopy> = {
      loading: t("issues.loading"),
      loadError: t("loadFailed"),
      retry: t("issues.retry"),
      // Raw: the braces are the template's own placeholders, not message arguments.
      templateHint: String(t.raw("issues.templateHint")),
      preview: t("issues.preview"),
      sampleTitle: t("issues.sampleTitle"),
      reset: t("issues.reset"),
      save,
      saving,
      // The validator's reason is English: an English reader keeps its detail.
      templateProblem: (reason) => (locale === "en" ? reason : t("errors.template")),
    };

    const teams: TeamsSettingsCopy = {
      loading: t("teams.loading"),
      team: t("teams.team"),
      key: t("teams.key"),
      lead: t("teams.lead"),
      members: t("teams.members"),
      settings: t("teams.settings"),
      settingsOf: (team) => t("teams.settingsOf", { team }),
      none: t("teams.none"),
      noneOfYours: t("teams.noneOfYours"),
      browse: t("teams.browse"),
      workspacePage: t("teams.workspacePage"),
      newTeam: t("teams.newTeam"),
      name: t("teams.name"),
      keyLabel: t("teams.keyLabel"),
      create: t("teams.create"),
      creating: t("teams.creating"),
      dialog,
    };

    const general: TeamGeneralSettingsCopy = {
      group: t("general.group"),
      join: (team) => t("general.join", { team }),
      noDescription: t("general.noDescription"),
      inherited: (zone) => t("general.inherited", { zone }),
      useWorkspaceZone: t("general.useWorkspaceZone"),
      save,
      saving,
      zoneField,
    };

    const members: TeamMembersSettingsCopy = {
      join: (team) => t("members.join", { team }),
      loading: t("members.loading"),
      none: t("members.none"),
      noRequests: t("members.noRequests"),
      roles: { lead: t("members.lead"), member: t("members.member") },
      roleOf: (name) => t("members.roleOf", { name }),
      actionsFor: (name) => t("members.actionsFor", { name }),
      remove: t("members.remove"),
      addMember: t("members.addMember"),
      nobodyToAdd: t("members.nobodyToAdd"),
      approve: t("members.approve"),
      decline: t("members.decline"),
    };

    const statuses: TeamStatusesSettingsCopy = {
      join: (team) => t("statuses.join", { team }),
      loading: t("statuses.loading"),
      none: t("statuses.none"),
      categories: Object.fromEntries(
        CATEGORIES.map((id) => [id, t(`statuses.categories.${id}`)]),
      ) as TeamStatusesSettingsCopy["categories"],
      newStatus: t("statuses.newStatus"),
      renameStatus: t("statuses.renameStatus"),
      name: t("statuses.name"),
      category: t("statuses.category"),
      add: t("statuses.add"),
      save,
      rename: t("statuses.rename"),
      actionsFor: (name) => t("statuses.actionsFor", { name }),
      moveUp: (name) => t("statuses.moveUp", { name }),
      moveDown: (name) => t("statuses.moveDown", { name }),
      dialog,
    };

    const labels: TeamLabelsSettingsCopy = {
      join: (team) => t("labels.join", { team }),
      loading: t("labels.loading"),
      none: t("labels.none"),
      newLabel: t("labels.newLabel"),
      editLabel: t("labels.editLabel"),
      name: t("labels.name"),
      add: t("labels.add"),
      save,
      edit: t("labels.edit"),
      actionsFor: (name) => t("labels.actionsFor", { name }),
      color,
      dialog,
    };

    const projects: TeamProjectsSettingsCopy = {
      join: (team) => t("projects.join", { team }),
      loading: t("projects.loading"),
      none: t("projects.none"),
      newProject: t("projects.newProject"),
      editProject: t("projects.editProject"),
      name: t("projects.name"),
      add: t("projects.add"),
      save,
      edit: t("projects.edit"),
      actionsFor: (name) => t("projects.actionsFor", { name }),
      color,
      icon: {
        icon: t("projects.icon"),
        icons: Object.fromEntries(
          PROJECT_ICONS.map((id) => [id, t(`projects.icons.${id}`)]),
        ) as ProjectIconCopy["icons"],
      },
      dialog,
    };

    const sprints: TeamSprintsSettingsCopy = {
      schedule: t("sprints.schedule"),
      zoneHint: (zone) => t("sprints.zoneHint", { zone }),
      join: (team) => t("sprints.join", { team }),
    };

    const rule: GitRuleCopy = {
      triggers: Object.fromEntries(
        TRIGGERS.map((id) => [id, t(`rule.triggers.${id}`)]),
      ) as GitRuleCopy["triggers"],
      newRule: t("rule.newRule"),
      editRule: t("rule.editRule"),
      add: t("rule.add"),
      save: t("rule.save"),
      when: t("rule.when"),
      repository: t("rule.repository"),
      anyRepository: t("rule.anyRepository"),
      branch: t("rule.branch"),
      branchExample: t("rule.branchExample"),
      thenLabel: t("rule.then"),
      setStatus: t("rule.setStatus"),
      noAction: t("rule.noAction"),
      status: t("rule.status"),
      selectStatus: t("rule.selectStatus"),
      unknownStatus: t("rule.unknownStatus"),
      unknownRepository: t("rule.unknownRepository"),
      repositoryUnlinked: t("rule.repositoryUnlinked"),
      allowBackward: t("rule.allowBackward"),
      enabled: t("rule.enabled"),
      branchProblem: (message) => (locale === "en" ? message : t("errors.branchPattern")),
    };

    const github: TeamGitHubSettingsCopy = {
      join: (team) => t("github.join", { team }),
      loading: t("github.loading"),
      notConnected: t("github.notConnected"),
      noRepositories: t("github.noRepositories"),
      limited: t("github.limited"),
      defaultBranch: (branch) => t("github.defaultBranch", { branch }),
      linkRepository: t("github.linkRepository"),
      link: t("github.link"),
      unlink: t("github.unlink"),
      unlinkName: (repo) => t("github.unlinkName", { repo }),
      repository: t("github.repository"),
      loadingRepositories: t("github.loadingRepositories"),
      nothingToLink: t("github.nothingToLink"),
      selectRepository: t("github.selectRepository"),
      privateRepository: (repo) => t("github.privateRepository", { repo }),
      refresh: t("github.refresh"),
      noRules: t("github.noRules"),
      addDefaults: t("github.addDefaults"),
      footnote: t("github.footnote"),
      setStatusTo: (status) => t("github.setStatusTo", { status }),
      baseBranch: (glob) => t("github.baseBranch", { glob }),
      unknownRepository: t("github.unknownRepository"),
      enabled: t("github.enabled"),
      disabled: t("github.disabled"),
      enableRule: (trigger) => t("github.enableRule", { trigger }),
      ruleActions: (trigger) => t("github.ruleActions", { trigger }),
      edit: t("github.edit"),
      archive: t("github.archive"),
      rule,
      dialog,
    };

    return {
      errorText,
      offline: t("errors.offline"),
      offlineRead: t("offlineRead"),
      loadFailed: t("loadFailed"),
      more: t("more"),
      workspace,
      issues,
      teams,
      general,
      members,
      /** "Asked 2 days ago." and what the person wrote. */
      asked: (createdAt: number, message: string | null) =>
        [
          t("members.asked", { when: format.relativeTime(new Date(createdAt), new Date()) }),
          message,
        ]
          .filter(Boolean)
          .join(" "),
      statuses,
      labels,
      projects,
      sprints,
      changeZone: t("sprints.changeZone"),
      github,
      openIntegrations: t("github.openIntegrations"),
      refreshing: t("github.refreshing"),
      defaultsAdded: t("github.defaultsAdded"),
      hasRules: t("github.hasRules"),
    };
  }, [t, format, locale]);
}
