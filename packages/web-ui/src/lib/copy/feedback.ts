import { msg, plural } from "./messages";

/** The words of the shared feedback components. */
export const FEEDBACK_COPY = {
  rejected: {
    editIssue: "Edit issue",
    createIssue: "Create issue",
    archiveIssue: "Archive issue",
    editIssues: "Edit issues",
    archiveIssues: "Archive issues",
    deleteIssues: "Delete issues",
    restoreIssues: "Restore issues",
    startDraft: "Start private draft",
    addToDraft: "Add to private draft",
    title: "Changes that need attention",
    description:
      "These changes did not reach the server. Copy what you typed before dismissing them.",
    empty: "Nothing needs attention.",
    copyFailed: "Could not copy. Select the text instead.",
    copied: "Copied",
    copy: "Copy",
    dismiss: "Dismiss",
  },
  common: {
    unassigned: "Unassigned",
  },
  app: {
    localData: "Could not open your local data",
    signOut: "Sign out",
    openingWorkspace: "Opening your workspace…",
    newerSchema:
      "This local data was written by a newer version of Rumik. Update the app to open it.",
    busy: "The local data is in use by another process. Close other Rumik windows, then try again.",
    full: "The disk is full. Free some space, then try again.",
    corrupt:
      "The local data file looks damaged and could not be opened. Changes already synced are safe in the workspace. Try again, or remove the local replica folder from the app data folder.",
    retryOrSwitch:
      "Try again. If it keeps failing, sign out to switch accounts, or remove the local replica folder from the app data folder.",
    unsavedDescription: "Unsaved description changes",
    needsConnection: "This needs a connection.",
    unknownError: "Unknown error",
    leaveMessage: "Unsaved description changes could not be saved. Leaving now discards them.",
    stay: "Stay",
    discardLeave: "Discard & leave",
  },
  account: {
    account: "Account",
    preferences: "Preferences",
    signOut: "Sign out",
    signOutRemove: "Sign out and remove local data",
    removeTitle: "Remove local data?",
    cancel: "Cancel",
    removeAnyway: "Remove anyway",
    changes: plural("{count} change has not synced", "{count} changes have not synced"),
    drafts: plural(
      "{count} doc draft is only on this device",
      "{count} doc drafts are only on this device",
    ),
    lossChanges: msg("{changes} and will be lost."),
    lossDrafts: msg("{drafts} and will be lost."),
    lossBoth: msg("{changes} and {drafts}. They will be lost."),
    keychainLocked: msg(
      "OS keychain is unavailable or locked{detail}. Sessions are kept in memory only and will not persist across restarts until the keychain is available.",
    ),
    retrying: "Retrying…",
    retryKeychain: "Retry keychain",
    keychainSave: msg(
      "Could not save your session to the OS keychain ({reason}). Your session will stay active in this window but will not survive a restart.",
    ),
  },
};
