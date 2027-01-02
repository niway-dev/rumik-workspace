export { SyncContext, SyncContextProvider } from "./sync-context";
export type { SyncContextValue } from "./sync-context";
export { ReplicaReader } from "./replica-reader";
export type { ReaderEngine } from "./replica-reader";
export {
  useReplicaRow,
  useReplicaRows,
  useReplicaScopes,
  useReplicaSnapshot,
  useRejected,
  useScopeReady,
  useSyncEngine,
  useSyncStatus,
  useSyncStatusSelector,
  useIsSyncOffline,
  useSyncPendingCount,
  useWarmScope,
} from "./hooks";
export {
  appendToOpenChangeset,
  serializeOnStore,
  DraftActionError,
  useOpenChangeset,
  useReplicaDraft,
} from "./replica-draft";
export type { DraftServer, DraftTarget, OpenChangesetView, ReplicaDraft } from "./replica-draft";
export {
  ISSUE_WRITE_REASON_COPY,
  createIssueTrashWrites,
  createIssueWrites,
  firstTrashFailure,
  isLive,
} from "./issue-writes";
export type {
  CreateIssueWritesInput,
  IssueCreateValues,
  IssueDraftWriter,
  IssueWriteNotQueuedReason,
  IssueWriteResult,
  IssueWriteServer,
  TakeIssueResult,
  TakeIssueServerResult,
  IssueTrashFailure,
  IssueTrashResult,
  IssueTrashWrites,
  IssueWriteTarget,
  IssueWrites,
  BulkIssuePatch,
  IssueBulkWrites,
} from "./issue-writes";
export {
  DEFAULT_TRASH_MESSAGES,
  createTrashActions,
  createTrashPurge,
  DEFAULT_TRASH_PURGE_MESSAGES,
  readTrash,
  useTrash,
  useTrashActions,
  useTrashPurge,
} from "./trash";
export type {
  TrashActions,
  TrashDocServer,
  TrashMessages,
  TrashPurgeMessages,
  TrashPurgeServer,
  TrashSnapshot,
} from "./trash";
export { MOVE_REFUSALS, boardMoveBlock, useQueuedMoves } from "./board-moves";
export type { MoveGuardItem } from "./board-moves";
export {
  CALENDAR_REFUSALS,
  calendarMoveBlock,
  useCalendarSprints,
  useIssueCalendar,
} from "./issue-calendar";
export type { CalendarSource, IssueCalendarInput } from "./issue-calendar";
export { issueKeyOf } from "./issue-key";
export { leasesByIssue } from "./issue-lease";
export {
  reuseUnchangedItems,
  reuseUnchangedValues,
  useStableItems,
  useStableMap,
} from "./stable-items";
export type { IssueLeaseView } from "./issue-lease";
export {
  COPY_BRANCH_SHORTCUT_LABEL,
  branchNameOf,
  copyIssueBranch,
  isCopyBranchShortcut,
  planBranchCopyMigration,
  useAutoStartOnBranchCopy,
} from "./branch-copy";
export type {
  BranchCopyMigration,
  BranchCopyMigrationInput,
  CopyBranchInput,
  CopyBranchResult,
} from "./branch-copy";
export {
  buildBoard,
  draftSummary,
  isSelected,
  memberName,
  mergeOps,
  openChangesetOf,
  openTokenOf,
  toMemberRow,
  toProjectRow,
  publishFailureCopy,
} from "./draft-overlay";
export type {
  BoardColumn,
  BoardInput,
  BoardItem,
  DraftOp,
  IssueLike,
  LabelRow,
  MemberRow,
  OpenChangeset,
  Priority as DraftPriority,
  ProjectRow,
  PublishFailure,
  StatusRow,
} from "./draft-overlay";
export { useClock } from "./use-clock";
export type { Clock } from "./use-clock";
export {
  HOME_RECENT_DOCS,
  HOME_RECENT_ISSUES,
  HOME_SECTION_ROWS,
  formatAgo,
  readHomeSnapshot,
  useHome,
  useMinuteNow,
} from "./home";
export type { Home, HomeDoc, HomeIssue, HomeSprintCard, HomeSprintStrip } from "./home";
export {
  useInbox,
  useNotificationActions,
  type Inbox,
  type InboxItem,
  type NotificationActions,
  type NotificationBucket,
  type NotificationKind,
} from "./inbox";
export { pinIdOf, readPinsSnapshot, resolvePins, useHomePins } from "./home-pins";
export type { HomePin } from "./home-pins";
export { readHomeCountsSnapshot, useHomePanel } from "./home-panel";
export type { HomePanelCounts } from "./home-panel";
export { dayGroupHeading, readMyDaySnapshot, useMyDay } from "./my-day";
export type { MyDay, MyDayItem, MyDayView } from "./my-day";
export { readGitHubAccountSnapshot, useGitHubAccount } from "./github-account";
export { useMyUsername, type MyUsername } from "./my-username";
export type { GitHubAccount, GitHubAccountSnapshot } from "./github-account";
export { deviceTimeZone, readPrefsSnapshot, useMemberPrefs, zoneNoticeOf } from "./member-prefs";
export { useGettingStarted } from "./getting-started";
export type { GettingStartedState, UseGettingStarted } from "./getting-started";
export type { MemberPrefs, PrefsSnapshot } from "./member-prefs";
export {
  NEWER_VERSION_MESSAGE,
  toSavedView,
  useViewActions,
  useViewEvalContext,
  useViews,
} from "./views";
export type {
  CreateViewInput,
  SavedView,
  TeamViews,
  UpdateViewInput,
  ViewActions,
  ViewEvalState,
} from "./views";
export {
  AGENT_LEASES_EMPTY,
  TEAM_VIEW_WORDS,
  listGroupsOf,
  selectionDefaultRef,
  selectionPinRef,
  useTeamViews,
  viewCountsOf,
  viewRows,
} from "./team-views";
export type {
  TeamDisplayMenu,
  TeamFilterMenu,
  TeamViewSwitcher,
  TeamViewsInput,
  TeamViewsState,
  ViewRows,
  ViewVisibility,
} from "./team-views";
export {
  docRowOf,
  readDocsSnapshot,
  useDocOwnerNames,
  useDocSearch,
  useDocsExplorer,
} from "./docs";
export { resolveLiveDoc } from "./resolve-live-doc";
export {
  buildLinkedIssues,
  buildTeamsByMember,
  replicaDocView,
  resolveNewDocSection,
  selectDocScreenDrafts,
  useNewDocFlow,
} from "./docs-screen-helpers";
export type {
  LinkedIssueSource,
  LinkedIssueView,
  NewDocFlow,
  NewDocTarget,
  NoAccessChangesetDraft,
  ReplicaDocView,
  UseNewDocFlowOptions,
} from "./docs-screen-helpers";
export { useRecentDocs, useRecentIssues } from "./recents";
export type { RecentDoc } from "./recents";
export type { DocHit, DocsExplorer, DocsSnapshot } from "./docs";
export {
  useLoadedBodies,
  useOfflineDraft,
  useOfflineDraftActions,
  useOfflineDrafts,
  useOrphanedDrafts,
  countOfflineDrafts,
  unsyncedLossText,
} from "./offline-drafts";
export type { OfflineDraftActions } from "./offline-drafts";
export {
  docProposalsOf,
  finishChangesetDoc,
  useAllDocProposals,
  useDocProposals,
} from "./doc-proposals";
export type { DocProposalSource, DocProposalView, DraftDiscardReason } from "./doc-proposals";
export {
  clearUnpublishedReview,
  consumeUnpublishedReview,
  queueUnpublishedReview,
  useIsMergeScreenOpen,
  useUnpublishedReviewGuard,
} from "./unpublished-review";
export { useUnpublishedDocs, useUnpublishedDocsSummary } from "./unpublished-summary";
export {
  useDocDraftActions,
  useDocUnpublishedBanner,
  useUnpublishedReminderSection,
} from "./unpublished-docs";
export type {
  UnpublishedDocEntry,
  UnpublishedDocOrigin,
  UnpublishedDocState,
} from "./unpublished-summary";
export type { DocDraftActions, UseDocDraftActionsOptions } from "./unpublished-docs";
export { mergeReviewCopy, useOfflineDocMerge, useSettledOnline } from "./offline-doc-merge";
export {
  DRAFT_FORKED_NOTICE,
  DRAFT_NOT_COPIED_NOTICE,
  useDocPrivateDraft,
  usePrivateDraftEditor,
  editModeRefusal,
  editorBodyOf,
} from "./private-draft";
export { forgetAllPrivateText } from "./private-draft-mark";
export { useDocSplit } from "./doc-split";
export type { DocSplitDoc } from "./doc-split";
export { usePublishUndo } from "./publish-undo";
export type {
  PublishUndo,
  PublishUndoDoc,
  PublishUndoMessages,
  UsePublishUndoInput,
} from "./publish-undo";
export { useDocDelete } from "./doc-delete";
export type { DocDelete, DocDeleteDoc, DocDeleteMessages, UseDocDeleteInput } from "./doc-delete";
export { useDocRowActions } from "./doc-row-actions";
export type { DocRowMessages, UseDocRowActionsInput } from "./doc-row-actions";
export type {
  DocPrivateDraft,
  DocPrivateDraftDoc,
  TypedDraft,
  UseDocPrivateDraftOptions,
} from "./private-draft";
export type {
  ConflictHunkView,
  ConflictProposalView,
  ConflictResolutionView,
  MergeReviewCopy,
  OfflineDocMerge,
  OfflineDocMergeOptions,
} from "./offline-doc-merge";
export { createConvexDocCollabApi } from "./ot/doc-collab-api";
export type { DocCollabApi, DocCollabClient, DocPresence } from "./ot/doc-collab-api";
export { attachDocCollab, DOCS_OT_REMOTE_PULL_MS, readOtHead } from "./ot/doc-collab-session";
export type {
  CollabEditorPort,
  DivergedLocalEdit,
  DocCollabSession,
  DocCollabSessionOptions,
} from "./ot/doc-collab-session";
export { createSocketFreshness } from "./ot/socket-freshness";
export type { SocketConnection, SocketFreshness } from "./ot/socket-freshness";
export { useSoloMovePlanner } from "./ot/use-solo-move-planner";
export { DOCS_HEARTBEAT_MS, useDocCollab } from "./ot/use-doc-collab";
export type { DocCollab, UseDocCollabOptions } from "./ot/use-doc-collab";
export { loadLiveOtBody } from "./ot/live-body";
export { isOtActive, saveBodyOverOt } from "./ot/save-over-ot";
export type { SaveOverOtDeps } from "./ot/save-over-ot";
export {
  COLLABORATIVE_BLOCK_MOVE_PROVEN_SAFE,
  blockMoveAvailability,
  blockStart,
  captureMoveIntent,
  inverseMoveIntent,
  planBlockMove,
  resolveMoveIntent,
} from "./ot/block-move";
export type {
  BlockAnchor,
  BlockMoveAvailability,
  BlockMovePlan,
  CancelReason,
  IntentResolution,
  MoveIntent,
  MoveRefusal,
} from "./ot/block-move";
export { createSoloBlockMovePlanner, hasCollabPlugin, soloMoveGate } from "./ot/block-move-solo";
export { createNoteBlockMovePlanner } from "./ot/block-move-note";
export type {
  SoloBlockMovePlanner,
  SoloMoveContext,
  SoloMoveGate,
  SoloMoveRefusal,
  SoloMoveResolution,
  SoloMoveTicket,
} from "./ot/block-move-solo";
export {
  LABEL_PALETTE,
  labelColorAt,
  useCreatableProjectAndLabel,
} from "./creatable-project-label";
export type {
  CreatableKind,
  CreatableProjectAndLabel,
  CreatedRow,
  CreateAdapter,
  CreateInput,
} from "./creatable-project-label";
export {
  buildWorkspaceDirectory,
  readDirectorySnapshot,
  useWorkspaceDirectory,
} from "./workspace-directory";
export type {
  AgentsSource,
  DirectoryAgent,
  DirectoryAgentView,
  DirectoryCounts,
  DirectoryMember,
  DirectoryTeam,
  TeamJoinState,
  WorkspaceDirectory,
} from "./workspace-directory";
export { buildTeamOverview, readTeamSnapshot, useTeamOverview } from "./team-overview";
export type {
  SharedOutGrant,
  TeamOverview,
  TeamOverviewView,
  TeamOverviewWork,
} from "./team-overview";
export { audienceCopy, buildDocAudience, useDocAudience } from "./doc-audience";
export type { DocAudience, DocAudienceCopy, DocAudienceKind, DocGrantInput } from "./doc-audience";
export type { MemberRole, TeamRole } from "./roster";
export {
  currentSprint,
  toCalendarSprints,
  toSprintItems,
  useRunningSprint,
  useTeamSprints,
} from "./sprints";
export { buildCalendar, readCalendarSnapshot, useCalendar } from "./calendar";
export type { Calendar, CalendarLane, CalendarSnapshot, CalendarSnapshotTeam } from "./calendar";
export type { SprintItem, TeamSprints } from "./sprints";

export {
  NOTE_BODY_LIMIT_BYTES,
  NOTE_BODY_WARN_RATIO,
  NoteActionError,
  noteBodySize,
  noteRowOf,
  useNoteActions,
  useNoteBody,
  useNoteSearch,
  useNotes,
} from "./notes";
export { noteDraftExport } from "./note-draft-export";
export type {
  CreateNoteInput,
  NoteActions,
  NoteBodySize,
  NoteBodyState,
  NoteMode,
  NoteRow,
  NoteServer,
  SaveNoteBodyInput,
  SaveNoteBodyResult,
} from "./notes";
export {
  useOfflineNoteDraft,
  useOfflineNoteDraftActions,
  useOfflineNoteDrafts,
  useOfflineNoteMerge,
  useOrphanedNoteDrafts,
} from "./offline-note-merge";
export type { OfflineNoteDraftActions, OfflineNoteMergeOptions } from "./offline-note-merge";

export { goBackToVersion, useDocTimeline } from "./doc-timeline";
export type {
  DocTimeline,
  DocTimelineClient,
  DocTimelineSelection,
  GoBackOutcome,
  TimelineEditor,
  UseDocTimelineOptions,
} from "./doc-timeline";
export { REVIEW_WORDS, ReviewWordsProvider, useReviewWords } from "./review-words";
export type { ReviewWords } from "./review-words";
