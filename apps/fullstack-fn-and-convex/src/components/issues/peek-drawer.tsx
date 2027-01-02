import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { specDocCandidates } from "@rumik/domain/docs";
import { scopeKey } from "@rumik/domain/scope";
import { useDocsExplorer, useSyncEngine, type IssueLeaseView } from "@rumik/sync-react";
import {
  DraftBadge,
  IssueActionsMenu,
  IssueDocsSection,
  IssuePeek,
  IssuePeekActivity,
  IssuePeekAutoStart,
  IssuePeekBody,
  IssuePeekDescription,
  IssuePeekNote,
  IssuePeekProperties,
  IssuePeekTitle,
  IssuePeekHeader,
  IssueSubIssues,
  LeaseChip,
  peekAssigneeOptions,
  peekEstimateOptions,
  peekLabelOptions,
  peekLabelChange,
  peekLabelValue,
  peekPriorityOptions,
  peekProjectOptions,
  type PeekProjectRow,
  peekSprintOptions,
  peekStatusOptions,
  priorityName,
  PEEK_PRIORITIES,
  type IssueMoveTarget,
  type PeekSprintRow,
  type Priority,
  type SubIssue,
} from "@rumik/web-ui";

import { useDocsActions } from "@/components/docs/use-docs-actions";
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
import { docHref, type IssueDocTarget } from "@/lib/docs/docs-nav";
import { useWebCreatableProjectAndLabel } from "./use-creatable-project-label";

const styles = stylex.create({
  muted: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
});

type Patch = {
  title?: string;
  statusId?: string;
  priority?: number;
  assigneeMemberId?: string | null;
  projectId?: string | null;
  sprintId?: string | null;
  labelIds?: string[];
  startDate?: string | null;
  dueDate?: string | null;
  specDocId?: string | null;
  docIds?: string[];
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
  /** Creating a project or label needs the server: false offers no create row while offline. */
  canCreate: boolean;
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
  projects: PeekProjectRow[];
  /**
   * The team's sprints, open first; the Sprint row is shown only when the team has one or the issue
   * is in one. `null` means the sprints are not readable here, so the row is hidden.
   */
  sprints: PeekSprintRow[] | null;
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
  onOpenFull?(): void;
  /** The sheet motion of the drawer (from `useSheetPresence`); empty when it does not animate. */
  motion?: StyleXStyles[];
  leaving?: boolean;
  onTransitionEnd?(event: { target: unknown; currentTarget: unknown }): void;
  /** Copies the issue's branch name (and starts it when `autoStart` is on). */
  onCopyBranch(): void;
  /** The teams the issue can move to (never its own). */
  moveTargets: IssueMoveTarget[];
  onArchive(): void;
  onDelete(): void;
  onMove(teamId: string): void;
  /** Why Archive and Move are unavailable, or `null` when they are on. */
  actionsDisabledReason: string | null;
  /** Why Delete is unavailable, or `null` when it is on. */
  deleteDisabledReason: string | null;
  /** The member's `autoStartOnBranchCopy`. */
  autoStart: boolean;
  onAutoStartChange(value: boolean): void;
  onClose(): void;
  slug?: string;
  teamKey?: string;
  onOpenDoc?: (target: IssueDocTarget, options: { newTab: boolean }) => void;
};

/** The right-hand drawer of `?peek=<key>`: properties, editable title, and the activity list. */
export function PeekDrawer(props: Props) {
  const { issue, onClose, onCopyBranch, motion = [], leaving = false } = props;
  return (
    <IssuePeek motion={motion} leaving={leaving} onTransitionEnd={props.onTransitionEnd}>
      <IssuePeekHeader
        position={props.position}
        {...(props.onPrevious === undefined ? {} : { onPrevious: props.onPrevious })}
        {...(props.onNext === undefined ? {} : { onNext: props.onNext })}
        onCopyLink={props.onCopyLink}
        {...(props.onOpenFull === undefined ? {} : { onOpenFull: props.onOpenFull })}
        onClose={onClose}
      >
        {issue == null ? null : (
          <IssueActionsMenu
            moveTargets={props.moveTargets}
            onArchive={props.onArchive}
            onDelete={props.onDelete}
            deleteDisabled={props.deleteDisabledReason !== null}
            deleteDisabledReason={props.deleteDisabledReason}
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
        <IssuePeekBody>
          <p {...stylex.props(styles.muted)}>Issue not found</p>
        </IssuePeekBody>
      ) : (
        <PeekBody key={issue.id} {...props} issue={issue} />
      )}
    </IssuePeek>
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
  canCreate,
  warm,
  lease,
  canRelease,
  onRelease,
  statuses,
  labels,
  members,
  projects,
  sprints,
  onSave,
  autoStart,
  onAutoStartChange,
  slug,
  teamKey,
  onOpenDoc,
}: Props & { issue: IssueLike }) {
  const view = { ...issue, ...drafted } as IssueLike & Patch;
  const creatable = useWebCreatableProjectAndLabel({
    workspaceId,
    teamId: issue.teamId,
    labelCount: labels.length,
  });
  const priority = (PEEK_PRIORITIES as readonly number[]).includes(view.priority)
    ? (view.priority as Priority)
    : 0;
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
      ? specDocCandidates({
          docs: docs.docs,
          grants: docs.grants,
          folders: docs.folders,
          teamId: issue.teamId,
        })
      : [];
  const teamNames = docs.state === "ready" ? docs.teamNames : {};
  const docActions = useDocsActions(workspaceId);
  const { engine } = useSyncEngine();

  const save = (patch: Patch) => void onSave(issue, patch).catch(() => {});

  const leaseChip =
    lease === null ? null : (
      <LeaseChip
        agentName={lease.agentName}
        expiresAt={lease.expiresAt}
        runUrl={lease.runUrl}
        runUrlMode="link"
        expanded
      />
    );

  return (
    <IssuePeekBody>
      <IssuePeekTitle
        identifier={peekKey}
        title={view.title}
        readOnly={readOnly}
        onCommit={(next) =>
          onSave(issue, { title: next }).then(
            () => true,
            () => false,
          )
        }
      />
      {edited ? <DraftBadge kind="edited" /> : null}
      {readOnly ? (
        <IssuePeekNote>You are not in this team, so you can read it only.</IssuePeekNote>
      ) : null}
      {draftMode ? <IssuePeekNote>Edits go to your private draft.</IssuePeekNote> : null}
      <IssuePeekAutoStart checked={autoStart} onChange={onAutoStartChange} />
      <IssuePeekProperties
        readOnly={readOnly}
        status={{
          value: view.statusId,
          options: peekStatusOptions(statuses),
          onChange: (next) => save({ statusId: next }),
        }}
        priority={{
          value: String(priority),
          options: peekPriorityOptions(),
          onChange: (next) => save({ priority: Number(next) }),
        }}
        assignee={{
          value: view.assigneeMemberId ?? "",
          options: peekAssigneeOptions(members, view.assigneeMemberId ?? null),
          onChange: (next) => save({ assigneeMemberId: next === "" ? null : next }),
        }}
        lease={leaseChip}
        onReleaseLease={canRelease ? () => void onRelease() : undefined}
        labels={{
          value: peekLabelValue(view.labelIds, labels),
          options: peekLabelOptions(labels),
          onChange: (next) => save({ labelIds: peekLabelChange(view.labelIds, labels, next) }),
          onCreate: canCreate ? creatable.onCreateLabel : undefined,
        }}
        project={{
          value: view.projectId ?? "",
          options: peekProjectOptions(projects, view.projectId ?? null),
          onChange: (next) => save({ projectId: next === "" ? null : next }),
          onCreate: canCreate ? creatable.onCreateProject : undefined,
        }}
        sprint={
          sprints === null || (sprints.length === 0 && view.sprintId == null)
            ? undefined
            : {
                value: view.sprintId ?? "",
                options: peekSprintOptions(sprints, view.sprintId ?? null),
                onChange: (next) => save({ sprintId: next === "" ? null : next }),
              }
        }
        dates={{
          startDate: view.startDate ?? null,
          dueDate: view.dueDate ?? null,
          onChange: save,
        }}
        estimate={{
          value: view.estimate == null ? "" : String(view.estimate),
          options: peekEstimateOptions(view.estimate ?? null),
          onChange: (next) => save({ estimate: next === "" ? null : Number(next) }),
        }}
      />
      <IssueDocsSection
        key={issue.id}
        specDocId={view.specDocId ?? null}
        docIds={view.docIds ?? []}
        candidates={specCandidates}
        teamNames={teamNames}
        readOnly={readOnly}
        loading={docs.state !== "ready"}
        teamId={issue.teamId}
        {...(slug === undefined ? {} : { workspaceSlug: slug })}
        create={{
          disabledReason: readOnly
            ? "noAccess"
            : draftMode
              ? "draft"
              : canCreate
                ? null
                : "offline",
          run: async ({ intentId, title }) => {
            const doc = await docActions.createLinkedDoc({
              intentId,
              title,
              scopeKey: scopeKey.team(issue.teamId),
            });
            await engine.syncOnce().catch(() => undefined);
            return doc;
          },
        }}
        docHref={
          slug === undefined
            ? undefined
            : (docId) =>
                docHref(
                  slug,
                  docId,
                  specCandidates.find((candidate) => candidate.id === docId)?.source === "team"
                    ? teamKey
                    : undefined,
                )
        }
        onOpenDoc={(docId, { newTab }) => {
          const target: IssueDocTarget = {
            docId,
            ...(specCandidates.find((candidate) => candidate.id === docId)?.source === "team" &&
            teamKey !== undefined
              ? { teamKey }
              : {}),
          };
          onOpenDoc?.(target, { newTab });
        }}
        onSave={(patch) => onSave(issue, patch)}
      />

      {issue.unsynced === true ? (
        // The server has no body for an issue it has not accepted: the typed description rides the
        // create and appears once the issue syncs.
        <IssuePeekDescription>
          <IssuePeekNote>Description saves when the issue syncs.</IssuePeekNote>
        </IssuePeekDescription>
      ) : (
        <IssuePeekDescription>
          <DescriptionEditor
            workspaceId={workspaceId}
            issueId={issue.id}
            teamId={issue.teamId}
            warm={warm}
            readOnly={readOnly}
          />
        </IssuePeekDescription>
      )}
      <IssueSubIssues issues={subIssues} onOpen={onOpenIssue} />
      <PullRequestsSection
        workspaceId={workspaceId}
        issueId={issue.id}
        skip={issue.unsynced === true}
      />
      {/* The server has no issue to attach a comment to until the create syncs. */}
      {issue.unsynced === true ? null : (
        <CommentList
          workspaceId={workspaceId}
          issueId={issue.id}
          members={members}
          labels={labels}
          documents={specCandidates}
          memberId={docs.state === "ready" ? docs.memberId : null}
          readOnly={readOnly}
        />
      )}

      <IssuePeekActivity
        rows={(activity.data ?? []).map((entry) => ({
          id: String(entry.rev),
          actor: entry.actor.name,
          text: describeChange(entry.kind, entry.patch, {
            statuses,
            members,
            sprints: sprints ?? [],
          }),
          time: formatActivityTime(entry.createdAt),
        }))}
      />
    </IssuePeekBody>
  );
}

/** The clock time of an activity row (`14:05`), in the viewer's locale. */
function formatActivityTime(ms: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
    new Date(ms),
  );
}

/** `created`, or `changed status to In Progress, priority to High`: ids are shown by name. */
function describeChange(
  kind: string,
  patch: unknown,
  lookup: { statuses: StatusRow[]; members: MemberRow[]; sprints: PeekSprintRow[] },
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
    if (field === "sprintId") {
      return value === null || value === undefined
        ? "sprint to none"
        : `sprint to ${lookup.sprints.find((row) => row.id === value)?.label ?? "another sprint"}`;
    }
    return field === "labelIds" ? "labels" : field;
  });
  return parts.length === 0 ? "changed the issue" : `changed ${parts.join(", ")}`;
}
