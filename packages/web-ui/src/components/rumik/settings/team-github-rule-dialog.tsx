/** The form of one GitHub rule: when, where, and what it does to the issue's status. */
import { validateBranchGlob } from "@rumik/domain/git";
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useState } from "react";

import { Field, FieldError, FieldLabel, FieldTitle } from "../../ui/field";
import { Input } from "../../ui/input";
import { Switch } from "../../ui/switch";
import { ChoiceMenu } from "../choice-menu";
import { SettingsDialog, type SettingsDialogCopy } from "./settings-dialog";

const styles = stylex.create({
  mono: { fontFamily: v5.fontMono, fontSize: typeScale.label },
  enabled: { alignItems: "center", display: "flex", justifyContent: "space-between" },
});

export type GitRuleTrigger =
  | "all_draft"
  | "any_open"
  | "any_in_review"
  | "all_closing_merged"
  | "all_closed_unmerged"
  | "any_changes_requested"
  | "open_without_changes_requested"
  | "any_approved";

export type GitRuleAction = { kind: "no_action" } | { kind: "set_status"; statusId: string };

/** What a rule's form sends. `null` means the rule is not narrowed by that filter. */
export type GitRuleDraft = {
  trigger: GitRuleTrigger;
  repoLinkId: string | null;
  targetBranchGlob: string | null;
  /** Left out unless on, or being turned off: an older server refuses unknown arguments. */
  allowBackward?: boolean;
  action: GitRuleAction;
  enabled: boolean;
};

export type GitRuleCopy = {
  triggers: Record<GitRuleTrigger, string>;
  newRule: string;
  editRule: string;
  add: string;
  save: string;
  when: string;
  repository: string;
  anyRepository: string;
  branch: string;
  branchExample: string;
  /** Why a typed pattern cannot be used, from the validator's English message. */
  branchProblem?(message: string): string;
  thenLabel: string;
  setStatus: string;
  noAction: string;
  status: string;
  selectStatus: string;
  unknownStatus: string;
  unknownRepository: string;
  repositoryUnlinked: string;
  allowBackward: string;
  enabled: string;
};

export const DEFAULT_GIT_RULE_COPY: GitRuleCopy = {
  triggers: {
    all_draft: "All pull requests are drafts",
    any_open: "A pull request is open",
    any_in_review: "A pull request is in review",
    all_closing_merged: "Every closing pull request is merged",
    all_closed_unmerged: "All pull requests closed without merging",
    any_changes_requested: "A pull request has changes requested",
    open_without_changes_requested: "A pull request is open with no changes requested",
    any_approved: "A pull request is approved",
  },
  newRule: "New rule",
  editRule: "Edit rule",
  add: "Add rule",
  save: "Save rule",
  when: "When",
  repository: "Repository",
  anyRepository: "Any repository",
  branch: "Base branch (optional)",
  branchExample: "main or release/*",
  thenLabel: "Then",
  setStatus: "Set status",
  noAction: "No action",
  status: "Status",
  selectStatus: "Select a status",
  unknownStatus: "A status",
  unknownRepository: "An unlinked repository",
  repositoryUnlinked: "This repository is no longer linked. Choose another one.",
  allowBackward: "Can move the issue back",
  enabled: "Enabled",
};

export function GitRuleDialog({
  rule,
  links,
  statuses,
  copy,
  dialog,
  onSubmit,
  onClose,
}: {
  /** The rule being edited, or `null` for a new one. */
  rule: GitRuleDraft | null;
  links: readonly { id: string; repoFullName: string }[];
  /** The team's active statuses, in workflow order. */
  statuses: readonly { id: string; name: string }[];
  copy: GitRuleCopy;
  dialog?: Partial<SettingsDialogCopy>;
  onSubmit(draft: GitRuleDraft): Promise<boolean>;
  onClose(): void;
}) {
  const [trigger, setTrigger] = useState<GitRuleTrigger>(rule?.trigger ?? "any_open");
  const [repoLinkId, setRepoLinkId] = useState(rule?.repoLinkId ?? "");
  const [glob, setGlob] = useState(rule?.targetBranchGlob ?? "");
  const [kind, setKind] = useState<GitRuleAction["kind"]>(rule?.action.kind ?? "set_status");
  const [statusId, setStatusId] = useState(
    rule?.action.kind === "set_status" ? rule.action.statusId : "",
  );
  const [allowBackward, setAllowBackward] = useState(rule?.allowBackward ?? false);
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);

  const globProblem = glob === "" ? null : validateBranchGlob(glob);
  const repoUnlinked = repoLinkId !== "" && !links.some((link) => link.id === repoLinkId);
  const repoOptions = [
    { value: "", label: copy.anyRepository },
    ...links.map((link) => ({ value: link.id, label: link.repoFullName })),
    ...(repoUnlinked ? [{ value: repoLinkId, label: copy.unknownRepository }] : []),
  ];
  const statusOptions = [
    { value: "", label: copy.selectStatus },
    ...statuses.map((row) => ({ value: row.id, label: row.name })),
    ...(statusId === "" || statuses.some((row) => row.id === statusId)
      ? []
      : [{ value: statusId, label: copy.unknownStatus }]),
  ];

  return (
    <SettingsDialog
      title={rule === null ? copy.newRule : copy.editRule}
      submitLabel={rule === null ? copy.add : copy.save}
      canSubmit={globProblem === null && !repoUnlinked && (kind === "no_action" || statusId !== "")}
      onSubmit={() =>
        onSubmit({
          trigger,
          repoLinkId: repoLinkId === "" ? null : repoLinkId,
          targetBranchGlob: glob === "" ? null : glob,
          ...(allowBackward || rule?.allowBackward ? { allowBackward } : {}),
          action: kind === "no_action" ? { kind } : { kind, statusId },
          enabled,
        })
      }
      onClose={onClose}
      {...(dialog === undefined ? {} : { copy: dialog })}
    >
      <Field>
        <FieldTitle>{copy.when}</FieldTitle>
        <ChoiceMenu
          field
          label={copy.when}
          value={trigger}
          options={Object.entries(copy.triggers).map(([value, label]) => ({ value, label }))}
          onChange={(value) => setTrigger(value as GitRuleTrigger)}
        />
      </Field>
      <Field>
        <FieldTitle>{copy.repository}</FieldTitle>
        <ChoiceMenu
          field
          label={copy.repository}
          value={repoLinkId}
          options={repoOptions}
          onChange={setRepoLinkId}
        />
        {repoUnlinked ? <FieldError>{copy.repositoryUnlinked}</FieldError> : null}
      </Field>
      <Field>
        <FieldLabel htmlFor="git-rule-branch">{copy.branch}</FieldLabel>
        <Input
          id="git-rule-branch"
          value={glob}
          spellCheck={false}
          placeholder={copy.branchExample}
          style={styles.mono}
          aria-invalid={globProblem !== null || undefined}
          onChange={(event) => setGlob(event.target.value)}
        />
        {globProblem === null ? null : (
          <FieldError>{copy.branchProblem?.(globProblem) ?? globProblem}</FieldError>
        )}
      </Field>
      <Field>
        <FieldTitle>{copy.thenLabel}</FieldTitle>
        <ChoiceMenu
          field
          label={copy.thenLabel}
          value={kind}
          options={[
            { value: "set_status", label: copy.setStatus },
            { value: "no_action", label: copy.noAction },
          ]}
          onChange={(value) => setKind(value as GitRuleAction["kind"])}
        />
      </Field>
      {kind === "set_status" ? (
        <Field>
          <FieldTitle>{copy.status}</FieldTitle>
          <ChoiceMenu
            field
            label={copy.status}
            value={statusId}
            options={statusOptions}
            onChange={setStatusId}
          />
        </Field>
      ) : null}
      <label {...stylex.props(styles.enabled)}>
        {copy.allowBackward}
        <Switch
          aria-label={copy.allowBackward}
          checked={allowBackward}
          onCheckedChange={(checked) => setAllowBackward(checked)}
        />
      </label>
      {rule === null ? (
        <label {...stylex.props(styles.enabled)}>
          {copy.enabled}
          <Switch
            aria-label={copy.enabled}
            checked={enabled}
            onCheckedChange={(checked) => setEnabled(checked)}
          />
        </label>
      ) : null}
    </SettingsDialog>
  );
}
