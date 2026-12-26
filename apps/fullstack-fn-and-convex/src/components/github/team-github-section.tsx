import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { useId, useState } from "react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import { Button, Checkbox, Chip, Field, FieldLabel, Input } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { validateBranchGlob } from "@rumik/domain/git";

import { Actions, FormRow, Grow, List, Muted, NativeSelect, Row, Section } from "@/components/page";
import { errorMessage } from "@/lib/convex-errors";

type Trigger =
  | "all_draft"
  | "any_open"
  | "any_in_review"
  | "all_closing_merged"
  | "all_closed_unmerged";

const styles = stylex.create({
  check: { alignItems: "center", display: "inline-flex", gap: "6px" },
});

export const TRIGGER_LABEL: Record<Trigger, string> = {
  all_draft: "All pull requests are drafts",
  any_open: "A pull request is open",
  any_in_review: "A pull request is in review",
  all_closing_merged: "Every closing pull request is merged",
  all_closed_unmerged: "All pull requests closed without merging",
};

const TRIGGERS = Object.keys(TRIGGER_LABEL) as Trigger[];

type Props = { workspaceId: string; teamId: string; canManage: boolean; canRead: boolean };
type StatusRow = { id: string; name: string; position: number; archivedAt?: number };

async function attempt(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    toast.error(errorMessage(error));
    return false;
  }
}

/**
 * The team's GitHub settings: the repositories whose pull requests move its issues, and the
 * glob rules that decide how. Anyone who can read the team sees them; an admin or a team lead
 * edits. Rules only move an issue forward, so none of this can drag work backwards.
 */
export function TeamGitHubSection({ workspaceId, teamId, canManage, canRead }: Props) {
  const setup = useQuery(
    convexQuery(api.github.getSetupStatus, canRead ? { workspaceId } : "skip"),
  );
  if (!canRead || setup.data === undefined) return null;
  if (setup.data.installation === null) {
    return (
      <Section title="GitHub">
        <Muted>
          GitHub is not connected for this workspace. The workspace owner installs the App in
          Settings → Integrations.
        </Muted>
      </Section>
    );
  }
  return <TeamGitHub workspaceId={workspaceId} teamId={teamId} canManage={canManage} />;
}

function TeamGitHub({ workspaceId, teamId, canManage }: Omit<Props, "canRead">) {
  const links = useQuery(convexQuery(api.github.listRepoLinks, { workspaceId, teamId }));
  const available = useQuery(
    convexQuery(api.github.listAvailableRepos, canManage ? { workspaceId } : "skip"),
  );
  const link = useMutation(api.github.linkRepo);
  const unlink = useMutation(api.github.unlinkRepo);
  const refresh = useMutation(api.github.refreshInstallationRepos);
  const [candidate, setCandidate] = useState("");

  const linked = links.data ?? [];
  const linkedIds = new Set(linked.map((row) => row.repoExternalId));
  const choices = (available.data ?? []).filter((repo) => !linkedIds.has(repo.repoExternalId));

  return (
    <>
      <Section title="GitHub repositories">
        {links.data === undefined ? null : linked.length === 0 ? (
          <Muted>
            No repository is linked. Pull requests only move this team&apos;s issues once their
            repository is linked here.
          </Muted>
        ) : (
          <List>
            {linked.map((row) => (
              <Row key={row.id}>
                <Grow>{row.repoFullName}</Grow>
                <Muted>{row.defaultBranch}</Muted>
                {canManage ? (
                  <Actions>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Unlink ${row.repoFullName}`}
                      onClick={() =>
                        void attempt(() => unlink({ workspaceId, repoLinkId: row.id }))
                      }
                    >
                      Unlink
                    </Button>
                  </Actions>
                ) : null}
              </Row>
            ))}
          </List>
        )}
        {canManage ? (
          <FormRow
            onSubmit={() => {
              if (candidate === "") return;
              void attempt(async () => {
                await link({ workspaceId, teamId, repoExternalId: candidate });
                setCandidate("");
              });
            }}
          >
            <NativeSelect
              aria-label="Repository to link"
              value={candidate}
              onChange={(event) => setCandidate(event.target.value)}
            >
              <option value="">
                {available.data === undefined
                  ? "Loading…"
                  : choices.length === 0
                    ? "No repository to link"
                    : "Select a repository"}
              </option>
              {choices.map((repo) => (
                <option key={repo.repoExternalId} value={repo.repoExternalId}>
                  {repo.repoFullName}
                  {repo.isPrivate ? " (private)" : ""}
                </option>
              ))}
            </NativeSelect>
            <Button type="submit" size="sm" disabled={candidate === ""}>
              Link repository
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                void attempt(async () => {
                  await refresh({ workspaceId });
                  toast.success("Refreshing the repository list from GitHub");
                })
              }
            >
              Refresh repos
            </Button>
          </FormRow>
        ) : null}
      </Section>
      {links.data === undefined ? null : (
        <RulesSection
          workspaceId={workspaceId}
          teamId={teamId}
          canManage={canManage}
          links={linked}
        />
      )}
    </>
  );
}

function RulesSection({
  workspaceId,
  teamId,
  canManage,
  links,
}: Omit<Props, "canRead"> & { links: { id: string; repoFullName: string }[] }) {
  const rules = useQuery(convexQuery(api.github.listRules, { workspaceId, teamId }));
  const statuses = useQuery(convexQuery(api.statuses.listStatuses, { workspaceId, teamId }));
  const create = useMutation(api.github.createRule);
  const update = useMutation(api.github.updateRule);
  const archive = useMutation(api.github.archiveRule);
  const seed = useMutation(api.github.seedDefaultRules);

  const [trigger, setTrigger] = useState<Trigger>("any_open");
  const [actionKind, setActionKind] = useState<"set_status" | "no_action">("set_status");
  const [statusId, setStatusId] = useState("");
  const [repoLinkId, setRepoLinkId] = useState("");
  const [glob, setGlob] = useState("");
  const [enabled, setEnabled] = useState(true);
  const enabledId = useId();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTrigger, setEditTrigger] = useState<Trigger>("any_open");
  const [editActionKind, setEditActionKind] = useState<"set_status" | "no_action">("set_status");
  const [editStatusId, setEditStatusId] = useState("");
  const [editRepoLinkId, setEditRepoLinkId] = useState("");
  const [editGlob, setEditGlob] = useState("");

  const teamStatuses = ((statuses.data ?? []) as StatusRow[])
    .filter((row) => row.archivedAt === undefined)
    .sort((a, b) => a.position - b.position);
  const statusName = (id: string) => teamStatuses.find((row) => row.id === id)?.name ?? "A status";
  const repoName = (id: string | null) =>
    id === null
      ? "Any linked repository"
      : (links.find((row) => row.id === id)?.repoFullName ?? "A repository");

  const globProblem = glob === "" ? null : validateBranchGlob(glob);
  const canAdd =
    globProblem === null &&
    (actionKind === "no_action" || (actionKind === "set_status" && statusId !== ""));

  const editGlobProblem = editGlob === "" ? null : validateBranchGlob(editGlob);
  const canSaveEdit =
    editGlobProblem === null &&
    (editActionKind === "no_action" || (editActionKind === "set_status" && editStatusId !== ""));

  const rows = rules.data ?? [];

  const startEdit = (rule: (typeof rows)[number]) => {
    setEditingId(rule.id);
    setEditTrigger(rule.trigger);
    setEditRepoLinkId(rule.repoLinkId ?? "");
    setEditGlob(rule.targetBranchGlob ?? "");
    if (rule.action.kind === "set_status") {
      setEditActionKind("set_status");
      setEditStatusId(rule.action.statusId);
    } else {
      setEditActionKind("no_action");
      setEditStatusId("");
    }
  };

  return (
    <Section title="GitHub automation rules">
      {rules.data === undefined ? null : rows.length === 0 ? (
        <Muted>
          No rules. Without them a pull request never moves an issue. Linking the team&apos;s first
          repository adds the defaults.
        </Muted>
      ) : (
        <List>
          {rows.map((rule) =>
            canManage && editingId === rule.id ? (
              <Row key={rule.id}>
                <Grow>
                  <FormRow
                    onSubmit={() => {
                      if (!canSaveEdit) return;
                      void attempt(async () => {
                        await update({
                          workspaceId,
                          ruleId: rule.id,
                          patch: {
                            trigger: editTrigger,
                            repoLinkId: editRepoLinkId === "" ? null : editRepoLinkId,
                            targetBranchGlob: editGlob === "" ? null : editGlob,
                            action:
                              editActionKind === "no_action"
                                ? { kind: "no_action" }
                                : { kind: "set_status", statusId: editStatusId },
                          },
                        });
                        setEditingId(null);
                      });
                    }}
                  >
                    <Field>
                      <FieldLabel htmlFor={`edit-trigger-${rule.id}`}>Edit when</FieldLabel>
                      <NativeSelect
                        id={`edit-trigger-${rule.id}`}
                        value={editTrigger}
                        onChange={(event) => setEditTrigger(event.target.value as Trigger)}
                      >
                        {TRIGGERS.map((value) => (
                          <option key={value} value={value}>
                            {TRIGGER_LABEL[value]}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`edit-repo-${rule.id}`}>Edit repository</FieldLabel>
                      <NativeSelect
                        id={`edit-repo-${rule.id}`}
                        value={editRepoLinkId}
                        onChange={(event) => setEditRepoLinkId(event.target.value)}
                      >
                        <option value="">Any linked repository</option>
                        {links.map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.repoFullName}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`edit-glob-${rule.id}`}>
                        Edit base branch (optional)
                      </FieldLabel>
                      <Input
                        id={`edit-glob-${rule.id}`}
                        value={editGlob}
                        placeholder="main or release/*"
                        aria-invalid={editGlobProblem !== null}
                        onChange={(event) => setEditGlob(event.target.value)}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`edit-action-${rule.id}`}>Edit then</FieldLabel>
                      <NativeSelect
                        id={`edit-action-${rule.id}`}
                        value={editActionKind}
                        onChange={(event) =>
                          setEditActionKind(event.target.value as "set_status" | "no_action")
                        }
                      >
                        <option value="set_status">Set status</option>
                        <option value="no_action">No action</option>
                      </NativeSelect>
                    </Field>
                    {editActionKind === "set_status" ? (
                      <Field>
                        <FieldLabel htmlFor={`edit-status-${rule.id}`}>Edit status</FieldLabel>
                        <NativeSelect
                          id={`edit-status-${rule.id}`}
                          value={editStatusId}
                          onChange={(event) => setEditStatusId(event.target.value)}
                        >
                          <option value="">Select a status</option>
                          {teamStatuses.map((row) => (
                            <option key={row.id} value={row.id}>
                              {row.name}
                            </option>
                          ))}
                        </NativeSelect>
                      </Field>
                    ) : null}
                    <Button type="submit" size="sm" disabled={!canSaveEdit}>
                      Save rule
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setEditingId(null)}
                    >
                      Cancel
                    </Button>
                  </FormRow>
                  {editGlobProblem === null ? null : <Muted>{editGlobProblem}</Muted>}
                </Grow>
              </Row>
            ) : (
              <Row key={rule.id}>
                <Grow>
                  {TRIGGER_LABEL[rule.trigger]}
                  <Muted>
                    {repoName(rule.repoLinkId)}
                    {rule.targetBranchGlob === null
                      ? ""
                      : ` · base branch ${rule.targetBranchGlob}`}
                  </Muted>
                </Grow>
                <Chip>
                  {rule.action.kind === "no_action"
                    ? "No action"
                    : `Set status: ${statusName(rule.action.statusId)}`}
                </Chip>
                {canManage ? (
                  <Actions>
                    <label {...stylex.props(styles.check)}>
                      <Checkbox
                        aria-label={`Enable ${TRIGGER_LABEL[rule.trigger]}`}
                        checked={rule.enabled}
                        onCheckedChange={(checked) =>
                          void attempt(() =>
                            update({
                              workspaceId,
                              ruleId: rule.id,
                              patch: { enabled: checked },
                            }),
                          )
                        }
                      />{" "}
                      Enabled
                    </label>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Edit rule ${TRIGGER_LABEL[rule.trigger]}`}
                      onClick={() => startEdit(rule)}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Archive rule ${TRIGGER_LABEL[rule.trigger]}`}
                      onClick={() => void attempt(() => archive({ workspaceId, ruleId: rule.id }))}
                    >
                      Archive
                    </Button>
                  </Actions>
                ) : (
                  <Muted>{rule.enabled ? "Enabled" : "Disabled"}</Muted>
                )}
              </Row>
            ),
          )}
        </List>
      )}

      {canManage ? (
        <>
          {rows.length === 0 && rules.data !== undefined ? (
            <div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void attempt(async () => {
                    const { created } = await seed({ workspaceId, teamId });
                    toast.success(
                      created === 0 ? "The team already has rules" : "Default rules added",
                    );
                  })
                }
              >
                Add default rules
              </Button>
            </div>
          ) : null}
          <FormRow
            onSubmit={() => {
              if (!canAdd) return;
              void attempt(async () => {
                await create({
                  workspaceId,
                  teamId,
                  trigger,
                  action:
                    actionKind === "no_action"
                      ? { kind: "no_action" }
                      : { kind: "set_status", statusId },
                  enabled,
                  ...(repoLinkId === "" ? {} : { repoLinkId }),
                  ...(glob === "" ? {} : { targetBranchGlob: glob }),
                });
                setGlob("");
                setRepoLinkId("");
              });
            }}
          >
            <Field>
              <FieldLabel htmlFor="rule-trigger">When</FieldLabel>
              <NativeSelect
                id="rule-trigger"
                value={trigger}
                onChange={(event) => setTrigger(event.target.value as Trigger)}
              >
                {TRIGGERS.map((value) => (
                  <option key={value} value={value}>
                    {TRIGGER_LABEL[value]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="rule-repo">Repository</FieldLabel>
              <NativeSelect
                id="rule-repo"
                value={repoLinkId}
                onChange={(event) => setRepoLinkId(event.target.value)}
              >
                <option value="">Any linked repository</option>
                {links.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.repoFullName}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="rule-glob">Base branch (optional)</FieldLabel>
              <Input
                id="rule-glob"
                value={glob}
                placeholder="main or release/*"
                aria-invalid={globProblem !== null}
                onChange={(event) => setGlob(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="rule-action">Then</FieldLabel>
              <NativeSelect
                id="rule-action"
                value={actionKind}
                onChange={(event) =>
                  setActionKind(event.target.value as "set_status" | "no_action")
                }
              >
                <option value="set_status">Set status</option>
                <option value="no_action">No action</option>
              </NativeSelect>
            </Field>
            {actionKind === "set_status" ? (
              <Field>
                <FieldLabel htmlFor="rule-status">Status</FieldLabel>
                <NativeSelect
                  id="rule-status"
                  value={statusId}
                  onChange={(event) => setStatusId(event.target.value)}
                >
                  <option value="">Select a status</option>
                  {teamStatuses.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            ) : null}
            <label id={enabledId} htmlFor={`${enabledId}-box`} {...stylex.props(styles.check)}>
              <Checkbox
                id={`${enabledId}-box`}
                aria-labelledby={enabledId}
                checked={enabled}
                onCheckedChange={setEnabled}
              />
              Enabled
            </label>
            <Button type="submit" size="sm" disabled={!canAdd}>
              Add rule
            </Button>
          </FormRow>
          {globProblem === null ? null : <Muted>{globProblem}</Muted>}
          <Muted>
            A rule moves an issue only forward, and an issue that is completed or canceled never
            moves. Rules react when a pull request changes, so a status you set by hand stays put.
          </Muted>
        </>
      ) : null}
    </Section>
  );
}
