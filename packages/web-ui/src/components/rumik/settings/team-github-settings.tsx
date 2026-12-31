/**
 * A team's GitHub settings: the repositories its rules are limited to (none means every connected
 * one), and the rules that say how a pull request moves an issue. Everyone in the team reads them;
 * leads and admins change them. Plain props, no app.
 */
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "../../ui/button";
import { Field, FieldTitle } from "../../ui/field";
import { Switch } from "../../ui/switch";
import { ChoiceMenu } from "../choice-menu";
import { RowMenu } from "./row-menu";
import { SettingsDialog, type SettingsDialogCopy } from "./settings-dialog";
import { SettingsGroup, SettingsRow, useSettingText } from "./settings-page";
import { SettingsLine, SettingsNote } from "./settings-states";
import {
  DEFAULT_GIT_RULE_COPY,
  GitRuleDialog,
  type GitRuleCopy,
  type GitRuleDraft,
} from "./team-github-rule-dialog";

const styles = stylex.create({
  value: { color: v5.ink2, fontSize: typeScale.label },
  footnote: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.45, margin: 0 },
  rules: { display: "flex", flexDirection: "column", gap: "12px" },
  seed: { paddingBlockEnd: "14px", paddingInline: "16px" },
});

export type TeamRepoLink = {
  id: string;
  repoExternalId: string;
  repoFullName: string;
  defaultBranch: string;
};

export type AvailableRepo = {
  repoExternalId: string;
  repoFullName: string;
  isPrivate: boolean;
};

export type TeamGitStatus = {
  id: string;
  name: string;
  position: number;
  archivedAt?: number;
};

export type TeamGitRule = GitRuleDraft & { id: string };

export type TeamGitHubSettingsCopy = {
  join(team: string): string;
  loading: string;
  notConnected: string;
  noRepositories: string;
  /** Shown under the linked repositories: they are a limit, not a requirement. */
  limited: string;
  defaultBranch(branch: string): string;
  linkRepository: string;
  link: string;
  unlink: string;
  unlinkName(repo: string): string;
  repository: string;
  loadingRepositories: string;
  nothingToLink: string;
  selectRepository: string;
  privateRepository(repo: string): string;
  refresh: string;
  noRules: string;
  addDefaults: string;
  footnote: string;
  setStatusTo(status: string): string;
  baseBranch(glob: string): string;
  unknownRepository: string;
  enabled: string;
  disabled: string;
  enableRule(trigger: string): string;
  ruleActions(trigger: string): string;
  edit: string;
  archive: string;
  rule?: GitRuleCopy;
  dialog?: Partial<SettingsDialogCopy>;
};

export const DEFAULT_TEAM_GITHUB_COPY: TeamGitHubSettingsCopy = {
  join: (team) => `Join ${team} to see its repositories.`,
  loading: "Loading...",
  notConnected:
    "GitHub is not connected for this workspace. The workspace owner installs the App in Settings → Integrations.",
  noRepositories:
    "All connected repositories. A pull request from any of them can move this team's issues. Link one to limit the team to the repositories you link.",
  limited:
    "Only pull requests from these repositories move this team's issues. Unlink them all to use every connected repository.",
  defaultBranch: (branch) => `Default branch: ${branch}`,
  linkRepository: "Link repository",
  link: "Link",
  unlink: "Unlink",
  unlinkName: (repo) => `Unlink ${repo}`,
  repository: "Repository",
  loadingRepositories: "Loading…",
  nothingToLink: "No repository to link",
  selectRepository: "Select a repository",
  privateRepository: (repo) => `${repo} (private)`,
  refresh: "Refresh repos",
  noRules:
    "No rules, so a pull request never moves an issue. The defaults arrive with the first pull request, unless this team archived its rules.",
  addDefaults: "Add default rules",
  footnote:
    "A rule moves an issue forward unless it is allowed to move the issue back, and an issue that is completed or canceled never moves. Rules react when a pull request changes, so a status you set by hand stays put.",
  setStatusTo: (status) => `Set status to ${status}`,
  baseBranch: (glob) => `base branch ${glob}`,
  unknownRepository: "A repository",
  enabled: "Enabled",
  disabled: "Disabled",
  enableRule: (trigger) => `Enable ${trigger}`,
  ruleActions: (trigger) => `Actions for rule ${trigger}`,
  edit: "Edit",
  archive: "Archive",
};

export type TeamGitHubSettingsProps = {
  teamName: string;
  canRead: boolean;
  canManage: boolean;
  /** Whether the workspace installed the GitHub App, `undefined` while loading. */
  connected: boolean | undefined;
  links: readonly TeamRepoLink[] | undefined;
  /** Every repository of the installation. Read only when `canManage`. */
  availableRepos: readonly AvailableRepo[] | undefined;
  statuses: readonly TeamGitStatus[] | undefined;
  rules: readonly TeamGitRule[] | undefined;
  /** Each write resolves `true` once stored; the app says what was refused. */
  onLink(repoExternalId: string): Promise<boolean>;
  onUnlink(repoLinkId: string): void;
  onRefresh(): void;
  onCreateRule(draft: GitRuleDraft): Promise<boolean>;
  /** An edit never carries `enabled`: that is the row's switch. */
  onUpdateRule(ruleId: string, draft: Omit<GitRuleDraft, "enabled">): Promise<boolean>;
  onToggleRule(ruleId: string, enabled: boolean): void;
  onArchiveRule(ruleId: string): void;
  onSeedRules(): void;
  copy?: Partial<TeamGitHubSettingsCopy>;
};

function LinkDialog({
  choices,
  loading,
  copy,
  onLink,
  onRefresh,
  onClose,
}: {
  choices: readonly AvailableRepo[];
  loading: boolean;
  copy: TeamGitHubSettingsCopy;
  onLink: TeamGitHubSettingsProps["onLink"];
  onRefresh(): void;
  onClose(): void;
}) {
  const [repo, setRepo] = useState("");
  const placeholder = loading
    ? copy.loadingRepositories
    : choices.length === 0
      ? copy.nothingToLink
      : copy.selectRepository;
  return (
    <SettingsDialog
      title={copy.linkRepository}
      submitLabel={copy.link}
      canSubmit={choices.some((choice) => choice.repoExternalId === repo)}
      onSubmit={() => onLink(repo)}
      onClose={onClose}
      {...(copy.dialog === undefined ? {} : { copy: copy.dialog })}
    >
      <Field>
        <FieldTitle>{copy.repository}</FieldTitle>
        <ChoiceMenu
          field
          label={copy.repository}
          value={repo}
          options={[
            { value: "", label: placeholder },
            ...choices.map((choice) => ({
              value: choice.repoExternalId,
              label: choice.isPrivate
                ? copy.privateRepository(choice.repoFullName)
                : choice.repoFullName,
            })),
          ]}
          onChange={setRepo}
        />
      </Field>
      <Button type="button" variant="ghost" size="sm" onClick={onRefresh}>
        {copy.refresh}
      </Button>
    </SettingsDialog>
  );
}

export function TeamGitHubSettings(props: TeamGitHubSettingsProps) {
  const setting = useSettingText();
  const copy = { ...DEFAULT_TEAM_GITHUB_COPY, ...props.copy };
  const ruleCopy = copy.rule ?? DEFAULT_GIT_RULE_COPY;
  const [linking, setLinking] = useState(false);
  const [editing, setEditing] = useState<"new" | TeamGitRule | null>(null);

  if (!props.canRead) return <SettingsNote>{copy.join(props.teamName)}</SettingsNote>;
  const { canManage, connected, links, rules } = props;
  const repositories = setting("team-repositories").label;

  if (connected !== true) {
    return (
      <SettingsGroup title={repositories} scope="team" settingId="team-repositories">
        <SettingsLine loading={connected === undefined}>
          {connected === undefined ? copy.loading : copy.notConnected}
        </SettingsLine>
      </SettingsGroup>
    );
  }

  const linked = new Set(links?.map((link) => link.repoExternalId));
  const choices = (props.availableRepos ?? []).filter((repo) => !linked.has(repo.repoExternalId));
  const statuses = (props.statuses ?? [])
    .filter((status) => status.archivedAt === undefined)
    .sort((a, b) => a.position - b.position);

  const describe = (rule: TeamGitRule) => {
    const { action, repoLinkId, targetBranchGlob } = rule;
    return [
      action.kind === "no_action"
        ? ruleCopy.noAction
        : copy.setStatusTo(
            statuses.find((status) => status.id === action.statusId)?.name ??
              ruleCopy.unknownStatus,
          ),
      repoLinkId === null
        ? null
        : (links?.find((link) => link.id === repoLinkId)?.repoFullName ?? copy.unknownRepository),
      targetBranchGlob === null ? null : copy.baseBranch(targetBranchGlob),
    ]
      .filter((part) => part !== null)
      .join(" · ");
  };

  const addButton = (label: string, onClick: () => void) => (
    <Button type="button" variant="outline" size="sm" onClick={onClick}>
      <Plus size={14} aria-hidden />
      {label}
    </Button>
  );

  return (
    <>
      <SettingsGroup
        title={repositories}
        scope="team"
        settingId="team-repositories"
        {...(canManage ? { action: addButton(copy.linkRepository, () => setLinking(true)) } : {})}
      >
        {links === undefined ? (
          <SettingsLine loading>{copy.loading}</SettingsLine>
        ) : links.length === 0 ? (
          <SettingsLine>{copy.noRepositories}</SettingsLine>
        ) : (
          <>
            {links.map((link) => (
              <SettingsRow
                key={link.id}
                label={link.repoFullName}
                hint={copy.defaultBranch(link.defaultBranch)}
              >
                {canManage ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={copy.unlinkName(link.repoFullName)}
                    onClick={() => props.onUnlink(link.id)}
                  >
                    {copy.unlink}
                  </Button>
                ) : null}
              </SettingsRow>
            ))}
            <SettingsLine>{copy.limited}</SettingsLine>
          </>
        )}
      </SettingsGroup>
      {links === undefined ? null : (
        <div {...stylex.props(styles.rules)}>
          <SettingsGroup
            title={setting("team-git-rules").label}
            scope="team"
            settingId="team-git-rules"
            {...(canManage ? { action: addButton(ruleCopy.newRule, () => setEditing("new")) } : {})}
          >
            {rules === undefined ? (
              <SettingsLine loading>{copy.loading}</SettingsLine>
            ) : rules.length === 0 ? (
              <>
                <SettingsLine>{copy.noRules}</SettingsLine>
                {canManage ? (
                  <div {...stylex.props(styles.seed)}>
                    <Button type="button" variant="outline" size="sm" onClick={props.onSeedRules}>
                      {copy.addDefaults}
                    </Button>
                  </div>
                ) : null}
              </>
            ) : (
              rules.map((rule) => {
                const trigger = ruleCopy.triggers[rule.trigger] ?? rule.trigger;
                return (
                  <SettingsRow key={rule.id} label={trigger} hint={describe(rule)}>
                    {canManage ? (
                      <>
                        <Switch
                          aria-label={copy.enableRule(trigger)}
                          checked={rule.enabled}
                          onCheckedChange={(checked) => props.onToggleRule(rule.id, checked)}
                        />
                        <RowMenu
                          label={copy.ruleActions(trigger)}
                          items={[
                            { label: copy.edit, onSelect: () => setEditing(rule) },
                            { label: copy.archive, onSelect: () => props.onArchiveRule(rule.id) },
                          ]}
                        />
                      </>
                    ) : (
                      <span {...stylex.props(styles.value)}>
                        {rule.enabled ? copy.enabled : copy.disabled}
                      </span>
                    )}
                  </SettingsRow>
                );
              })
            )}
          </SettingsGroup>
          {canManage ? <p {...stylex.props(styles.footnote)}>{copy.footnote}</p> : null}
        </div>
      )}
      {canManage && linking ? (
        <LinkDialog
          choices={choices}
          loading={props.availableRepos === undefined}
          copy={copy}
          onLink={props.onLink}
          onRefresh={props.onRefresh}
          onClose={() => setLinking(false)}
        />
      ) : null}
      {canManage && editing !== null ? (
        <GitRuleDialog
          rule={editing === "new" ? null : editing}
          links={links ?? []}
          statuses={statuses}
          copy={ruleCopy}
          {...(copy.dialog === undefined ? {} : { dialog: copy.dialog })}
          onSubmit={({ enabled, ...draft }) =>
            editing === "new"
              ? props.onCreateRule({ ...draft, enabled })
              : props.onUpdateRule(editing.id, draft)
          }
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}
