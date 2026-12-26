import "../app-config";

// The adapters that turn the message catalogs into the copy the shared components take. The apps
// use these; the components themselves never import this package.
export { TranslatedUiCopy } from "./translated-ui-copy";
export { useHomeCopy } from "./home-copy";
export { useInboxCopy } from "./inbox-copy";
export { useSprintsPanelCopy } from "./sprints-copy";
export { useSprintCalendarCopy } from "./calendar-copy";
export {
  useDocWriteErrorMessage,
  useErrorCopy,
  useErrorMessage,
  useSprintErrorMessage,
  useUploadErrorMessage,
} from "./error-copy";
export { useEmptyNoteLabels, useNoteToolbarLabels, useRecordingLabels } from "./notes-copy";
export {
  globalShortcutSettingId,
  settingsRegistryCopy,
  type SettingsCopy,
  useSettingsCopy,
} from "./settings-copy";
export { useTeamSettingsCopy } from "./team-settings-copy";
export { useAgentsCopy } from "./agents-copy";
export {
  CONDITION_KEYS,
  membersCapabilities,
  useMembersCapabilities,
  useMembersCopy,
} from "./members-copy";
export { useWorkspaceSwitcherCopy } from "./switcher-copy";
