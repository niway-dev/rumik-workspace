// Export all components
export * from "./components/ui/accordion";
export * from "./components/ui/alert";
export * from "./components/ui/alert-dialog";
export * from "./components/ui/avatar";
export * from "./components/ui/badge";
export * from "./components/ui/button";
export * from "./components/ui/card";
export * from "./components/ui/checkbox";
export * from "./components/ui/combobox";
export * from "./components/ui/dialog";
export {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  isTextEntry,
  openContextMenu,
} from "./components/ui/context-menu";
export * from "./components/ui/dropdown-menu";
export * from "./components/ui/empty";
export * from "./components/ui/field";
export * from "./components/ui/input";
export * from "./components/ui/label";
export * from "./components/ui/popover";
export * from "./components/ui/select";
export * from "./components/ui/separator";
export * from "./components/ui/sheet";
export * from "./components/ui/sidebar";
export * from "./components/ui/skeleton";
export * from "./components/ui/sonner";
export * from "./components/ui/switch";
export * from "./components/ui/table";
export * from "./components/ui/textarea";
export * from "./components/ui/tooltip";
export * from "./components/markdown-content";

// Rumik v5 components. The shadcn `Sidebar` is already exported above, so ours is aliased.
export { RumikMark } from "./components/rumik/rumik-mark";
export type { RumikMarkProps } from "./components/rumik/rumik-mark";
export { RUMIK_STONE_PATHS } from "./components/rumik/rumik-mark";
export { StoneProgress } from "./components/rumik/stone-progress";
export type {
  StoneEntrance,
  StoneProgressProps,
  StoneState,
} from "./components/rumik/stone-progress";
export { AppShell } from "./components/rumik/app-shell";
export {
  RumikSidebar,
  RumikSidebarBody,
  RumikSidebarFooter,
  RumikSidebarHeader,
  RumikSidebarSearch,
  RumikSidebarSection,
  RumikSidebarSwitcher,
  RumikSidebarThemeToggle,
} from "./components/rumik/sidebar";
export type { ThemePreference } from "./components/rumik/sidebar";
export { RumikSidebarNav } from "./components/rumik/sidebar-nav";
export type { NavResolver } from "./components/rumik/sidebar-nav";
export {
  buildWorkspaceNav,
  DEFAULT_NAV_COPY,
  sameTarget,
  type NavCopy,
} from "./components/rumik/workspace-nav";
export type {
  NavEntry,
  NavIcon,
  NavLink,
  NavSection,
  NavTarget,
  NavTeam,
  NavTeamInput,
  WorkspaceNavInput,
} from "./components/rumik/workspace-nav";
export { SidebarResizeHandle } from "./components/rumik/sidebar-resize-handle";
export { PanelResizeHandle } from "./components/rumik/panel-resize-handle";
export {
  NewMenu,
  NEW_MENU_COPY,
  type NewMenuCopy,
  type NewMenuProps,
} from "./components/rumik/new-menu";
export { Rail, RAIL_WIDTH, type AreaResolver, type RailProps } from "./components/rumik/rail";
export { AreaPanel, type AreaPanelProps, type PanelResolver } from "./components/rumik/area-panel";
export {
  findSettingsPage,
  settingDefaults,
  isSettingsPageId,
  isTeamSettingsPageId,
  SETTINGS,
  SETTINGS_GROUP_LABELS,
  SETTINGS_PAGE_IDS,
  SETTINGS_PAGES,
  TEAM_SETTINGS_PAGE_IDS,
  visibleSettings,
} from "./lib/settings/registry";
export type {
  SettingDefinition,
  SettingsApp,
  SettingsGroupId,
  SettingsIcon,
  SettingsNeeds,
  SettingsPageDefinition,
  SettingsPageId,
  SettingsRegistryCopy,
  SettingsRole,
  SettingsScope,
  SettingsTarget,
  SettingsTeam,
  SettingsViewer,
  TeamSettingsPageId,
  VisibleSetting,
  VisibleSettings,
  VisibleSettingsPage,
  VisibleSettingsTeam,
} from "./lib/settings/registry";
export {
  SEARCH_RESULT_LIMIT,
  SEARCH_TEAMS_PER_SETTING,
  searchSettings,
} from "./lib/settings/search";
export type { SettingsSearchResult } from "./lib/settings/search";
export { Keycap } from "./components/rumik/settings/keycap";
export { SettingsLine, SettingsNote } from "./components/rumik/settings/settings-states";
export {
  DEFAULT_SETTINGS_PANEL_COPY,
  SettingsPanel,
} from "./components/rumik/settings/settings-panel";
export type {
  SettingsPanelCopy,
  SettingsPanelProps,
  SettingsResolver,
} from "./components/rumik/settings/settings-panel";
export {
  DEFAULT_SETTINGS_PAGE_COPY,
  SETTING_HIGHLIGHT_MS,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsTable,
  useSettingText,
} from "./components/rumik/settings/settings-page";
export type {
  SettingsColumn,
  SettingsGroupProps,
  SettingsPageCopy,
  SettingsPageProps,
  SettingsRowProps,
  SettingsTableProps,
} from "./components/rumik/settings/settings-page";
export {
  TextSetting,
  useDraft,
  type FieldSaveResult,
} from "./components/rumik/settings/text-setting";
export type { TextSettingProps } from "./components/rumik/settings/text-setting";
export {
  DEFAULT_USERNAME_COPY,
  UsernameSetting,
} from "./components/rumik/settings/username-setting";
export type {
  UsernameSettingCopy,
  UsernameSettingProps,
} from "./components/rumik/settings/username-setting";
export {
  DEFAULT_TEAM_GENERAL_COPY,
  TeamGeneralSettings,
} from "./components/rumik/settings/team-general-settings";
export type {
  TeamGeneralSettingsCopy,
  TeamGeneralSettingsProps,
} from "./components/rumik/settings/team-general-settings";
export {
  DEFAULT_TEAM_MEMBERS_COPY,
  TeamMembersSettings,
} from "./components/rumik/settings/team-members-settings";
export type {
  TeamJoinRequestRow,
  TeamMemberRow,
  TeamMembersSettingsCopy,
  TeamMembersSettingsProps,
  TeamRoleValue,
} from "./components/rumik/settings/team-members-settings";
export {
  DEFAULT_TEAM_SPRINTS_COPY,
  TeamSprintsSettings,
} from "./components/rumik/settings/team-sprints-settings";
export type {
  TeamSprintsSettingsCopy,
  TeamSprintsSettingsProps,
} from "./components/rumik/settings/team-sprints-settings";
export {
  DEFAULT_SETTINGS_DIALOG_COPY,
  SettingsDialogRefusal,
} from "./components/rumik/settings/settings-dialog";
export type { SettingsDialogCopy } from "./components/rumik/settings/settings-dialog";
export { DEFAULT_LABEL_COLOR_COPY } from "./components/rumik/settings/label-color-field";
export type { LabelColorCopy } from "./components/rumik/settings/label-color-field";
export {
  DEFAULT_PROJECT_ICON_COPY,
  type ProjectIconCopy,
} from "./components/rumik/settings/project-icon-field";
export {
  DEFAULT_TEAM_STATUSES_COPY,
  TeamStatusesSettings,
} from "./components/rumik/settings/team-statuses-settings";
export type {
  TeamStatusRow,
  TeamStatusesSettingsCopy,
  TeamStatusesSettingsProps,
} from "./components/rumik/settings/team-statuses-settings";
export {
  DEFAULT_TEAM_LABELS_COPY,
  TeamLabelsSettings,
} from "./components/rumik/settings/team-labels-settings";
export type {
  TeamLabelRow,
  TeamLabelsSettingsCopy,
  TeamLabelsSettingsProps,
} from "./components/rumik/settings/team-labels-settings";
export {
  DEFAULT_TEAM_PROJECTS_COPY,
  TeamProjectsSettings,
} from "./components/rumik/settings/team-projects-settings";
export type {
  TeamProjectRow,
  TeamProjectsSettingsCopy,
  TeamProjectsSettingsProps,
} from "./components/rumik/settings/team-projects-settings";
export { DEFAULT_GIT_RULE_COPY } from "./components/rumik/settings/team-github-rule-dialog";
export type {
  GitRuleAction,
  GitRuleCopy,
  GitRuleDraft,
  GitRuleTrigger,
} from "./components/rumik/settings/team-github-rule-dialog";
export {
  DEFAULT_TEAM_GITHUB_COPY,
  TeamGitHubSettings,
} from "./components/rumik/settings/team-github-settings";
export type {
  AvailableRepo,
  TeamGitHubSettingsCopy,
  TeamGitHubSettingsProps,
  TeamGitRule,
  TeamGitStatus,
  TeamRepoLink,
} from "./components/rumik/settings/team-github-settings";
export {
  DEFAULT_WORKSPACE_GENERAL_COPY,
  WorkspaceGeneralSettings,
} from "./components/rumik/settings/workspace-general-settings";
export type {
  WorkspaceGeneralSettingsCopy,
  WorkspaceGeneralSettingsProps,
} from "./components/rumik/settings/workspace-general-settings";
export {
  DEFAULT_ISSUES_WORKSPACE_COPY,
  IssuesWorkspaceSettings,
} from "./components/rumik/settings/issues-workspace-settings";
export type {
  IssuesWorkspaceSettingsCopy,
  IssuesWorkspaceSettingsProps,
} from "./components/rumik/settings/issues-workspace-settings";
export {
  DEFAULT_TEAMS_COPY,
  NewTeamButton,
  NewTeamDialog,
  TeamsSettings,
} from "./components/rumik/settings/teams-settings";
export type {
  NewTeamDialogProps,
  TeamListRow,
  TeamsSettingsCopy,
  TeamsSettingsProps,
} from "./components/rumik/settings/teams-settings";
export { NavShell, type NavShellProps } from "./components/rumik/nav-shell";
export {
  hiddenReminderStorageKey,
  hideUnpublishedReminderForToday,
  isUnpublishedReminderHidden,
  readHiddenUnpublishedReminder,
  shouldShowUnpublishedStrip,
  syncHiddenUnpublishedReminder,
  type HiddenUnpublishedReminder,
} from "./components/rumik/unpublished-reminder";
export { UnpublishedStrip } from "./components/rumik/unpublished-strip";
export { useHiddenUnpublishedReminder } from "./components/rumik/use-hidden-unpublished-reminder";
export * from "./lib/shortcuts";
export * from "./lib/navigation";
export {
  toastDone,
  toastFailed,
  toastRemoved,
  toastUndoFailed,
  toastWithUndo,
  TAKE_UNDO_MS,
  UNDO_TOAST_MS,
} from "./lib/removed-toast";
export { toastUpdate, toastUpdateCheck } from "./lib/update-toast";
export {
  SIDEBAR_LIMITS,
  clampSidebarWidth,
  useSidebarWidth,
} from "./lib/sidebar-width-preferences";
export type { SidebarId } from "./lib/sidebar-width-preferences";
export { useDocsTreePreferences } from "./lib/docs-tree-preferences";
export type { DocsTreePreferences } from "./lib/docs-tree-preferences";
export {
  getPeekLayout,
  PEEK_LAYOUT_STORAGE_KEY,
  setPeekLayout,
  usePeekLayout,
} from "./lib/peek-layout-preference";
export type { PeekLayout } from "./lib/peek-layout-preference";
export { SidebarItem } from "./components/rumik/sidebar-item";
export type { SidebarItemProps } from "./components/rumik/sidebar-item";
export { TeamMark } from "./components/rumik/team-mark";
export { PageHeader } from "./components/rumik/page-header";
export { DEFAULT_SPRINTS_COPY, SprintsPanel } from "./components/rumik/sprints-panel";
export { SprintCloseDialog } from "./components/rumik/sprint-close-dialog";
export type {
  SprintCloseCopy,
  SprintCloseDialogProps,
  SprintCloseTarget,
} from "./components/rumik/sprint-close-dialog";
export {
  DEFAULT_CALENDAR_COPY,
  SprintCalendar,
} from "./components/rumik/sprint-calendar/sprint-calendar";
export type {
  CalendarLaneView,
  CalendarSprint,
  SprintCalendarCopy,
  SprintCalendarProps,
} from "./components/rumik/sprint-calendar/sprint-calendar";
export type {
  SprintCarryTo,
  SprintDraft,
  SprintsPanelCopy,
  SprintsPanelItem,
  SprintsPanelProps,
} from "./components/rumik/sprints-panel";
export { SyncStatus } from "./components/rumik/sync-status";
export { StatusGlyph } from "./components/rumik/status-glyph";
export type { StatusCategory } from "./components/rumik/status-glyph";
export { PriorityIcon, priorityName } from "./components/rumik/priority-icon";
export type { Priority } from "./components/rumik/priority-icon";
export { Chip } from "./components/rumik/chip";
export { Avatar } from "./components/rumik/avatar";
export { DraftBadge } from "./components/rumik/draft-badge";
export { DraftBar } from "./components/rumik/draft-bar";
export {
  BULK_CONFIRM_ABOVE,
  useBulkIssues,
  type BulkFailure,
  type BulkIssues,
  type BulkIssuesOptions,
  type BulkItem,
  type BulkPatch,
  type BulkResult,
  type BulkWrites,
} from "./components/rumik/bulk-issues";
export {
  useIssueSelection,
  type IssueSelection,
  type IssueSelectionOptions,
} from "./lib/selection/use-issue-selection";
export { useIssuePropertyShortcuts } from "./components/rumik/issue-property-shortcuts";
export type { IssuePropertyShortcutsOptions } from "./components/rumik/issue-property-shortcuts";
export { rangeOf, retainVisible } from "./lib/selection/selection";
export { LeaseChip, formatLeaseTimeLeft, isSafeRunUrl } from "./components/rumik/lease-chip";
export type { LeaseChipProps } from "./components/rumik/lease-chip";
export { IssueCard, UNSYNCED_LABEL, UNSYNCED_TITLE } from "./components/rumik/issue-card";
export type { IssueItemProps } from "./components/rumik/issue-card";
export { IssueRow } from "./components/rumik/issue-row";
export { IssueList } from "./components/rumik/issue-list";
export type { IssueListGroup, IssueListItem } from "./components/rumik/issue-list";
export { IssueBoard } from "./components/rumik/issue-board/issue-board";
export type { IssueBoardProps } from "./components/rumik/issue-board/issue-board";
export {
  IssueCalendar,
  CALENDAR_DAY_LIMIT,
} from "./components/rumik/issue-calendar/issue-calendar";
export type {
  CalendarCardItem,
  CalendarDay,
  IssueCalendarProps,
} from "./components/rumik/issue-calendar/issue-calendar";
export { patchOf } from "./components/rumik/issue-board/board-model";
export type {
  BoardCardItem,
  BoardColumnData,
  BoardMove,
  BoardStatus,
} from "./components/rumik/issue-board/board-model";
export { sortKeyForSlot } from "./components/rumik/issue-board/rank";
export { DescriptionEditorView } from "./components/rumik/description-editor-view";
export { NoteToolbar } from "./components/rumik/notes/note-toolbar";
export type {
  NoteToolbarCommand,
  NoteToolbarLabels,
  NoteToolbarProps,
} from "./components/rumik/notes/note-toolbar";
export { EmptyNoteStart } from "./components/rumik/notes/empty-note-start";
export type {
  EmptyNoteStartLabels,
  EmptyNoteStartProps,
} from "./components/rumik/notes/empty-note-start";
export type {
  ActiveRecording,
  RecordingAudio,
  RecordingAudioPart,
  RecordingBlockHost,
  RecordingBlockLabels,
  RecordingLevels,
  RecordingLevelStore,
} from "./components/rumik/notes/recording-block-context";
export {
  RecordingDot,
  RecordingIcon,
  RecordingLevelBars,
} from "./components/rumik/notes/recording-glyphs";
export type { RecordingIconName } from "./components/rumik/notes/recording-glyphs";
export { assignAudioParts, formatClock } from "./components/rumik/notes/recording-model";
export { PlayerRow, useRecordingPlayback } from "./components/rumik/notes/recording-player";
export type { NoteContentSummary } from "./components/rumik/notes/recording-model";
export type {
  RecordingPatch,
  RecordingSessionTarget,
} from "./components/rumik/notes/recording-editor";
export {
  bucketPeaks,
  CHANNEL_MIXES,
  channelRouting,
  hasAudioContext,
  MAX_BARS,
  PEAK_MAX,
  useChannelMix,
} from "./components/rumik/notes/audio-mix";
export type { ChannelMix, ChannelRouting } from "./components/rumik/notes/audio-mix";
export type {
  DescriptionBody,
  DescriptionCollab,
  DescriptionEditorPort,
  DescriptionEditorHandle,
  ParagraphPart,
  DescriptionEditorViewProps,
  DescriptionFlushResult,
  DescriptionSaveResult,
} from "./components/rumik/description-editor-view";
export { NativeSelect } from "./components/rumik/native-select";
export { ChoiceMenu } from "./components/rumik/choice-menu";
export { AgentsView } from "./components/rumik/settings/agents/agents-view";
export type { AgentsViewProps } from "./components/rumik/settings/agents/agents-view";
export { KeysTable } from "./components/rumik/settings/agents/keys-table";
export type { KeysTableProps } from "./components/rumik/settings/agents/keys-table";
export {
  DEFAULT_AGENTS_COPY,
  formatMinute,
  keyState,
} from "./components/rumik/settings/agents/agents-copy";
export type {
  AgentKeyView,
  AgentScope,
  AgentsCopy,
  AgentView,
  MintedKey,
  MintInput,
  TeamOption,
} from "./components/rumik/settings/agents/agents-copy";
export type { ChoiceMenuProps, ChoiceOption } from "./components/rumik/choice-menu";
export { SegmentedControl } from "./components/rumik/segmented-control";
export type { SegmentedControlProps } from "./components/rumik/segmented-control";
export { consumeNewDocFocus, markNewDocFocus } from "./components/rumik/docs/new-doc-focus";
export { ChipPicker } from "./components/rumik/chip-picker";
export type { ChipOption, ChipPickerProps } from "./components/rumik/chip-picker";
export { CommandMenu, Keys } from "./components/rumik/command-menu";
export type {
  CommandMenuProps,
  MenuCommand,
  MenuResult,
  MenuResultGroup,
  MenuShortcut,
} from "./components/rumik/command-menu";
export {
  CommandRegistryProvider,
  createCommandRegistry,
  isCreateIssueKey,
  isNewMenuKey,
  PENDING_MS,
  useCommandHandler,
  useCommandRegistry,
} from "./components/rumik/command-registry";
export type { CommandId, CommandRegistry } from "./components/rumik/command-registry";
export {
  COMPOSER_DESCRIPTION_PLACEHOLDER,
  ComposerDescriptionEditor,
  isBlankDoc,
  type ComposerDescriptionEditorProps,
  type ComposerDescriptionHandle,
} from "./components/rumik/composer-description-editor";
export {
  ATTACHMENT_ACCEPT,
  IMAGE_ACCEPT,
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  MAX_VIDEO_BYTES,
  ImageUploadError,
  checkAttachmentFile,
  uploadAttachmentFile,
  useHourWindow,
  type AttachmentFileInfo,
  type DescriptionImages,
} from "./components/rumik/description-images";
export {
  CREATE_MORE_KEY,
  MAX_DRAFT_DESCRIPTION_BYTES,
  NewIssueDialog,
} from "./components/rumik/new-issue-dialog";
export type {
  NewIssueDialogProps,
  NewIssueImageUploads,
  NewIssueInitialValues,
  NewIssueLabel,
  NewIssueMember,
  NewIssueParent,
  NewIssueProject,
  NewIssueSprint,
  NewIssueStatus,
  NewIssueValues,
} from "./components/rumik/new-issue-dialog";
export { NoteDiff, type NoteDiffLine, type NoteDiffProps } from "./components/rumik/note-diff";
export {
  AgentHandoffDialog,
  type AgentHandoffDialogProps,
  type AgentHandoffLabels,
} from "./components/rumik/agent-handoff-dialog";
export { CommentsView } from "./components/rumik/comments-view";
export { CommentMarkdown } from "./components/rumik/comment-markdown";
export { mentionablePeople, type CommentSuggestion } from "./components/rumik/comment-suggest";
export type {
  CommentsViewLabels,
  CommentsViewProps,
  CommentViewItem,
} from "./components/rumik/comments-view";
export {
  IssueActionsMenu,
  IssueContextMenu,
  issueMenuEntries,
} from "./components/rumik/issue-actions-menu";
export { ISSUE_PROPERTY_COPY, issuePropertyEntries } from "./components/rumik/issue-property-menu";
export type {
  IssueDueDateChoice,
  IssueDueDateCopy,
  IssueDueDatePatch,
  IssueProperties,
  IssuePropertyChecks,
  IssuePropertyChoice,
  IssuePropertyCopy,
  IssuePropertyOption,
} from "./components/rumik/issue-property-menu";
export { IssueDueDatePicker } from "./components/rumik/issue-due-date-picker";
export type { IssueDueDatePickerProps } from "./components/rumik/issue-due-date-picker";
export { RowContextMenu, RowMenuButton, RowPropertyMenuButton } from "./components/rumik/row-menu";
export type {
  MenuCheckOption,
  MenuChecksEntry,
  MenuChoiceEntry,
  MenuChoiceOption,
  MenuEntry,
  MenuItemEntry,
  MenuSubmenuEntry,
} from "./components/rumik/row-menu";
export { useSheetPresence } from "./components/ui/sheet-presence";
export type { SheetPresence } from "./components/ui/sheet-presence";
export { IssuePeekHeader } from "./components/rumik/issue-peek-header";
export type { IssuePeekHeaderProps } from "./components/rumik/issue-peek-header";
export { IssueSubIssues } from "./components/rumik/issue-sub-issues";
export type { IssueSubIssuesProps, SubIssue } from "./components/rumik/issue-sub-issues";
export {
  IssuePeek,
  IssuePeekActivity,
  IssuePeekAutoStart,
  IssuePeekBody,
  IssuePeekDescription,
  IssuePeekNote,
  IssuePeekProperties,
  IssuePeekSection,
  IssuePeekTitle,
} from "./components/rumik/issue-peek/issue-peek";
export type {
  IssuePeekActivityRow,
  IssuePeekField,
  IssuePeekPropertiesProps,
} from "./components/rumik/issue-peek/issue-peek";
export {
  PEEK_ESTIMATES,
  PEEK_PRIORITIES,
  DEFAULT_PEEK_COPY,
  peekAssigneeOptions,
  peekEstimateOptions,
  peekLabelOptions,
  peekLabelChange,
  peekLabelValue,
  peekPriorityOptions,
  peekProjectOptions,
  peekSprintOptions,
  peekStatusOptions,
} from "./components/rumik/issue-peek/peek-options";
export type {
  IssuePeekCopy,
  PeekLabelRow,
  PeekMemberRow,
  PeekProjectRow,
  PeekSprintRow,
  PeekStatusRow,
} from "./components/rumik/issue-peek/peek-options";
export type {
  IssueActionsMenuLabels,
  IssueActionsMenuProps,
  IssueMenuExtras,
  IssueMoveTarget,
} from "./components/rumik/issue-actions-menu";
export { RejectedDrawer, functionName, typedText } from "./components/rumik/rejected-drawer";
export type { RejectedDrawerProps, RejectedEntry } from "./components/rumik/rejected-drawer";
export { SessionEndedBar } from "./components/rumik/session-ended-bar";
export { SyncFooter, footerStateOf, formatLastSynced } from "./components/rumik/sync-footer";
export { DayView, toDayViewGroups } from "./components/rumik/day-view";
export type {
  DayViewGroup,
  DayViewItem,
  DayViewProps,
  DayViewSource,
} from "./components/rumik/day-view";
export { DatePicker } from "./components/rumik/date-picker";
export type { DatePickerProps } from "./components/rumik/date-picker";
export { addDays, parseIsoDay, toIsoDay, weekStartOf } from "./lib/date-iso";
export type { WeekDay } from "./lib/date-iso";
export { IssueDateFields } from "./components/rumik/issue-date-fields";
export type { DatePatch, IssueDateFieldsProps } from "./components/rumik/issue-date-fields";
export {
  PullRequestLinksSection,
  isSafePullRequestUrl,
} from "./components/rumik/pull-request-links-section";
export type {
  PullRequestLinkItem,
  PullRequestLinksLabelOverrides,
  PullRequestLinksLabels,
  PullRequestLinksSectionProps,
  PullRequestReviewState,
  PullRequestState,
} from "./components/rumik/pull-request-links-section";
export { PreferencesForm } from "./components/rumik/preferences-form";
export type { PreferencesFormProps } from "./components/rumik/preferences-form";
export { setReadingFont, setReadingSize, useReadingPreferences } from "./lib/reading-preferences";
export { applyColorScheme, PAPER_CLASSES } from "./lib/color-scheme";
export { IssuesScreenLayout } from "./components/rumik/issues-screen-layout";
export {
  CoachCode,
  CoachMark,
  GettingStartedCard,
  GettingStartedChip,
  GettingStartedHidden,
} from "./components/rumik/getting-started";
export type {
  CoachMarkProps,
  GettingStartedCardProps,
  GettingStartedCopy,
  GettingStartedRow,
} from "./components/rumik/getting-started";
export {
  GettingStartedPanel,
  GettingStartedReminder,
  useGettingStartedLatch,
} from "./components/rumik/getting-started-panel";
export type {
  GettingStartedDerived,
  GettingStartedPanelProps,
  GettingStartedPlace,
} from "./components/rumik/getting-started-panel";
export { HomeView } from "./components/rumik/home-view";
export type {
  HomeActionKeys,
  HomeCopy,
  HomeIntro,
  HomeLinks,
  HomeLinkSlot,
  HomeListFilter,
  HomeViewProps,
} from "./components/rumik/home-view";
export type {
  FormatAgo,
  HomeViewDoc,
  HomeViewGroup,
  HomeViewIssue,
  HomeViewNote,
  HomeViewNotification,
  HomeViewSprint,
} from "./components/rumik/home-blocks";
export { DEFAULT_INBOX_COPY, InboxView } from "./components/rumik/inbox-view";
export type {
  InboxCopy,
  InboxFilter,
  InboxKind,
  InboxViewItem,
  InboxViewProps,
} from "./components/rumik/inbox-view";
export { firstNameSuffix, greetingPeriod, longDateLabel } from "./components/rumik/home-intro";
export type { GreetingPeriod } from "./components/rumik/home-intro";
export { fitHome, fitOwnList } from "./components/rumik/home/fit-home";
export type { HomeFit, HomeFitCounts, HomeFitInput } from "./components/rumik/home/fit-home";
export { HOME_SCREEN_COPY } from "./components/rumik/home/home-screen-copy";
export type { HomeScreenCopy } from "./components/rumik/home/home-screen-copy";
export { HomeScreenView } from "./components/rumik/home/home-screen-view";
export type {
  HomeScreenDoc,
  HomeScreenInboxItem,
  HomeScreenIssue,
  HomeScreenIssueSection,
  HomeScreenLinkSlot,
  HomeScreenLinks,
  HomeScreenPinnedItem,
  HomeScreenPrivateItem,
  HomeScreenPrivateTab,
  HomeScreenSetup,
  HomeScreenSprint,
  HomeScreenStagedChanges,
  HomeScreenStartItem,
  HomeScreenSync,
  HomeScreenTab,
  HomeScreenTake,
  HomeScreenViewProps,
} from "./components/rumik/home/home-screen-types";
export type {
  IssuesScreenContentProps,
  IssuesScreenHeaderProps,
  IssuesScreenToolbarProps,
} from "./components/rumik/issues-screen-layout";
export { ViewTabs } from "./components/rumik/issues-toolbar/view-tabs";
export type {
  ViewTabPreset,
  ViewTabSaved,
  ViewTabsProps,
} from "./components/rumik/issues-toolbar/view-tabs";
export { ViewActions } from "./components/rumik/issues-toolbar/view-actions";
export type {
  ViewActionsProps,
  ViewActionsView,
} from "./components/rumik/issues-toolbar/view-actions";
export { FilterMenu } from "./components/rumik/issues-toolbar/filter-menu";
export type { FilterMenuProps } from "./components/rumik/issues-toolbar/filter-menu";
export { ActiveFilterChips } from "./components/rumik/issues-toolbar/active-filter-chips";
export type { ActiveFilterChipsProps } from "./components/rumik/issues-toolbar/active-filter-chips";
export { DisplayMenu } from "./components/rumik/issues-toolbar/display-menu";
export type { DisplayMenuProps } from "./components/rumik/issues-toolbar/display-menu";
export { LayoutToggle } from "./components/rumik/issues-toolbar/layout-toggle";
export type { LayoutToggleProps } from "./components/rumik/issues-toolbar/layout-toggle";
export { DraftsToggle } from "./components/rumik/issues-toolbar/drafts-toggle";
export type { DraftsToggleProps } from "./components/rumik/issues-toolbar/drafts-toggle";
export { ScopeChip } from "./components/rumik/issues-toolbar/scope-chip";
export type { ScopeChipProps } from "./components/rumik/issues-toolbar/scope-chip";
export type { FilterMenuGroup } from "./components/rumik/issues-toolbar/types";
export type { SessionEndedBarProps } from "./components/rumik/session-ended-bar";
export type { FooterStatus, SyncFooterProps } from "./components/rumik/sync-footer";

// Export utilities
export { DiscardConfirm, type DiscardConfirmProps } from "./components/rumik/discard-confirm";
export * from "./hooks/use-keyboard-layer";
export * from "./lib/utils";
export * from "./lib/normalize-markdown";

// `./styles.css` is not imported here: each app imports `@rumik/web-ui/styles.css` itself, and a
// second copy in the library build would inline every font file as base64.
import "./stylex.css";

// import "./components/markdown-content.css";
export { DocsExplorerSidebar } from "./components/rumik/docs/docs-explorer-sidebar";
export type {
  DocFolderRef,
  DocTreeNodeView,
  DocsExplorerSectionView,
  DocsExplorerSidebarProps,
} from "./components/rumik/docs/docs-explorer-sidebar";
export type { DocsRowActions } from "./components/rumik/docs/doc-menus";
export { DocSplitDialog } from "./components/rumik/docs/doc-split-dialog";
export { NewFolderDialog } from "./components/rumik/docs/new-folder-dialog";
export type { NewFolderDialogProps } from "./components/rumik/docs/new-folder-dialog";
export { DocTitleField } from "./components/rumik/docs/doc-title-field";
export type { DocTitleFieldProps } from "./components/rumik/docs/doc-title-field";
export { DocsScreenLayout } from "./components/rumik/docs/docs-screen-layout";
export type { DocsScreenLayoutProps } from "./components/rumik/docs/docs-screen-layout";
export { docsBreadcrumb, locateDoc } from "./components/rumik/docs/docs-explorer-model";
export type { LocatedDoc } from "./components/rumik/docs/docs-explorer-model";
export { DocDeleteDialog } from "./components/rumik/docs/doc-delete-dialog";
export type { DocDeleteDialogLabels } from "./components/rumik/docs/doc-delete-dialog";
export type {
  DocDeleteControl,
  DocDeleteLabels,
  DocSplitControl,
  DocUndoPublishControl,
} from "./components/rumik/docs/doc-edit-mode-menu";
export { DocsHeaderBar } from "./components/rumik/docs/docs-header-bar";
export type { DocsHeaderBarProps, DocsTab } from "./components/rumik/docs/docs-header-bar";
export {
  DOC_STATUSES,
  DocPropertiesStrip,
  docStatusLabel,
} from "./components/rumik/docs/doc-properties-strip";
export type { DocPropertiesStripProps } from "./components/rumik/docs/doc-properties-strip";
export {
  buildDocScopeOptions,
  docScopeConfirmation,
  docScopeMove,
  isPrivateScope,
} from "./components/rumik/docs/doc-scope";
export type {
  DocScopeConfirmation,
  DocScopeKind,
  DocScopeMove,
  DocScopeOption,
  DocScopeTeam,
} from "./components/rumik/docs/doc-scope";
export {
  DEFAULT_DOC_TIMELINE_COPY,
  DocTimelinePanel,
} from "./components/rumik/docs/doc-timeline-panel";
export type {
  DocTimelineCopy,
  DocTimelinePanelProps,
  DocTimelineState,
} from "./components/rumik/docs/doc-timeline-panel";
export { DocInspectorDrawer } from "./components/rumik/docs/doc-inspector-drawer";
export type {
  DocInspectorDrawerProps,
  DocInspectorMirror,
  DocInspectorOutlineEntry,
  DocInspectorProperties,
} from "./components/rumik/docs/doc-inspector-drawer";
export type { DocOutlineEntry } from "./components/rumik/docs/doc-outline";
export { OrphanedDraftsNotice } from "./components/rumik/docs/orphaned-drafts-notice";
export type {
  OrphanedDraftItem,
  OrphanedDraftsCopy,
} from "./components/rumik/docs/orphaned-drafts-notice";
export { OrphanedDocDrafts } from "./components/rumik/docs/orphaned-doc-drafts";
export {
  DEFAULT_TRASH_COPY,
  TRASH_PAGE_SIZE,
  TrashView,
  trashTabItems,
} from "./components/rumik/trash/trash-view";
export type { TrashTab, TrashViewCopy, TrashViewProps } from "./components/rumik/trash/trash-view";
export type {
  OrphanedDocDraftRow,
  OrphanedDocDraftsProps,
} from "./components/rumik/docs/orphaned-doc-drafts";
export {
  DocDraftBanner,
  UnpublishedNoAccessBanner,
} from "./components/rumik/docs/doc-draft-banner";
export type {
  DocDraftBannerProps,
  UnpublishedNoAccessBannerProps,
  UnpublishedNoAccessItem,
} from "./components/rumik/docs/doc-draft-banner";
export { buildDocumentLinkInput, docScopeLabel } from "./components/rumik/docs/docs-editor-helpers";
export type {
  DocLinkExplorerInput,
  DocScopeLabelExplorer,
} from "./components/rumik/docs/docs-editor-helpers";
export { buildKnowledgeBankRows } from "./components/rumik/docs/knowledge-bank-rows";
export type {
  BuildKnowledgeBankRowsInput,
  KnowledgeBankExplorerInput,
  KnowledgeBankExplorerReady,
} from "./components/rumik/docs/knowledge-bank-rows";
export { DocMergeView } from "./components/rumik/docs/doc-merge-view";
export type {
  ConflictReasonKind,
  DocMergeHunk,
  DocMergeLabels,
  DocMergeProposal,
  DocMergeResolution,
  DocMergeViewProps,
} from "./components/rumik/docs/doc-merge-view";
export { DocBlocksView, type DocBlocksAttachments } from "./components/rumik/docs/doc-blocks-view";
export { DocsLanding } from "./components/rumik/docs/docs-landing";
export type { DocsLandingExplorer, DocsLandingProps } from "./components/rumik/docs/docs-landing";
export { DocsTourDone, DocsTourStrip } from "./components/rumik/docs/docs-tour";
export type { DocsTourProgressProps } from "./components/rumik/docs/docs-tour";
export { resetDocsTour, useDocsTourStart, useForgetGoneDocsTour } from "./lib/docs-tour";
export type { DocsTourHost, DocsTourIds, DocsTourStart } from "./lib/docs-tour";
export { KnowledgeBankTable } from "./components/rumik/docs/knowledge-bank-table";
export type {
  KnowledgeBankRow,
  KnowledgeBankTableProps,
} from "./components/rumik/docs/knowledge-bank-table";
export { DocSharePopover } from "./components/rumik/docs/doc-share-popover";
export type {
  DocSharePopoverProps,
  ShareGrantView,
} from "./components/rumik/docs/doc-share-popover";
export { useDocumentLinks } from "./components/rumik/docs/use-document-links";
export type {
  DocumentLinksHost,
  UseDocumentLinksOptions,
} from "./components/rumik/docs/use-document-links";
export { DocumentChoiceDialog } from "./components/rumik/docs/document-choice-dialog";
export type { DocumentChoiceRequest } from "./components/rumik/docs/document-choice-dialog";
export {
  buildDocumentLinkEntries,
  cleanNewDocTitle,
  createDocumentLinksPort,
  DocumentCreationLedger,
  DocumentIntentChangedError,
  DocumentPositionMemory,
  docKeyOf,
  isCreatableTitle,
  MAX_NEW_DOC_TITLE,
  normalizeTitle,
  planDocumentCreation,
  resolveGhostTitle,
  searchDocumentLinks,
  TITLE_CREATE_RETRY_MS,
} from "./components/rumik/docs/editor-document-links";
export type {
  CreateDocumentLinksPortOptions,
  DocumentCreateIds,
  DocumentCreateRequest,
  DocumentCreateResult,
  DocumentCreateScope,
  DocumentCreationContext,
  DocumentCreationPlan,
  DocumentDescription,
  DocumentLinkDocRow,
  DocumentLinkEntry,
  DocumentLinkFolderRow,
  DocumentLinkGrantRow,
  DocumentLinkInput,
  DocumentLinkSource,
  DocumentLinksPort,
  DocumentLinksProp,
  DocumentSourcePosition,
  GhostResolution,
} from "./components/rumik/docs/editor-document-links";
export { mergeDocTags } from "./components/rumik/docs/doc-tags";
export {
  docsInScopes,
  memberDirectoryOf,
  tagFilterDocIds,
  tagFilterLabel,
  useDocsEditorMenus,
  WEB_LINK_LABELS,
} from "./components/rumik/docs/use-docs-editor-menus";
export type {
  DocsEditorMenusHost,
  ReplicaMemberRow,
  TagFilter,
  UseDocsEditorMenusOptions,
} from "./components/rumik/docs/use-docs-editor-menus";
export type { DescriptionEditorMenus } from "./components/rumik/description-editor-view";
export { DocsPageEditor } from "./components/rumik/docs/docs-page-editor";
export type {
  DocsEditorCoordinatedProps,
  DocsPageEditorProps,
} from "./components/rumik/docs/docs-page-editor";
export type {
  BlockMoveGate,
  BlockMovePlanner,
  BlockMoveResolution,
} from "./components/rumik/docs/block-move-port";
export { useOptimisticStatus } from "./components/rumik/docs/use-optimistic-status";
export { useOptimisticTags } from "./components/rumik/docs/use-optimistic-tags";
export { MarkdownImportDialog } from "./components/rumik/docs/markdown-import-dialog";
export type {
  ImportDestination,
  ImportDestinationKind,
  MarkdownImportDialogProps,
  MarkdownImportItem,
  NativeDropEvent,
  PickedMarkdown,
} from "./components/rumik/docs/markdown-import-dialog";
export { IssueSpecDocPicker } from "./components/rumik/docs/issue-spec-doc-picker";
export type {
  IssueSpecDocPickerProps,
  SpecDocOption,
} from "./components/rumik/docs/issue-spec-doc-picker";

// The Workspace and Team pages, the Members settings and the role table (shared by web and desktop).
export { describeDocAudience, scopeCopy, scopeKindOf } from "./lib/scope-copy";
export type { DocAudienceFacts, ScopeCopyEntry, ScopeCopyInput, ScopeKind } from "./lib/scope-copy";
export { RoleCapabilityTable } from "./components/rumik/directory/role-capability-table";
export type {
  CapabilityCellView,
  CapabilityRowView,
  RoleCapabilityTableProps,
} from "./components/rumik/directory/role-capability-table";
export { ScopeCards } from "./components/rumik/directory/scope-cards";
export type { ScopeCardCounts, ScopeCardsProps } from "./components/rumik/directory/scope-cards";
export { WorkspacePage } from "./components/rumik/directory/workspace-page";
export type {
  WorkspaceMemberRow,
  WorkspacePageProps,
  WorkspaceTeamRow,
} from "./components/rumik/directory/workspace-page";
export { TeamOverviewPage } from "./components/rumik/directory/team-overview-page";
export type {
  TeamOverviewPageProps,
  TeamOverviewWorkView,
} from "./components/rumik/directory/team-overview-page";
export { MembersSettings } from "./components/rumik/directory/members-settings";
export type {
  InviteInput,
  MemberRoleValue,
  MembersSettingsCopy,
  MembersSettingsInvitation,
  MembersSettingsMember,
  MembersSettingsProps,
} from "./components/rumik/directory/members-settings";

// The first-run onboarding flow, shared by web and desktop (presentational; apps wire Convex/router).
export {
  initialsFromName,
  isIssuePrefix,
  isSlug,
  isUppercaseKey,
  keyFromName,
  listTimeZoneGroups,
  listTimeZones,
  matchesTimeZoneGroup,
  prefixFromName,
  sanitizeKey,
  slugFromName,
  timeZoneGroupDisplay,
} from "./components/rumik/onboarding/derive";
export type { TimeZoneGroup } from "./components/rumik/onboarding/derive";
export {
  AGENT_SCOPES,
  canSkip,
  countSkipped,
  CREATE_STEP,
  DONE_COPY,
  importAgentPrompt,
  importLinearCommands,
  needsWorkspace,
  onboardingShortcuts,
  placedLabel,
  primaryLabel,
  progressText,
  resumedRecords,
  ROLE_OPTIONS,
  roleLabel,
  shortcutOf,
  SKIP_ITEM,
  statusOf,
  STEP_COPY,
  STEP_IDS,
  stepIndex,
  stepLabel,
  STEPS_BEFORE_CREATE,
  STONE_STEP_IDS,
  stoneStates,
  summaryNote,
  TEAM_SUGGESTIONS,
} from "./components/rumik/onboarding/flow-model";
export type {
  OnboardingShortcut,
  OnboardingShortcutId,
  StepId,
  StepRecord,
  StepRecords,
} from "./components/rumik/onboarding/flow-model";
export {
  duplicateInviteIds,
  hasEmail,
  markOf,
  rowId,
} from "./components/rumik/onboarding/flow-state";
export type {
  CreatedWorkspace,
  DraftStage,
  FieldIssue,
  FlowDraft,
  InviteRow,
  TeamRow,
} from "./components/rumik/onboarding/flow-state";
export { FlowMobileHeader, FlowRail } from "./components/rumik/onboarding/flow-rail";
export type { FlowRailProps } from "./components/rumik/onboarding/flow-rail";
export {
  CommandBox,
  connectCliCommands,
  connectMcpCommand,
  connectMcpJson,
  KEY_PLACEHOLDER,
} from "./components/rumik/onboarding/commands";
export { TimeZoneField } from "./components/rumik/onboarding/time-zone-field";
export type {
  TimeZoneFieldCopy,
  TimeZoneFieldProps,
} from "./components/rumik/onboarding/time-zone-field";
export { CopyButton, KeysPractice, StepForm } from "./components/rumik/onboarding/step-forms";
export type { StepFormProps } from "./components/rumik/onboarding/step-forms";
export { StepPreview } from "./components/rumik/onboarding/step-previews";
export type { StepPreviewProps } from "./components/rumik/onboarding/step-previews";
export { OnboardingFlowView } from "./components/rumik/onboarding/onboarding-flow-view";
export type {
  OnboardingActions,
  OnboardingErrorInfo,
  OnboardingFlowViewProps,
  OnboardingTeam,
  OnboardingWorkspace,
} from "./components/rumik/onboarding/onboarding-flow-view";

// Dev-build tools: the flag store, deployment badge, Developer settings and onboarding replay.
export {
  FEATURE_FLAG_STORAGE_KEY,
  FeatureFlagsProvider,
  useFeatureFlag,
  useFeatureFlagSwitches,
} from "./lib/dev/feature-flags";
export type {
  FeatureFlagSwitch,
  FeatureFlagSwitches,
  FeatureFlagsProviderProps,
} from "./lib/dev/feature-flags";
export { deploymentLabel } from "./components/rumik/dev/deployment-label";
export { DevBadge } from "./components/rumik/dev/dev-badge";
export type { DevBadgeProps } from "./components/rumik/dev/dev-badge";
export {
  DEFAULT_DEVELOPER_SETTINGS_COPY,
  DeveloperSettingsView,
} from "./components/rumik/dev/developer-settings";
export type {
  DeveloperSettingsCopy,
  DeveloperSettingsViewProps,
} from "./components/rumik/dev/developer-settings";
export { OnboardingReplay } from "./components/rumik/dev/onboarding-replay";
export type { OnboardingReplayProps } from "./components/rumik/dev/onboarding-replay";

// Shared workspace pre-session screens (Sign-in, Invite, Join, Chooser).
export { AuthScreenFrame } from "./components/rumik/workspace-auth/auth-screen-frame";
export type { AuthScreenFrameProps } from "./components/rumik/workspace-auth/auth-screen-frame";
export { GOOGLE_BUTTON_LABEL, GoogleButton } from "./components/rumik/workspace-auth/google-button";
export type { GoogleButtonProps } from "./components/rumik/workspace-auth/google-button";
export { WorkspaceMark } from "./components/rumik/workspace-auth/workspace-mark";
export type {
  WorkspaceMarkProps,
  WorkspaceMarkSize,
} from "./components/rumik/workspace-auth/workspace-mark";
export { WorkspaceIdentityCard } from "./components/rumik/workspace-auth/workspace-identity-card";
export type { WorkspaceIdentityCardProps } from "./components/rumik/workspace-auth/workspace-identity-card";
export { WorkspaceSignInCard } from "./components/rumik/workspace-auth/workspace-sign-in-card";
export type {
  SignInCredentials,
  WorkspaceSignInCardProps,
  WorkspaceSignInIdentity,
} from "./components/rumik/workspace-auth/workspace-sign-in-card";
export {
  asksForSecondStep,
  TwoStepCodeCard,
} from "./components/rumik/workspace-auth/two-step-code-card";
export type {
  TwoStepCodeCardProps,
  TwoStepCodeClient,
} from "./components/rumik/workspace-auth/two-step-code-card";
export { TwoStepSettings } from "./components/rumik/workspace-auth/two-step-settings";
export type {
  TwoStepSettingsClient,
  TwoStepSettingsProps,
} from "./components/rumik/workspace-auth/two-step-settings";
export { WorkspaceInviteCard } from "./components/rumik/workspace-auth/workspace-invite-card";
export type {
  InviteAccountInput,
  InvitePreview,
  WorkspaceInviteCardProps,
} from "./components/rumik/workspace-auth/workspace-invite-card";
export {
  WorkspaceJoinCard,
  WorkspaceJoinOutcomeCard,
} from "./components/rumik/workspace-auth/workspace-join-card";
export type {
  JoinFoundResult,
  JoinLookupResult,
  WorkspaceJoinCardProps,
  WorkspaceJoinOutcomeCardProps,
} from "./components/rumik/workspace-auth/workspace-join-card";
export { WorkspaceChooserCard } from "./components/rumik/workspace-auth/workspace-chooser-card";
export type {
  ChooserWorkspaceEntry,
  WorkspaceChooserCardProps,
} from "./components/rumik/workspace-auth/workspace-chooser-card";
export { DEFAULT_SWITCHER_COPY, WorkspaceSwitcher } from "./components/rumik/workspace-switcher";
export type {
  SwitcherCopy,
  SwitcherDeploymentGroup,
  SwitcherDeploymentMode,
  SwitcherWorkspace,
  WorkspaceSwitcherProps,
} from "./components/rumik/workspace-switcher";
export { UiCopyProvider, useLocalizedAgo, useUiCopy, useUiLocale } from "./lib/copy/context";
export type { UiCopy } from "./lib/copy/context";
export { localizeCopy, msg, plural, toUiMessages } from "./lib/copy/messages";
export type { Localized, UiTranslator } from "./lib/copy/messages";
export { UI_COPY } from "./lib/copy/ui-copy";
