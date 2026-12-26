import { msg, plural } from "./messages";

/** The rail, the panel, the command menu, the switcher and the sync footer. */
export const NAV_COPY_BY_AREA = {
  rail: {
    areas: "Areas",
    new: "New",
    search: "Search",
    unread: msg("{count} unread"),
    backToHome: "Back to Home",
  },
  panel: {
    resize: "Resize the panel",
    resizeHint: "Drag to resize. Double-click to reset.",
    unpin: msg("Unpin {name}"),
    unpinFailed: "Could not unpin this item.",
  },
  theme: {
    system: "System",
    light: "Light",
    dark: "Dark",
    current: msg("Theme: {theme}"),
    switchTo: msg("Theme: {theme}. Switch to {next}"),
  },
  commandMenu: {
    title: "Command menu",
    search: "Search or jump to…",
    actions: "Actions",
    createPrivateDoc: msg("Create “{name}” as a new private doc"),
    createNeedsConnection: "Creating a doc needs a connection.",
    noMatch: msg("No doc, issue or action is called “{query}”."),
    shortcutsRegion: "Keyboard shortcuts",
    shortcuts: "Shortcuts",
    move: "move",
    open: "open",
    close: "close",
    results: "Results",
    keys: "Keys",
  },
  sync: {
    justNow: "just now",
    minutesAgo: msg("{count} min ago"),
    hoursAgo: msg("{count} h ago"),
    daysAgo: msg("{count} d ago"),
    neverSynced: "Never synced on this device",
    lastSynced: msg("Last synced {when}"),
    needsAttention: plural("{count} change needs attention", "{count} changes need attention"),
    syncing: "Syncing…",
    offline: "Offline",
    offlineWaiting: plural("Offline — {count} change waiting", "Offline — {count} changes waiting"),
    signedOut: "Signed out",
    signedOutWaiting: plural(
      "Signed out — {count} change waiting",
      "Signed out — {count} changes waiting",
    ),
    error: "Sync error",
    synced: "Synced",
  },
};
