/** The words of the shared feedback components. */
export const FEEDBACK_COPY = {
  rejected: {
    editIssue: "Edit issue",
    createIssue: "Create issue",
    archiveIssue: "Archive issue",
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
  },
};
