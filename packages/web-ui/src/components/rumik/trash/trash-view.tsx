import { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { CircleDot, FileText, Lock } from "lucide-react";
import {
  trashDaysLeft,
  trashDaysSince,
  type TrashItem,
  type TrashOutcome,
} from "@rumik/domain/scope";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { NativeSelect } from "../native-select";

/** How many rows are drawn before "Show more": a Trash can hold thousands. */
export const TRASH_PAGE_SIZE = 100;

export type TrashTab = "trash" | "archived";
type TypeFilter = "all" | TrashItem["kind"];
type TrashAction = "restore" | "delete" | "purge";

export type TrashViewCopy = {
  viewLabel: string;
  trashTab: string;
  archivedTab: string;
  typeFilter: string;
  allTypes: string;
  issues: string;
  docs: string;
  issue: string;
  doc: string;
  selectAll: string;
  select(label: string): string;
  selected(count: number): string;
  restore: string;
  delete: string;
  deleteNow: string;
  /** The confirmation of "Delete now" for one item, which it names. */
  purgeTitle(label: string): string;
  purgeManyTitle(count: number): string;
  purgeDescription: string;
  purgeConfirm: string;
  cancel: string;
  purgeFailed(count: number): string;
  restoreToOpen: string;
  privateMark: string;
  readOnly: string;
  draftKey: string;
  untitled: string;
  deletedAgo(days: number): string;
  daysLeft(days: number): string;
  archivedAgo(days: number): string;
  noEditorInTrash: string;
  noEditorArchived: string;
  emptyTrash: string;
  emptyArchived: string;
  emptyFiltered: string;
  loading: string;
  stillSyncing: string;
  restoreFailed(count: number): string;
  deleteFailed(count: number): string;
  dismiss: string;
  showMore: string;
};

const ago = (days: number) =>
  days === 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export const DEFAULT_TRASH_COPY: TrashViewCopy = {
  viewLabel: "Show",
  trashTab: "Trash",
  archivedTab: "Archived",
  typeFilter: "Filter by type",
  allTypes: "Issues and docs",
  issues: "Issues",
  docs: "Docs",
  issue: "Issue",
  doc: "Doc",
  selectAll: "Select all shown",
  select: (label) => `Select ${label}`,
  selected: (count) => `${count} selected`,
  restore: "Restore",
  delete: "Delete",
  deleteNow: "Delete now",
  purgeTitle: (label) => `Delete “${label}” permanently?`,
  purgeManyTitle: (count) => `Delete ${plural(count, "item")} permanently?`,
  purgeDescription:
    "This cannot be undone. The text, comments, files and history are removed for everyone.",
  purgeConfirm: "Delete permanently",
  cancel: "Cancel",
  purgeFailed: (count) => `Could not delete ${plural(count, "item")} permanently:`,
  restoreToOpen: "Restore to open it",
  privateMark: "Private",
  readOnly: "Read only: you are not in this team.",
  draftKey: "DRAFT",
  untitled: "Untitled",
  deletedAgo: (days) => `Deleted ${ago(days)}`,
  daysLeft: (days) => `${plural(days, "day")} left`,
  archivedAgo: (days) => `Archived ${ago(days)}`,
  noEditorInTrash: "An item in the Trash has no editor.",
  noEditorArchived: "An archived item has no editor.",
  emptyTrash: "The Trash is empty.",
  emptyArchived: "Nothing is archived.",
  emptyFiltered: "Nothing of this type here.",
  loading: "Loading…",
  stillSyncing: "Still downloading. The list may be incomplete.",
  restoreFailed: (count) => `Could not restore ${plural(count, "item")}:`,
  deleteFailed: (count) => `Could not delete ${plural(count, "item")}:`,
  dismiss: "Dismiss",
  showMore: "Show more",
};

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", gap: "10px", padding: "16px 24px" },
  bar: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  spacer: { flexGrow: 1 },
  note: { color: v5.ink3, fontSize: typeScale.label, margin: 0 },
  empty: {
    color: v5.ink3,
    fontSize: typeScale.ui,
    margin: 0,
    paddingBlock: "24px",
    textAlign: "center",
  },
  alert: {
    backgroundColor: v5.surf,
    borderColor: v5.danger,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    fontSize: typeScale.label,
    gap: "4px",
    padding: "10px 12px",
  },
  list: { listStyleType: "none", margin: 0, padding: 0 },
  item: { borderBottomColor: v5.line, borderBottomStyle: "solid", borderBottomWidth: "1px" },
  row: { alignItems: "center", display: "flex", gap: "10px", paddingBlock: "7px" },
  icon: { color: v5.ink3, display: "flex", flexShrink: 0 },
  key: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    minWidth: "64px",
  },
  title: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    flexGrow: 1,
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    minWidth: 0,
    overflow: "hidden",
    padding: 0,
    textAlign: "left",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: { color: v5.ink3, flexShrink: 0, fontSize: typeScale.small },
  private: { alignItems: "center", display: "inline-flex", gap: "3px" },
  actions: { display: "flex", flexShrink: 0, gap: "6px" },
  detail: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.label,
    gap: "10px",
    paddingBlockEnd: "8px",
    paddingInlineStart: "26px",
  },
});

const keyOf = (item: TrashItem) => `${item.kind}:${item.id}`;
const labelOf = (item: TrashItem, copy: TrashViewCopy) =>
  [item.key ?? copy.draftKey, item.title || copy.untitled].join(" ");
const timeOf = (item: TrashItem) => item.deletedAt ?? item.archivedAt;

/** The rows of one tab, newest first. A deleted item is in the Trash only, not in Archived too. */
export function trashTabItems(items: readonly TrashItem[], tab: TrashTab): TrashItem[] {
  return items
    .filter((item) => (tab === "trash") === (item.deletedAt !== undefined))
    .sort((a, b) => timeOf(b) - timeOf(a) || keyOf(a).localeCompare(keyOf(b)));
}

export type TrashViewProps = {
  /** `undefined` until the replica has answered. */
  items: readonly TrashItem[] | undefined;
  /** Every held scope is downloaded, so an empty list is really empty. */
  complete: boolean;
  onRestore(items: TrashItem[]): Promise<TrashOutcome>;
  onDelete(items: TrashItem[]): Promise<TrashOutcome>;
  /** "Delete now": asked for in a dialog first, and offered only for `purgeable` items. */
  onPurge(items: TrashItem[]): Promise<TrashOutcome>;
  copy?: TrashViewCopy;
  now?: number;
};

/**
 * The Trash screen: what was deleted or archived, with restore, delete for archived items, and
 * "Delete now" for deleted ones. Nothing here opens an editor.
 */
export function TrashView({
  items,
  complete,
  onRestore,
  onDelete,
  onPurge,
  copy = DEFAULT_TRASH_COPY,
  now = Date.now(),
}: TrashViewProps) {
  const [tab, setTab] = useState<TrashTab>("trash");
  const [type, setType] = useState<TypeFilter>("all");
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<string | null>(null);
  const [limit, setLimit] = useState(TRASH_PAGE_SIZE);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ action: TrashAction; outcome: TrashOutcome } | null>(
    null,
  );
  /** The keys "Delete now" is asking about. */
  const [confirming, setConfirming] = useState<readonly string[]>([]);
  /** The dialog is still on screen while it animates out, so it keeps naming what it asked about. */
  const [asked, setAsked] = useState<readonly TrashItem[]>([]);

  if (items === undefined) {
    return (
      <div {...stylex.props(styles.root)}>
        <p {...stylex.props(styles.note)}>{copy.loading}</p>
      </div>
    );
  }

  const inTab = {
    trash: trashTabItems(items, "trash"),
    archived: trashTabItems(items, "archived"),
  };
  const filtered = inTab[tab].filter((item) => type === "all" || item.kind === type);
  const shown = filtered.slice(0, limit);
  // Only what the filter shows is acted on, and never a row the viewer cannot write.
  const selected = filtered.filter((item) => item.writable && selection.has(keyOf(item)));
  const selectable = shown.filter((item) => item.writable);
  const allSelected =
    selectable.length > 0 && selectable.every((item) => selection.has(keyOf(item)));
  // Read again from `items`: what was restored or lost while the dialog was open drops out.
  const toPurge = inTab.trash.filter((item) => item.purgeable && confirming.includes(keyOf(item)));
  if (
    toPurge.length > 0 &&
    (toPurge.length !== asked.length || toPurge.some((item, index) => item !== asked[index]))
  ) {
    setAsked(toPurge);
  }
  const named = toPurge.length > 0 ? toPurge : asked;

  const reset = () => {
    setSelection(new Set());
    setOpened(null);
    setLimit(TRASH_PAGE_SIZE);
    setConfirming([]);
  };

  const toggle = (key: string, on: boolean) => {
    const next = new Set(selection);
    if (on) next.add(key);
    else next.delete(key);
    setSelection(next);
  };

  const run = async (action: TrashAction, targets: TrashItem[]) => {
    if (busy || targets.length === 0) return;
    setBusy(true);
    setRefused(null);
    try {
      const send = { restore: onRestore, delete: onDelete, purge: onPurge }[action];
      const outcome = await send(targets);
      if (outcome.failures.length > 0) setRefused({ action, outcome });
      // Only what succeeded leaves the selection: a refused row stays so it can be retried, and
      // acting on one row keeps the others.
      const failed = new Set(outcome.failures.map((failure) => `${failure.kind}:${failure.id}`));
      const done = new Set(targets.map(keyOf).filter((key) => !failed.has(key)));
      setSelection((previous) => new Set([...previous].filter((key) => !done.has(key))));
    } finally {
      setBusy(false);
    }
  };

  const actions = (targets: TrashItem[], disabled: boolean) => (
    <span {...stylex.props(styles.actions)}>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => void run("restore", targets)}
      >
        {copy.restore}
      </Button>
      {tab === "archived" ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => void run("delete", targets)}
        >
          {copy.delete}
        </Button>
      ) : null}
      {/* Only when every target may go: a button that silently skips some would mislead. */}
      {tab === "trash" && targets.every((item) => item.purgeable) ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => setConfirming(targets.map(keyOf))}
        >
          {copy.deleteNow}
        </Button>
      ) : null}
    </span>
  );

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.bar)}>
        <div role="group" aria-label={copy.viewLabel} {...stylex.props(styles.actions)}>
          {(["trash", "archived"] as const).map((value) => (
            <Button
              key={value}
              aria-pressed={tab === value}
              size="sm"
              variant={tab === value ? "secondary" : "ghost"}
              onClick={() => {
                setTab(value);
                setRefused(null);
                reset();
              }}
            >
              {`${value === "trash" ? copy.trashTab : copy.archivedTab} ${inTab[value].length}`}
            </Button>
          ))}
        </div>
        <span {...stylex.props(styles.spacer)} />
        <NativeSelect
          aria-label={copy.typeFilter}
          value={type}
          onChange={(event) => {
            setType(event.target.value as TypeFilter);
            reset();
          }}
        >
          <option value="all">{copy.allTypes}</option>
          <option value="issue">{copy.issues}</option>
          <option value="doc">{copy.docs}</option>
        </NativeSelect>
      </div>
      {complete ? null : <p {...stylex.props(styles.note)}>{copy.stillSyncing}</p>}
      {refused === null ? null : (
        <div role="alert" {...stylex.props(styles.alert)}>
          <span>
            {{
              restore: copy.restoreFailed,
              delete: copy.deleteFailed,
              purge: copy.purgeFailed,
            }[refused.action](refused.outcome.failures.length)}
          </span>
          {refused.outcome.failures.map((failure) => (
            <span key={`${failure.kind}:${failure.id}`}>
              {failure.label}: {failure.reason}
            </span>
          ))}
          <span>
            <Button size="sm" variant="ghost" onClick={() => setRefused(null)}>
              {copy.dismiss}
            </Button>
          </span>
        </div>
      )}
      {filtered.length === 0 ? (
        <p {...stylex.props(styles.empty)}>
          {inTab[tab].length > 0
            ? copy.emptyFiltered
            : tab === "trash"
              ? copy.emptyTrash
              : copy.emptyArchived}
        </p>
      ) : (
        <>
          <div {...stylex.props(styles.bar)}>
            <Checkbox
              aria-label={copy.selectAll}
              checked={allSelected}
              disabled={selectable.length === 0}
              onCheckedChange={(on) =>
                setSelection(new Set(on ? selectable.map((item) => keyOf(item)) : []))
              }
            />
            <span {...stylex.props(styles.note)}>{copy.selected(selected.length)}</span>
            {selected.length > 0 ? actions(selected, busy) : null}
          </div>
          <ul {...stylex.props(styles.list)}>
            {shown.map((item) => {
              const key = keyOf(item);
              const label = labelOf(item, copy);
              const Icon = item.kind === "issue" ? CircleDot : FileText;
              return (
                <li key={key} aria-label={label} {...stylex.props(styles.item)}>
                  <div {...stylex.props(styles.row)}>
                    <Checkbox
                      aria-label={copy.select(label)}
                      checked={item.writable && selection.has(key)}
                      disabled={!item.writable}
                      onCheckedChange={(on) => toggle(key, on === true)}
                    />
                    <span
                      role="img"
                      aria-label={item.kind === "issue" ? copy.issue : copy.doc}
                      {...stylex.props(styles.icon)}
                    >
                      <Icon size={14} />
                    </span>
                    <span {...stylex.props(styles.key)}>{item.key ?? copy.draftKey}</span>
                    <button
                      type="button"
                      aria-expanded={opened === key}
                      onClick={() => setOpened(opened === key ? null : key)}
                      {...stylex.props(styles.title)}
                    >
                      {item.title || copy.untitled}
                    </button>
                    <span {...stylex.props(styles.meta)}>{item.where}</span>
                    {item.private ? (
                      <span {...stylex.props(styles.meta, styles.private)}>
                        <Lock size={11} aria-hidden="true" />
                        {copy.privateMark}
                      </span>
                    ) : null}
                    <span {...stylex.props(styles.meta)}>
                      {item.deletedAt === undefined
                        ? copy.archivedAgo(trashDaysSince(item.archivedAt, now))
                        : `${copy.deletedAgo(trashDaysSince(item.deletedAt, now))} · ${copy.daysLeft(
                            trashDaysLeft(item.deletedAt, now),
                          )}`}
                    </span>
                    {actions([item], busy || !item.writable)}
                  </div>
                  {item.writable ? null : (
                    <div {...stylex.props(styles.detail)}>{copy.readOnly}</div>
                  )}
                  {opened === key ? (
                    <div {...stylex.props(styles.detail)}>
                      <span>
                        {item.deletedAt === undefined
                          ? copy.noEditorArchived
                          : copy.noEditorInTrash}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || !item.writable}
                        onClick={() => void run("restore", [item])}
                      >
                        {copy.restoreToOpen}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {filtered.length > shown.length ? (
            <div>
              <Button size="sm" variant="ghost" onClick={() => setLimit(limit + TRASH_PAGE_SIZE)}>
                {copy.showMore}
              </Button>
            </div>
          ) : null}
        </>
      )}
      <AlertDialog
        open={toPurge.length > 0}
        onOpenChange={(open) => (open ? undefined : setConfirming([]))}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {named.length === 1
                ? copy.purgeTitle(labelOf(named[0]!, copy))
                : named.length > 1
                  ? copy.purgeManyTitle(named.length)
                  : null}
            </AlertDialogTitle>
            <AlertDialogDescription>{copy.purgeDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>{copy.cancel}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirming([]);
                void run("purge", toPurge);
              }}
            >
              {copy.purgeConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
