import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useRef, useState, type ReactNode } from "react";
import { useUiCopy } from "../../lib/copy/context";
import type { IssueSelection } from "../../lib/selection/use-issue-selection";
import { toastFailed, toastRemoved, toastUndoFailed } from "../../lib/removed-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { type MenuEntry, RowMenuButton } from "./row-menu";

export const BULK_CONFIRM_ABOVE = 10;

export type BulkItem = {
  id: string;
  issueKey: string | null;
  statusId: string;
  priority: number;
  assigneeMemberId: string | null;
  labelIds: readonly string[];
};

export type BulkPatch = {
  statusId?: string;
  priority?: number;
  assigneeMemberId?: string | null;
  addLabelIds?: string[];
  removeLabelIds?: string[];
};

export type BulkFailure = { id: string; reason: string; error?: unknown };

export type BulkResult = {
  queued: string[];
  skipped: string[];
  failed: BulkFailure[];
};

export type BulkWrites = {
  updateIssues(issueIds: readonly string[], patch: BulkPatch): Promise<BulkResult>;
  archiveIssues(issueIds: readonly string[]): Promise<BulkResult>;
  deleteIssues(issueIds: readonly string[]): Promise<BulkResult>;
  restoreIssues(issueIds: readonly string[]): Promise<BulkResult>;
};

export type BulkIssuesOptions = {
  selection: IssueSelection;
  items: readonly BulkItem[];
  writes: BulkWrites | null;
  statuses: readonly { id: string; name: string }[];
  members: readonly { id: string; name: string }[];
  labels: readonly { id: string; name: string }[];
  failureText(failure: BulkFailure): string;
  onRemoved?(issueIds: readonly string[]): void;
  onOpenTrash?: (() => void) | undefined;
};

export type BulkIssues = {
  bar: ReactNode;
  menuOf(issueId: string): (() => MenuEntry[]) | null;
};

type Action = "archive" | "delete";

const styles = stylex.create({
  dock: {
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 auto",
    justifyContent: "center",
    padding: "0 16px 16px",
  },
  card: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: `${v5.sheen}, ${v5.shadow}`,
    boxSizing: "border-box",
    color: v5.ink2,
    display: "flex",
    flexWrap: "wrap",
    fontSize: typeScale.ui,
    gap: "4px",
    maxWidth: "100%",
    padding: "6px",
  },
  count: { color: v5.ink, fontWeight: 600, paddingInline: "6px", whiteSpace: "nowrap" },
  value: {
    maxWidth: "200px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

const MIXED = Symbol("mixed");

function shared<T>(values: readonly T[]): T | typeof MIXED {
  return values.every((value) => value === values[0]) ? values[0]! : MIXED;
}

export function useBulkIssues({
  selection,
  items,
  writes,
  statuses,
  members,
  labels,
  failureText,
  onRemoved,
  onOpenTrash,
}: BulkIssuesOptions): BulkIssues {
  const ui = useUiCopy().issues;
  const copy = ui.bulk;
  const [confirm, setConfirm] = useState<Action | null>(null);
  const removing = useRef(false);
  const selected =
    selection.ids.size === 0 ? [] : items.filter((item) => selection.ids.has(item.id));
  const count = selected.length;
  const ids = () => selected.map((item) => item.id);
  const keysOf = (issueIds: readonly string[]) => {
    const keys = new Map(items.map((item) => [item.id, item.issueKey]));
    return issueIds.map((id) => keys.get(id) ?? id).join(", ");
  };

  const report = (result: BulkResult, keys: (issueIds: readonly string[]) => string) => {
    const [first] = result.failed;
    if (first !== undefined) {
      const failed = keys(result.failed.map((failure) => failure.id));
      toastFailed(copy.failed({ keys: failed, reason: failureText(first) }));
    }
    if (result.skipped.length > 0) toastFailed(copy.skipped({ keys: keys(result.skipped) }));
  };

  const patch = async (change: BulkPatch) => {
    if (writes === null) return;
    report(await writes.updateIssues(ids(), change), keysOf);
  };

  const removeSelected = async (writes: BulkWrites, action: Action) => {
    const keys = new Map(selected.map((item) => [item.id, item.issueKey]));
    const keyList = (issueIds: readonly string[]) =>
      issueIds.map((id) => keys.get(id) ?? id).join(", ");
    const target = ids();
    const result =
      action === "archive" ? await writes.archiveIssues(target) : await writes.deleteIssues(target);
    report(result, keyList);
    const { queued } = result;
    if (queued.length === 0) return;
    onRemoved?.(queued);
    const trash = { onOpenTrash, trashLabel: copy.openTrash };
    const undo = async () => {
      const restored = await writes.restoreIssues(queued);
      if (restored.failed.length === 0) return;
      const failed = keyList(restored.failed.map((failure) => failure.id));
      toastUndoFailed({ ...withTrash(trash), message: copy.undoFailed({ keys: failed }) });
    };
    const said = action === "archive" ? copy.archived : copy.trashed;
    toastRemoved({
      ...withTrash(trash),
      message: said({ count: queued.length }),
      undoLabel: copy.undo,
      onUndo: () => void undo(),
    });
  };

  const remove = async (action: Action) => {
    if (writes === null || removing.current) return;
    removing.current = true;
    try {
      await removeSelected(writes, action);
    } finally {
      removing.current = false;
    }
  };

  const request = (action: Action) => {
    if (count > BULK_CONFIRM_ABOVE) setConfirm(action);
    else void remove(action);
  };

  const item = (id: string, label: string, onSelect: () => void): MenuEntry => ({
    kind: "item",
    id,
    label,
    onSelect,
  });
  const nameIn = (rows: readonly { id: string; name: string }[], id: string) =>
    rows.find((row) => row.id === id)?.name ?? "";

  const statusEntries = () =>
    statuses.map((status) =>
      item(status.id, status.name, () => void patch({ statusId: status.id })),
    );
  const priorityEntries = () =>
    Object.entries(ui.priorities).map(([value, label]) =>
      item(value, label, () => void patch({ priority: Number(value) })),
    );
  const assigneeEntries = () => [
    item("none", copy.unassigned, () => void patch({ assigneeMemberId: null })),
    ...members.map((member) =>
      item(member.id, member.name, () => void patch({ assigneeMemberId: member.id })),
    ),
  ];
  const labelEntries = (): MenuEntry[] => {
    const toAdd = labels.filter((label) => !selected.every((i) => i.labelIds.includes(label.id)));
    const toRemove = labels.filter((label) => selected.some((i) => i.labelIds.includes(label.id)));
    return [
      {
        kind: "submenu",
        id: "add-label",
        label: copy.addLabel,
        disabled: toAdd.length === 0,
        entries: toAdd.map((label) =>
          item(label.id, label.name, () => void patch({ addLabelIds: [label.id] })),
        ),
      },
      {
        kind: "submenu",
        id: "remove-label",
        label: copy.removeLabel,
        disabled: toRemove.length === 0,
        entries: toRemove.map((label) =>
          item(label.id, label.name, () => void patch({ removeLabelIds: [label.id] })),
        ),
      },
    ];
  };

  const valueText = () => {
    const status = shared(selected.map((i) => i.statusId));
    const priority = shared(selected.map((i) => i.priority));
    const assignee = shared(selected.map((i) => i.assigneeMemberId));
    const labelSet = shared(selected.map((i) => [...i.labelIds].sort().join(" ")));
    const labelNames = (selected[0]?.labelIds ?? [])
      .map((id) => nameIn(labels, id))
      .filter((name) => name !== "")
      .join(", ");
    return {
      status: copy.status({
        value: status === MIXED ? copy.mixed : nameIn(statuses, status),
      }),
      priority: copy.priority({
        value:
          priority === MIXED
            ? copy.mixed
            : (ui.priorities[String(priority) as keyof typeof ui.priorities] ?? ""),
      }),
      assignee: copy.assignee({
        value:
          assignee === MIXED
            ? copy.mixed
            : assignee === null
              ? copy.unassigned
              : nameIn(members, assignee),
      }),
      labels: copy.labels({
        value: labelSet === MIXED ? copy.mixed : labelNames || copy.noLabels,
      }),
    };
  };

  const menuEntries = (): MenuEntry[] => {
    const text = valueText();
    const submenu = (id: string, label: string, entries: MenuEntry[]): MenuEntry => ({
      kind: "submenu",
      id,
      label,
      entries,
    });
    return [
      submenu("status", text.status, statusEntries()),
      submenu("priority", text.priority, priorityEntries()),
      submenu("assignee", text.assignee, assigneeEntries()),
      submenu("labels", text.labels, labelEntries()),
      { kind: "separator", id: "before-archive" },
      {
        kind: "item",
        id: "archive",
        label: copy.archiveMany({ count }),
        movesFocus: true,
        onSelect: () => request("archive"),
      },
      {
        kind: "item",
        id: "delete",
        label: copy.deleteMany({ count }),
        destructive: true,
        movesFocus: true,
        onSelect: () => request("delete"),
      },
      { kind: "separator", id: "before-clear" },
      item("clear", copy.clear, selection.clear),
    ];
  };

  const picker = (text: string, entries: () => MenuEntry[]) => (
    <RowMenuButton label={text} size="sm" entries={entries}>
      <span {...stylex.props(styles.value)}>{text}</span>
    </RowMenuButton>
  );

  const text = count === 0 || writes === null ? null : valueText();
  const bar = (
    <>
      {text === null ? null : (
        <div {...stylex.props(styles.dock)}>
          <div role="toolbar" aria-label={copy.bar} {...stylex.props(styles.card)}>
            <span role="status" {...stylex.props(styles.count)}>
              {copy.selected({ count })}
            </span>
            {picker(text.status, statusEntries)}
            {picker(text.priority, priorityEntries)}
            {picker(text.assignee, assigneeEntries)}
            {picker(text.labels, labelEntries)}
            <Button variant="ghost" size="sm" onClick={() => request("archive")}>
              {copy.archive}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => request("delete")}>
              {copy.delete}
            </Button>
            <Button variant="ghost" size="sm" onClick={selection.clear}>
              {copy.clear}
            </Button>
          </div>
        </div>
      )}
      <AlertDialog
        open={confirm !== null && count > 0}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm === "archive"
                ? copy.confirmArchive({ count })
                : copy.confirmDelete({ count })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "archive" ? copy.confirmArchiveBody : copy.confirmDeleteBody}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>{copy.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant={confirm === "delete" ? "destructive" : "default"}
              onClick={() => {
                const action = confirm;
                setConfirm(null);
                if (action !== null) void remove(action);
              }}
            >
              {confirm === "archive" ? copy.archive : copy.delete}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  const menuOf = (issueId: string) =>
    count > 0 && writes !== null && selection.ids.has(issueId) ? menuEntries : null;

  return { bar, menuOf };
}

function withTrash({
  onOpenTrash,
  trashLabel,
}: {
  onOpenTrash: (() => void) | undefined;
  trashLabel: string;
}) {
  return onOpenTrash === undefined ? {} : { onOpenTrash, trashLabel };
}
