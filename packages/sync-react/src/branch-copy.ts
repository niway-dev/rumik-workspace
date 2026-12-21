import { useCallback, useEffect, useSyncExternalStore } from "react";
import { matchesShortcut, shortcutCrossOsLabel, type KeyEventLike } from "@rumik/domain/shortcuts";
import { newLogicalId } from "@rumik/domain/scope";
import { SYNC_SCHEMA_TABLE } from "@rumik/application/sync";
import { useReplicaRow, useReplicaRows, useReplicaScopes, useSyncEngine } from "./hooks";
import { formatBranchName, resolveAutoStartStatus, type AutoStartStatus } from "@rumik/domain/git";

function copyBranchShortcutLabel(): string {
  const label = shortcutCrossOsLabel("copyBranch", "web");
  if (label === null) throw new Error('Shortcut "copyBranch" has no web binding');
  return label;
}

/** What the "Copy branch name" action is bound to, shown in its tooltip. */
export const COPY_BRANCH_SHORTCUT_LABEL = copyBranchShortcutLabel();

type ShortcutEvent = Pick<
  KeyboardEvent,
  "code" | "key" | "shiftKey" | "metaKey" | "ctrlKey" | "altKey"
>;

/** `Cmd/Ctrl+Shift+.` on any layout: derived from `SHORTCUT_CATALOG.copyBranch`. */
export function isCopyBranchShortcut(event: ShortcutEvent): boolean {
  return matchesShortcut("copyBranch", event as KeyEventLike, {
    app: "web",
    os: "mac",
    anyMod: true,
  });
}

// ---- the personal `autoStartOnBranchCopy` preference ---------------------------------------
// It lives in the member's synced `memberPrefs` row (scope `user:<memberId>`), so it follows the
// member to every device. The old per-device `localStorage` value is kept readable until the
// synced row holds it, and is copied over once (see `planBranchCopyMigration`).

const PREF_KEY = "rumik.autoStartOnBranchCopy";
const UPDATE_PREFS_FN = "memberPrefs:updateMemberPrefs";
const listeners = new Set<() => void>();

/** The old per-device value: `null` when the key was never written. */
function readLegacy(): boolean | null {
  try {
    const raw = globalThis.localStorage?.getItem(PREF_KEY);
    return raw === "true" ? true : raw === "false" ? false : null;
  } catch {
    return null;
  }
}

function removeLegacy(): void {
  try {
    globalThis.localStorage?.removeItem(PREF_KEY);
  } catch {
    // Storage is unavailable: nothing to remove.
  }
}

function subscribeLegacy(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export type BranchCopyMigrationInput = {
  /** The replica holds the `user:` scope's `memberPrefs` rows, so an empty row means "none yet", not "not loaded". */
  scopeReady: boolean;
  /** The member's synced value; `undefined` when the row or the field is missing. */
  synced: boolean | undefined;
  /** The old `localStorage` value; `null` when the key is absent. */
  legacy: boolean | null;
  /** A `memberPrefs` write is queued or was rejected, so the replica row may be optimistic. */
  writePending: boolean;
};

export type BranchCopyMigration =
  | { action: "none" }
  /** Send the old value; keep the key until the synced row holds it. */
  | { action: "push"; value: boolean }
  /** The synced row holds a value: the key has done its job. */
  | { action: "clearLegacy" };

/**
 * One device's migration step. It waits for the `user:` scope, never sends a value over a stored
 * one (a second device cannot clobber the first), and asks to remove the key only once the synced
 * row holds a value that is not an unconfirmed local write.
 */
export function planBranchCopyMigration(input: BranchCopyMigrationInput): BranchCopyMigration {
  if (!input.scopeReady || input.legacy === null || input.writePending) return { action: "none" };
  if (input.synced !== undefined) return { action: "clearLegacy" };
  return { action: "push", value: input.legacy };
}

let migrating = false;

/**
 * The personal toggle, default off, stored in `memberPrefs` and shared by every screen and device.
 * Until the `user:` scope is ready, a change is kept in `localStorage` and migrated afterwards.
 */
export function useAutoStartOnBranchCopy(): [boolean, (value: boolean) => void] {
  const { engine, store } = useSyncEngine();
  const scopes = useReplicaScopes();
  const userScope = scopes?.warm.find((scope) => scope.startsWith("user:")) ?? null;
  const scopeReady = userScope !== null && (scopes?.ready.includes(userScope) ?? false);
  const memberId = userScope === null ? null : userScope.slice("user:".length);
  const prefsRows = useReplicaRows(
    "memberPrefs",
    userScope === null ? undefined : { scopeKey: userScope },
  );
  const schemaRow = useReplicaRow(SYNC_SCHEMA_TABLE, userScope ?? "");
  const holdsTable =
    userScope !== null &&
    Array.isArray(schemaRow?.data.tables) &&
    schemaRow.data.tables.includes("memberPrefs");
  const prefs = userScope === null ? undefined : prefsRows?.find((row) => row.id === memberId);
  const workspaceId = useReplicaRows("workspaces")?.[0]?.id ?? null;
  const legacy = useSyncExternalStore(subscribeLegacy, readLegacy, () => null);

  const stored = prefs?.data.autoStartOnBranchCopy;
  const synced = typeof stored === "boolean" ? stored : undefined;
  const value = synced ?? legacy ?? false;

  useEffect(() => {
    // `prefsRows` is `undefined` until the replica read lands: an unread row is not an empty one.
    if (!scopeReady || userScope === null || memberId === null || workspaceId === null) return;
    if (prefsRows === undefined || migrating) return;
    migrating = true;
    void (async () => {
      try {
        // Decide from the store, not from what this render saw: the reads below are async.
        const [outbox, rejected, row, schema] = await Promise.all([
          store.listOutbox(),
          store.listRejected(),
          store.getRow("memberPrefs", memberId),
          store.getRow(SYNC_SCHEMA_TABLE, userScope),
        ]);
        // A scope with a cursor may still lack this table's rows: an upgraded client backfills
        // them in its next round, and "no row yet" before that is not "no value".
        const holdsTable =
          Array.isArray(schema?.data.tables) && schema.data.tables.includes("memberPrefs");
        const writePending =
          outbox.some((item) => item.fn === UPDATE_PREFS_FN) ||
          rejected.some((item) => item.fn === UPDATE_PREFS_FN);
        const storedValue = row?.data.autoStartOnBranchCopy;
        const plan = planBranchCopyMigration({
          scopeReady: holdsTable,
          synced: typeof storedValue === "boolean" ? storedValue : undefined,
          legacy: readLegacy(),
          writePending,
        });
        if (plan.action === "clearLegacy") {
          removeLegacy();
          for (const listener of listeners) listener();
        } else if (plan.action === "push") {
          // `ifUnset`: the server keeps a value another device already stored.
          await writePrefs(plan.value, true);
        }
      } catch {
        // The next change of the row tries again; the key stays until the row holds the value.
      } finally {
        migrating = false;
      }
    })();
    // `writePrefs` closes over the same inputs as the effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    scopeReady,
    userScope,
    memberId,
    workspaceId,
    holdsTable,
    prefsRows === undefined,
    synced,
    prefs?.rev,
    store,
  ]);

  async function writePrefs(next: boolean, ifUnset = false): Promise<void> {
    if (userScope === null || memberId === null || workspaceId === null) return;
    const operationId = newLogicalId();
    // Only the fields this write sets: a row built here that merges over a real one (the server
    // may already hold it) must not carry empty `pins` or defaults.
    const base = prefs?.data ?? { id: memberId, memberId, scopeKey: userScope, rev: 0 };
    await engine.write({
      fn: UPDATE_PREFS_FN,
      args: {
        workspaceId,
        operationId,
        autoStartOnBranchCopy: next,
        ...(ifUnset ? { ifUnset } : {}),
      },
      scopeKey: userScope,
      operationId,
      optimistic: {
        table: "memberPrefs",
        id: memberId,
        scopeKey: userScope,
        rev: prefs?.rev ?? 0,
        data: { ...base, autoStartOnBranchCopy: next },
      },
    });
  }

  const set = useCallback(
    (next: boolean) => {
      if (scopeReady && workspaceId !== null) {
        void writePrefs(next);
        return;
      }
      // The scope is not ready yet: keep the choice on this device; the migration sends it.
      try {
        globalThis.localStorage?.setItem(PREF_KEY, String(next));
      } catch {
        // Storage is unavailable: the toggle then lasts only until the next read.
      }
      for (const listener of listeners) listener();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopeReady, userScope, memberId, workspaceId, prefs, engine],
  );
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
