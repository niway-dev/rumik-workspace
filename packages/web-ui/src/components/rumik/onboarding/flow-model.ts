import type { ChecklistItemId, MemberRole } from "@rumik/domain/onboarding";

import type { AppId } from "../../../lib/navigation/areas";
import {
  lessonLabel,
  shortcutById,
  shortcutKeys,
  type ShortcutId as RegistryShortcutId,
} from "../../../lib/shortcuts";
import type { StoneState } from "../stone-progress";

/*
 * The first-run flow as data: its eleven steps, their copy, and the rules that turn a member's
 * choices into rail states and Getting started writes. The components only render it.
 */

export const STEP_IDS = [
  "welcome",
  "workspace",
  "teams",
  "invite",
  "work",
  "drafts",
  "agents",
  "docs",
  "github",
  "keys",
  "done",
] as const;

export type StepId = (typeof STEP_IDS)[number];

/** What happened to a step the member has left: finished, or skipped for Getting started. */
export type StepRecord = "done" | "skipped";

export type StepRecords = Partial<Record<StepId, StepRecord>>;

type StepCopy = { label: string; sub: string; title: string; lead: string; preview: string };

export const STEP_COPY: Record<Exclude<StepId, "done">, StepCopy> = {
  welcome: {
    label: "Welcome",
    sub: "Your name and role",
    title: "Welcome to Rumik",
    lead: "Rumik keeps issues, specs and docs together, on your device first, for people and the AI agents that work beside them. Setup takes about two minutes; everything after step 4 can wait.",
    preview: "The mark assembles",
  },
  workspace: {
    label: "Workspace",
    sub: "Name, URL and time zone",
    title: "Create your workspace",
    lead: "A workspace holds your teams, people, agents and docs. You can rename it later; the URL and issue prefix are how links and keys will read.",
    preview: "Workspace home",
  },
  teams: {
    label: "Teams",
    sub: "Who works where",
    title: "Set up your teams",
    lead: "Teams own issues, boards and docs. Start with the ones you have today; add more whenever.",
    preview: "Board and sync feeds",
  },
  invite: {
    label: "Invite people",
    sub: "No seat fees",
    title: "Invite your people",
    lead: "Bring the team in now, or later from Members. Invited people join the teams you pick.",
    preview: "Settings · Members",
  },
  work: {
    label: "Bring your work",
    sub: "Linear or empty",
    title: "Bring your work",
    lead: "Start with what you already have, or with a clean slate.",
    preview: "Your first board",
  },
  drafts: {
    label: "Private drafts",
    sub: "Live by default, draft on request",
    title: "Draft privately when you want to",
    lead: "Normal issue edits save live, immediately. Turn on My drafts to stage changes privately first; agent changes without publish wait as drafts for review. Docs can start private too, or merge offline edits when you reconnect.",
    preview: "Board with My drafts on",
  },
  agents: {
    label: "Agents",
    sub: "Keys, leases, CLI and MCP",
    title: "Give your agents a key",
    lead: "An agent works for you, with your access cut down to the scopes and teams you choose. It claims an issue with a time-limited lease and proposes drafts.",
    preview: "Agent lease and activity",
  },
  docs: {
    label: "Docs & local files",
    sub: "Specs as Markdown",
    title: "Docs that live next to the work",
    lead: "Specs, decisions and playbooks are Markdown documents with properties.",
    preview: "Spec doc with properties",
  },
  github: {
    label: "GitHub",
    sub: "Branches and PR status",
    title: "Connect GitHub",
    lead: "Branch names come from issues, and pull requests that name an issue link and move it by your rules.",
    preview: "Issue with pull requests",
  },
  keys: {
    label: "Keyboard",
    sub: "Four shortcuts",
    title: "Learn four keys",
    lead: "Rumik is built for the keyboard. Learn these four; the rest are one ⌘K away.",
    preview: "Try a shortcut",
  },
};

export const DONE_COPY = {
  label: "Done",
  sub: "Open your workspace",
  preview: "Pieces settle into place",
};

export function stepLabel(id: StepId): string {
  return id === "done" ? DONE_COPY.label : STEP_COPY[id].label;
}

export function stepIndex(id: StepId): number {
  return STEP_IDS.indexOf(id);
}

/** Steps that ask for nothing: "Skip for now" leaves them for later. */
export function canSkip(id: StepId): boolean {
  const index = stepIndex(id);
  return index >= stepIndex("work") && index <= stepIndex("keys");
}

/** The last step before the server has a workspace: its button creates it. */
export const CREATE_STEP: StepId = "teams";

/** The steps whose answers the create call sends, in order. */
export const STEPS_BEFORE_CREATE = STEP_IDS.slice(0, stepIndex(CREATE_STEP) + 1) as ReadonlyArray<
  Exclude<StepId, "done">
>;

/** Steps that need the workspace to exist. */
export function needsWorkspace(id: StepId): boolean {
  return stepIndex(id) > stepIndex(CREATE_STEP);
}

/** The Getting started item a skip of this step leaves open, when it has one. */
export const SKIP_ITEM: Partial<Record<StepId, ChecklistItemId>> = {
  invite: "invite",
  agents: "agent",
  github: "github",
  keys: "keys",
};

export function primaryLabel(
  id: StepId,
  context: {
    hasInvites: boolean;
    pendingInvites?: number;
    /** Back on the teams step after creating: the button only moves on. */
    workspaceCreated?: boolean;
    workspaceName: string;
  },
) {
  switch (id) {
    case "welcome":
      return "Get started";
    case "teams":
      return context.workspaceCreated === true ? "Continue" : "Create workspace";
    case "invite":
      if (context.pendingInvites !== undefined && context.pendingInvites > 0) {
        return context.pendingInvites > 1
          ? `Create ${context.pendingInvites} links`
          : "Create link";
      }
      return context.hasInvites ? "Continue" : "Invite later";
    case "keys":
      return "Finish setup";
    case "done":
      return `Open ${context.workspaceName}`;
    default:
      return "Continue";
  }
}

/** The nine stones are steps 2 to 10: the welcome is the quarry and done is the wall. */
export const STONE_STEP_IDS = STEP_IDS.slice(1, -1) as ReadonlyArray<Exclude<StepId, "done">>;

export function stoneStates(current: StepId, records: StepRecords): StoneState[] {
  return STONE_STEP_IDS.map((id) => statusOf(id, current, records));
}

export function statusOf(id: StepId, current: StepId, records: StepRecords): StoneState {
  if (id === current) return "current";
  return records[id] ?? "todo";
}

/** "4/11 · 30%": where the member is, and how much of steps 2 to 10 is behind them. */
export function progressText(current: StepId, records: StepRecords): string {
  const settled = STONE_STEP_IDS.filter((id) => records[id] !== undefined).length;
  return `${stepIndex(current) + 1}/${STEP_IDS.length} · ${Math.round((settled / STONE_STEP_IDS.length) * 100)}%`;
}

export function placedLabel(records: StepRecords): string {
  const placed = STONE_STEP_IDS.filter((id) => records[id] === "done").length;
  return `${placed} of ${STONE_STEP_IDS.length} stone pieces placed`;
}

/**
 * The records a resumed flow starts from: the URL names the step, and every step before it was
 * left one way or the other. Skips already reached the server, so Getting started is exact even
 * when the rail here shows a skipped step as done.
 */
export function resumedRecords(current: StepId, skipped: ReadonlyArray<ChecklistItemId>) {
  const records: StepRecords = {};
  for (const id of STEP_IDS.slice(0, stepIndex(current))) {
    const item = SKIP_ITEM[id];
    records[id] = item !== undefined && skipped.includes(item) ? "skipped" : "done";
  }
  return records;
}

export const ROLE_OPTIONS: ReadonlyArray<{ id: MemberRole; label: string }> = [
  { id: "engineering", label: "Engineering" },
  { id: "design", label: "Design" },
  { id: "product", label: "Product" },
  { id: "leadership", label: "Leadership" },
  { id: "other", label: "Something else" },
];

export function roleLabel(role: MemberRole | null): string {
  return ROLE_OPTIONS.find((option) => option.id === role)?.label ?? "Member";
}

export type OnboardingShortcutId = "create" | "command" | "search" | "issues" | "home";

export type OnboardingShortcut = {
  id: OnboardingShortcutId;
  /** The registry wording; the lesson shows the macOS keys, since either Cmd or Ctrl counts. */
  label: string;
  keys: string[];
};

type ShortcutDef = { registryId: RegistryShortcutId; label: string };

const SHORTCUT_DEFS: Record<OnboardingShortcutId, ShortcutDef> = {
  create: { registryId: "create-issue", label: lessonLabel("create-issue") },
  command: { registryId: "command-menu", label: lessonLabel("command-menu") },
  search: { registryId: "search-issues", label: lessonLabel("search-issues") },
  issues: { registryId: "go-issues", label: lessonLabel("go-issues") },
  home: { registryId: "go-home", label: shortcutById("go-home").label },
};

const LESSON_ORDER: Record<AppId, readonly OnboardingShortcutId[]> = {
  web: ["create", "command", "search", "issues"],
  desktop: ["create", "command", "home", "issues"],
};

/** The four shortcuts the Keyboard step teaches on one app, read from the shortcut registry. */
export function onboardingShortcuts(
  app: AppId = "web",
  os: "mac" | "other" = "mac",
): readonly OnboardingShortcut[] {
  return LESSON_ORDER[app].map((id) => {
    const def = SHORTCUT_DEFS[id];
    return {
      id,
      label: def.label,
      keys: shortcutKeys(def.registryId, app, os) ?? [],
    };
  });
}

/** The web lesson, for callers that are web-only, such as Home's Getting started practice dialog. */
export const ONBOARDING_SHORTCUTS: readonly OnboardingShortcut[] = onboardingShortcuts("web");

/**
 * Which shortcut a key press completes. `G I` and `G H` are sequences, so the previous key is
 * passed in. Either Cmd or Ctrl counts as the command key on every platform.
 */
export function shortcutOf(
  event: { key: string; metaKey: boolean; ctrlKey: boolean },
  previousKey: string | null,
  app: AppId = "web",
): OnboardingShortcutId | null {
  const key = event.key.toLowerCase();
  const mod = event.metaKey || event.ctrlKey;
  if (mod && key === "k") return "command";
  if (mod) return null;
  if (key === "c") return "create";
  if (app === "web" && key === "/") return "search";
  if (key === "i" && previousKey === "g") return "issues";
  if (app === "desktop" && key === "h" && previousKey === "g") return "home";
  return null;
}

/** Ideas for more teams; a suggestion hides once a row uses its key. */
export const TEAM_SUGGESTIONS = [
  { name: "Design", key: "DSN" },
  { name: "Platform", key: "PLAT" },
  { name: "Growth", key: "GRW" },
] as const;

export const AGENT_SCOPES = [
  { id: "read", note: "Read issues and docs", risky: false },
  { id: "drafts:write", note: "Propose changes as drafts", risky: false },
  { id: "lease", note: "Claim and renew issue leases", risky: false },
  { id: "publish", note: "Writes live without review", risky: true },
] as const;

export function linearImportCommand(teamKey: string): string {
  return `rumik import linear --from-team ENG --team ${teamKey}`;
}

export function summaryNote(record: StepRecord | undefined): string {
  if (record === "done") return "Done";
  if (record === "skipped") return "In Getting started";
  return "Not visited";
}

export function countSkipped(records: StepRecords): number {
  return STEP_IDS.filter((id) => records[id] === "skipped").length;
}
