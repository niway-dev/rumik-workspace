import { useCallback, useSyncExternalStore } from "react";
import { formatBranchName, resolveAutoStartStatus, type AutoStartStatus } from "@rumik/domain/git";

/** What the "Copy branch name" action is bound to, shown in its tooltip. */
export const COPY_BRANCH_SHORTCUT_LABEL = "Ctrl/⌘ Shift .";

type ShortcutEvent = Pick<
  KeyboardEvent,
  "code" | "key" | "shiftKey" | "metaKey" | "ctrlKey" | "altKey"
>;

/** `Cmd/Ctrl+Shift+.` on any layout: the physical period key, or the character it types. */
export function isCopyBranchShortcut(event: ShortcutEvent): boolean {
  if (!event.shiftKey || event.altKey || (!event.metaKey && !event.ctrlKey)) return false;
  return event.code === "Period" || event.key === "." || event.key === ">";
}

// ---- the personal `autoStartOnBranchCopy` preference ---------------------------------------
// Client-local until `memberPrefs` ships (Layer 5): it follows the browser profile, not the member.

const PREF_KEY = "rumik.autoStartOnBranchCopy";
const listeners = new Set<() => void>();

function readPref(): boolean {
  try {
    return globalThis.localStorage?.getItem(PREF_KEY) === "true";
  } catch {
    return false;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** The personal toggle, default off, kept in `localStorage` and shared by every screen and tab. */
export function useAutoStartOnBranchCopy(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(subscribe, readPref, () => false);
  const set = useCallback((next: boolean) => {
    try {
      globalThis.localStorage?.setItem(PREF_KEY, String(next));
    } catch {
      // Storage is unavailable: the toggle then lasts only until the next read.
    }
    for (const listener of listeners) listener();
  }, []);
  return [value, set];
}

// ---- the copy action -----------------------------------------------------------------------

async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Some webviews refuse the async API outside a permission prompt: use the legacy path.
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.appendChild(field);
  field.select();
  try {
    if (!document.execCommand("copy")) throw new Error("Could not copy to the clipboard.");
  } finally {
    field.remove();
  }
}

export type CopyBranchInput = {
  /** `RMK-12`; `null` for a draft issue the server has not numbered, which has no branch name yet. */
  key: string | null;
  title: string;
  labelNames: readonly string[];
  teamKey: string;
  /** The workspace's `branchNameTemplate`; absent means the default. */
  template: string | null | undefined;
  statusCategory: AutoStartStatus["category"];
  /** The team's statuses, to find its first `started` one. */
  statuses: readonly AutoStartStatus[];
  /** The member's `autoStartOnBranchCopy`. */
  autoStart: boolean;
  /** False for an admin who only reads the team, and while editing into a private draft. */
  canWrite: boolean;
  /** Moves the issue to a status. Only called for a forward move the caller may write. */
  start(statusId: string): Promise<void>;
};

export type CopyBranchResult = {
  name: string;
  /** The issue moved to its team's first started status. */
  started: boolean;
  /** Copying worked but the move did not; the branch name is on the clipboard either way. */
  startError?: unknown;
};

/** The branch name of an issue, as the one `formatBranchName` every client shares computes it. */
export function branchNameOf(input: CopyBranchInput): string | null {
  if (input.key === null) return null;
  return formatBranchName({
    key: input.key,
    title: input.title,
    labelNames: input.labelNames,
    teamKey: input.teamKey,
    ...(input.template ? { template: input.template } : {}),
  });
}

/**
 * Copies the branch name and, when the member turned the preference on and can write the team,
 * moves the issue forward from `backlog`/`unstarted` to the team's first `started` status. A
 * read-only admin copies the name and nothing else, with no error.
 */
export async function copyIssueBranch(input: CopyBranchInput): Promise<CopyBranchResult> {
  const name = branchNameOf(input);
  if (name === null) throw new Error("A draft issue has no branch name until it is numbered.");
  await writeClipboard(name);
  if (!input.autoStart || !input.canWrite) return { name, started: false };
  const target = resolveAutoStartStatus(input.statusCategory, input.statuses);
  if (target === null) return { name, started: false };
  try {
    await input.start(target);
    return { name, started: true };
  } catch (error) {
    return { name, started: false, startError: error };
  }
}
