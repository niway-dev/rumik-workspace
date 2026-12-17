import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { StyleXStyles } from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { specDocCandidates } from "@rumik/domain/docs";
import { useDocsExplorer, type IssueLeaseView } from "@rumik/sync-react";
import {
  Avatar,
  Button,
  ChipPicker,
  DraftBadge,
  IssueActionsMenu,
  IssueDateFields,
  IssuePeekHeader,
  IssueSpecDocPicker,
  IssueSubIssues,
  LeaseChip,
  PriorityIcon,
  StatusGlyph,
  priorityName,
  type ChipOption,
  type IssueMoveTarget,
  type Priority,
  type SubIssue,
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
import { useWebCreatableProjectAndLabel } from "./use-creatable-project-label";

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
  // While it leaves, the drawer no longer takes the pointer or the focus.
  leaving: { pointerEvents: "none" },
  key: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  labelDot: { borderRadius: "50%", flexShrink: 0, height: "6px", width: "6px" },
  autoStart: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
  },
  body: { display: "flex", flexDirection: "column", gap: "16px", padding: "20px" },
  titleBlock: { display: "flex", flexDirection: "column", gap: "8px" },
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
    alignItems: "center",
    display: "grid",
    gap: "2px 12px",
    gridTemplateColumns: "76px minmax(0, 1fr)",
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
    minHeight: "28px",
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
/** The points an estimate offers; an estimate outside it (set by an agent or an import) is kept and shown. */
const ESTIMATES = [1, 2, 3, 5, 8] as const;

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
  estimate?: number | null;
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
  /** Where the issue sits among the ones the screen lists (zero-based index); `null` when it is not among them. */
  position: { index: number; total: number } | null;
  /** Steps to the issue above or below it; absent at the ends. */
  onPrevious?(): void;
  onNext?(): void;
  /** The children of the issue (`parentIssueId`), already joined with their statuses. */
  subIssues: SubIssue[];
  /** Opens a sub-issue in the peek. */
  onOpenIssue(token: string): void;
  /** Copies the URL of the open peek. */
  onCopyLink(): void;
  /** Copies the issue's key. */
  onCopyId(): void;
  /** The sheet motion of the drawer (from `useSheetPresence`); empty when it does not animate. */
  motion?: StyleXStyles[];
  leaving?: boolean;
  onTransitionEnd?(event: { target: unknown; currentTarget: unknown }): void;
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
  const { issue, onClose, onCopyBranch, motion = [], leaving = false } = props;
  return (
    <aside
      aria-label="Issue peek"
      // While it leaves the drawer is inert: it takes no focus and no pointer, and a screen reader
      // does not land in a panel that is going away (`aria-hidden` over a focused button is invalid).
      inert={leaving}
      onTransitionEnd={props.onTransitionEnd}
      {...stylex.props(styles.drawer, ...motion, leaving && styles.leaving)}
    >
      <IssuePeekHeader
        position={props.position}
        {...(props.onPrevious === undefined ? {} : { onPrevious: props.onPrevious })}
        {...(props.onNext === undefined ? {} : { onNext: props.onNext })}
        onCopyLink={props.onCopyLink}
        onClose={onClose}
      >
        {issue == null ? null : (
          <IssueActionsMenu
            moveTargets={props.moveTargets}
            onArchive={props.onArchive}
            onMove={props.onMove}
            onCopyLink={props.onCopyLink}
            onCopyId={props.onCopyId}
            onCopyBranch={onCopyBranch}
            // A draft issue has no number yet, so no branch name.
            copyBranchDisabled={issue.key === null}
            copyIdDisabled={issue.key === null}
            disabled={props.actionsDisabledReason !== null}
            disabledReason={props.actionsDisabledReason}
          />
        )}
      </IssuePeekHeader>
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
  peekKey,
  subIssues,
  onOpenIssue,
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
  const creatable = useWebCreatableProjectAndLabel({
    workspaceId,
    teamId: issue.teamId,
    labelCount: labels.length,
  });
  const priority = (PRIORITIES as readonly number[]).includes(view.priority)
    ? (view.priority as Priority)
    : 0;
  const statusOptions: ChipOption[] = statuses.map((row) => ({
    value: row.id,
    label: row.name,
    icon: (
      <StatusGlyph
        category={row.category}
        label={row.name}
        specReview={row.name === "Spec Review"}
      />
    ),
  }));
  const priorityOptions: ChipOption[] = PRIORITIES.map((value) => ({
    value: String(value),
    label: priorityName(value),
    icon: <PriorityIcon priority={value} />,
  }));
  const assigneeOptions: ChipOption[] = [
    { value: "", label: "Unassigned", icon: <Avatar name={null} /> },
    ...members
      .filter((member) => member.status === "active" || member.memberId === view.assigneeMemberId)
      .map((member) => ({
        value: member.memberId,
        label: member.displayName,
        icon: <Avatar name={member.displayName} />,
      })),
    // An assignee the member list no longer has would render a blank chip.
    ...(view.assigneeMemberId == null ||
    members.some((member) => member.memberId === view.assigneeMemberId)
      ? []
      : [
          {
            value: view.assigneeMemberId,
            label: "Former member",
            icon: <Avatar name={null} />,
          },
        ]),
  ];
  const labelOptions: ChipOption[] = labels.map((label) => ({
    value: label.id,
    label: label.name,
    icon: (
      <span
        aria-hidden
        style={{ backgroundColor: label.color }}
        {...stylex.props(styles.labelDot)}
      />
    ),
  }));
  const projectOptions: ChipOption[] = [
    { value: "", label: "No project" },
    ...projects.map((row) => ({ value: row.id, label: row.name })),
    // An archived project is not listed any more: keep naming it rather than a blank chip.
    ...(view.projectId == null || projects.some((row) => row.id === view.projectId)
      ? []
      : [{ value: view.projectId, label: "Archived project" }]),
  ];
  const estimateOptions: ChipOption[] = [
    { value: "", label: "No estimate" },
    ...[...new Set([...ESTIMATES, ...(view.estimate == null ? [] : [view.estimate])])]
      .sort((a, b) => a - b)
      .map((points) => ({ value: String(points), label: `${points} pt` })),
  ];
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
      <div {...stylex.props(styles.titleBlock)}>
        <span {...stylex.props(styles.key)}>{peekKey}</span>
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
      </div>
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
          <ChipPicker
            variant="property"
            label="Status"
            searchPlaceholder="Change status to…"
            options={statusOptions}
            value={view.statusId}
            disabled={readOnly}
            onChange={(next) => next !== view.statusId && save({ statusId: next })}
          />
        </dd>

        <dt {...stylex.props(styles.label)}>Priority</dt>
        <dd {...stylex.props(styles.value)}>
          <ChipPicker
            variant="property"
            label="Priority"
            searchPlaceholder="Change priority to…"
            options={priorityOptions}
            value={String(priority)}
            disabled={readOnly}
            onChange={(next) => Number(next) !== priority && save({ priority: Number(next) })}
          />
        </dd>

        <dt {...stylex.props(styles.label)}>Assignee</dt>
        <dd {...stylex.props(styles.value)}>
          <ChipPicker
            variant="property"
            label="Assignee"
            searchPlaceholder="Assign to…"
            options={assigneeOptions}
            value={view.assigneeMemberId ?? ""}
            disabled={readOnly}
            onChange={(next) =>
              next !== (view.assigneeMemberId ?? "") &&
              save({ assigneeMemberId: next === "" ? null : next })
            }
          />
        </dd>

        <dt {...stylex.props(styles.label)}>Labels</dt>
        <dd {...stylex.props(styles.value)}>
          <ChipPicker
            multiple
            variant="property"
            label="Labels"
            emptyText="No labels"
            searchPlaceholder="Change labels…"
            options={labelOptions}
            value={view.labelIds.filter((id) => labels.some((label) => label.id === id))}
            disabled={readOnly}
            onCreate={creatable.onCreateLabel}
            createLabel={(name) => `+ Create label "${name}"`}
            onChange={(next) => save({ labelIds: next })}
          />
        </dd>

        <dt {...stylex.props(styles.label)}>Project</dt>
        <dd {...stylex.props(styles.value)}>
          <ChipPicker
            variant="property"
            label="Project"
            searchPlaceholder="Move to project…"
            options={projectOptions}
            value={view.projectId ?? ""}
            disabled={readOnly}
            onCreate={creatable.onCreateProject}
            createLabel={(name) => `+ Create project "${name}"`}
            onChange={(next) =>
              next !== (view.projectId ?? "") && save({ projectId: next === "" ? null : next })
            }
          />
        </dd>

        <dt {...stylex.props(styles.label)}>Dates</dt>
        <dd {...stylex.props(styles.value)}>
          <IssueDateFields
            variant="chip"
            startDate={view.startDate ?? null}
            dueDate={view.dueDate ?? null}
            disabled={readOnly}
            onChange={save}
          />
        </dd>

        <dt {...stylex.props(styles.label)}>Estimate</dt>
        <dd {...stylex.props(styles.value)}>
          <ChipPicker
            variant="property"
            label="Estimate"
            searchPlaceholder="Set estimate…"
            options={estimateOptions}
            value={view.estimate == null ? "" : String(view.estimate)}
            disabled={readOnly}
            onChange={(next) => save({ estimate: next === "" ? null : Number(next) })}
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
      <IssueSubIssues issues={subIssues} onOpen={onOpenIssue} />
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
