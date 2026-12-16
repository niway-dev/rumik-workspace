import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { specDocCandidates } from "@rumik/domain/docs";
import { useTranslations } from "@rumik/i18n";
import { COPY_BRANCH_SHORTCUT_LABEL, useDocsExplorer, useSyncStatus } from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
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
  type LeaseChipProps,
  type Priority,
} from "@rumik/web-ui";
import { CommentsSection } from "./comments-section";
import { DescriptionSection } from "./description-section";
import { PullRequestsSection } from "./pull-requests-section";
import type { ItemView, StatusView } from "./replica-view";

const styles = stylex.create({
  drawer: {
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: "0 0 380px",
    flexDirection: "column",
    minWidth: 0,
    overflowY: "auto",
  },
  head: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexShrink: 0,
    gap: "8px",
    height: "44px",
    justifyContent: "space-between",
    paddingInline: "16px",
  },
  key: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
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
  props: { display: "grid", gap: "8px 12px", gridTemplateColumns: "84px 1fr", margin: 0 },
  label: { alignItems: "center", color: v5.ink3, display: "flex", fontSize: "12.5px", margin: 0 },
  value: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    fontSize: "13px",
    gap: "6px",
    margin: 0,
  },
  sectionTitle: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  error: { color: v5.danger, fontSize: "12.5px", margin: 0 },
  muted: { color: v5.ink2, fontSize: "12.5px", margin: 0 },
  headActions: { alignItems: "center", display: "flex", gap: "4px" },
  autoStart: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
  },
});

const PRIORITIES: Priority[] = [0, 1, 2, 3, 4];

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
  /** A board move rank; the peek itself never edits it. */
  sortKey?: string;
};

export type PeekMember = { memberId: string; displayName: string };
export type PeekLabel = { id: string; name: string; color: string };
export type PeekProject = { id: string; name: string };
/** A team the issue can move to: a warm team other than its own. */
export type PeekMoveTarget = { id: string; name: string; key: string };

/**
 * The right-hand peek of one issue. The title, status, priority, assignee, labels and project
 * change through `onChange` (the screen writes them through the engine); the description is its
 * own editor, saved live (not an outbox item).
 */
export function IssuePeek({
  workspaceId,
  item,
  lease,
  statuses,
  members,
  labels,
  projects,
  onChange,
  onCopyBranch,
  moveTargets,
  onArchive,
  onMove,
  autoStart,
  onAutoStartChange,
  notice,
  onClose,
  onDescriptionLeave,
  error,
  edited,
  draftMode,
}: {
  /** `null` until the workspace row is on this device: a body save needs its id. */
  workspaceId: string | null;
  item: ItemView;
  /** An agent holds the issue: shown read-only, the desktop has no Release action. */
  lease?: LeaseChipProps | null;
  statuses: StatusView[];
  /** The active members an issue can be assigned to. */
  members: PeekMember[];
  /** The live labels of the workspace and of the issue's team. */
  labels: PeekLabel[];
  /** The live projects of the workspace and of the issue's team. */
  projects: PeekProject[];
  /** Resolves `false` when the change could not be saved (the screen shows the error). */
  onChange(patch: IssuePatch): void | Promise<boolean>;
  /** Copies the issue's branch name (and starts it when `autoStart` is on). */
  onCopyBranch(): void;
  /** The warm teams other than the issue's own. */
  moveTargets: PeekMoveTarget[];
  /** Archive and move are live changes: the screen runs them and closes the peek on success. */
  onArchive(): void;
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
}) {
  const t = useTranslations("issuePeek");
  const online = useSyncStatus().state !== "offline";
  // Archive and move cannot be drafted, and move is never queued: say why the menu is off.
  const actionsReason = draftMode
    ? t("actions.draftMode")
    : item.unsynced
      ? t("actions.unsynced")
      : workspaceId === null
        ? t("actions.noWorkspace")
        : !online
          ? t("actions.offline")
          : null;
  const [title, setTitle] = useState(item.title);
  const [syncedTitle, setSyncedTitle] = useState(item.title);
  if (syncedTitle !== item.title) {
    // The live or drafted title changed under us (another device, a publish): follow it.
    setSyncedTitle(item.title);
    setTitle(item.title);
  }
  const commitTitle = () => {
    const next = title.trim();
    if (next === "" || next === item.title) {
      setTitle(item.title);
      return;
    }
    void Promise.resolve(onChange({ title: next })).then((saved) => {
      if (saved === false) setTitle(item.title);
    });
  };
  const assigneeName = item.assigneeName ?? t("unassigned");
  const projectName = item.projectName ?? t("noProject");
  // The docs the issue's whole team can read: the server refuses any other `specDocId`.
  const docs = useDocsExplorer();
  const specCandidates =
    docs.state === "ready"
      ? specDocCandidates({ docs: docs.docs, grants: docs.grants, teamId: item.teamId })
      : [];
  return (
    <aside
      aria-label="Issue peek"
      onKeyDown={(event) => {
        // The menus portal out of the drawer but bubble through it: their own Esc is not ours.
        const target = event.target as HTMLElement;
        if (event.key === "Escape" && !event.defaultPrevented && !target.closest('[role="menu"]')) {
          onClose();
        }
      }}
      {...stylex.props(styles.drawer)}
    >
      <div {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.key)}>{item.issueKey ?? "DRAFT"}</span>
        <span {...stylex.props(styles.headActions)}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Copy branch name"
            title={`Copy branch name (${COPY_BRANCH_SHORTCUT_LABEL})`}
            // A DRAFT issue has no number yet, so no branch name.
            disabled={item.issueKey === null}
            onClick={onCopyBranch}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              aria-hidden
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            >
              <circle cx="3.5" cy="3" r="1.5" />
              <circle cx="3.5" cy="11" r="1.5" />
              <circle cx="10.5" cy="5" r="1.5" />
              <path d="M3.5 4.5v5M10.5 6.5c0 2.5-7 1-7 3" />
            </svg>
          </Button>
          <IssueActionsMenu
            moveTargets={moveTargets}
            onArchive={onArchive}
            onMove={onMove}
            disabled={actionsReason !== null}
            disabledReason={actionsReason}
            labels={{
              menu: t("actions.menu"),
              archive: t("actions.archive"),
              moveTo: (name, key) => t("actions.moveTo", { name, key }),
              noTeams: t("actions.noTeams"),
            }}
          />
          <Button variant="ghost" size="icon-sm" aria-label="Close peek" onClick={onClose}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              aria-hidden
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            >
              <path d="M3 3l8 8M11 3l-8 8" />
            </svg>
          </Button>
        </span>
      </div>
      <div {...stylex.props(styles.body)}>
        <input
          aria-label={t("title")}
          value={title}
          maxLength={500}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={commitTitle}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.currentTarget.blur();
            } else if (event.key === "Escape" && title !== item.title) {
              // The first Esc cancels the edit; a second one (nothing left to cancel) closes the peek.
              event.stopPropagation();
              setTitle(item.title);
            }
          }}
          {...stylex.props(styles.titleInput)}
        />
        {edited ? <DraftBadge kind="edited" /> : null}
        {draftMode ? <p {...stylex.props(styles.muted)}>Edits go to your private draft.</p> : null}
        {error === null ? null : (
          <p role="alert" {...stylex.props(styles.error)}>
            {error}
          </p>
        )}
        {notice === null ? null : (
          <p role="status" {...stylex.props(styles.muted)}>
            {notice}
          </p>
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
                render={
                  <Button variant="ghost" size="sm" aria-label={`Status: ${item.statusName}`} />
                }
              >
                <StatusGlyph
                  category={item.statusCategory}
                  label={item.statusName}
                  specReview={item.specReview}
                />
                {item.statusName}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {statuses.map((status) => (
                  <DropdownMenuItem
                    key={status.id}
                    onClick={() => status.id !== item.statusId && onChange({ statusId: status.id })}
                  >
                    {status.name}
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
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Priority: ${priorityName(item.priority)}`}
                  />
                }
              >
                <PriorityIcon priority={item.priority} />
                {priorityName(item.priority)}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {PRIORITIES.map((value) => (
                  <DropdownMenuItem
                    key={value}
                    onClick={() => value !== item.priority && onChange({ priority: value })}
                  >
                    {priorityName(value)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </dd>

          {lease ? (
            <>
              <dt {...stylex.props(styles.label)}>Held by</dt>
              <dd {...stylex.props(styles.value)}>
                <LeaseChip {...lease} runUrlMode="text" expanded />
              </dd>
            </>
          ) : null}

          <dt {...stylex.props(styles.label)}>{t("assignee")}</dt>
          <dd {...stylex.props(styles.value)}>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t("assigneeValue", { name: assigneeName })}
                  />
                }
              >
                <Avatar name={item.assigneeName} />
                {assigneeName}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem
                  onClick={() =>
                    item.assigneeMemberId !== null && void onChange({ assigneeMemberId: null })
                  }
                >
                  {t("unassigned")}
                </DropdownMenuItem>
                {members.map((member) => (
                  <DropdownMenuItem
                    key={member.memberId}
                    onClick={() =>
                      member.memberId !== item.assigneeMemberId &&
                      void onChange({ assigneeMemberId: member.memberId })
                    }
                  >
                    {member.displayName}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </dd>

          <dt {...stylex.props(styles.label)}>Dates</dt>
          <dd {...stylex.props(styles.value)}>
            <IssueDateFields
              startDate={item.startDate}
              dueDate={item.dueDate}
              onChange={onChange}
            />
          </dd>

          <dt {...stylex.props(styles.label)}>Spec</dt>
          <dd {...stylex.props(styles.value)}>
            <IssueSpecDocPicker
              value={item.specDocId}
              candidates={specCandidates}
              disabled={docs.state !== "ready"}
              onChange={(docId) => onChange({ specDocId: docId })}
            />
          </dd>

          <dt {...stylex.props(styles.label)}>{t("labels")}</dt>
          <dd {...stylex.props(styles.value)}>
            {item.labels.length === 0 ? (
              <span {...stylex.props(styles.muted)}>{t("noLabels")}</span>
            ) : (
              item.labels.map((label, index) => (
                <Chip key={`${label.name}-${index}`} dotColor={label.color}>
                  {label.name}
                </Chip>
              ))
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="ghost" size="sm" aria-label={t("editLabels")} />}
              >
                {t("editLabelsButton")}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {labels.map((label) => {
                  const on = item.labelIds.includes(label.id);
                  return (
                    <DropdownMenuItem
                      key={label.id}
                      onClick={() =>
                        void onChange({
                          labelIds: on
                            ? item.labelIds.filter((id) => id !== label.id)
                            : [...item.labelIds, label.id],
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

          <dt {...stylex.props(styles.label)}>{t("project")}</dt>
          <dd {...stylex.props(styles.value)}>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t("projectValue", { name: projectName })}
                  />
                }
              >
                {projectName}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem
                  onClick={() => item.projectId !== null && void onChange({ projectId: null })}
                >
                  {t("noProject")}
                </DropdownMenuItem>
                {projects.map((project) => (
                  <DropdownMenuItem
                    key={project.id}
                    onClick={() =>
                      project.id !== item.projectId && void onChange({ projectId: project.id })
                    }
                  >
                    {project.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </dd>
        </dl>

        {item.unsynced ? (
          // A create the server has not accepted has no body to download or save: the typed
          // description rides the create and appears once the issue syncs.
          <>
            <h3 {...stylex.props(styles.sectionTitle)}>Description</h3>
            <p {...stylex.props(styles.muted)}>Description saves when the issue syncs.</p>
          </>
        ) : (
          <>
            <DescriptionSection
              key={item.id}
              workspaceId={workspaceId}
              issueId={item.id}
              teamId={item.teamId}
              onLeave={onDescriptionLeave}
            />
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
      </div>
    </aside>
  );
}
