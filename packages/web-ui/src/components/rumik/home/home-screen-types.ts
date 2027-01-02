import type { CSSProperties, ReactNode } from "react";
import type { FormatAgo } from "../home-blocks";
import type { Priority } from "../priority-icon";
import type { StatusCategory } from "../status-glyph";
import type { FooterStatus } from "../sync-footer";
import type { RejectedDrawerProps } from "../rejected-drawer";
import type { HomeScreenCopy } from "./home-screen-copy";

export type HomeScreenTab = "today" | "assigned" | "created";
export type HomeScreenPrivateTab = "private" | "pinned";

/** What the app knows about taking an issue right now; the view never writes it. */
export type HomeScreenTake =
  | { state: "ready" }
  | { state: "pending" }
  | { state: "offline"; reason: string }
  | { state: "lost"; holderName: string };

export type HomeScreenIssue = {
  id: string;
  /** `RMK-12`, or null for a create the server has not numbered yet. */
  key: string | null;
  unsynced?: boolean;
  title: string;
  priority: Priority;
  statusCategory: StatusCategory;
  statusName: string;
  projectName?: string | null;
  dueLabel?: string | null;
  dueToday?: boolean;
  updatedByName?: string | null;
  updatedAt?: number;
  fresh?: boolean;
  take?: HomeScreenTake;
};

export type HomeScreenIssueSection = {
  items: HomeScreenIssue[];
  total: number;
};

export type HomeScreenPrivateItem = {
  id: string;
  kind: "draft" | "note";
  title: string;
  updatedAt: number;
};

export type HomeScreenPinnedItem = {
  id: string;
  title: string;
  kind: "view" | "team" | "preset";
};

export type HomeScreenDoc = {
  id: string;
  title: string;
  updatedAt: number;
};

export type HomeScreenInboxItem = {
  id: string;
  /** The short avatar label: initials or `AI`. */
  actorLabel: string;
  agent?: boolean;
  title: string;
  subtitle: string;
  ageLabel: string;
  unread?: boolean;
};

export type HomeScreenSprint = {
  id: string;
  label: string;
  done: number;
  inProgress: number;
  total: number;
  /** The sprint's last day, already formatted, e.g. `Wed 6`. */
  endsLabel: string;
  otherRunning: number;
};

export type HomeScreenStagedChanges = {
  id: string;
  title: string;
  summary?: string;
};

export type HomeScreenStartItem = {
  id: string;
  title: string;
  description: string;
  /** A shortcut cap such as `C`. */
  keyHint?: string;
  icon?: ReactNode;
};

export type HomeScreenSetup = {
  label: string;
  onClick(): void;
};

export type HomeScreenLinkSlot = (look: {
  className: string | undefined;
  style: CSSProperties | undefined;
  children: ReactNode;
}) => ReactNode;

export type HomeScreenLinks = {
  issues?: HomeScreenLinkSlot;
  calendar?: HomeScreenLinkSlot;
  planSprint?: HomeScreenLinkSlot;
  inbox?: HomeScreenLinkSlot;
  notes?: HomeScreenLinkSlot;
  docs?: HomeScreenLinkSlot;
  thisWeek?: HomeScreenLinkSlot;
};

export type HomeScreenSync = Omit<RejectedDrawerProps, "open" | "onOpenChange"> & {
  status: FooterStatus;
};

export type HomeScreenViewProps = {
  copy?: HomeScreenCopy;
  memberName: string;
  nowMs: number;
  zone: string;
  formatAgo: FormatAgo;
  keys: { createIssue: string[] };
  sync: HomeScreenSync;
  links?: HomeScreenLinks;
  setup?: HomeScreenSetup;
  startHere?: HomeScreenStartItem[];
  lists: Record<HomeScreenTab, HomeScreenIssue[]>;
  /** A new value puts the lists back on `initialTab`, collapsed. */
  resetKey?: string;
  /** Nothing is known yet: draw placeholders, never an empty state. */
  loading?: boolean;
  loadingLabel?: string;
  initialTab?: HomeScreenTab;
  unassigned: HomeScreenIssueSection;
  updated: HomeScreenIssueSection;
  sprint: HomeScreenSprint | null;
  inboxItems: HomeScreenInboxItem[];
  agentItems?: HomeScreenInboxItem[];
  stagedChanges?: HomeScreenStagedChanges;
  privateItems: HomeScreenPrivateItem[];
  pinnedItems: HomeScreenPinnedItem[];
  docs: HomeScreenDoc[];
  onNewDoc(): void;
  onNewIssue(): void;
  newIssueDisabled?: boolean;
  onStartHere?(item: HomeScreenStartItem): void;
  onOpenIssue(issue: HomeScreenIssue): void;
  onTakeIssue?(issue: HomeScreenIssue): void;
  onOpenInboxItem(item: HomeScreenInboxItem): void;
  onOpenAgentItem?(item: HomeScreenInboxItem): void;
  onOpenPrivateItem(item: HomeScreenPrivateItem): void;
  onOpenStagedChanges?(): void;
  onOpenPinned(item: HomeScreenPinnedItem): void;
  onUnpinPinned(item: HomeScreenPinnedItem): void;
  onOpenDoc(doc: HomeScreenDoc): void;
  onQuickNote(text: string): void | Promise<void>;
  onRecord?: () => void;
  overlay?: ReactNode;
  onOverlayClose?: () => void;
};
