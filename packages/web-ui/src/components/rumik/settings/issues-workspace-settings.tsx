/**
 * The workspace's values on the Issues page: the branch name template and the issue prefix.
 * Owners and admins edit the template, members read it. Plain props, no app.
 */
import {
  DEFAULT_BRANCH_TEMPLATE,
  MAX_TEMPLATE_LENGTH,
  formatBranchName,
  validateBranchTemplate,
} from "@rumik/domain/git";
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useState } from "react";

import { Button } from "../../ui/button";
import { SettingsGroup, SettingsRow, useSettingText } from "./settings-page";
import { SettingsLine } from "./settings-states";
import { TextSetting, useDraft, type FieldSaveResult } from "./text-setting";

const styles = stylex.create({
  preview: {
    display: "block",
    marginBlockStart: "4px",
    wordBreak: "break-all",
  },
  previewValue: { color: v5.ink, fontFamily: v5.fontMono },
  value: {
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: typeScale.label,
    overflowWrap: "anywhere",
  },
  retry: { paddingBlockEnd: "14px", paddingInline: "16px" },
});

export type IssuesWorkspaceSettingsCopy = {
  group: string;
  loading: string;
  loadError: string;
  retry: string;
  templateHint: string;
  preview: string;
  sampleTitle: string;
  reset: string;
  save: string;
  saving: string;
  /** Why a typed template cannot be used, from the validator's English reason. */
  templateProblem?(reason: string): string;
};

export const DEFAULT_ISSUES_WORKSPACE_COPY: IssuesWorkspaceSettingsCopy = {
  group: "For the workspace",
  loading: "Loading...",
  loadError: "Could not load workspace settings.",
  retry: "Try again",
  templateHint:
    "Uses {type}, {key}, {KEY}, {slug} and {team}, and must include {key} or {KEY}. A name is cut at 72 characters.",
  preview: "Preview:",
  sampleTitle: "Add workspace settings",
  reset: "Reset to default",
  save: "Save",
  saving: "Saving…",
};

export type IssuesWorkspaceSettingsProps = {
  /** `undefined` while loading. */
  details: { issuePrefix: string; branchNameTemplate: string | null } | undefined;
  failed?: boolean;
  onRetry(): void;
  canEdit: boolean;
  /** `null` restores the default. */
  onSaveTemplate(template: string | null): Promise<FieldSaveResult>;
  copy?: Partial<IssuesWorkspaceSettingsCopy>;
};

/** The hint and the live preview of `template`, or of the default when it is blank or invalid. */
function TemplateHint({
  template,
  issuePrefix,
  copy,
}: {
  template: string;
  issuePrefix: string;
  copy: IssuesWorkspaceSettingsCopy;
}) {
  const custom = template.trim();
  const preview = formatBranchName({
    key: `${issuePrefix}-42`,
    title: copy.sampleTitle,
    teamKey: "CORE",
    template: custom !== "" && validateBranchTemplate(custom).ok ? custom : undefined,
  });
  return (
    <>
      {copy.templateHint}
      <span {...stylex.props(styles.preview)}>
        {copy.preview} <code {...stylex.props(styles.previewValue)}>{preview}</code>
      </span>
    </>
  );
}

function TemplateEditor({
  stored,
  issuePrefix,
  onSaveTemplate,
  copy,
}: {
  stored: string;
  issuePrefix: string;
  onSaveTemplate: IssuesWorkspaceSettingsProps["onSaveTemplate"];
  copy: IssuesWorkspaceSettingsCopy;
}) {
  const setting = useSettingText();
  const draft = useDraft(stored);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const typed = draft.value.trim();
  const check = typed === "" ? null : validateBranchTemplate(typed);
  const invalid =
    check === null || check.ok ? null : (copy.templateProblem?.(check.reason) ?? check.reason);

  const save = async () => {
    if (invalid !== null) return;
    const sent = draft.value;
    setSaving(true);
    setRefusal(null);
    const refused = await onSaveTemplate(typed === "" ? null : typed);
    setSaving(false);
    if (refused === null) draft.saved(sent);
    else if (refused !== false) setRefusal(refused);
  };

  return (
    <SettingsRow
      settingId="branch-template"
      label={setting("branch-template").label}
      htmlFor="settings-branch-template"
      hint={<TemplateHint template={draft.value} issuePrefix={issuePrefix} copy={copy} />}
    >
      <TextSetting
        id="settings-branch-template"
        draft={draft}
        error={invalid ?? refusal}
        saving={saving}
        saveLabel={copy.save}
        savingLabel={copy.saving}
        onSave={() => void save()}
        onEdit={() => setRefusal(null)}
        width="240px"
        mono
        maxLength={MAX_TEMPLATE_LENGTH}
        placeholder={DEFAULT_BRANCH_TEMPLATE}
      >
        {draft.value === "" ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => {
              draft.change("");
              setRefusal(null);
            }}
          >
            {copy.reset}
          </Button>
        )}
      </TextSetting>
    </SettingsRow>
  );
}

export function IssuesWorkspaceSettings(props: IssuesWorkspaceSettingsProps) {
  const setting = useSettingText();
  const copy = { ...DEFAULT_ISSUES_WORKSPACE_COPY, ...props.copy };
  const { details, canEdit } = props;
  return (
    <SettingsGroup title={copy.group} scope="workspace">
      {props.failed ? (
        <>
          <SettingsLine>{copy.loadError}</SettingsLine>
          <div {...stylex.props(styles.retry)}>
            <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
              {copy.retry}
            </Button>
          </div>
        </>
      ) : details === undefined ? (
        <SettingsLine loading>{copy.loading}</SettingsLine>
      ) : (
        <>
          {canEdit ? (
            <TemplateEditor
              stored={details.branchNameTemplate ?? ""}
              issuePrefix={details.issuePrefix}
              onSaveTemplate={props.onSaveTemplate}
              copy={copy}
            />
          ) : (
            <SettingsRow
              settingId="branch-template"
              label={setting("branch-template").label}
              hint={
                <TemplateHint
                  template={details.branchNameTemplate ?? ""}
                  issuePrefix={details.issuePrefix}
                  copy={copy}
                />
              }
            >
              <span {...stylex.props(styles.value)}>
                {details.branchNameTemplate ?? DEFAULT_BRANCH_TEMPLATE}
              </span>
            </SettingsRow>
          )}
          <SettingsRow settingId="issue-prefix" {...setting("issue-prefix")}>
            <span {...stylex.props(styles.value)}>{details.issuePrefix}</span>
          </SettingsRow>
        </>
      )}
    </SettingsGroup>
  );
}
