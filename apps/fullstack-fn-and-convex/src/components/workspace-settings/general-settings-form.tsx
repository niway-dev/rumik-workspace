import { useMutation } from "convex/react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import {
  DEFAULT_BRANCH_TEMPLATE,
  MAX_TEMPLATE_LENGTH,
  formatBranchName,
  validateBranchTemplate,
} from "@rumik/domain/git";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, Field, FieldError, FieldLabel, Input } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { controlStyles } from "@/components/auth-shell";
import { TimeZoneField } from "@/components/onboarding/time-zone-field";
import { Actions, List, Mono, Muted, Row, Section } from "@/components/page";
import { errorData, errorMessage } from "@/lib/convex-errors";

const MAX_NAME_LENGTH = 80;

const styles = stylex.create({
  form: {
    display: "flex",
    flexDirection: "column",
    gap: "20px",
    maxWidth: "520px",
  },
  fieldStack: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  templateRow: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
  },
  templateInput: {
    flex: "1 1 auto",
    minWidth: 0,
  },
  previewBox: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "6px 10px",
    justifyContent: "space-between",
    paddingBlock: "8px",
    paddingInline: "12px",
  },
  previewLabel: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    letterSpacing: "0.04em",
    textTransform: "uppercase",
  },
  previewValue: {
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    wordBreak: "break-all",
  },
  rowLabel: {
    color: v5.ink2,
    flexShrink: 0,
    width: "160px",
  },
});

export type GeneralSettingsFormProps = {
  workspaceId: string;
  canEdit: boolean;
  workspace: {
    name: string;
    slug: string;
    issuePrefix: string;
    timezone: string;
    branchNameTemplate: string | null;
  };
};

type EditableField = "name" | "timezone" | "branchNameTemplate";
type FieldIssue = { field: EditableField; message: string };

function validateNameLocal(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "Workspace name is required.";
  if (trimmed.length > MAX_NAME_LENGTH) {
    return `Workspace name must be ${MAX_NAME_LENGTH} characters or fewer.`;
  }
  return null;
}

export function GeneralSettingsForm({ workspaceId, canEdit, workspace }: GeneralSettingsFormProps) {
  const updateWorkspace = useMutation(api.workspaces.updateWorkspace);
  const [deviceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

  const [baseline, setBaseline] = useState(() => ({
    name: workspace.name,
    timezone: workspace.timezone,
    branchNameTemplate: workspace.branchNameTemplate,
  }));
  const [name, setName] = useState(workspace.name);
  const [timezone, setTimezone] = useState(workspace.timezone);
  const [templateInput, setTemplateInput] = useState(workspace.branchNameTemplate ?? "");
  const [saving, setSaving] = useState(false);
  const [serverIssue, setServerIssue] = useState<FieldIssue | null>(null);

  if (!canEdit) {
    return (
      <>
        <Section title="Workspace">
          <Muted>Only workspace owners and admins can edit workspace settings.</Muted>
          <List>
            <Row>
              <span {...stylex.props(styles.rowLabel)}>Name</span>
              <span>{workspace.name}</span>
            </Row>
            <Row>
              <span {...stylex.props(styles.rowLabel)}>URL slug</span>
              <Mono>/{workspace.slug}</Mono>
            </Row>
            <Row>
              <span {...stylex.props(styles.rowLabel)}>Issue prefix</span>
              <Mono>{workspace.issuePrefix}</Mono>
            </Row>
            <Row>
              <span {...stylex.props(styles.rowLabel)}>Time zone</span>
              <Mono>{workspace.timezone}</Mono>
            </Row>
            <Row>
              <span {...stylex.props(styles.rowLabel)}>Branch template</span>
              <Mono>{workspace.branchNameTemplate ?? DEFAULT_BRANCH_TEMPLATE}</Mono>
            </Row>
          </List>
        </Section>
      </>
    );
  }

  const trimmedName = name.trim();
  const trimmedTemplate = templateInput.trim();
  const normalizedTemplate = trimmedTemplate === "" ? null : trimmedTemplate;

  const localNameError = validateNameLocal(name);
  const templateCheck =
    normalizedTemplate === null
      ? { ok: true as const }
      : validateBranchTemplate(normalizedTemplate);
  const localTemplateError = templateCheck.ok ? null : templateCheck.reason;

  const nameError = localNameError ?? (serverIssue?.field === "name" ? serverIssue.message : null);
  const timezoneError = serverIssue?.field === "timezone" ? serverIssue.message : null;
  const templateError =
    localTemplateError ??
    (serverIssue?.field === "branchNameTemplate" ? serverIssue.message : null);

  // Compare against the values the form opened with (or last saved) so a live edit by another
  // admin never turns an untouched field into a dirty diff that silently overwrites their change.
  const nameChanged = trimmedName !== baseline.name;
  const timezoneChanged = timezone !== baseline.timezone;
  const templateChanged = normalizedTemplate !== (baseline.branchNameTemplate ?? null);
  const dirty = nameChanged || timezoneChanged || templateChanged;
  const valid = localNameError === null && localTemplateError === null && timezone.trim() !== "";

  const previewBranch = formatBranchName({
    key: `${workspace.issuePrefix}-42`,
    title: "Add workspace settings",
    teamKey: "CORE",
    template: templateCheck.ok && normalizedTemplate !== null ? normalizedTemplate : undefined,
  });

  const clearServerIssue = (field: EditableField) =>
    setServerIssue((current) => (current?.field === field ? null : current));

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!dirty || !valid || saving) return;

    setSaving(true);
    setServerIssue(null);
    try {
      await updateWorkspace({
        workspaceId,
        ...(nameChanged ? { name: trimmedName } : {}),
        ...(timezoneChanged ? { timezone } : {}),
        ...(templateChanged ? { branchNameTemplate: normalizedTemplate } : {}),
      });
      setBaseline((current) => ({
        name: nameChanged ? trimmedName : current.name,
        timezone: timezoneChanged ? timezone : current.timezone,
        branchNameTemplate: templateChanged ? normalizedTemplate : current.branchNameTemplate,
      }));
      if (nameChanged) setName(trimmedName);
      if (templateChanged) setTemplateInput(normalizedTemplate ?? "");
      toast.success("Workspace settings saved");
    } catch (error) {
      const data = errorData(error);
      const field = data?.field;
      if (field === "name" || field === "timezone" || field === "branchNameTemplate") {
        setServerIssue({
          field,
          message: data?.code === "VALIDATION" ? data.message : errorMessage(error),
        });
      } else {
        toast.error(errorMessage(error));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Section title="Workspace">
        <form onSubmit={(event) => void onSubmit(event)} {...stylex.props(styles.form)}>
          <div {...stylex.props(styles.fieldStack)}>
            <Field>
              <FieldLabel htmlFor="general-workspace-name">Workspace name</FieldLabel>
              <Input
                id="general-workspace-name"
                required
                aria-invalid={nameError !== null || undefined}
                style={controlStyles.input}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  clearServerIssue("name");
                }}
              />
              {nameError !== null ? <FieldError>{nameError}</FieldError> : null}
            </Field>
          </div>

          <div {...stylex.props(styles.fieldStack)}>
            <Field>
              <FieldLabel htmlFor="general-workspace-timezone">Time zone</FieldLabel>
              <TimeZoneField
                id="general-workspace-timezone"
                value={timezone}
                deviceZone={deviceZone}
                onValueChange={(zone) => {
                  setTimezone(zone);
                  clearServerIssue("timezone");
                }}
              />
              {timezoneError !== null ? <FieldError>{timezoneError}</FieldError> : null}
            </Field>
            <p {...stylex.props(controlStyles.hint)}>
              Default time zone for workspace schedules and members who haven&apos;t set a personal
              time zone.
            </p>
          </div>

          <div {...stylex.props(styles.fieldStack)}>
            <Field>
              <FieldLabel htmlFor="general-branch-template">Branch name template</FieldLabel>
              <div {...stylex.props(styles.templateRow)}>
                <Input
                  id="general-branch-template"
                  maxLength={MAX_TEMPLATE_LENGTH}
                  placeholder={DEFAULT_BRANCH_TEMPLATE}
                  spellCheck={false}
                  aria-invalid={templateError !== null || undefined}
                  style={[controlStyles.input, controlStyles.mono, styles.templateInput]}
                  value={templateInput}
                  onChange={(event) => {
                    setTemplateInput(event.target.value);
                    clearServerIssue("branchNameTemplate");
                  }}
                />
                {templateInput !== "" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={saving}
                    onClick={() => {
                      setTemplateInput("");
                      clearServerIssue("branchNameTemplate");
                    }}
                  >
                    Reset to default
                  </Button>
                ) : null}
              </div>
              {templateError !== null ? <FieldError>{templateError}</FieldError> : null}
            </Field>
            <p {...stylex.props(controlStyles.hint)}>
              Leave blank for the default <Mono>{DEFAULT_BRANCH_TEMPLATE}</Mono>. Must include{" "}
              <Mono>{"{key}"}</Mono> or <Mono>{"{KEY}"}</Mono>. Supported placeholders:{" "}
              <Mono>{"{type}"}</Mono>, <Mono>{"{key}"}</Mono>, <Mono>{"{KEY}"}</Mono>,{" "}
              <Mono>{"{slug}"}</Mono>, <Mono>{"{team}"}</Mono>.
            </p>
            <div {...stylex.props(styles.previewBox)}>
              <span {...stylex.props(styles.previewLabel)}>Preview</span>
              <code {...stylex.props(styles.previewValue)}>{previewBranch}</code>
            </div>
          </div>

          <Actions>
            <Button type="submit" size="sm" disabled={!dirty || !valid || saving}>
              {saving ? "Saving..." : "Save changes"}
            </Button>
          </Actions>
        </form>
      </Section>

      <Section title="Identity">
        <Muted>URL slug and issue prefix are fixed when a workspace is created.</Muted>
        <List>
          <Row>
            <span {...stylex.props(styles.rowLabel)}>URL slug</span>
            <Mono>/{workspace.slug}</Mono>
          </Row>
          <Row>
            <span {...stylex.props(styles.rowLabel)}>Issue prefix</span>
            <Mono>{workspace.issuePrefix}</Mono>
          </Row>
        </List>
      </Section>
    </>
  );
}
