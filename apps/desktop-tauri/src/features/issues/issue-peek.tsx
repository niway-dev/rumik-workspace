import { useTranslations } from "@rumik/i18n";
import { issueActionLabels, issueActionReasons } from "./issue-action-rules";
import { useDocsExplorer, useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { specDocCandidates } from "@rumik/domain/docs";
import { scopeKey } from "@rumik/domain/scope";
import {
  DraftBadge,
  IssueActionsMenu,
  IssueDocsSection,
  IssuePeek as IssuePeekRoot,
  IssuePeekAutoStart,
  IssuePeekBody,
  IssuePeekDescription,
  IssuePeekHeader,
  IssuePeekNote,
  IssuePeekProperties,
  IssuePeekTitle,
  IssueSubIssues,
  LeaseChip,
  peekAssigneeOptions,
  peekLabelOptions,
  peekLabelChange,
  peekLabelValue,
  peekPriorityOptions,
  peekProjectOptions,
  type PeekProjectRow,
  peekSprintOptions,
  type PeekSprintRow,
  peekStatusOptions,
  type IssuePeekCopy,
  type LeaseChipProps,
  type SubIssue,
  useUiCopy,
} from "@rumik/web-ui";
import { useDesktopTabs } from "@/features/tabs/desktop-tabs-provider";
import { createTabId } from "@/features/tabs/tabs-storage";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { useDocsActions } from "@/features/docs/use-docs-actions";
import { CommentsSection } from "./comments-section";
import { DescriptionSection } from "./description-section";
import { PullRequestsSection } from "./pull-requests-section";
import type { ItemView, StatusView } from "./replica-view";

export type IssuePatch = {
  title?: string;
  statusId?: string;
  priority?: number;
  assigneeMemberId?: string | null;
  labelIds?: string[];
  projectId?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  specDocId?: string | null;
  docIds?: string[];
  sprintId?: string | null;
  /** A board move rank; the peek itself never edits it. */
  sortKey?: string;
};

export type PeekMember = {
  memberId: string;
  displayName: string;
  username?: string | null;
  status?: string;
};
export type PeekLabel = { id: string; name: string; color: string };
export type PeekProject = PeekProjectRow;
/** A team the issue can move to: a warm team other than its own. */
export type PeekMoveTarget = { id: string; name: string; key: string };

const noOpen = () => {};

/**
 * The right-hand peek of one issue, composed from the shared `@rumik/web-ui` parts (the same ones
 * the web peek uses). The title, status, priority, assignee, labels and project change through
 * `onChange` (the screen writes them through the engine); the description is its own editor, saved
 * live (not an outbox item). This file only wires the replica and the outbox to those parts.
 */
export function IssuePeek({
  workspaceId,
  item,
  lease,
  statuses,
  members,
  labels,
  projects,
  sprints,
  onChange,
  onCopyBranch,
  moveTargets,
  onArchive,
  onDelete,
  onMove,
  autoStart,
  onAutoStartChange,
  notice,
  onClose,
  onDescriptionLeave,
  error,
  edited,
  draftMode,
  position,
  onPrevious,
  onNext,
  subIssues = [],
  onOpenIssue,
  onCopyLink,
  onOpenFull,
  onCreateProject,
  onCreateLabel,
  workspaceSlug = null,
}: {
  /** `null` until the workspace row is on this device: a body save needs its id. */
  workspaceId: string | null;
  item: ItemView;
  /** An agent holds the issue: shown read-only, the desktop has no Release action. */
  lease?: LeaseChipProps | null;
  statuses: StatusView[];
  /** The team's members, active and inactive: assignment and comment author names. */
  members: PeekMember[];
  /** The live labels of the workspace and of the issue's team. */
  labels: PeekLabel[];
  /** The live projects of the workspace and of the issue's team. */
  projects: PeekProject[];
  /** The team's sprints, open first; the Sprint row shows only when the team has one. */
  sprints: PeekSprintRow[];
  /** Resolves `false` when the change could not be saved (the screen shows the error). */
  onChange(patch: IssuePatch): void | Promise<boolean>;
  /** Copies the issue's branch name (and starts it when `autoStart` is on). */
  onCopyBranch(): void;
  /** The warm teams other than the issue's own. */
  moveTargets: PeekMoveTarget[];
  /** Archive, move and delete: the screen runs them and closes the peek on success. */
  onArchive(): void;
  onDelete(): void;
  onMove(teamId: string): void;
  /** The member's `autoStartOnBranchCopy`. */
  autoStart: boolean;
  onAutoStartChange(value: boolean): void;
  /** What the last copy did, shown under the title. */
  notice: string | null;
  onClose(): void;
  /** The description section is unmounting: its unsaved text, or `null` when it was clean. */
  onDescriptionLeave?(text: string | null): void;
  /** A failed save, shown above the properties. */
  error: string | null;
  /** The member's private draft changes this issue; the shown values are the drafted ones. */
  edited: boolean;
  /** Draft mode is on: a status or priority change goes to the private draft. */
  draftMode: boolean;
  /** Where the issue sits among the ones the screen lists; `null` hides the stepper. */
  position?: { index: number; total: number } | null;
  /** Steps to the issue above or below it; absent at the ends. */
  onPrevious?(): void;
  onNext?(): void;
  /** The children of the issue, already joined with their statuses; with `onOpenIssue`, they open here. */
  subIssues?: SubIssue[];
  onOpenIssue?(token: string): void;
  /** Copies the web link to the issue; the action is absent unless given. */
  onCopyLink?(): void;
  /** Opens the issue on its team screen; absent when the peek already is there. */
  onOpenFull?(): void;
  /** Creates a project or a label in the issue's team and resolves to its id (the picker selects it). */
  onCreateProject?(name: string): Promise<string>;
  onCreateLabel?(name: string): Promise<string>;
  workspaceSlug?: string | null;
}) {
  const t = useTranslations("issuePeek");
  const online = useSyncStatus().state !== "offline";
  // Archive and move cannot be drafted, and move is never queued: say why the menu is off.
  // Delete is queued in the outbox like any issue write, so being offline does not stop it.
  const { actions: actionsReason, delete: deleteReason } = issueActionReasons(t, {
    draftMode,
    unsynced: item.unsynced,
    workspaceId,
    online,
  });
  // The docs the issue's whole team can read: the server refuses any other `specDocId`.
  const docs = useDocsExplorer();
  const specCandidates =
    docs.state === "ready"
      ? specDocCandidates({
          docs: docs.docs,
          grants: docs.grants,
          folders: docs.folders,
          teamId: item.teamId,
        })
      : [];
  const teamNames = docs.state === "ready" ? docs.teamNames : {};
  const docActions = useDocsActions(workspaceId ?? "");
  const { engine } = useSyncEngine();
  const tabs = useDesktopTabs();
  const openDoc = (docId: string, newTab: boolean) => {
    const candidate = specCandidates.find((entry) => entry.id === docId);
    const location: DesktopLocation = {
      kind: "docs",
      docId,
      tab: "editor",
      ...(candidate?.source === "team" ? { teamId: candidate.teamId ?? item.teamId } : {}),
    };
    if (newTab) {
      tabs.dispatch({ type: "new-tab", location, id: createTabId(), activate: false });
    } else {
      tabs.dispatch({ type: "navigate", location, id: createTabId() });
    }
  };
  const save = (patch: IssuePatch) => void onChange(patch);
  const ui = useUiCopy().issues;
  const words: IssuePeekCopy = {
    ...ui.peek,
    title: t("title"),
    assignee: t("assignee"),
    labels: t("labels"),
    noLabels: t("noLabels"),
    project: t("project"),
    unassigned: t("unassigned"),
    noProject: t("noProject"),
    sprint: t("sprint"),
    noSprint: t("noSprint"),
    archivedSprint: t("archivedSprint"),
  };
  const leaseChip = lease ? <LeaseChip {...lease} runUrlMode="text" expanded /> : undefined;
  // A create is a live write: offline, its row stays visible and says why it is off.
  const createReason = online ? undefined : t("createOffline");

  return (
    <IssuePeekRoot onEscape={onClose}>
      <IssuePeekHeader
        position={position ?? null}
        {...(onPrevious === undefined ? {} : { onPrevious })}
        {...(onNext === undefined ? {} : { onNext })}
        {...(onCopyLink === undefined ? {} : { onCopyLink })}
        {...(onOpenFull === undefined ? {} : { onOpenFull })}
        onClose={onClose}
      >
        <IssueActionsMenu
          moveTargets={moveTargets}
          onArchive={onArchive}
          onMove={onMove}
          onCopyBranch={onCopyBranch}
          // An unsynced issue has no number yet, so no branch name.
          copyBranchDisabled={item.issueKey === null}
          disabled={actionsReason !== null}
          onDelete={onDelete}
          deleteDisabled={deleteReason !== null}
          deleteDisabledReason={deleteReason}
          disabledReason={actionsReason}
          labels={issueActionLabels(t)}
        />
      </IssuePeekHeader>
      <IssuePeekBody>
        <IssuePeekTitle
          identifier={item.issueKey ?? ui.card.unsynced}
          title={item.title}
          label={words.title}
          onCommit={(next) => onChange({ title: next })}
        />
        {edited ? <DraftBadge kind="edited" /> : null}
        {draftMode ? <IssuePeekNote>{t("draftEdits")}</IssuePeekNote> : null}
        {error === null ? null : (
          <IssuePeekNote tone="error" role="alert">
            {error}
          </IssuePeekNote>
        )}
        {notice === null ? null : <IssuePeekNote role="status">{notice}</IssuePeekNote>}
        <IssuePeekAutoStart checked={autoStart} onChange={onAutoStartChange} />
        <IssuePeekProperties
          copy={words}
          status={{
            value: item.statusId,
            options: peekStatusOptions(statuses),
            onChange: (next) => save({ statusId: next }),
          }}
          priority={{
            value: String(item.priority),
            options: peekPriorityOptions(ui.priorities),
            onChange: (next) => save({ priority: Number(next) }),
          }}
          assignee={{
            value: item.assigneeMemberId ?? "",
            options: peekAssigneeOptions(members, item.assigneeMemberId, words),
            onChange: (next) => save({ assigneeMemberId: next === "" ? null : next }),
          }}
          lease={leaseChip}
          labels={{
            value: peekLabelValue(item.labelIds, labels),
            options: peekLabelOptions(labels),
            onChange: (next) => save({ labelIds: peekLabelChange(item.labelIds, labels, next) }),
            onCreate: onCreateLabel,
            createDisabledReason: createReason,
          }}
          project={{
            value: item.projectId ?? "",
            options: peekProjectOptions(projects, item.projectId, words),
            onChange: (next) => save({ projectId: next === "" ? null : next }),
            onCreate: onCreateProject,
            createDisabledReason: createReason,
          }}
          sprint={
            sprints.length === 0 && item.sprintId === null
              ? undefined
              : {
                  value: item.sprintId ?? "",
                  options: peekSprintOptions(sprints, item.sprintId, words),
                  onChange: (next) => save({ sprintId: next === "" ? null : next }),
                }
          }
          dates={{
            startDate: item.startDate,
            dueDate: item.dueDate,
            onChange: save,
          }}
        />
        <IssueDocsSection
          key={item.id}
          specDocId={item.specDocId}
          docIds={item.docIds}
          candidates={specCandidates}
          teamNames={teamNames}
          loading={docs.state !== "ready"}
          teamId={item.teamId}
          {...(workspaceSlug === null ? {} : { workspaceSlug })}
          create={{
            disabledReason: draftMode ? "draft" : online && workspaceId !== null ? null : "offline",
            run: async ({ intentId, title }) => {
              const doc = await docActions.createLinkedDoc({
                intentId,
                title,
                scopeKey: scopeKey.team(item.teamId),
              });
              await engine.syncOnce().catch(() => undefined);
              return doc;
            },
          }}
          onOpenDoc={(docId, { newTab }) => openDoc(docId, newTab)}
          onSave={(patch) => onChange(patch)}
        />
        <IssueSubIssues issues={subIssues} onOpen={onOpenIssue ?? noOpen} />
        {item.unsynced ? (
          // A create the server has not accepted has no body to download or save: the typed
          // description rides the create and appears once the issue syncs.
          <IssuePeekDescription>
            <IssuePeekNote>{t("descriptionOnSync")}</IssuePeekNote>
          </IssuePeekDescription>
        ) : (
          <>
            <IssuePeekDescription>
              <DescriptionSection
                key={item.id}
                workspaceId={workspaceId}
                issueId={item.id}
                teamId={item.teamId}
                onLeave={onDescriptionLeave}
              />
            </IssuePeekDescription>
            <PullRequestsSection workspaceId={workspaceId} issueId={item.id} />
            <CommentsSection
              workspaceId={workspaceId}
              issueId={item.id}
              members={members}
              labels={labels}
              documents={specCandidates}
              memberId={docs.state === "ready" ? docs.memberId : null}
            />
          </>
        )}
      </IssuePeekBody>
    </IssuePeekRoot>
  );
}
