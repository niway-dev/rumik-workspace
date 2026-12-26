import * as stylex from "@stylexjs/stylex";
import { MoreHorizontal } from "lucide-react";
import { useId, useState } from "react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";

const styles = stylex.create({
  menu: { maxWidth: "min(320px, calc(100vw - 24px))" },
  option: { display: "flex", flexDirection: "column", gap: "2px", whiteSpace: "normal" },
  hint: { color: v5.ink3, fontSize: "11.5px" },
  reason: { color: v5.ink2, fontSize: "12px", margin: 0, padding: "6px 8px" },
});

export type DocEditMode = "live" | "publish";

export type DocEditModeControl = {
  mode: DocEditMode;
  /** Called after the person confirms. */
  onChange(mode: DocEditMode): void;
  /** Why this person cannot change it now; the options are then disabled. */
  disabledReason?: string;
};

export type DocSplitControl = {
  /** Opens "Split into documents". */
  onSplit(): void;
  /** Why this person cannot split it now; the action is then disabled. */
  disabledReason?: string;
};

export type DocDeleteControl = {
  /** Moves the doc to the Trash (the screen asks first when other teams share it). */
  onDelete(): void;
  /** Why it cannot be deleted now; the action is then disabled. */
  disabledReason?: string;
  /** In the member's language; English without them. */
  labels?: DocDeleteLabels;
};

export type DocDeleteLabels = {
  /** The accessible name of the action. */
  name: string;
  action: string;
  hint: string;
};

const DELETE_LABELS: DocDeleteLabels = {
  name: "Delete document",
  action: "Delete",
  hint: "Trash for 30 days",
};

const MODES: { mode: DocEditMode; name: string; hint: string }[] = [
  { mode: "live", name: "Live", hint: "Everyone sees changes as you type" },
  {
    mode: "publish",
    name: "Publish when ready",
    hint: "Your edits stay private until you publish them",
  },
];

const CONFIRMATION: Record<DocEditMode, { title: string; description: string; action: string }> = {
  publish: {
    title: "Publish when ready?",
    description:
      "People editing now stop seeing each other type: their next edits stay private until they publish them.",
    action: "Turn on",
  },
  live: {
    title: "Switch to Live?",
    description:
      "People editing now see each other type again; drafts stay private until their authors publish them.",
    action: "Switch to Live",
  },
};

/**
 * The "Document options" menu: how edits are shared (a shared doc), splitting the doc and, last,
 * deleting it.
 */
export function DocEditModeMenu({
  editMode,
  split,
  remove,
}: {
  editMode?: DocEditModeControl;
  split?: DocSplitControl;
  remove?: DocDeleteControl;
}) {
  const hintId = useId();
  const deleteLabels = remove?.labels ?? DELETE_LABELS;
  const [pending, setPending] = useState<DocEditMode | null>(null);
  const confirmation = pending === null ? null : CONFIRMATION[pending];
  // A reason that blocks both the sharing choice and the split is said once, under both.
  const splitReason =
    split?.disabledReason === editMode?.disabledReason ? undefined : split?.disabledReason;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button size="icon-sm" variant="ghost" />}
          aria-label="Document options"
          title="Document options"
        >
          <MoreHorizontal size={14} aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" {...stylex.props(styles.menu)}>
          {editMode === undefined ? null : (
            <DropdownMenuGroup>
              <DropdownMenuLabel>How edits are shared</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={editMode.mode}
                onValueChange={(next) => {
                  if (next !== editMode.mode) setPending(next as DocEditMode);
                }}
              >
                {MODES.map((entry) => (
                  <DropdownMenuRadioItem
                    key={entry.mode}
                    value={entry.mode}
                    disabled={editMode.disabledReason !== undefined}
                  >
                    <span {...stylex.props(styles.option)}>
                      <span>{entry.name}</span>
                      <span {...stylex.props(styles.hint)}>{entry.hint}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          )}
          {split === undefined ? null : (
            <DropdownMenuItem
              disabled={split.disabledReason !== undefined}
              onClick={() => split.onSplit()}
            >
              <span {...stylex.props(styles.option)}>
                <span>Split into documents</span>
                <span {...stylex.props(styles.hint)}>
                  {splitReason ?? "One document per main heading"}
                </span>
              </span>
            </DropdownMenuItem>
          )}
          {editMode?.disabledReason === undefined ? null : (
            <p {...stylex.props(styles.reason)}>{editMode.disabledReason}</p>
          )}
          {remove === undefined ? null : (
            <>
              {editMode === undefined && split === undefined ? null : <DropdownMenuSeparator />}
              <DropdownMenuItem
                variant="destructive"
                aria-label={deleteLabels.name}
                aria-describedby={hintId}
                disabled={remove.disabledReason !== undefined}
                onClick={() => remove.onDelete()}
              >
                <span {...stylex.props(styles.option)}>
                  <span>{deleteLabels.action}</span>
                  <span id={hintId} {...stylex.props(styles.hint)}>
                    {remove.disabledReason ?? deleteLabels.hint}
                  </span>
                </span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => (open ? undefined : setPending(null))}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation?.title ?? ""}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.description ?? ""}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const target = pending;
                setPending(null);
                if (target !== null) editMode?.onChange(target);
              }}
            >
              {confirmation?.action ?? ""}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
