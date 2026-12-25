import { useState } from "react";
import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import {
  DEFAULT_BRANCH_TEMPLATE,
  MAX_TEMPLATE_LENGTH,
  formatBranchName,
  validateBranchTemplate,
} from "@rumik/domain/git";
import { useAutoStartOnBranchCopy } from "@rumik/sync-react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, SettingsGroup, SettingsRow, Switch } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import Loader from "@/components/loader";
import { TextSetting, useDraft } from "@/components/settings/text-setting";
import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { errorData, errorMessage } from "@/lib/convex-errors";
import { pageText, settingText } from "@/lib/settings/settings-text";
import type { WorkspaceRole } from "@/hooks/use-workspace";

const styles = stylex.create({
  mono: { fontFamily: v5.fontMono, fontSize: typeScale.label },
  preview: {
    display: "block",
    marginBlockStart: "4px",
    wordBreak: "break-all",
  },
  previewValue: { color: v5.ink, fontFamily: v5.fontMono },
  value: { color: v5.ink2, fontFamily: v5.fontMono, fontSize: typeScale.label },
});

type Details = { issuePrefix: string; branchNameTemplate: string | null };

/** The hint and the live preview of `template`, or of the default when it is blank or invalid. */
function TemplateHint({ template, issuePrefix }: { template: string; issuePrefix: string }) {
  const custom = template.trim();
  const preview = formatBranchName({
    key: `${issuePrefix}-42`,
    title: "Add workspace settings",
    teamKey: "CORE",
    template: custom !== "" && validateBranchTemplate(custom).ok ? custom : undefined,
  });
  return (
    <>
      Uses {"{type}"}, {"{key}"}, {"{KEY}"}, {"{slug}"} and {"{team}"}, and must include {"{key}"}{" "}
      or {"{KEY}"}. A name is cut at 72 characters.
      <span {...stylex.props(styles.preview)}>
        Preview: <code {...stylex.props(styles.previewValue)}>{preview}</code>
      </span>
    </>
  );
}

function BranchTemplateEditor({ workspaceId, details }: { workspaceId: string; details: Details }) {
  const update = useMutation(api.workspaces.updateWorkspace);
  const draft = useDraft(details.branchNameTemplate ?? "");
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const text = settingText("branch-template");

  const typed = draft.value.trim();
  const check = typed === "" ? null : validateBranchTemplate(typed);
  const localError = check === null || check.ok ? null : check.reason;

  const save = async () => {
    if (localError !== null) return;
    const sent = draft.value;
    setSaving(true);
    setServerError(null);
    try {
      await update({ workspaceId, branchNameTemplate: typed === "" ? null : typed });
      draft.saved(sent);
      toast.success("Workspace settings saved");
    } catch (error) {
      const data = errorData(error);
      if (data?.field === "branchNameTemplate") {
        setServerError(data.code === "VALIDATION" ? data.message : errorMessage(error));
      } else {
        toast.error(errorMessage(error));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRow
      settingId="branch-template"
      label={text.label}
      htmlFor="settings-branch-template"
      hint={<TemplateHint template={draft.value} issuePrefix={details.issuePrefix} />}
    >
      <TextSetting
        id="settings-branch-template"
        draft={draft}
        error={localError ?? serverError}
        saving={saving}
        onSave={() => void save()}
        onEdit={() => setServerError(null)}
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
              setServerError(null);
            }}
          >
            Reset to default
          </Button>
        )}
      </TextSetting>
    </SettingsRow>
  );
}

function WorkspaceGroup({ workspaceId, canEdit }: { workspaceId: string; canEdit: boolean }) {
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const branch = settingText("branch-template");
  const prefix = settingText("issue-prefix");

  return (
    <SettingsGroup title="For the workspace" scope="workspace">
      {details.isError ? (
        <SettingsRow label="Could not load workspace settings.">
          <Button type="button" variant="outline" size="sm" onClick={() => void details.refetch()}>
            Try again
          </Button>
        </SettingsRow>
      ) : details.data === undefined ? (
        <Loader />
      ) : (
        <>
          {canEdit ? (
            <BranchTemplateEditor workspaceId={workspaceId} details={details.data} />
          ) : (
            <SettingsRow
              settingId="branch-template"
              label={branch.label}
              hint={
                <TemplateHint
                  template={details.data.branchNameTemplate ?? ""}
                  issuePrefix={details.data.issuePrefix}
                />
              }
            >
              <span {...stylex.props(styles.value)}>
                {details.data.branchNameTemplate ?? DEFAULT_BRANCH_TEMPLATE}
              </span>
            </SettingsRow>
          )}
          <SettingsRow settingId="issue-prefix" label={prefix.label} hint={prefix.hint}>
            <span {...stylex.props(styles.value)}>{details.data.issuePrefix}</span>
          </SettingsRow>
        </>
      )}
    </SettingsGroup>
  );
}

/** One link per team the member can open: admins every team, members their own. */
function TeamWorkflowRow({
  slug,
  workspaceId,
  isAdmin,
}: {
  slug: string;
  workspaceId: string;
  isAdmin: boolean;
}) {
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const text = settingText("team-workflow-links");
  const mine = teams.data?.filter((team) => isAdmin || team.isMember);
  return (
    <SettingsRow
      settingId="team-workflow-links"
      label={text.label}
      hint={mine?.length === 0 ? "You are not in a team yet." : text.hint}
    >
      {mine?.map((team) => (
        <Button
          key={team.teamId}
          variant="outline"
          size="sm"
          render={
            <Link
              to="/w/$slug/team/$teamKey/settings"
              params={{ slug, teamKey: team.key }}
              hash="team-statuses"
            />
          }
        >
          {team.name}
        </Button>
      ))}
    </SettingsRow>
  );
}

/** What the member does with issues, then what the workspace does. */
export function IssuesSettingsPage({
  slug,
  workspaceId,
  role,
}: {
  slug: string;
  workspaceId: string;
  role: WorkspaceRole;
}) {
  const [autoStart, setAutoStart] = useAutoStartOnBranchCopy();
  const startText = settingText("start-on-branch-copy");
  const canEdit = role !== "member";
  return (
    <WebSettingsPage
      page="issues"
      {...(canEdit
        ? {}
        : {
            description: `${pageText("issues").description} Only owners and admins can change the workspace’s values.`,
          })}
    >
      <SettingsGroup title="For you" scope="account">
        <SettingsRow settingId="start-on-branch-copy" label={startText.label} hint={startText.hint}>
          <Switch
            aria-label={startText.label}
            checked={autoStart}
            onCheckedChange={(checked) => setAutoStart(checked)}
          />
        </SettingsRow>
      </SettingsGroup>
      <WorkspaceGroup workspaceId={workspaceId} canEdit={canEdit} />
      <SettingsGroup title="Set by each team" scope="workspace">
        <TeamWorkflowRow slug={slug} workspaceId={workspaceId} isAdmin={canEdit} />
      </SettingsGroup>
    </WebSettingsPage>
  );
}
