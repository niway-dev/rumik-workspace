import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import * as stylex from "@stylexjs/stylex";
import { GitBranch, X } from "lucide-react";
import { useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { specDocCandidates } from "@rumik/domain/docs";
import {
  COPY_BRANCH_SHORTCUT_LABEL,
  useDocsExplorer,
  type IssueLeaseView,
} from "@rumik/sync-react";
import {
  Avatar,
  Button,
  Chip,
  DraftBadge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IssueActionsMenu,
  IssueDateFields,
  IssueSpecDocPicker,
  LeaseChip,
  PriorityIcon,
  StatusGlyph,
  priorityName,
  type IssueMoveTarget,
  type Priority,
} from "@rumik/web-ui";

import { CommentList } from "./comment-list";
import { PullRequestsSection } from "./pull-requests-section";
import { DescriptionEditor } from "./description-editor";
import {
  memberName,
  type IssueLike,
  type LabelRow,
  type MemberRow,
  type StatusRow,
} from "@/lib/issue-board";
import { describeMove } from "@/lib/issue-move-activity";

const styles = stylex.create({
  drawer: {
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: "0 1 480px",
    flexDirection: "column",
    minWidth: "320px",
    overflowY: "auto",
  },
  head: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "8px",
    height: "44px",
    justifyContent: "space-between",
    paddingInline: "16px",
  },
  key: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  headActions: { alignItems: "center", display: "flex", gap: "4px" },
  autoStart: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
  },
  body: { display: "flex", flexDirection: "column", gap: "16px", padding: "20px" },
  titleInput: {
    backgroundColor: { ":hover": v5.hov, ":focus": v5.surf, default: "transparent" },
    borderColor: { ":focus": v5.line2, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "18px",
    fontWeight: 500,
    padding: "4px 6px",
    width: "100%",
  },
  props: {
    display: "grid",
    gap: "8px 12px",
    gridTemplateColumns: "92px 1fr",
    margin: 0,
  },
  label: { alignItems: "center", color: v5.ink3, display: "flex", fontSize: "12.5px", margin: 0 },
  value: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    fontSize: "13px",
    gap: "6px",
    margin: 0,
  },
  muted: { color: v5.ink2, fontSize: "12.5px", margin: 0 },
  lease: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  sectionTitle: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  activity: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  activityRow: { color: v5.ink2, fontSize: "12.5px" },
  seq: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px", marginRight: "6px" },
});

const PRIORITIES = [0, 1, 2, 3, 4] as const;

type Patch = {
  title?: string;
  statusId?: string;
  priority?: number;
  assigneeMemberId?: string | null;
  projectId?: string | null;
  labelIds?: string[];
  startDate?: string | null;
  dueDate?: string | null;
  specDocId?: string | null;
};

type Props = {
  workspaceId: string;
  peekKey: string;
  /** `undefined` while loading, `null` when the key does not resolve to a readable issue. */
  issue: IssueLike | null | undefined;
  /** The merged `update` ops of the open draft on this issue (empty when none). */
  drafted: Record<string, unknown>;
  edited: boolean;
  draftMode: boolean;
  /** An admin outside the team: every property is shown and none is editable. */
  readOnly: boolean;
  /** The issue is in a team the member is in: its body comes from the sync engine. */
  warm: boolean;
  /** The agent that holds this issue, from the replica's `issueLease` row; `null` when none. */
  lease: IssueLeaseView | null;
  /** The caller may force-release: an admin, the team's lead or the delegating member. */
  canRelease: boolean;
  onRelease(): Promise<void>;
  statuses: StatusRow[];
  labels: LabelRow[];
  members: MemberRow[];
  projects: { id: string; name: string }[];
  onSave(issue: IssueLike, patch: Patch): Promise<void>;
  /** Copies the issue's branch name (and starts it when `autoStart` is on). */
  onCopyBranch(): void;
  /** The teams the issue can move to (never its own). */
  moveTargets: IssueMoveTarget[];
  onArchive(): void;
  onMove(teamId: string): void;
  /** Why Archive and Move are unavailable, or `null` when they are on. */
  actionsDisabledReason: string | null;
  /** The member's `autoStartOnBranchCopy`. */
  autoStart: boolean;
  onAutoStartChange(value: boolean): void;
  onClose(): void;
};

/** The right-hand drawer of `?peek=<key>`: properties, editable title, and the activity list. */
export function PeekDrawer(props: Props) {
  const { peekKey, issue, onClose, onCopyBranch } = props;
  return (
    <aside aria-label="Issue peek" {...stylex.props(styles.drawer)}>
      <div {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.key)}>{peekKey}</span>
        <span {...stylex.props(styles.headActions)}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Copy branch name"
            title={`Copy branch name (${COPY_BRANCH_SHORTCUT_LABEL})`}
            // A draft issue has no number yet, so no branch name.
            disabled={issue == null || issue.key === null}
            onClick={onCopyBranch}
          >
            <GitBranch size={16} aria-hidden />
          </Button>
          {issue == null ? null : (
            <IssueActionsMenu
              moveTargets={props.moveTargets}
              onArchive={props.onArchive}
              onMove={props.onMove}
              disabled={props.actionsDisabledReason !== null}
              disabledReason={props.actionsDisabledReason}
            />
          )}
          <Button variant="ghost" size="icon-sm" aria-label="Close peek" onClick={onClose}>
            <X size={16} aria-hidden />
          </Button>
        </span>
      </div>
      {issue === undefined ? null : issue === null ? (
        <div {...stylex.props(styles.body)}>
          <p {...stylex.props(styles.muted)}>Issue not found</p>
        </div>
      ) : (
        <PeekBody key={issue.id} {...props} issue={issue} />
      )}
    </aside>
  );
}

function PeekBody({
  workspaceId,
  issue,
  drafted,
  edited,
  draftMode,
  readOnly,
  warm,
  lease,
  canRelease,
  onRelease,
  statuses,
  labels,
  members,
  projects,
  onSave,
  autoStart,
  onAutoStartChange,
}: Props & { issue: IssueLike }) {
  const view = { ...issue, ...drafted } as IssueLike & Patch;
  const status = statuses.find((row) => row.id === view.statusId);
  const priority = (PRIORITIES as readonly number[]).includes(view.priority)
    ? (view.priority as Priority)
    : 0;
  const assignee = memberName(members, view.assigneeMemberId ?? null);
  const project = projects.find((row) => row.id === view.projectId);
  // The server does not know an unsynced issue yet: asking for its activity would throw NOT_FOUND.
  const activity = useQuery(
    convexQuery(
      api.issues.listIssueActivity,
      issue.unsynced === true ? "skip" : { workspaceId, issueId: issue.id },
    ),
  );

  // The docs the issue's whole team can read: the server refuses any other `specDocId`.
  const docs = useDocsExplorer();
  const specCandidates =
    docs.state === "ready"
      ? specDocCandidates({ docs: docs.docs, grants: docs.grants, teamId: issue.teamId })
      : [];

  const [title, setTitle] = useState(view.title);
  const [synced, setSynced] = useState(view.title);
  if (synced !== view.title) {
    // The live or drafted title changed under us (another tab, a publish): follow it.
    setSynced(view.title);
    setTitle(view.title);
  }
  const commitTitle = () => {
    const next = title.trim();
    if (next === "" || next === view.title) {
      setTitle(view.title);
      return;
    }
    void onSave(issue, { title: next }).catch(() => setTitle(view.title));
  };

  const save = (patch: Patch) => void onSave(issue, patch).catch(() => {});

  return (
    <div {...stylex.props(styles.body)}>
      <input
        aria-label="Title"
        value={title}
        maxLength={500}
        readOnly={readOnly}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={commitTitle}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.currentTarget.blur();
          } else if (event.key === "Escape" && title !== view.title) {
            // First Esc cancels the edit; a second one (nothing left to cancel) closes the drawer.
            event.stopPropagation();
            setTitle(view.title);
          }
        }}
        {...stylex.props(styles.titleInput)}
      />
      {edited ? <DraftBadge kind="edited" /> : null}
      {readOnly ? (
        <p {...stylex.props(styles.muted)}>You are not in this team, so you can read it only.</p>
      ) : null}
      {draftMode ? <p {...stylex.props(styles.muted)}>Edits go to your private draft.</p> : null}
      {lease === null ? null : (
        <div {...stylex.props(styles.lease)}>
          <LeaseChip
            agentName={lease.agentName}
            expiresAt={lease.expiresAt}
            runUrl={lease.runUrl}
            runUrlMode="link"
            expanded
          />
          {canRelease ? (
            <Button variant="outline" size="sm" onClick={() => void onRelease()}>
              Release lease
            </Button>
          ) : null}
        </div>
      )}
      <label {...stylex.props(styles.autoStart)}>
        <input
          type="checkbox"
          checked={autoStart}
          onChange={(event) => onAutoStartChange(event.target.checked)}
        />
        Start the issue when I copy its branch name
      </label>
      <dl {...stylex.props(styles.props)}>
        <dt {...stylex.props(styles.label)}>Status</dt>
        <dd {...stylex.props(styles.value)}>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="sm" aria-label="Status" disabled={readOnly} />}
            >
              {status ? (
                <StatusGlyph
                  category={status.category}
                  label={status.name}
                  specReview={status.name === "Spec Review"}
                />
              ) : null}
              {status?.name ?? "Unknown"}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {statuses.map((row) => (
                <DropdownMenuItem
                  key={row.id}
                  onClick={() => row.id !== view.statusId && save({ statusId: row.id })}
                >
                  {row.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </dd>

        <dt {...stylex.props(styles.label)}>Priority</dt>
        <dd {...stylex.props(styles.value)}>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="sm" aria-label="Priority" disabled={readOnly} />
              }
            >
              <PriorityIcon priority={priority} />
              {priorityName(priority)}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {PRIORITIES.map((value) => (
                <DropdownMenuItem
                  key={value}
                  onClick={() => value !== priority && save({ priority: value })}
                >
                  {priorityName(value)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </dd>

        <dt {...stylex.props(styles.label)}>Assignee</dt>
        <dd {...stylex.props(styles.value)}>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="sm" aria-label="Assignee" disabled={readOnly} />
              }
            >
              <Avatar name={assignee} />
              {assignee ?? "Unassigned"}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => save({ assigneeMemberId: null })}>
                Unassigned
              </DropdownMenuItem>
              {members
                .filter((member) => member.status === "active")
                .map((member) => (
                  <DropdownMenuItem
                    key={member.memberId}
                    onClick={() => save({ assigneeMemberId: member.memberId })}
                  >
                    {member.displayName}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </dd>

        <dt {...stylex.props(styles.label)}>Labels</dt>
        <dd {...stylex.props(styles.value)}>
          {view.labelIds.flatMap((id) => {
            const label = labels.find((row) => row.id === id);
            return label
              ? [
                  <Chip key={id} dotColor={label.color}>
                    {label.name}
                  </Chip>,
                ]
              : [];
          })}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="sm" aria-label="Edit labels" disabled={readOnly} />
              }
            >
              Edit
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {labels.map((label) => {
                const on = view.labelIds.includes(label.id);
                return (
                  <DropdownMenuItem
                    key={label.id}
                    onClick={() =>
                      save({
                        labelIds: on
                          ? view.labelIds.filter((id) => id !== label.id)
                          : [...view.labelIds, label.id],
                      })
                    }
                  >
                    {on ? "✓ " : ""}
                    {label.name}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </dd>

        <dt {...stylex.props(styles.label)}>Project</dt>
        <dd {...stylex.props(styles.value)}>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="sm" aria-label="Project" disabled={readOnly} />}
            >
              {project?.name ?? "No project"}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => save({ projectId: null })}>
                No project
              </DropdownMenuItem>
              {projects.map((row) => (
                <DropdownMenuItem key={row.id} onClick={() => save({ projectId: row.id })}>
                  {row.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </dd>

        <dt {...stylex.props(styles.label)}>Dates</dt>
        <dd {...stylex.props(styles.value)}>
          <IssueDateFields
            startDate={view.startDate ?? null}
            dueDate={view.dueDate ?? null}
            disabled={readOnly}
            onChange={save}
          />
        </dd>

        <dt {...stylex.props(styles.label)}>Spec</dt>
        <dd {...stylex.props(styles.value)}>
          <IssueSpecDocPicker
            value={view.specDocId ?? null}
            candidates={specCandidates}
            disabled={readOnly || docs.state !== "ready"}
            onChange={(docId) => save({ specDocId: docId })}
          />
        </dd>
      </dl>

      {issue.unsynced === true ? (
        // The server has no body for an issue it has not accepted: the typed description rides the
        // create and appears once the issue syncs.
        <>
          <h2 {...stylex.props(styles.sectionTitle)}>Description</h2>
          <p {...stylex.props(styles.muted)}>Description saves when the issue syncs.</p>
        </>
      ) : (
        <DescriptionEditor
          workspaceId={workspaceId}
          issueId={issue.id}
          teamId={issue.teamId}
          warm={warm}
          readOnly={readOnly}
        />
      )}
      <PullRequestsSection
        workspaceId={workspaceId}
        issueId={issue.id}
        skip={issue.unsynced === true}
      />
      <CommentList
        workspaceId={workspaceId}
        issueId={issue.id}
        members={members}
        labels={labels}
        documents={specCandidates}
        memberId={docs.state === "ready" ? docs.memberId : null}
        readOnly={readOnly}
      />

      <h2 {...stylex.props(styles.sectionTitle)}>Activity</h2>
      <ul {...stylex.props(styles.activity)}>
        {(activity.data ?? []).map((entry) => (
          <li key={entry.rev} {...stylex.props(styles.activityRow)}>
            <span {...stylex.props(styles.seq)}>{entry.rev}</span>
            {entry.actor.name} {describeChange(entry.kind, entry.patch, { statuses, members })}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** `created`, or `changed status to In Progress, priority to High`: ids are shown by name. */
function describeChange(
  kind: string,
  patch: unknown,
  lookup: { statuses: StatusRow[]; members: MemberRow[] },
): string {
  if (kind === "create") return "created the issue";
  if (kind === "archive") return "archived the issue";
  if (kind === "move") return describeMove(patch);
  if (typeof patch !== "object" || patch === null) return "changed the issue";
  const parts = Object.entries(patch as Record<string, unknown>).map(([field, value]) => {
    if (field === "statusId") {
      return `status to ${lookup.statuses.find((row) => row.id === value)?.name ?? "another status"}`;
    }
    if (field === "assigneeMemberId") {
      return value === null || value === undefined
        ? "assignee to none"
        : `assignee to ${memberName(lookup.members, String(value))}`;
    }
    if (field === "priority") return `priority to ${priorityName(Number(value) as Priority)}`;
    if (field === "projectId") return value === null ? "project to none" : "project";
    return field === "labelIds" ? "labels" : field;
  });
  return parts.length === 0 ? "changed the issue" : `changed ${parts.join(", ")}`;
}
