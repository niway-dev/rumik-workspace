import type { GreetingPeriod } from "../home-intro";

/** Every word the new Home view draws. Each app passes its translation of every entry. */
export type HomeScreenCopy = {
  greeting: (period: GreetingPeriod, name: string) => string;
  newDoc: string;
  newIssue: string;

  myIssues: string;
  tabs: { today: string; assigned: string; created: string };
  emptyToday: (key: string) => string;
  emptyAssigned: (key: string) => string;
  emptyCreated: string;
  more: (count: number) => string;
  showLess: string;
  thisWeek: string;
  unassignedTitle: string;
  updatedTitle: string;
  devIssues: string;
  allIssues: string;
  take: string;
  taking: string;
  takeIssue: (key: string) => string;
  hasIt: (name: string) => string;
  startHere: string;
  startHereEmpty: string;
  sprintProgress: (done: number, total: number) => string;
  sprintEnds: (ends: string) => string;
  sprintBar: (done: number, inProgress: number, rest: number) => string;
  otherSprints: (count: number) => string;
  otherSprintsTitle: (count: number) => string;
  calendar: string;
  noSprint: string;
  planSprint: string;

  inbox: string;
  inboxEmpty: string;
  inboxUnread: string;
  inboxRead: string;
  seeAll: string;
  open: string;
  agentsTitle: string;
  privateTab: string;
  pinnedTab: string;
  notesAndDocs: string;
  privateEmptyLine: string;
  pinnedEmpty: string;
  notes: string;
  docs: string;
  unpin: (title: string) => string;
  recentDocs: string;
  quickNoteLabel: string;
  quickNotePlaceholder: string;
  quickNotePlaceholderBig: string;
  recordNote: string;
  draftKey: string;
  untitledDoc: string;
  untitledNote: string;
  peekLabel: string;
};

/** The English defaults of Home's copy. */
export const HOME_SCREEN_COPY: HomeScreenCopy = {
  greeting: (period, name) =>
    `${period === "morning" ? "Good morning" : period === "afternoon" ? "Good afternoon" : "Good evening"}${name === "" ? "" : `, ${name}`}`,
  newDoc: "New doc",
  newIssue: "New issue",

  myIssues: "My issues",
  tabs: { today: "Today", assigned: "Assigned", created: "Created" },
  emptyToday: (key) => `Nothing assigned to you. Take one of these, or press ${key}.`,
  emptyAssigned: (key) => `Nothing assigned to you. Take one of these, or press ${key}.`,
  emptyCreated: "You have not created any issues.",
  more: (count) => `${count} more`,
  showLess: "Show less",
  thisWeek: "This week",
  unassignedTitle: "Unassigned",
  updatedTitle: "Updated in your teams",
  devIssues: "Dev issues",
  allIssues: "All issues",
  take: "Take",
  taking: "Taking…",
  takeIssue: (key) => `Take ${key}`,
  hasIt: (name) => `${name} has it`,
  startHere: "Start here",
  startHereEmpty: "Nothing to start with yet.",
  sprintProgress: (done, total) => `${done} of ${total} done`,
  sprintEnds: (ends) => `ends ${ends}`,
  sprintBar: (done, inProgress, rest) => `${done} done, ${inProgress} in progress, ${rest} to do`,
  otherSprints: (count) => `+${count}`,
  otherSprintsTitle: (count) => `${count} other ${count === 1 ? "sprint" : "sprints"} running`,
  calendar: "Calendar",
  noSprint: "No sprint is running.",
  planSprint: "Plan a sprint",

  inbox: "Inbox",
  inboxEmpty: "Nothing waiting on you",
  inboxUnread: "Unread",
  inboxRead: "Read",
  seeAll: "See all",
  open: "Open",
  agentsTitle: "Agents",
  privateTab: "Private",
  pinnedTab: "Pinned",
  notesAndDocs: "Notes and docs",
  privateEmptyLine: "Your notes and drafts show up here.",
  pinnedEmpty: "Pin a view to keep it here.",
  notes: "Notes",
  docs: "Docs",
  unpin: (title) => `Unpin ${title}`,
  recentDocs: "Recent docs",
  quickNoteLabel: "Quick note, only you can see it",
  quickNotePlaceholder: "Quick note, only you see it",
  quickNotePlaceholderBig: "Quick note, only you see it. Enter saves it.",
  recordNote: "Record a note",
  draftKey: "DRAFT",
  untitledDoc: "Untitled",
  untitledNote: "Untitled note",
  peekLabel: "Issue",
};
