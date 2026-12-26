import "../app-config";

// The adapters that turn the message catalogs into the copy the shared components take. Both apps
// use these; the components themselves never import this package.
export { TranslatedUiCopy } from "./translated-ui-copy";
export { useHomeCopy } from "./home-copy";
export { useInboxCopy } from "./inbox-copy";
export { useSprintsPanelCopy } from "./sprints-copy";
export { useSprintCalendarCopy } from "./calendar-copy";
export { useErrorMessage, useSprintErrorMessage } from "./error-copy";
export { useEmptyNoteLabels, useNoteToolbarLabels, useRecordingLabels } from "./notes-copy";
